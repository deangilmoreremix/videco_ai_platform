import type { TranscriptionJson } from "@remotion/install-whisper-cpp";
import { describe, expect, it } from "vitest";
import { buildStoredCaptions, captionItemsFrom, pickModel, toWhisperLanguage } from "../src/captions";
import { createLogger, redact } from "../src/logger";

const token = (text: string, from: number, to: number, dtw: number, p: number) => ({
    t_dtw: dtw,
    text,
    timestamps: { from: "", to: "" },
    offsets: { from, to },
    id: 0,
    p,
});

const whisperOutput = {
    systeminfo: "",
    model: {} as never,
    params: { model: "base.en", language: "en", translate: false },
    result: { language: "en" },
    transcription: [
        { text: " Hello", offsets: { from: 0, to: 420 }, timestamps: { from: "", to: "" }, tokens: [token(" Hello", 0, 420, 21, 0.98)] },
        { text: "", offsets: { from: 420, to: 430 }, timestamps: { from: "", to: "" }, tokens: [token("", 420, 430, -1, 0.1)] },
        { text: " world", offsets: { from: 430, to: 900 }, timestamps: { from: "", to: "" }, tokens: [token(" world", 430, 900, -1, 0.91)] },
    ],
} as unknown as TranscriptionJson<true>;

describe("captions", () => {
    it("produces the app's StoredCaptions shape", () => {
        const stored = buildStoredCaptions(whisperOutput, "base.en", "en", new Date("2026-12-01T10:00:00Z"));
        expect(stored).toEqual({
            version: 1,
            model: "base.en",
            language: "en",
            generatedAt: "2026-12-01T10:00:00.000Z",
            items: [
                { text: "Hello", startMs: 0, endMs: 420, timestampMs: 210, confidence: 0.98 },
                { text: " world", startMs: 430, endMs: 900, timestampMs: null, confidence: 0.91 },
            ],
        });
        // What parseStoredCaptions in src/lib/captions.ts requires of every item.
        for (const c of stored.items) {
            expect(typeof c.text).toBe("string");
            expect(typeof c.startMs).toBe("number");
            expect(typeof c.endMs).toBe("number");
        }
        expect(captionItemsFrom(stored)).toEqual(stored.items);
    });

    it("reads stored captions defensively", () => {
        expect(captionItemsFrom(null)).toEqual([]);
        expect(captionItemsFrom({ items: "nope" })).toEqual([]);
        expect(captionItemsFrom({ items: [{ text: "a", startMs: 0, endMs: 1 }, { text: 1 }, null] })).toEqual([
            { text: "a", startMs: 0, endMs: 1, timestampMs: null, confidence: null },
        ]);
    });

    it("maps languages and models like the browser flow", () => {
        expect(toWhisperLanguage("english")).toBe("en");
        expect(toWhisperLanguage("French")).toBe("fr");
        expect(toWhisperLanguage("xx-weird")).toBeUndefined();
        expect(pickModel(undefined, "en", "base.en")).toBe("base.en");
        expect(pickModel(undefined, "fr", "base.en")).toBe("base");
        expect(pickModel("tiny", "en", "base.en")).toBe("tiny");
    });
});

describe("logger redaction", () => {
    it("never prints secrets or signed URL tokens", () => {
        const lines: string[] = [];
        const log = createLogger({ service: "t" }, { write: (l) => lines.push(l), level: "debug" });
        log.info("fetching https://x.supabase.co/storage/v1/object/sign/a.mp4?token=abc.def", {
            serviceRoleKey: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJlc2ln",
            headers: { Authorization: "Bearer secret" },
            note: "key eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJlc2ln here",
        });
        const out = lines.join("\n");
        expect(out).not.toContain("token=abc");
        expect(out).not.toContain("eyJhbGci");
        expect(out).not.toContain("Bearer secret");
        expect(redact({ password: "x" })).toEqual({ password: "[redacted]" });
    });
});
