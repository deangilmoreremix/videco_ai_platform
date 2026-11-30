/**
 * Privilege separation for the Docker image (CMD). Runs as root under tini
 * and does nothing but:
 *
 *  1. start the worker (index.js) as WORKER_UID with an environment WITHOUT
 *     SUPABASE_SERVICE_ROLE_KEY; the key is sent once over the IPC channel,
 *     so it never appears in /proc/<worker>/environ;
 *  2. on the worker's request, start sandboxed processes (Chromium tasks,
 *     whisper, ffmpeg, ImageMagick) as SANDBOX_UID with a minimal env (no
 *     secrets). A compromised renderer runs as a uid that cannot read the
 *     worker's memory or this process's environment (root-owned /proc);
 *  3. forward SIGTERM/SIGINT to the worker and exit with its code.
 *
 * Both uids share VIDECO_GID as their primary group, which is how they
 * share the job temp dirs (mode 2770). The supervisor accepts requests only
 * from the worker's IPC channel; sandboxed processes have no channel to it.
 *
 * Not root (local runs): starts the worker in-process, unsupervised.
 */
import { fork } from "node:child_process";
import path from "node:path";
import { createLogger } from "./logger";
import { spawnLocal, type LocalChild } from "./sandbox/spawn";
import { parseSpawnRequest } from "./supervisor-protocol";

const log = createLogger({ service: "videco-supervisor" });

function idFromEnv(name: string): number {
    const v = Number(process.env[name]);
    if (!Number.isInteger(v) || v <= 0) throw new Error(`${name} must be a non-root numeric id`);
    return v;
}

function supervise() {
    const workerUid = idFromEnv("WORKER_UID");
    const sandboxUid = idFromEnv("SANDBOX_UID");
    const gid = idFromEnv("VIDECO_GID");
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error("Missing required env var SUPABASE_SERVICE_ROLE_KEY");

    // Group-shared files by default (job dirs are 2770).
    process.umask(0o007);
    const env: NodeJS.ProcessEnv = { ...process.env, VIDECO_SUPERVISED: "1" };
    delete env.SUPABASE_SERVICE_ROLE_KEY;

    const worker = fork(path.join(__dirname, "index.js"), [], {
        env,
        uid: workerUid,
        gid,
        stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    worker.send({ type: "init", serviceRoleKey: key });

    const children = new Map<number, LocalChild>();
    worker.on("message", (msg: unknown) => {
        const m = msg as { type?: string; id?: number };
        if (m?.type === "kill" && typeof m.id === "number") {
            children.get(m.id)?.kill();
            return;
        }
        const req = parseSpawnRequest(msg);
        if (!req) return;
        const child = spawnLocal(req, { uid: sandboxUid, gid });
        children.set(req.id, child);
        child.done.then((res) => {
            children.delete(req.id);
            if (worker.connected) worker.send({ type: "spawn-result", id: req.id, ...res });
        });
    });

    const forward = (sig: NodeJS.Signals) => () => {
        log.info("forwarding signal to worker", { signal: sig });
        worker.kill(sig);
    };
    process.on("SIGTERM", forward("SIGTERM"));
    process.on("SIGINT", forward("SIGINT"));
    worker.on("exit", (code, signal) => {
        for (const c of children.values()) c.kill();
        log.info("worker exited", { code, signal });
        process.exit(code ?? (signal ? 1 : 0));
    });
    log.info("supervisor started", { worker_uid: workerUid, sandbox_uid: sandboxUid, gid });
}

if (typeof process.getuid === "function" && process.getuid() === 0) {
    try {
        supervise();
    } catch (err) {
        log.error("supervisor failed to start", { err });
        process.exit(1);
    }
} else {
    log.warn("not running as root: no uid separation; starting the worker unsupervised");
    require("./index");
}
