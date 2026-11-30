/**
 * Sandboxed task runner: `node dist/src/sandbox/child.js <task.json>`.
 * Started by sandboxSpawn with a minimal environment (no secrets) and, in
 * the Docker image, as the `sandbox` uid. Runs Chromium (Playwright capture,
 * Remotion render) or whisper.cpp, writes <task.json>.result.json, and
 * removes its scratch dir (HOME/TMPDIR, browser profiles) before exiting.
 *
 * It has no database or storage access: the parent does all I/O.
 */
import fs from "node:fs";
import { isPermanentError } from "../jobs";
import type { TaskFile, TaskResultFile } from "./protocol";

async function main(): Promise<void> {
    const file = process.argv[2];
    if (!file) throw new Error("usage: child.js <task.json>");
    const scratch = process.cwd();
    let result: TaskResultFile;
    try {
        const spec = JSON.parse(await fs.promises.readFile(file, "utf8")) as TaskFile;
        result = { ok: true, result: await runTask(spec) };
    } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        result = { ok: false, error: { name: err.name, message: err.message.slice(0, 2000), permanent: isPermanentError(err) } };
    }
    await fs.promises.writeFile(`${file}.result.json`, JSON.stringify(result));
    // Browser profiles, Remotion frames, whisper's tmp.json.
    await cleanScratch(scratch);
}

async function cleanScratch(dir: string) {
    for (const name of await fs.promises.readdir(dir).catch(() => [] as string[])) {
        await fs.promises.rm(`${dir}/${name}`, { recursive: true, force: true }).catch(() => {});
    }
}

async function runTask(spec: TaskFile): Promise<unknown> {
    switch (spec.task) {
        case "capture": {
            const { captureWebsite } = await import("../capture/capture");
            const i = spec.input as TaskFile<"capture">["input"];
            return captureWebsite({
                ...i,
                policy: {
                    allowedPorts: new Set(i.policy.allowedPorts),
                    allowAddresses: i.policy.allowAddresses ? new Set(i.policy.allowAddresses) : undefined,
                },
            });
        }
        case "render": {
            const { renderComposition } = await import("../remotion/render");
            const i = spec.input as TaskFile<"render">["input"];
            return renderComposition({
                runtime: { serveUrl: i.serveUrl, browserExecutable: i.browserExecutable },
                compositionId: i.compositionId,
                inputProps: i.inputProps,
                outFile: i.outFile,
                concurrency: i.concurrency,
                maxFrames: i.maxFrames,
                timeoutMs: i.timeoutMs,
            });
        }
        case "transcribe": {
            const { transcribe } = await import("@remotion/install-whisper-cpp");
            const i = spec.input as TaskFile<"transcribe">["input"];
            // install-whisper-cpp writes <cwd>/tmp.json: cwd is this task's
            // private scratch dir, so concurrent transcriptions never collide.
            const out = await transcribe({
                inputPath: i.inputPath,
                whisperPath: i.whisperPath,
                whisperCppVersion: i.whisperCppVersion,
                model: i.model as never,
                modelFolder: i.modelFolder,
                tokenLevelTimestamps: true,
                splitOnWord: true,
                language: i.language as never,
            });
            return { transcription: out };
        }
        default:
            throw new Error(`unknown task ${(spec as { task: string }).task}`);
    }
}

main().then(
    () => process.exit(0),
    (e) => {
        process.stderr.write(`sandbox child failed: ${(e as Error).message}\n`);
        process.exit(1);
    },
);
