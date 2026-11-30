/**
 * AI captions, transcribed entirely in the browser with Whisper on WebGPU
 * (@remotion/whisper-webgpu). Nothing is sent to a paid transcription API.
 *
 * Heavy dependencies are imported lazily inside the functions so they only
 * load when the user asks for captions, never on normal page loads or SSR.
 */
import { createTikTokStyleCaptions } from "@remotion/captions";
import type { Caption } from "@remotion/captions";

export type { Caption };

/** Stored on videos.captions. */
export type StoredCaptions = {
    version: 1;
    model: string;
    language: string | null;
    generatedAt: string;
    items: Caption[];
};

export type CaptionModelChoice = "fast" | "accurate";

/** Whisper model per choice; English-only variants are smaller and better for English. */
export function pickWhisperModel(
    choice: CaptionModelChoice,
    language?: string | null,
): string {
    const english = !language || /^en(glish)?$/i.test(language);
    if (choice === "accurate") return english ? "base.en" : "base";
    return english ? "tiny.en" : "tiny";
}

/** Approximate one-time download size shown to the user before starting. */
export const CAPTION_MODEL_SIZE_MB: Record<CaptionModelChoice, number> = {
    fast: 120,
    accurate: 206,
};

export type CaptionProgress = {
    stage: "checking" | "downloading" | "preparing-audio" | "transcribing";
    /** 0..1 when known */
    progress: number | null;
};

export class CaptionsUnsupportedError extends Error {}

/** Whisper's language codes ("en"), from the app's language names ("english"). */
const LANGUAGE_CODES: Record<string, string> = {
    english: "en",
    french: "fr",
    german: "de",
    spanish: "es",
    portuguese: "pt",
    portuguese_br: "pt",
    dutch: "nl",
    italian: "it",
    turkish: "tr",
    swedish: "sv",
    polish: "pl",
    danish: "da",
    norwegian: "no",
};

export function toWhisperLanguage(
    language?: string | null,
): string | undefined {
    if (!language) return undefined;
    const key = language.toLowerCase();
    return LANGUAGE_CODES[key] ?? (key.length === 2 ? key : undefined);
}

/**
 * Transcribe a video (by URL) into word-level captions.
 * Throws CaptionsUnsupportedError when the browser has no WebGPU.
 */
export async function generateCaptions(
    videoUrl: string,
    opts: {
        choice?: CaptionModelChoice;
        language?: string | null;
        onProgress?: (p: CaptionProgress) => void;
        signal?: AbortSignal;
    } = {},
): Promise<StoredCaptions> {
    const { choice = "fast", language, onProgress, signal } = opts;
    onProgress?.({ stage: "checking", progress: null });

    const whisper = await import("@remotion/whisper-webgpu");
    const support = await whisper.canUseWhisperWebGpu();
    if (!support.supported) {
        const detail = (support as { detailedReason?: string }).detailedReason;
        throw new CaptionsUnsupportedError(
            "Captions need a browser with WebGPU (recent Chrome or Edge)." +
                (detail ? ` ${detail}` : ""),
        );
    }

    const model = pickWhisperModel(choice, language) as Parameters<
        typeof whisper.transcribe
    >[0]["model"];

    await whisper.downloadWhisperModel({
        model,
        signal,
        onProgress: (p) =>
            onProgress?.({ stage: "downloading", progress: p.progress }),
    });

    onProgress?.({ stage: "preparing-audio", progress: 0 });
    const res = await fetch(videoUrl, { signal });
    if (!res.ok)
        throw new Error(`Could not download the video (${res.status})`);
    const channelWaveform = await whisper.resampleTo16Khz({
        file: await res.blob(),
        onProgress: (p) =>
            onProgress?.({ stage: "preparing-audio", progress: p }),
    });

    onProgress?.({ stage: "transcribing", progress: null });
    const whisperLanguage = model.endsWith(".en")
        ? undefined
        : toWhisperLanguage(language);
    const transcription = await whisper.transcribe({
        channelWaveform,
        model,
        language: whisperLanguage,
        signal,
    });
    const { captions } = whisper.toCaptions({
        whisperWebGpuOutput: transcription,
    });

    return {
        version: 1,
        model,
        language: whisperLanguage ?? (model.endsWith(".en") ? "en" : null),
        generatedAt: new Date().toISOString(),
        items: captions,
    };
}

export type CaptionLine = { text: string; startMs: number; endMs: number };

/**
 * Group word captions into short on-screen lines (TikTok-style pages), so the
 * player shows a readable phrase rather than one word at a time.
 */
