/**
 * Real render of PersonalizedVideo through the worker's bundle path:
 * @remotion/bundler on src/remotion/index.ts + Remotion's Chrome
 * (ensureBrowser) + the loopback asset server. Needs ffmpeg and network
 * access the first time (Chrome Headless Shell download).
 * Run: npm run test:render (RUN_RENDER_TEST=1).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPersonalizedProps } from "../src/handlers/personalizedIntro";
import { validatePayload } from "../src/jobs";
import { silentLogger } from "../src/logger";
import { run } from "../src/media/exec";
import { probe } from "../src/media/ffmpeg";
import { startAssetServer } from "../src/remotion/asset-server";
import { initRemotion, type RemotionRuntime } from "../src/remotion/render";
import { parseRenderResult, runSandboxTask } from "../src/sandbox/tasks";

const enabled = !!process.env.RUN_RENDER_TEST;
const WORKER = path.resolve(__dirname, "..");

describe.runIf(enabled)("PersonalizedVideo real render", () => {
    let dir: string;
    let runtime: RemotionRuntime;

    beforeAll(async () => {
        dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "videco-render-test-"));
        // 2 s talking head (test pattern + tone), as a MediaRecorder-like WebM
        // without a duration header would be transcoded first by the worker.
        await run("ffmpeg", [
            "-hide_banner", "-y",
            "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            "-movflags", "+faststart",
            path.join(dir, "talking.mp4"),
        ]);
        await run("ffmpeg", [
            "-hide_banner", "-y", "-f", "lavfi", "-i", "color=c=0x3366cc:size=1280x720:duration=1",
            "-frames:v", "1", path.join(dir, "website.png"),
        ]);
        runtime = await initRemotion(
            {
                entryPoint: path.join(WORKER, "..", "src", "remotion", "index.ts"),
                concurrency: 2,
                browserExecutable: process.env.REMOTION_BROWSER_EXECUTABLE || null,
                nodeModulesDir: path.join(WORKER, "node_modules"),
            },
            silentLogger,
            { outDir: path.join(dir, "bundle") },
        );
    }, 300000);

    afterAll(async () => {
        if (dir) await fs.promises.rm(dir, { recursive: true, force: true });
    });

    it("renders intro + main video with the right duration", async () => {
        const talking = await probe(path.join(dir, "talking.mp4"));
        expect(talking.durationSec).toBeGreaterThan(1.9);
        const payload = validatePayload("personalized_intro", {
            video_id: "00000000-0000-4000-8000-000000000001",
            first_name: "Alex",
            greeting: "Hey",
            intro_sec: 1,
            use_captions: true,
        });
        const server = await startAssetServer(dir);
        const out = path.join(dir, "out.mp4");
        try {
            const props = buildPersonalizedProps({
                payload,
                talkingHeadUrl: server.urlFor("talking.mp4"),
                mainDurationSec: talking.durationSec as number,
                sourceWidth: talking.width,
                sourceHeight: talking.height,
                brand: { primaryColor: "#05405A", textColor: "#ffffff" },
                backgroundImageUrl: server.urlFor("website.png"),
                captions: [
                    { text: "Hello", startMs: 0, endMs: 500, timestampMs: 250, confidence: 0.9 },
                    { text: " there", startMs: 500, endMs: 1000, timestampMs: 750, confidence: 0.9 },
                ],
            });
            // Over the frame cap: refused before rendering, permanently.
            await expect(
                runSandboxTask(
                    "render",
                    { serveUrl: runtime.serveUrl, browserExecutable: runtime.browserExecutable, compositionId: "PersonalizedVideo", inputProps: props, outFile: out, concurrency: 2, maxFrames: 50 },
                    { dir, timeoutMs: 120000 },
                ),
            ).rejects.toMatchObject({ permanent: true, message: expect.stringMatching(/Render too long/) });
            // Production path: Chrome in the sandboxed child process (minimal env).
            const meta = parseRenderResult(
                await runSandboxTask(
                    "render",
                    { serveUrl: runtime.serveUrl, browserExecutable: runtime.browserExecutable, compositionId: "PersonalizedVideo", inputProps: props, outFile: out, concurrency: 2, maxFrames: 10000 },
                    { dir, timeoutMs: 240000 },
                ),
            );
            expect(meta.fps).toBe(30);
            expect(meta.durationInFrames).toBe(30 + 60);
            expect(meta.width).toBe(640);
            expect(meta.height).toBe(360);
        } finally {
            await server.close();
        }
        const rendered = await probe(out);
        expect(rendered.hasVideo).toBe(true);
        expect(rendered.hasAudio).toBe(true);
        expect(rendered.width).toBe(640);
        expect(rendered.durationSec).toBeGreaterThan(2.8);
        expect(rendered.durationSec).toBeLessThan(3.3);
        // Keep a frame from the intro for manual inspection when debugging.
        if (process.env.KEEP_RENDER_FRAME) {
            await run("ffmpeg", ["-y", "-ss", "0.6", "-i", out, "-frames:v", "1", process.env.KEEP_RENDER_FRAME]);
            await run("ffmpeg", ["-y", "-ss", "2.2", "-i", out, "-frames:v", "1", process.env.KEEP_RENDER_FRAME.replace(/\.png$/, "-main.png")]);
        }
    }, 300000);
});
