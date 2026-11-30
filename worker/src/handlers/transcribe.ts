/**
 * transcribe: whisper.cpp (via @remotion/install-whisper-cpp) word-level
 * captions in the app's StoredCaptions shape, saved to videos.captions.
 * whisper runs in a sandboxed child (no secrets, sandbox uid in Docker)
 * whose private scratch dir is its cwd, so install-whisper-cpp's
 * <cwd>/tmp.json never collides between concurrent jobs.
 */
import fs from "node:fs";
import path from "node:path";
import { downloadWhisperModel, type TranscriptionJson, type WhisperModel } from "@remotion/install-whisper-cpp";
import { buildStoredCaptions, pickModel, toWhisperLanguage } from "../captions";
import type { WorkerConfig } from "../config";
import { PermanentJobError } from "../jobs";
import { extractWav16k, probeAllowed } from "../media/ffmpeg";
import type { JobHandler } from "../runner";
import { runSandboxTask } from "../sandbox/tasks";
import { fetchInput, getOwnedVideo, throwIfAborted, type Deps } from "../services";
import { assertMaxDuration } from "./common";

export function whisperExecutable(cfg: WorkerConfig["whisper"]): string {
    // Same rule as getWhisperExecutablePath in @remotion/install-whisper-cpp.
    const [maj, min, patch] = cfg.version.split(".").map(Number);
    const modern = maj > 1 || (maj === 1 && (min > 7 || (min === 7 && patch >= 4)));
    return modern ? path.join(cfg.dir, "build", "bin", "whisper-cli") : path.join(cfg.dir, "main");
}

export function whisperInstalled(cfg: WorkerConfig["whisper"]): boolean {
    return fs.existsSync(whisperExecutable(cfg));
}

const modelFile = (cfg: WorkerConfig["whisper"], model: string) => path.join(cfg.modelDir, `ggml-${model}.bin`);

/** Untrusted output of the sandboxed whisper run: only the parts toCaptions reads. */
export function sanitizeTranscription(v: unknown): TranscriptionJson<true> {
    const o = (v ?? {}) as { transcription?: { transcription?: unknown; result?: { language?: unknown } } };
    const items = Array.isArray(o.transcription?.transcription) ? o.transcription.transcription : null;
    if (!items) throw new PermanentJobError("whisper returned no transcription");
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
    const clean = items.slice(0, 200000).map((raw) => {
        const it = (raw ?? {}) as Record<string, unknown>;
        const off = (it.offsets ?? {}) as Record<string, unknown>;
        const tok = (Array.isArray(it.tokens) && it.tokens[0] ? it.tokens[0] : {}) as Record<string, unknown>;
        return {
            text: typeof it.text === "string" ? it.text.slice(0, 200) : "",
            offsets: { from: num(off.from), to: num(off.to) },
            timestamps: { from: "", to: "" },
            tokens: [{ t_dtw: typeof tok.t_dtw === "number" ? tok.t_dtw : -1, p: num(tok.p), text: "", id: 0, timestamps: { from: "", to: "" }, offsets: { from: 0, to: 0 } }],
        };
    });
    const lang = o.transcription?.result?.language;
    return {
        transcription: clean,
        result: { language: typeof lang === "string" ? lang.slice(0, 8) : "" },
    } as unknown as TranscriptionJson<true>;
}

export function transcribeHandler(deps: Deps): JobHandler<"transcribe"> {
    const cfg = deps.config.whisper;
    return {
        async run({ payload, userId, tmp, signal, log }) {
            const video = await getOwnedVideo(deps, payload.video_id, userId);
            const src = video.url || video.final_url;
            if (!src) throw new PermanentJobError("The video has no file yet");
            if (!whisperInstalled(cfg)) throw new PermanentJobError("whisper.cpp is not installed on this worker");

            const language = toWhisperLanguage(payload.language ?? video.language);
            const model = pickModel(payload.model, language, cfg.defaultModel);
            if (!fs.existsSync(modelFile(cfg, model))) {
                if (!cfg.allowDownload) {
                    throw new PermanentJobError(`Whisper model ${model} is not installed on this worker`);
                }
                log.info("downloading whisper model", { model });
                await fs.promises.mkdir(cfg.modelDir, { recursive: true });
                await downloadWhisperModel({ model: model as WhisperModel, folder: cfg.modelDir, signal });
            }

            const maxSec = deps.config.limits.transcribeMaxSourceSec;
            const raw = tmp.file("input.src");
            await fetchInput(deps, src, raw, { userId, signal });
            const p = await probeAllowed(raw, { signal });
            if (!p.hasAudio) throw new PermanentJobError("The video has no audio track");
            assertMaxDuration(p.durationSec, maxSec, "The video");
            const wav = tmp.file("audio.wav");
            // -t: files without a duration header are cut at the limit.
            await extractWav16k(raw, wav, { demuxer: p.demuxer, signal, maxSec });
            await fs.promises.rm(raw, { force: true });

            const output = sanitizeTranscription(
                await runSandboxTask(
                    "transcribe",
                    {
                        inputPath: wav,
                        whisperPath: cfg.dir,
                        whisperCppVersion: cfg.version,
                        model,
                        modelFolder: cfg.modelDir,
                        language: model.endsWith(".en") ? null : language ?? null,
                    },
                    { dir: tmp.dir, signal, timeoutMs: deps.config.jobTimeoutMs },
                ),
            );
            const stored = buildStoredCaptions(output, model, language);
            log.info("transcribed", { model, words: stored.items.length });

            if (payload.save) {
                throwIfAborted(signal);
                const { error } = await deps.db
                    .from("videos")
                    .update({ captions: stored })
                    .eq("id", payload.video_id)
                    .eq("user_id", userId);
                if (error) throw new Error(`videos.captions update failed: ${error.message}`);
            }
            return { outputs: [], captions: stored, words: stored.items.length, saved: payload.save };
        },
    };
}
