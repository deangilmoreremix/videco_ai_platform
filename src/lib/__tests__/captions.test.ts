/**
 * @jest-environment node
 */
import {
    activeCaptionLine,
    captionsToSrt,
    parseStoredCaptions,
    pickWhisperModel,
    toCaptionLines,
    toWhisperLanguage,
} from "src/lib/captions";

// Word timings as produced by Whisper for the JFK sample (first words).
const words = [
    {
        text: "And",
        startMs: 760,
        endMs: 1040,
        timestampMs: 900,
        confidence: null,
    },
    {
        text: " so",
        startMs: 1040,
        endMs: 1440,
        timestampMs: 1240,
        confidence: null,
    },
    {
        text: " my",
        startMs: 1440,
        endMs: 1780,
        timestampMs: 1610,
        confidence: null,
    },
    {
        text: " fellow",
        startMs: 1780,
        endMs: 2280,
        timestampMs: 2030,
        confidence: null,
    },
    {
        text: " Americans",
        startMs: 3500,
        endMs: 4200,
        timestampMs: 3850,
        confidence: null,
    },
];

describe("pickWhisperModel", () => {
    it("uses English-only models for English or unknown language", () => {
        expect(pickWhisperModel("fast", "english")).toBe("tiny.en");
        expect(pickWhisperModel("accurate", null)).toBe("base.en");
    });
    it("uses multilingual models otherwise", () => {
        expect(pickWhisperModel("fast", "french")).toBe("tiny");
        expect(pickWhisperModel("accurate", "german")).toBe("base");
    });
});

describe("toWhisperLanguage", () => {
    it("maps app language names to Whisper codes", () => {
        expect(toWhisperLanguage("portuguese_br")).toBe("pt");
        expect(toWhisperLanguage("Spanish")).toBe("es");
        expect(toWhisperLanguage("fr")).toBe("fr");
        expect(toWhisperLanguage("klingon")).toBeUndefined();
        expect(toWhisperLanguage(null)).toBeUndefined();
    });
});

describe("caption lines", () => {
    const lines = toCaptionLines(words);

    it("groups words into readable lines and breaks on pauses", () => {
        expect(lines.map((l) => l.text)).toEqual([
            "And so my fellow",
            "Americans",
        ]);
        expect(lines[0].startMs).toBe(760);
    });

    it("does not show a phrase before it is spoken", () => {
        const spaced = toCaptionLines([
            {
                text: "Hello",
                startMs: 0,
                endMs: 400,
                timestampMs: 200,
                confidence: null,
            },
            {
                text: " world",
                startMs: 5000,
                endMs: 5400,
                timestampMs: 5200,
                confidence: null,
            },
        ]);
        expect(spaced.map((l) => l.text)).toEqual(["Hello", "world"]);
        expect(activeCaptionLine(spaced, 3000)).toBeNull();
        expect(activeCaptionLine(spaced, 5100)?.text).toBe("world");
    });

    it("finds the line for a playback position", () => {
        expect(activeCaptionLine(lines, 500)).toBeNull();
        expect(activeCaptionLine(lines, 1500)?.text).toBe("And so my fellow");
        expect(activeCaptionLine(lines, 3600)?.text).toBe("Americans");
        expect(activeCaptionLine(lines, 99999)).toBeNull();
        expect(activeCaptionLine([], 1000)).toBeNull();
    });

    it("exports SubRip", () => {
        const srt = captionsToSrt(words);
        expect(srt.startsWith("1\n00:00:00,760 --> ")).toBe(true);
        expect(srt).toContain("\nAnd so my fellow\n");
        expect(srt).toContain("2\n00:00:03,500 --> ");
    });
});

describe("parseStoredCaptions", () => {
    it("accepts stored captions and drops malformed items", () => {
        const parsed = parseStoredCaptions({
            version: 1,
            model: "tiny.en",
            language: "en",
            generatedAt: "2026-11-29T00:00:00Z",
            items: [words[0], { text: 5 }, null, words[1]],
        });
        expect(parsed?.items).toHaveLength(2);
        expect(parsed?.model).toBe("tiny.en");
    });
    it("rejects non-caption values", () => {
        expect(parseStoredCaptions(null)).toBeNull();
        expect(parseStoredCaptions("x")).toBeNull();
        expect(parseStoredCaptions({ items: "nope" })).toBeNull();
    });
});
