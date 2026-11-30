/**
 * Job queue persistence on public.jobs (service role). The claim stores a
 * per-claim lease token in locked_by (`<worker id>:<uuid>`, see
 * videco_claim_job). Every later write and heartbeat is fenced with
 * `locked_by = <that lease>` and `status = 'running'`, so a worker whose
 * lock went stale (and whose job was reclaimed) cannot overwrite the newer
 * attempt, even if two workers share a WORKER_ID.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobRow } from "./jobs";

export interface JobStore {
    claim(): Promise<JobRow | null>;
    /** Refresh locked_at. false = this worker no longer owns the job. */
    heartbeat(job: JobRow): Promise<boolean>;
    complete(job: JobRow, output: Record<string, unknown>): Promise<boolean>;
    retry(job: JobRow, error: string, runAfter: Date): Promise<boolean>;
    fail(job: JobRow, error: string): Promise<boolean>;
    /** Shutdown: hand the job back without counting the attempt. */
    release(job: JobRow): Promise<boolean>;
}

const now = () => new Date().toISOString();
const clip = (s: string) => s.slice(0, 2000);

export class SupabaseJobStore implements JobStore {
    constructor(
        private readonly db: SupabaseClient,
        private readonly workerId: string,
        private readonly kinds: readonly string[],
        private readonly staleLockMinutes: number,
        private readonly maxRunningPerUser = 2,
    ) {}

    async claim(): Promise<JobRow | null> {
        const { data, error } = await this.db.rpc("videco_claim_job", {
            p_worker: this.workerId,
            p_kinds: this.kinds,
            p_stale_minutes: this.staleLockMinutes,
            p_max_running_per_user: this.maxRunningPerUser,
        });
        if (error) throw new Error(`claim failed: ${error.message}`);
        const rows = (Array.isArray(data) ? data : data ? [data] : []) as JobRow[];
        const job = rows[0] ?? null;
        if (job && (typeof job.locked_by !== "string" || !job.locked_by.startsWith(`${this.workerId}:`))) {
            throw new Error("claim returned a job without this worker's lease");
        }
        return job;
    }

    private async fenced(job: JobRow, patch: Record<string, unknown>): Promise<boolean> {
        if (!job.locked_by) return false;
        const { data, error } = await this.db
            .from("jobs")
            .update({ ...patch, updated_at: now() })
            .eq("id", job.id)
            .eq("locked_by", job.locked_by)
            .eq("status", "running")
            .select("id");
        if (error) throw new Error(`job update failed: ${error.message}`);
        return Array.isArray(data) && data.length > 0;
    }

    heartbeat(job: JobRow) {
        return this.fenced(job, { locked_at: now() });
    }

    complete(job: JobRow, output: Record<string, unknown>) {
        return this.fenced(job, {
            status: "completed",
            output,
            error: null,
            completed_at: now(),
            locked_at: null,
            locked_by: null,
        });
    }

    retry(job: JobRow, error: string, runAfter: Date) {
        return this.fenced(job, {
            status: "queued",
            error: clip(error),
            run_after: runAfter.toISOString(),
            locked_at: null,
            locked_by: null,
        });
    }

    fail(job: JobRow, error: string) {
        return this.fenced(job, {
            status: "failed",
            error: clip(error),
            completed_at: now(),
            locked_at: null,
            locked_by: null,
        });
    }

    release(job: JobRow) {
        return this.fenced(job, {
            status: "queued",
            attempts: Math.max(0, (job.attempts ?? 1) - 1),
            run_after: now(),
            locked_at: null,
            locked_by: null,
        });
    }
}
