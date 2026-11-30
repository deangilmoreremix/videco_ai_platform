import path from "node:path";
import type { SpawnRequest } from "./sandbox/spawn";

/** Shape check of a worker request (the worker is trusted; this catches bugs). */
export function parseSpawnRequest(m: unknown): (SpawnRequest & { id: number }) | null {
    const r = m as Record<string, unknown>;
    if (!r || r.type !== "spawn" || typeof r.id !== "number") return null;
    if (typeof r.bin !== "string" || !Array.isArray(r.args) || !r.args.every((a) => typeof a === "string")) return null;
    if (typeof r.cwd !== "string" || !path.isAbsolute(r.cwd)) return null;
    const extraEnv =
        r.extraEnv && typeof r.extraEnv === "object" ? (r.extraEnv as Record<string, string>) : undefined;
    return {
        id: r.id,
        bin: r.bin,
        args: r.args as string[],
        cwd: r.cwd,
        extraEnv,
        maxStdout: typeof r.maxStdout === "number" ? r.maxStdout : undefined,
    };
}
