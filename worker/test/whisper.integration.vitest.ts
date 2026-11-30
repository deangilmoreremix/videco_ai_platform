/**
 * Real whisper.cpp transcription (needs a built whisper.cpp + tiny.en model):
 *   WHISPER_TEST_DIR=/opt/whisper.cpp npx vitest run test/whisper.integration.vitest.ts
 * Uses whisper.cpp's own samples/jfk.wav, packed into an MP4 like a user video.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStoredCaptions } from "../src/captions";
import { run } from "../src/media/exec";
import { extractWav16k, probeAllowed } from "../src/media/ffmpeg";
import { sanitizeTranscription } from "../src/handlers/transcribe";
import { runSandboxTask } from "../src/sandbox/tasks";

const dir = process.env.WHISPER_TEST_DIR;

describe.runIf(!!dir)("whisper.cpp transcription", () => {
    it("transcribes a video into StoredCaptions", async () => {
        const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "videco-whisper-test-"));
        try {
            const mp4 = path.join(tmp, "talk.mp4");
            await run("ffmpeg", [
                "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "color=c=black:size=320x240:rate=25",
                "-i", path.join(dir as string, "samples", "jfk.wav"),
                "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", mp4,
            ]);
            const p = await probeAllowed(mp4);
            const wav = path.join(tmp, "a.wav");
            await extractWav16k(mp4, wav, { demuxer: p.demuxer });
            // Two at once: each sandboxed child has its own cwd (tmp.json).
            const task = () =>
                runSandboxTask(
                    "transcribe",
                    {
                        inputPath: wav,
                        whisperPath: dir as string,
                        whisperCppVersion: process.env.WHISPER_VERSION || "1.5.5",
                        model: "tiny.en",
                        modelFolder: path.join(dir as string, "models"),
                        language: null,
                    },
                    { dir: tmp, timeoutMs: 120000 },
                );
            const [a, b] = await Promise.all([task(), task()]);
            expect(JSON.stringify(sanitizeTranscription(a))).toBe(JSON.stringify(sanitizeTranscription(b)));
            const out = sanitizeTranscription(a);
            const stored = buildStoredCaptions(out, "tiny.en", "en");
            expect(stored.version).toBe(1);
            expect(stored.language).toBe("en");
            const text = stored.items.map((c) => c.text).join("").toLowerCase();
            expect(text).toContain("country");
            expect(stored.items.length).toBeGreaterThan(10);
            for (let i = 1; i < stored.items.length; i++) {
                expect(stored.items[i].startMs).toBeGreaterThanOrEqual(stored.items[i - 1].startMs);
            }
        } finally {
            await fs.promises.rm(tmp, { recursive: true, force: true });
        }
    }, 120000);
});
