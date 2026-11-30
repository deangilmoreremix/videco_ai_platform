/**
 * Videco worker entry point. Polls public.videco_claim_job with the service
 * role key and runs the job kinds this instance supports.
 *
 * SIGTERM / SIGINT: stop claiming, let in-flight jobs finish for
 * WORKER_SHUTDOWN_TIMEOUT_MS, then abort and release them to the queue.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import { loadConfig } from "./config";
import { personalizedIntroHandler } from "./handlers/personalizedIntro";
import { mediaConvertHandler } from "./handlers/mediaConvert";
import { transcribeHandler, whisperInstalled } from "./handlers/transcribe";
import { websiteCaptureHandler } from "./handlers/websiteCapture";
import type { JobKind } from "./jobs";
import { createLogger } from "./logger";
import { initRemotion, type RemotionRuntime } from "./remotion/render";
import { JobRunner, type HandlerMap } from "./runner";
import type { Deps } from "./services";
import { defaultPolicy } from "./ssrf";
import { SupabaseJobStore } from "./store";
import { sweepStaleTempDirs } from "./tempdir";

/**
 * The service role key: over IPC from the supervisor (Docker image), or
 * from the environment when run directly. Either way it is then removed
 * from process.env so no child process can inherit it (sandboxed children
 * get an explicit minimal env regardless).
 */
async function serviceRoleKey(): Promise<string | undefined> {
    if (process.env.VIDECO_SUPERVISED === "1" && process.send) {
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error("no key from supervisor")), 30000);
            const onMsg = (m: unknown) => {
                const msg = m as { type?: string; serviceRoleKey?: string };
                if (msg?.type !== "init") return;
                clearTimeout(t);
                process.off("message", onMsg);
                resolve(msg.serviceRoleKey);
            };
            process.on("message", onMsg);
        });
    }
    return process.env.SUPABASE_SERVICE_ROLE_KEY;
}

async function main() {
    const config = loadConfig(process.env, await serviceRoleKey());
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const log = createLogger({ service: "videco-worker", worker_id: config.workerId });
    const db = createClient(config.supabaseUrl, config.serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        // Node 20 has no global WebSocket; supabase-js builds its realtime
        // client eagerly (the worker never subscribes).
        realtime: { transport: WebSocket as never },
    });
    const deps: Deps = { db, config, policy: defaultPolicy };

    let kinds: JobKind[] = [...config.kinds];
    if (kinds.includes("transcribe") && !whisperInstalled(config.whisper)) {
        log.warn("whisper.cpp not found; not claiming transcribe jobs", { whisper_dir: config.whisper.dir });
        kinds = kinds.filter((k) => k !== "transcribe");
    }
    if (!kinds.length) throw new Error("No job kinds to run");

    // Temp root shared with the sandbox uid via the common group.
    await fs.promises.mkdir(config.tmpDir, { recursive: true });
    await fs.promises.chmod(config.tmpDir, 0o2770).catch(() => {});
    const removed = await sweepStaleTempDirs(config.tmpDir, 6 * 3600000);
    if (removed) log.info("removed stale temp dirs", { count: removed });

    // Bundle + browser once at startup, before claiming any render job.
    let runtime: RemotionRuntime | null = null;
    if (kinds.includes("personalized_intro")) {
        runtime = await initRemotion(config.remotion, log, {
            // Inside the shared temp root so the sandboxed render can read it.
            outDir: path.join(config.tmpDir, `remotion-bundle-${process.pid}`),
        });
    }
    // Then work from the writable temp root: @remotion/install-whisper-cpp
    // writes <cwd>/tmp.json. Done after initRemotion, which finds its browser
    // relative to the cwd (the resolved path is pinned in the runtime).
    // All other paths are absolute.
    process.chdir(config.tmpDir);

    const getRuntime = async () => {
        if (!runtime) throw new Error("Remotion is not initialised");
        return runtime;
    };

    const handlers: HandlerMap = {
        personalized_intro: personalizedIntroHandler(deps, getRuntime),
        website_capture: websiteCaptureHandler(deps),
        transcribe: transcribeHandler(deps),
        media_convert: mediaConvertHandler(deps),
    };
    const runner = new JobRunner({
        store: new SupabaseJobStore(db, config.workerId, kinds, config.staleLockMinutes, config.maxRunningPerUser),
        handlers,
        logger: log,
        concurrency: config.concurrency,
        pollIntervalMs: config.pollIntervalMs,
        heartbeatMs: config.heartbeatMs,
        jobTimeoutMs: config.jobTimeoutMs,
        maxAttempts: config.maxAttempts,
        backoffBaseMs: config.backoffBaseMs,
        backoffMaxMs: config.backoffMaxMs,
        shutdownTimeoutMs: config.shutdownTimeoutMs,
        tmpRoot: config.tmpDir,
    });

    let health: http.Server | null = null;
    if (config.healthPort) {
        health = http
            .createServer((req, res) => {
                const ok = !runner.isStopping;
                res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok, active: runner.activeCount, kinds }));
            })
            .listen(config.healthPort, "0.0.0.0");
    }

    runner.start();
    log.info("worker started", { kinds, concurrency: config.concurrency });

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        log.info("shutdown requested", { signal });
        await runner.stop();
        health?.close();
        log.info("worker stopped");
        process.exit(0);
    };
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("unhandledRejection", (err) => log.error("unhandled rejection", { err }));
}

main().catch((err) => {
    createLogger({ service: "videco-worker" }).error("worker failed to start", { err });
    process.exit(1);
});
