/** Per-job temp directory, always removed when the job ends (success or not). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sandboxSpawn } from "./sandbox/spawn";

export type TempDir = {
    dir: string;
    file(name: string): string;
    cleanup(): Promise<void>;
};

export async function createTempDir(root: string = os.tmpdir(), prefix = "videco-job-"): Promise<TempDir> {
    await fs.promises.mkdir(root, { recursive: true });
    const dir = await fs.promises.mkdtemp(path.join(root, prefix));
    // Shared with the sandbox uid through the common group (setgid keeps it).
    await fs.promises.chmod(dir, 0o2770);
    return {
        dir,
        file: (name: string) => {
            const safe = name.replace(/[^\w.-]+/g, "_");
            return path.join(dir, safe);
        },
        cleanup: async () => {
            try {
                await fs.promises.rm(dir, { recursive: true, force: true });
            } catch {
                // Files the sandbox uid created with private modes (e.g. a
                // killed Chrome's profile): remove them as that uid, then retry.
                await sandboxSpawn({ bin: "rm", args: ["-rf", "--", dir], cwd: root }, { timeoutMs: 60000 }).catch(() => {});
                await fs.promises.rm(dir, { recursive: true, force: true });
            }
        },
    };
}

/** Remove leftovers of a previous crash (dirs older than maxAgeMs). */
export async function sweepStaleTempDirs(root: string, maxAgeMs: number, prefix = "videco-job-"): Promise<number> {
    let removed = 0;
    let entries: fs.Dirent[] = [];
    try {
        entries = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
        return 0;
    }
    const now = Date.now();
    for (const e of entries) {
        if (!e.isDirectory() || !e.name.startsWith(prefix)) continue;
        const p = path.join(root, e.name);
        try {
            const st = await fs.promises.stat(p);
            if (now - st.mtimeMs > maxAgeMs) {
                await fs.promises.rm(p, { recursive: true, force: true });
                removed++;
            }
        } catch {
            /* raced with another cleanup */
        }
    }
    return removed;
}
