/**
 * Captions in the app's stored shape (src/lib/captions.ts StoredCaptions,
 * written to videos.captions), built from whisper.cpp output.
 */
import type { Caption } from "@remotion/captions";
import { toCaptions, type TranscriptionJson } from "@remotion/install-whisper-cpp";
import type { WhisperModelName } from "./jobs";

/** Must stay identical to StoredCaptions in src/lib/captions.ts. */
export type StoredCaptions = {
    version: 1;
    model: string;
    language: string | null;
    generatedAt: string;
    items: Caption[];
};

/** Same table as src/lib/captions.ts toWhisperLanguage. */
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

export function toWhisperLanguage(language?: string | null): string | undefined {
    if (!language) return undefined;
    const key = language.toLowerCase();
    return LANGUAGE_CODES[key] ?? (/^[a-z]{2}$/.test(key) ? key : undefined);
}

/** English-only models for English (or unknown) videos, multilingual otherwise. */
export function pickModel(
    requested: WhisperModelName | undefined,
    language: string | undefined,
    fallback: string,
): WhisperModelName {
    if (requested) return requested;
    const english = !language || language === "en";
    const base = fallback.replace(/\.en$/, "") as WhisperModelName;
    return (english ? `${base}.en` : base) as WhisperModelName;
}

export function buildStoredCaptions(
    whisperOutput: TranscriptionJson<true>,
    model: string,
    language: string | undefined,
    now: Date = new Date(),
): StoredCaptions {
    const { captions } = toCaptions({ whisperCppOutput: whisperOutput });
    const items = captions
        .filter((c) => typeof c.text === "string" && c.text.trim() !== "" && c.endMs >= c.startMs)
        .map((c) => ({
            text: c.text,
            startMs: Math.round(c.startMs),
            endMs: Math.round(c.endMs),
            timestampMs: c.timestampMs === null || c.timestampMs === undefined ? null : Math.round(c.timestampMs),
            confidence: c.confidence ?? null,
        }));
    return {
        version: 1,
        model,
        language: model.endsWith(".en") ? "en" : language ?? whisperOutput.result?.language ?? null,
        generatedAt: now.toISOString(),
        items,
    };
}

/** Same rules as parseStoredCaptions in src/lib/captions.ts: well-formed items only. */
export function captionItemsFrom(value: unknown): Caption[] {
    if (!value || typeof value !== "object") return [];
    const items = (value as { items?: unknown }).items;
    if (!Array.isArray(items)) return [];
    return items.filter(
        (c): c is Caption =>
            !!c &&
            typeof (c as Caption).text === "string" &&
            typeof (c as Caption).startMs === "number" &&
            typeof (c as Caption).endMs === "number",
    ).map((c) => ({
        text: c.text,
        startMs: c.startMs,
        endMs: c.endMs,
        timestampMs: typeof c.timestampMs === "number" ? c.timestampMs : null,
        confidence: typeof c.confidence === "number" ? c.confidence : null,
    }));
}
