/**
 * Every process that handles untrusted content (Chromium for captures and
 * renders, whisper.cpp, ffmpeg/ffprobe, ImageMagick) is started through
 * sandboxSpawn and gets a minimal environment (sandboxEnv): it never holds
 * SUPABASE_SERVICE_ROLE_KEY or any other secret.
 *
 * Supervised mode (the Docker image): the worker runs as `node` and asks
 * the root supervisor (supervisor.ts) over IPC to start the process as the
 * separate `sandbox` uid. A compromised browser can then neither read the
 * worker's memory nor /proc/<worker>/environ (different uid; the worker's
 * environment does not contain the key anyway: it arrives over IPC).
 *
 * Unsupervised mode (local dev, tests): spawned directly by the worker,
 * same uid, same minimal environment.
 *
 * Children run in their own process group; abort / timeout kill the whole
 * group (Chrome helpers included).
 */
import { spawn } from "node:child_process";

export type SpawnRequest = {
    bin: string;
    args: string[];
    cwd: string;
    /** Extra non-secret variables (allowlisted names only, see sandboxEnv). */
    extraEnv?: Record<string, string>;
    maxStdout?: number;
};

export type SpawnResult = { code: number | null; signal: string | null; stdout: string; stderr: string };

/** Variables a sandboxed process may receive. Nothing else is ever passed. */
const EXTRA_ENV_ALLOWED = new Set(["PLAYWRIGHT_BROWSERS_PATH", "VIDECO_SANDBOX_TASK", "FONTCONFIG_PATH", "MAGICK_CONFIGURE_PATH"]);

export function sandboxEnv(cwd: string, extra: Record<string, string> = {}): Record<string, string> {
    const env: Record<string, string> = {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        LANG: "C.UTF-8",
        HOME: cwd,
        TMPDIR: cwd,
        NODE_ENV: "production",
    };
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH;
    if (process.env.MAGICK_CONFIGURE_PATH) env.MAGICK_CONFIGURE_PATH = process.env.MAGICK_CONFIGURE_PATH;
    for (const [k, v] of Object.entries(extra)) {
        if (EXTRA_ENV_ALLOWED.has(k) && typeof v === "string") env[k] = v;
    }
    return env;
}

export const isSupervised = () => process.env.VIDECO_SUPERVISED === "1" && typeof process.send === "function";

// ---------------------------------------------------------------------------
// Local spawn (used directly when unsupervised, and by the supervisor)
// ---------------------------------------------------------------------------

export type LocalChild = { kill(): void; done: Promise<SpawnResult> };

export function spawnLocal(req: SpawnRequest, ids: { uid?: number; gid?: number } = {}): LocalChild {
    const maxStdout = req.maxStdout ?? 4 * 1024 * 1024;
    const child = spawn(req.bin, req.args, {
        cwd: req.cwd,
        env: sandboxEnv(req.cwd, req.extraEnv),
        shell: false,
        detached: true, // own process group, so kill() reaches Chrome helpers
        stdio: ["ignore", "pipe", "pipe"],
        ...(ids.uid !== undefined ? { uid: ids.uid } : {}),
        ...(ids.gid !== undefined ? { gid: ids.gid } : {}),
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => {
        if (stdout.length < maxStdout) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString("utf8")).slice(-8000);
    });
    const killGroup = () => {
        if (child.pid === undefined) return;
        try {
            process.kill(-child.pid, "SIGKILL");
        } catch {
            try {
                child.kill("SIGKILL");
            } catch {
                /* already gone */
            }
        }
    };
    const done = new Promise<SpawnResult>((resolve) => {
        child.on("error", (err) => resolve({ code: 127, signal: null, stdout, stderr: `${stderr}\n${err.message}`.slice(-8000) }));
        child.on("close", (code, signal) => {
            // Leftover helpers in the group (e.g. Chrome zombies) go too.
            killGroup();
            resolve({ code, signal: signal ?? null, stdout, stderr });
        });
    });
    return { kill: killGroup, done };
}

// ---------------------------------------------------------------------------
// Supervised spawn: request/response over the IPC channel to the supervisor
// ---------------------------------------------------------------------------

type Pending = { resolve: (r: SpawnResult) => void };
const pending = new Map<number, Pending>();
let nextId = 1;
let listening = false;

function listen() {
    if (listening) return;
    listening = true;
    process.on("message", (msg: unknown) => {
        const m = msg as { type?: string; id?: number } & Partial<SpawnResult>;
        if (m?.type !== "spawn-result" || typeof m.id !== "number") return;
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        p.resolve({
            code: typeof m.code === "number" ? m.code : null,
            signal: typeof m.signal === "string" ? m.signal : null,
            stdout: typeof m.stdout === "string" ? m.stdout : "",
            stderr: typeof m.stderr === "string" ? m.stderr : "",
        });
    });
}

function spawnSupervised(req: SpawnRequest): LocalChild {
    listen();
    const id = nextId++;
    const done = new Promise<SpawnResult>((resolve) => pending.set(id, { resolve }));
    process.send!({ type: "spawn", id, ...req });
    return {
        kill: () => {
            process.send?.({ type: "kill", id });
        },
        done,
    };
}

/**
 * Start a sandboxed process; resolve with its result, or reject on abort /
 * timeout (the process group is killed first).
 */
export async function sandboxSpawn(
    req: SpawnRequest,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<SpawnResult> {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("aborted");
    const child = isSupervised() ? spawnSupervised(req) : spawnLocal(req);
    let timedOut = false;
    const timer = opts.timeoutMs
        ? setTimeout(() => {
              timedOut = true;
              child.kill();
          }, opts.timeoutMs)
        : null;
    const onAbort = () => child.kill();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
        const res = await child.done;
        if (opts.signal?.aborted) throw opts.signal.reason ?? new Error("aborted");
        if (timedOut) throw new Error(`${req.bin} timed out after ${opts.timeoutMs} ms`);
        return res;
    } finally {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
    }
}
