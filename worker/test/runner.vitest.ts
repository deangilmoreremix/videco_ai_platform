import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { backoffMs, PermanentJobError } from "../src/jobs";
import { silentLogger } from "../src/logger";
import { JobRunner, type HandlerMap } from "../src/runner";
import { SupabaseJobStore } from "../src/store";
import { FakeSupabase } from "./fake-supabase";

const WORKER = "worker-a";

function setup(handlers: HandlerMap, opts: Partial<ConstructorParameters<typeof JobRunner>[0]> = {}) {
    const db = new FakeSupabase();
    const store = new SupabaseJobStore(db as unknown as SupabaseClient, WORKER, ["media_convert", "transcribe"], 15);
    const runner = new JobRunner({
        store,
        handlers,
        logger: silentLogger,
        concurrency: 2,
        pollIntervalMs: 10,
        heartbeatMs: 60000,
        jobTimeoutMs: 5000,
        maxAttempts: 3,
        backoffBaseMs: 1000,
        backoffMaxMs: 60000,
        shutdownTimeoutMs: 200,
        tmpRoot: os.tmpdir(),
        random: () => 0.5, // no jitter
        now: () => db.clock,
        ...opts,
    });
    return { db, store, runner };
}

describe("JobRunner with a mocked Supabase", () => {
    it("completes a job and writes the output fenced by locked_by", async () => {
        const run = vi.fn(async () => ({ outputs: ["https://x/y.png"], url: "https://x/y.png" }));
        const { db, runner } = setup({ media_convert: { run } });
        const job = db.addJob({});
        expect(await runner.runOnce()).toEqual(["completed"]);
        const row = db.job(job.id);
        expect(row.status).toBe("completed");
        expect(row.attempts).toBe(1);
        expect(row.locked_by).toBeNull();
        expect(row.output).toEqual({ outputs: ["https://x/y.png"], url: "https://x/y.png" });
        // Handler got the validated payload and the owner id.
        const ctx = (run.mock.calls[0] as unknown as [{ payload: unknown; userId: string }])[0];
        expect(ctx.payload).toMatchObject({ operation: "image_convert", format: "jpeg", quality: 85 });
        expect(ctx.userId).toBe(job.user_id);
    });

    it("retries transient errors with exponential backoff, then fails after max attempts", async () => {
        const onFinalFailure = vi.fn(async () => {});
        const run = vi.fn(async () => {
            throw new Error("upstream 503");
        });
        const { db, runner } = setup({ media_convert: { run, onFinalFailure } });
        const job = db.addJob({});

        expect(await runner.runOnce()).toEqual(["retry"]);
        let row = db.job(job.id);
        expect(row.status).toBe("queued");
        expect(row.attempts).toBe(1);
        expect(row.error).toBe("upstream 503");
        expect(Date.parse(row.run_after as string) - db.clock).toBe(1000);

        // Not due yet: nothing is claimed.
        expect(await runner.runOnce()).toEqual([]);

        db.clock += 1000;
        expect(await runner.runOnce()).toEqual(["retry"]);
        row = db.job(job.id);
        expect(row.attempts).toBe(2);
        expect(Date.parse(row.run_after as string) - db.clock).toBe(2000);

        db.clock += 2000;
        expect(await runner.runOnce()).toEqual(["failed"]);
        row = db.job(job.id);
        expect(row.status).toBe("failed");
        expect(row.attempts).toBe(3);
        expect(run).toHaveBeenCalledTimes(3);
        expect(onFinalFailure).toHaveBeenCalledTimes(1);

        db.clock += 3600000;
        expect(await runner.runOnce()).toEqual([]);
    });

    it("fails permanent errors at once (no retry)", async () => {
        const run = vi.fn(async () => {
            throw new PermanentJobError("Video not found");
        });
        const { db, runner } = setup({ media_convert: { run } });
        const job = db.addJob({});
        expect(await runner.runOnce()).toEqual(["failed"]);
        expect(db.job(job.id).status).toBe("failed");
        expect(db.job(job.id).error).toBe("Video not found");
    });

    it("fails invalid payloads without calling the handler", async () => {
        const run = vi.fn(async () => ({}));
        const { db, runner } = setup({ media_convert: { run } });
        const job = db.addJob({ payload: { operation: "image_convert", source_url: "file:///etc/passwd" } });
        expect(await runner.runOnce()).toEqual(["failed"]);
        expect(run).not.toHaveBeenCalled();
        expect(db.job(job.id).error).toMatch(/http or https/);
    });

    it("respects concurrency", async () => {
        let active = 0;
        let peak = 0;
        const run = async () => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 30));
            active--;
            return {};
        };
        const { db, runner } = setup({ media_convert: { run } });
        for (let i = 0; i < 5; i++) db.addJob({ id: `j${i}` });
        expect((await runner.runOnce()).length).toBe(2);
        expect(peak).toBe(2);
        expect(db.tables.jobs.filter((j) => j.status === "completed").length).toBe(2);
    });

    it("fails a job that hits the timeout permanently (no costly re-render)", async () => {
        const onFinalFailure = vi.fn(async () => {});
        const run = () => new Promise<Record<string, unknown>>(() => {});
        const { db, runner } = setup({ media_convert: { run, onFinalFailure } }, { jobTimeoutMs: 50 });
        const job = db.addJob({});
        expect(await runner.runOnce()).toEqual(["failed"]);
        expect(db.job(job.id).error).toMatch(/timed out/);
        expect(db.job(job.id).attempts).toBe(1);
        expect(onFinalFailure).toHaveBeenCalledTimes(1);
    });

    it("skips onFinalFailure when the fail() write lost the lease", async () => {
        const onFinalFailure = vi.fn(async () => {});
        const { db, runner } = setup({
            media_convert: {
                onFinalFailure,
                run: async ({ job }) => {
                    Object.assign(db.job(job.id), { locked_by: "worker-b:other-lease" });
                    throw new PermanentJobError("bad");
                },
            },
        });
        const job = db.addJob({});
        expect(await runner.runOnce()).toEqual(["lost"]);
        expect(db.job(job.id).status).toBe("running");
        expect(onFinalFailure).not.toHaveBeenCalled();
    });

    it("fences writes on the per-claim lease, not the worker id", async () => {
        const { db, runner } = setup({
            media_convert: {
                run: async ({ job }) => {
                    // Same WORKER_ID, different claim (e.g. a duplicate replica).
                    Object.assign(db.job(job.id), { locked_by: "worker-a:another-claim" });
                    return { url: "late" };
                },
            },
        });
        const job = db.addJob({});
        expect(await runner.runOnce()).toEqual(["lost"]);
        expect(db.job(job.id).locked_by).toBe("worker-a:another-claim");
        expect(db.job(job.id).output).toBeNull();
    });

    it("does not overwrite a job whose lock was taken over", async () => {
        const { db, runner } = setup({
            media_convert: {
                run: async ({ job }) => {
                    // Another worker reclaimed the stale lock meanwhile.
                    Object.assign(db.job(job.id), { locked_by: "worker-b" });
                    return { url: "late" };
                },
            },
        });
        const job = db.addJob({});
        expect(await runner.runOnce()).toEqual(["lost"]);
        expect(db.job(job.id).status).toBe("running");
        expect(db.job(job.id).locked_by).toBe("worker-b");
    });

    it("reclaims a stale running job (crashed worker) while attempts remain", async () => {
        const { db, runner } = setup({ media_convert: { run: async () => ({ ok: true }) } });
        const job = db.addJob({
            status: "running",
            attempts: 1,
            locked_by: "dead-worker",
            locked_at: new Date(db.clock - 16 * 60000).toISOString(),
        });
        expect(await runner.runOnce()).toEqual(["completed"]);
        expect(db.job(job.id).attempts).toBe(2);
    });

    it("graceful stop: waits for in-flight jobs, then releases jobs that overrun", async () => {
        let release!: () => void;
        const finishes = new Promise<void>((r) => (release = r));
        const { db, runner } = setup(
            {
                media_convert: {
                    run: async ({ signal }) => {
                        await new Promise<void>((resolve, reject) => {
                            finishes.then(resolve);
                            signal.addEventListener("abort", () => reject(signal.reason));
                        });
                        return { ok: true };
                    },
                },
            },
            { shutdownTimeoutMs: 50, concurrency: 1 },
        );
        const job = db.addJob({ attempts: 0 });
        runner.start();
        await vi.waitFor(() => expect(db.job(job.id).status).toBe("running"));
        await runner.stop();
        const row = db.job(job.id);
        expect(row.status).toBe("queued");
        expect(row.attempts).toBe(0); // the interrupted attempt is not counted
        expect(row.locked_by).toBeNull();
        release();
    });

    it("cleans up the job temp dir", async () => {
        let dir = "";
        const { db, runner } = setup({
            media_convert: {
                run: async ({ tmp }) => {
                    dir = tmp.dir;
                    await fs.promises.writeFile(tmp.file("x.bin"), "x");
                    throw new PermanentJobError("nope");
                },
            },
        });
        db.addJob({});
        await runner.runOnce();
        expect(dir).not.toBe("");
        expect(fs.existsSync(dir)).toBe(false);
    });
});

