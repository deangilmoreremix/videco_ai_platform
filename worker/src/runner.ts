/**
 * The poll loop: claim up to `concurrency` jobs, run each with a timeout,
 * a lock heartbeat and its own temp dir, then complete / retry (exponential
 * backoff) / fail it. Permanent errors (bad payload, blocked URL, missing
 * row) fail at once; others are retried until attempts reach max_attempts.
 * stop() drains: no new claims, in-flight jobs get `shutdownTimeoutMs` to
 * finish, then they are aborted and released back to the queue.
 */
import {
    backoffMs,
    isJobKind,
    isPermanentError,
    validatePayload,
    type JobKind,
    type JobRow,
    type PayloadByKind,
} from "./jobs";
import type { Logger } from "./logger";
import type { JobStore } from "./store";
import { createTempDir, type TempDir } from "./tempdir";

export type JobOutput = Record<string, unknown>;

export type JobContext<K extends JobKind = JobKind> = {
    job: JobRow;
    kind: K;
    payload: PayloadByKind[K];
    /** Owner of the job; handlers scope every row read/write to it. */
    userId: string;
    tmp: TempDir;
    signal: AbortSignal;
    log: Logger;
};

export type JobHandler<K extends JobKind = JobKind> = {
    run(ctx: JobContext<K>): Promise<JobOutput>;
    /** Called once when the job fails for good (e.g. mark ai_videos failed). */
    onFinalFailure?(ctx: { job: JobRow; userId: string; error: string; log: Logger }): Promise<void>;
};

export type HandlerMap = { [K in JobKind]?: JobHandler<K> };

export type RunnerOptions = {
    store: JobStore;
    handlers: HandlerMap;
    logger: Logger;
    concurrency: number;
    pollIntervalMs: number;
    heartbeatMs: number;
    jobTimeoutMs: number;
    maxAttempts: number;
    backoffBaseMs: number;
    backoffMaxMs: number;
    shutdownTimeoutMs: number;
    tmpRoot: string;
    random?: () => number;
    now?: () => number;
};

class ShutdownAbort extends Error {
    constructor() {
        super("worker shutting down");
        this.name = "ShutdownAbort";
    }
}
class LockLost extends Error {
    constructor() {
        super("job lock lost (reclaimed by another worker)");
        this.name = "LockLost";
    }
}
/** Permanent: a job that hit the time limit would hit it again (render cost). */
class JobTimeout extends Error {
    readonly permanent = true;
    constructor(ms: number) {
        super(`job timed out after ${ms} ms`);
        this.name = "JobTimeout";
    }
}

export type JobOutcome = "completed" | "retry" | "failed" | "released" | "lost";

export class JobRunner {
    private readonly active = new Map<string, { promise: Promise<JobOutcome>; abort: AbortController }>();
    private stopping = false;
    private loopPromise: Promise<void> | null = null;
    private wake: (() => void) | null = null;
    private consecutiveClaimErrors = 0;

    constructor(private readonly opts: RunnerOptions) {}

    get activeCount() {
        return this.active.size;
    }

    get isStopping() {
        return this.stopping;
    }

    start(): void {
        if (this.loopPromise) return;
        this.loopPromise = this.loop();
    }

    /** Claim and run jobs until no slot or no job is left; resolves when they finish. Tests use this. */
    async runOnce(): Promise<JobOutcome[]> {
        const started = await this.fill();
        return Promise.all(started);
    }

    async stop(): Promise<void> {
        if (this.stopping) return this.loopPromise ?? undefined;
        this.stopping = true;
        this.wake?.();
        // Let a claim that is already in flight land first, so its job is drained too.
        await this.loopPromise?.catch(() => {});
        const inflight = [...this.active.values()];
        this.opts.logger.info("draining", { in_flight: inflight.length, timeout_ms: this.opts.shutdownTimeoutMs });
        const all = Promise.allSettled(inflight.map((a) => a.promise));
        let timer: NodeJS.Timeout | undefined;
        const timedOut = await Promise.race([
            all.then(() => false),
            new Promise<boolean>((r) => {
                timer = setTimeout(() => r(true), this.opts.shutdownTimeoutMs);
            }),
        ]);
        if (timer) clearTimeout(timer);
        if (timedOut) {
            this.opts.logger.warn("shutdown timeout: aborting in-flight jobs", { in_flight: this.active.size });
            for (const a of this.active.values()) a.abort.abort(new ShutdownAbort());
            await all;
        }
    }

    private async loop(): Promise<void> {
        while (!this.stopping) {
            try {
                await this.fill();
                this.consecutiveClaimErrors = 0;
            } catch (err) {
                this.consecutiveClaimErrors++;
                this.opts.logger.error("claim loop error", { err, consecutive: this.consecutiveClaimErrors });
            }
            if (this.stopping) break;
            const delay =
                this.consecutiveClaimErrors > 0
                    ? Math.min(60000, this.opts.pollIntervalMs * 2 ** Math.min(5, this.consecutiveClaimErrors))
                    : this.opts.pollIntervalMs;
            await new Promise<void>((resolve) => {
                const t = setTimeout(resolve, delay);
                this.wake = () => {
                    clearTimeout(t);
                    resolve();
                };
            });
            this.wake = null;
        }
    }

