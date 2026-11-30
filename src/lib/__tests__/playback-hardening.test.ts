/**
 * @jest-environment node
 */
import {
    captionWordsForLine,
    parseStoredCaptions,
    toCaptionLines,
} from "src/lib/captions";
import { chaptersToVtt } from "src/lib/chapters";
import { cleanPhone } from "src/lib/personalization";

describe("parseStoredCaptions", () => {
    it("drops items with non-finite or reversed timings", () => {
        const parsed = parseStoredCaptions({
            items: [
                { text: "ok", startMs: 0, endMs: 100 },
                { text: "nan", startMs: NaN, endMs: 100 },
                { text: "inf", startMs: 0, endMs: Infinity },
                { text: "back", startMs: 200, endMs: 100 },
            ],
            language: 42,
        });
        expect(parsed?.items.map((c) => c.text)).toEqual(["ok"]);
        expect(parsed?.language).toBeNull();
    });
});

describe("null-safe caption helpers", () => {
    it("tolerate missing input and null elements", () => {
        expect(toCaptionLines(undefined as never)).toEqual([]);
        expect(
            captionWordsForLine([null as never], {
                text: "x",
                startMs: 0,
                endMs: 1000,
            }),
        ).toEqual([]);
    });
});

describe("cleanPhone", () => {
    it("allows one leading +", () => {
        expect(cleanPhone("+1 (555) 010-0000")).toBe("+1 (555) 010-0000");
        expect(cleanPhone("555.0100")).toBe("555.0100");
    });
    it("rejects + elsewhere, repeats and junk", () => {
        expect(cleanPhone("123+456")).toBeNull();
        expect(cleanPhone("++15550100")).toBeNull();
        expect(cleanPhone("call me")).toBeNull();
        expect(cleanPhone("12")).toBeNull();
    });
});

describe("chaptersToVtt without a duration", () => {
    it("keeps the last chapter", () => {
        const vtt = chaptersToVtt(
            [
                { startSec: 0, title: "Intro" },
                { startSec: 30, title: "Demo" },
            ],
            NaN,
        );
        expect(vtt).toContain("Intro");
        expect(vtt).toContain("Demo");
        expect(vtt).toContain("00:00:30.000 --> 01:00:30.000");
    });
});