describe("backoffMs", () => {
    it("doubles per attempt, is capped and jittered by at most 20 %", () => {
        expect(backoffMs(1, 1000, 10000, () => 0.5)).toBe(1000);
        expect(backoffMs(3, 1000, 10000, () => 0.5)).toBe(4000);
        expect(backoffMs(10, 1000, 10000, () => 0.5)).toBe(10000);
        expect(backoffMs(1, 1000, 10000, () => 0)).toBe(800);
        expect(backoffMs(1, 1000, 10000, () => 1)).toBe(1200);
    });
});

describe("sandboxed processes", () => {
    it("never receive the service role key or other secrets", async () => {
        const { sandboxSpawn, sandboxEnv } = await import("../src/sandbox/spawn");
        process.env.SUPABASE_SERVICE_ROLE_KEY = "should-not-leak";
        process.env.SOME_TOKEN = "nope";
        try {
            const res = await sandboxSpawn({ bin: "env", args: [], cwd: os.tmpdir(), extraEnv: { EVIL: "x", VIDECO_SANDBOX_TASK: "t" } });
            expect(res.code).toBe(0);
            expect(res.stdout).not.toContain("should-not-leak");
            expect(res.stdout).not.toContain("SOME_TOKEN");
            expect(res.stdout).not.toContain("EVIL");
            expect(res.stdout).toContain("VIDECO_SANDBOX_TASK=t");
            expect(Object.keys(sandboxEnv("/x")).sort()).toEqual(
                ["HOME", "LANG", "NODE_ENV", "PATH", "TMPDIR", ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? ["PLAYWRIGHT_BROWSERS_PATH"] : [])].sort(),
            );
        } finally {
            delete process.env.SUPABASE_SERVICE_ROLE_KEY;
            delete process.env.SOME_TOKEN;
        }
    });

    it("kills the whole process group on abort", async () => {
        const { sandboxSpawn } = await import("../src/sandbox/spawn");
        const ac = new AbortController();
        const pidFile = path.join(os.tmpdir(), `videco-grp-${process.pid}.pid`);
        // A grandchild, like Chrome's helper processes.
        const p = sandboxSpawn({ bin: "sh", args: ["-c", `sleep 30 & echo $! > ${pidFile}; wait`], cwd: os.tmpdir() }, { signal: ac.signal });
        await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim()).toBeTruthy());
        const pid = Number(fs.readFileSync(pidFile, "utf8"));
        ac.abort(new Error("stop"));
        await expect(p).rejects.toThrow("stop");
        await new Promise((r) => setTimeout(r, 200));
        // Dead = gone, or a zombie waiting for init to reap it.
        const alive = (() => {
            try {
                const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
                return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
            } catch {
                return false;
            }
        })();
        fs.rmSync(pidFile, { force: true });
        expect(alive).toBe(false);
    });
});

describe("supervisor request parsing", () => {
    it("accepts only well-formed spawn requests", async () => {
        const { parseSpawnRequest } = await import("../src/supervisor-protocol");
        expect(parseSpawnRequest({ type: "spawn", id: 1, bin: "ffmpeg", args: ["-i", "x"], cwd: "/tmp" })).toMatchObject({ id: 1, bin: "ffmpeg" });
        expect(parseSpawnRequest({ type: "spawn", id: 1, bin: "ffmpeg", args: [1], cwd: "/tmp" })).toBeNull();
        expect(parseSpawnRequest({ type: "spawn", id: 1, bin: "ffmpeg", args: [], cwd: "relative" })).toBeNull();
        expect(parseSpawnRequest({ type: "kill", id: 1 })).toBeNull();
        expect(parseSpawnRequest(null)).toBeNull();
    });
});