export function toCaptionLines(
    items: Caption[],
    combineWithinMs = 1200,
): CaptionLine[] {
    const valid = (items ?? []).filter(Boolean);
    if (!valid.length) return [];
    const { pages } = createTikTokStyleCaptions({
        captions: valid,
        combineTokensWithinMilliseconds: combineWithinMs,
        // Start a new line after a pause, so a phrase isn't shown before
        // it is spoken.
        breakOnSilenceAfterMilliseconds: 700,
    });
    return pages.map((p) => {
        // A page lasts until the next page starts; hide the line shortly
        // after its last word instead of holding it through the silence.
        const lastWordEnd = p.tokens.length
            ? p.tokens[p.tokens.length - 1].toMs
            : p.startMs + p.durationMs;
        return {
            text: p.text.trim(),
            startMs: p.startMs,
            endMs: Math.min(p.startMs + p.durationMs, lastWordEnd + 400),
        };
    });
}

/** The line to show at a playback position, or null. Lines must be sorted. */
export function activeCaptionLine(
    lines: CaptionLine[],
    positionMs: number,
): CaptionLine | null {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const line = lines[mid];
        if (positionMs < line.startMs) hi = mid - 1;
        else if (positionMs >= line.endMs) lo = mid + 1;
        else return line;
    }
    return null;
}

/** SubRip (.srt) text for download / upload to other platforms. */
export function captionsToSrt(items: Caption[]): string {
    const lines = toCaptionLines(items);
    const ts = (ms: number) => {
        const h = Math.floor(ms / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        const milli = Math.floor(ms % 1000);
        const p = (n: number, w = 2) => String(n).padStart(w, "0");
        return `${p(h)}:${p(m)}:${p(s)},${p(milli, 3)}`;
    };
    return lines
        .map(
            (l, i) =>
                `${i + 1}\n${ts(l.startMs)} --> ${ts(l.endMs)}\n${l.text}\n`,
        )
        .join("\n");
}

/** Accept only well-formed caption payloads (data comes from the database). */
export function parseStoredCaptions(value: unknown): StoredCaptions | null {
    if (!value || typeof value !== "object") return null;
    const v = value as Partial<StoredCaptions>;
    if (!Array.isArray(v.items)) return null;
    const items = v.items.filter(
        (c): c is Caption =>
            !!c &&
            typeof c.text === "string" &&
            Number.isFinite(c.startMs) &&
            Number.isFinite(c.endMs) &&
            c.endMs >= c.startMs,
    );
    return {
        version: 1,
        model: String(v.model ?? ""),
        language: typeof v.language === "string" ? v.language : null,
        generatedAt: String(v.generatedAt ?? ""),
        items,
    };
}

/** WebVTT (.vtt) text: the same lines and timings as captionsToSrt. */
export function captionsToVtt(items: Caption[]): string {
    const lines = toCaptionLines(items);
    const ts = (ms: number) => {
        const t = Math.max(0, Math.floor(ms));
        const h = Math.floor(t / 3600000);
        const m = Math.floor((t % 3600000) / 60000);
        const s = Math.floor((t % 60000) / 1000);
        const milli = t % 1000;
        const p = (n: number, w = 2) => String(n).padStart(w, "0");
        return `${p(h)}:${p(m)}:${p(s)}.${p(milli, 3)}`;
    };
    // "-->" inside cue text would end the cue early; escape markup too.
    const clean = (text: string) =>
        text
            // A newline would end the cue; a blank line could start a new one.
            .replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    const cues = lines.map(
        (l, i) =>
            `${i + 1}\n${ts(l.startMs)} --> ${ts(l.endMs)}\n${clean(l.text)}\n`,
    );
    return ["WEBVTT\n", ...cues].join("\n");
}

/**
 * The words spoken inside a caption line's time range (for per-word
 * highlighting). Words are trimmed; empty tokens are dropped.
 */
export function captionWordsForLine(
    items: Caption[],
    line: CaptionLine,
): { text: string; startMs: number; endMs: number }[] {
    if (!items?.length || !line) return [];
    return items
        .filter(
            (c) =>
                !!c &&
                c.startMs >= line.startMs &&
                c.startMs < line.endMs &&
                typeof c.text === "string" &&
                c.text.trim() !== "",
        )
        .sort((a, b) => a.startMs - b.startMs)
        .map((c) => ({
            text: c.text.trim(),
            startMs: c.startMs,
            endMs: c.endMs,
        }));
}
