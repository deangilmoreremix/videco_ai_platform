/**
 * Parent side of sandboxed tasks: write the task file into the job's temp
 * dir, run sandbox/child.js through sandboxSpawn (minimal env, sandbox uid
 * in Docker, own scratch dir as cwd/HOME/TMPDIR), then read and validate
 * the result written by the untrusted child.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PermanentJobError } from "../jobs";
import { WORKER_ROOT } from "../config";
import { sandboxSpawn } from "./spawn";
import type { TaskMap, TaskName, TaskResultFile } from "./protocol";

const MAX_RESULT_BYTES = 32 * 1024 * 1024;

/** Compiled child entry (tests and dev run `npm run build` first). */
export function childEntry(): string {
    const compiled = path.join(WORKER_ROOT, "dist", "src", "sandbox", "child.js");
    if (__filename.endsWith(".js")) return path.join(__dirname, "child.js");
    return compiled;
}

export class SandboxTaskError extends Error {
    constructor(
        message: string,
        readonly permanent: boolean,
    ) {
        super(message);
        this.name = "SandboxTaskError";
    }
}

export async function runSandboxTask<K extends TaskName>(
    task: K,
    input: TaskMap[K]["input"],
    opts: { dir: string; signal?: AbortSignal; timeoutMs: number },
): Promise<unknown> {
    const id = crypto.randomBytes(6).toString("hex");
    const file = path.join(opts.dir, `task-${task}-${id}.json`);
    const scratch = path.join(opts.dir, `sbx-${id}`);
    await fs.promises.mkdir(scratch, { mode: 0o2770 });
    await fs.promises.chmod(scratch, 0o2770);
    await fs.promises.writeFile(file, JSON.stringify({ task, input }), { mode: 0o660 });
    const res = await sandboxSpawn(
        {
            bin: process.execPath,
            args: [childEntry(), file],
            cwd: scratch,
            extraEnv: { VIDECO_SANDBOX_TASK: task },
        },
        { signal: opts.signal, timeoutMs: opts.timeoutMs },
    ).catch((e: Error) => {
        if (opts.signal?.aborted) throw e;
        throw new PermanentJobError(`${task} ${e.message}`);
    });

    let raw: string;
    try {
        const st = await fs.promises.stat(`${file}.result.json`);
        if (st.size > MAX_RESULT_BYTES) throw new PermanentJobError(`${task} result too large`);
        raw = await fs.promises.readFile(`${file}.result.json`, "utf8");
    } catch (e) {
        if ((e as { permanent?: boolean }).permanent) throw e;
        const tail = res.stderr.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 500);
        throw new Error(`${task} sandbox exited with ${res.code ?? res.signal} and no result${tail ? `: ${tail}` : ""}`);
    }
    let parsed: TaskResultFile;
    try {
        parsed = JSON.parse(raw) as TaskResultFile;
    } catch {
        throw new PermanentJobError(`${task} returned invalid JSON`);
    }
    if (!parsed || typeof parsed !== "object") throw new PermanentJobError(`${task} returned an invalid result`);
    if (parsed.ok === true) return parsed.result;
    const err = parsed.error ?? { message: "unknown error", permanent: false, name: "Error" };
    throw new SandboxTaskError(String(err.message).slice(0, 2000), err.permanent === true);
}

// Validators for the untrusted results ------------------------------------------

const num = (v: unknown, what: string): number => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new PermanentJobError(`invalid ${what} from sandbox`);
    return v;
};
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

export function parseCaptureResult(v: unknown): TaskMap["capture"]["output"] {
    const o = (v ?? {}) as Record<string, unknown>;
    return {
        finalUrl: str(o.finalUrl, 2048),
        bytes: num(o.bytes, "bytes"),
        transferredBytes: num(o.transferredBytes, "transferredBytes"),
        blockedRequests: num(o.blockedRequests, "blockedRequests"),
        title: str(o.title, 200),
    };
}

export function parseRenderResult(v: unknown): TaskMap["render"]["output"] {
    const o = (v ?? {}) as Record<string, unknown>;
    return {
        durationInFrames: num(o.durationInFrames, "durationInFrames"),
        fps: num(o.fps, "fps"),
        width: num(o.width, "width"),
        height: num(o.height, "height"),
    };
}