    /** Claim jobs into free slots. Returns the promises of the jobs started. */
    private async fill(): Promise<Promise<JobOutcome>[]> {
        const started: Promise<JobOutcome>[] = [];
        while (!this.stopping && this.active.size < this.opts.concurrency) {
            const job = await this.opts.store.claim();
            if (!job) break;
            const abort = new AbortController();
            const promise = this.process(job, abort).finally(() => {
                this.active.delete(job.id);
                // A slot freed up: look for more work right away.
                this.wake?.();
            });
            this.active.set(job.id, { promise, abort });
            started.push(promise);
        }
        return started;
    }

    private async process(job: JobRow, abort: AbortController): Promise<JobOutcome> {
        const { store, logger } = this.opts;
        const log = logger.child({ job_id: job.id, kind: job.kind, attempt: job.attempts });
        const maxAttempts = job.max_attempts ?? this.opts.maxAttempts;
        const t0 = Date.now();
        let tmp: TempDir | null = null;
        let lockLost = false;

        const timeout = setTimeout(() => abort.abort(new JobTimeout(this.opts.jobTimeoutMs)), this.opts.jobTimeoutMs);
        const heartbeat = setInterval(() => {
            store.heartbeat(job).then(
                (owned) => {
                    if (!owned && !abort.signal.aborted) {
                        lockLost = true;
                        abort.abort(new LockLost());
                    }
                },
                (err) => log.warn("heartbeat failed", { err }),
            );
        }, this.opts.heartbeatMs);

        log.info("job started");
        try {
            if (!isJobKind(job.kind)) throw Object.assign(new Error(`Unknown kind ${job.kind}`), { permanent: true });
            const handler = this.opts.handlers[job.kind] as JobHandler | undefined;
            if (!handler) throw Object.assign(new Error(`No handler for ${job.kind}`), { permanent: true });
            if (!job.user_id) throw Object.assign(new Error("Job has no owner"), { permanent: true });
            const payload = validatePayload(job.kind, job.payload);
            tmp = await createTempDir(this.opts.tmpRoot);
            const output = await raceAbort(
                handler.run({ job, kind: job.kind, payload, userId: job.user_id, tmp, signal: abort.signal, log }),
                abort.signal,
            );
            if (!(await store.complete(job, output))) {
                log.warn("job finished but lock was lost; result discarded");
                return "lost";
            }
            log.info("job completed", { duration_ms: Date.now() - t0 });
            return "completed";
        } catch (raw) {
            const reason = abort.signal.aborted ? abort.signal.reason : raw;
            const err = reason instanceof Error ? reason : new Error(String(reason));
            if (err instanceof ShutdownAbort) {
                await store.release(job).catch((e) => log.error("release failed", { err: e }));
                log.warn("job released for another worker (shutdown)");
                return "released";
            }
            if (lockLost || err instanceof LockLost) {
                log.warn("job lock lost; leaving it to the new owner");
                return "lost";
            }
            const message = err.message || "job failed";
            const permanent = isPermanentError(err) || isPermanentError(raw);
            if (!permanent && job.attempts < maxAttempts) {
                const delay = backoffMs(job.attempts, this.opts.backoffBaseMs, this.opts.backoffMaxMs, this.opts.random);
                const now = this.opts.now ? this.opts.now() : Date.now();
                if (!(await store.retry(job, message, new Date(now + delay)))) {
                    log.warn("job failed but lock was lost; not rescheduled by this worker");
                    return "lost";
                }
                log.warn("job failed; will retry", { err, retry_in_ms: delay, max_attempts: maxAttempts });
                return "retry";
            }
            if (!(await store.fail(job, message))) {
                // Another worker owns the job now: its outcome decides the rows.
                log.warn("job failed but lock was lost; leaving it to the new owner");
                return "lost";
            }
            log.error("job failed permanently", { err, permanent, duration_ms: Date.now() - t0 });
            if (job.user_id && isJobKind(job.kind)) {
                const handler = this.opts.handlers[job.kind] as JobHandler | undefined;
                await handler
                    ?.onFinalFailure?.({ job, userId: job.user_id, error: message, log })
                    .catch((e) => log.error("onFinalFailure failed", { err: e }));
            }
            return "failed";
        } finally {
            clearTimeout(timeout);
            clearInterval(heartbeat);
            if (tmp) await tmp.cleanup().catch((e) => log.warn("temp cleanup failed", { err: e }));
        }
    }
}

/** Reject as soon as the signal aborts, even if the work ignores the signal. */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        work.then(
            (v) => {
                signal.removeEventListener("abort", onAbort);
                resolve(v);
            },
            (e) => {
                signal.removeEventListener("abort", onAbort);
                reject(e);
            },
        );
    });
}
