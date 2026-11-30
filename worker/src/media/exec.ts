/**
 * Run a binary with an argument array (never a shell string), a timeout and
 * an abort signal. It runs SANDBOXED (sandbox/spawn.ts): minimal env, no
 * secrets, and the separate sandbox uid in the Docker image. Only the tail
 * of stderr is kept for error messages.
 */
import os from "node:os";
import { PermanentJobError } from "../jobs";
import { sandboxSpawn } from "../sandbox/spawn";

export type ExecResult = { stdout: string; stderr: string };

export class ExecError extends Error {
    constructor(
        message: string,
        readonly code: number | null,
        readonly stderrTail: string,
    ) {
        super(message);
        this.name = "ExecError";
    }
}

export async function run(
    bin: string,
    args: readonly string[],
    opts: { timeoutMs?: number; signal?: AbortSignal; maxStdout?: number; cwd?: string } = {},
): Promise<ExecResult> {
    let res;
    try {
        res = await sandboxSpawn(
            { bin, args: [...args], cwd: opts.cwd ?? os.tmpdir(), maxStdout: opts.maxStdout },
            { signal: opts.signal, timeoutMs: opts.timeoutMs },
        );
    } catch (e) {
        if (opts.signal?.aborted) throw e;
        // A tool that runs past its time limit on this input will do so again.
        throw new PermanentJobError((e as Error).message);
    }
    if (res.code === 0) return { stdout: res.stdout, stderr: res.stderr };
    const tail = res.stderr.split("\n").filter(Boolean).slice(-5).join(" | ");
    throw new ExecError(`${bin} exited with ${res.code ?? res.signal}: ${tail.slice(0, 600)}`, res.code, tail);
}
