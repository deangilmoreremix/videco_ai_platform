/** @jest-environment node */
import {
    activeCaptionPage,
    captionPages,
    clipFrameLayout,
    evenDimensions,
    locateFrame,
    moveItem,
    normalizeClip,
    offsetCaptionsForClips,
    personalizedDurationInFrames,
    placeBox,
    shiftCaptions,
    splitClip,
    totalDurationInFrames,
    type Caption,
    type EditClip,
} from "../lib";

const word = (text: string, startMs: number, endMs: number): Caption => ({
    text,
    startMs,
    endMs,
    timestampMs: (startMs + endMs) / 2,
    confidence: 1,
});

describe("clip layout", () => {
    it("places clips back to back with trims in frames", () => {
        const clips: EditClip[] = [
            { src: "a", trimStartSec: 1, trimEndSec: 3 },
            { src: "b", trimStartSec: 0.5, trimEndSec: 2 },
        ];
        expect(clipFrameLayout(clips, 30)).toEqual([
            { from: 0, durationInFrames: 60, trimBefore: 30 },
            { from: 60, durationInFrames: 45, trimBefore: 15 },
        ]);
        expect(totalDurationInFrames(clips, 30)).toBe(105);
    });

    it("normalises missing / out of range trims using durationSec", () => {
        expect(
            normalizeClip({
                src: "a",
                trimStartSec: 2,
                trimEndSec: 0,
                durationSec: 10,
            }),
        ).toMatchObject({ trimStartSec: 2, trimEndSec: 10 });
        expect(
            normalizeClip({
                src: "a",
                trimStartSec: -1,
                trimEndSec: 99,
                durationSec: 4,
            }),
        ).toMatchObject({ trimStartSec: 0, trimEndSec: 4 });
        const tiny = normalizeClip({
            src: "a",
            trimStartSec: 1,
            trimEndSec: 1,
        });
        expect(tiny.trimEndSec - tiny.trimStartSec).toBeCloseTo(0.1);
    });

    it("never returns a zero duration", () => {
        expect(totalDurationInFrames([], 30)).toBe(1);
        expect(personalizedDurationInFrames(2, 5.5, 30)).toBe(60 + 165);
    });
});

describe("offsetCaptionsForClips", () => {
    const captions = [
        word(" one", 0, 500),
        word(" two", 1000, 1500),
        word(" three", 2900, 3200),
        word(" four", 4000, 4500),
    ];

    it("keeps captions inside each trim window and shifts them", () => {
        const clips: EditClip[] = [
            { src: "main", trimStartSec: 1, trimEndSec: 3 },
            { src: "other", trimStartSec: 0, trimEndSec: 1 },
            { src: "main", trimStartSec: 4, trimEndSec: 5 },
        ];
        const out = offsetCaptionsForClips(captions, clips, 30);
        expect(out.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
            [" two", 0, 500],
            // " three" is cut at the clip end (3000 source ms -> 2000 output)
            [" three", 1900, 2000],
            // other clip occupies 2000..3000; clip 3 starts at 3000
            [" four", 3000, 3500],
        ]);
    });

    it("respects captionsSrc and returns [] without captions", () => {
        const clips: EditClip[] = [
            { src: "x", trimStartSec: 0, trimEndSec: 5 },
        ];
        expect(offsetCaptionsForClips(captions, clips, 30, "main")).toEqual([]);
        expect(offsetCaptionsForClips([], clips, 30)).toEqual([]);
    });

    it("shiftCaptions moves everything", () => {
        expect(shiftCaptions([word(" a", 0, 100)], 2000)[0]).toMatchObject({
            startMs: 2000,
            endMs: 2100,
            timestampMs: 2050,
        });
    });
});

describe("captionPages", () => {
    const words = [
        word(" Hello", 0, 300),
        word(" there", 300, 600),
        word(" my", 700, 900),
        word(" friend", 900, 1300),
        word(" again", 2600, 3000),
    ];

    it("tiktok style gives shorter pages than line style", () => {
        const tiktok = captionPages(words, "tiktok");
        const line = captionPages(words, "line");
        expect(tiktok.length).toBeGreaterThan(line.length);
        for (const pages of [tiktok, line]) {
            for (let i = 1; i < pages.length; i++) {
                expect(pages[i].startMs).toBeGreaterThanOrEqual(
                    pages[i - 1].endMs,
                );
            }
        }
    });

    it("finds the active page", () => {
        const pages = captionPages(words, "tiktok");
        expect(activeCaptionPage(pages, 100)?.page.text).toContain("Hello");
        expect(activeCaptionPage(pages, 2700)?.page.text).toContain("again");
        expect(activeCaptionPage(pages, 2000)).toBeNull();
        expect(captionPages([], "line")).toEqual([]);
    });
});

describe("placement", () => {
    it("places boxes in corners with a margin", () => {
        // 1280x720, 10% -> 128px, margin 4% of 720 = 29
        expect(placeBox("top-left", 10, 1280, 720)).toEqual({
            left: 29,
            top: 29,
            size: 128,
        });
        expect(placeBox("bottom-right", 10, 1280, 720)).toEqual({
            left: 1280 - 128 - 29,
            top: 720 - 128 - 29,
            size: 128,
        });
        expect(placeBox("center", 10, 1280, 720)).toEqual({
            left: 576,
            top: 296,
            size: 128,
        });
        // never bigger than the frame
        expect(placeBox("top-right", 100, 1280, 720).size).toBe(720);
    });
});

describe("editing helpers", () => {
    const clips: EditClip[] = [
        { src: "a", trimStartSec: 0, trimEndSec: 4 },
        { src: "b", trimStartSec: 1, trimEndSec: 3 },
    ];

    it("splits a clip in two", () => {
        const out = splitClip(clips, 0, 1.5);
        expect(out).toHaveLength(3);
        expect(out[0]).toMatchObject({ trimStartSec: 0, trimEndSec: 1.5 });
        expect(out[1]).toMatchObject({ trimStartSec: 1.5, trimEndSec: 4 });
        // too close to an edge: unchanged
        expect(splitClip(clips, 0, 0.01)).toBe(clips);
    });

    it("locates the clip under the playhead", () => {
        expect(locateFrame(clips, 30, 0)).toEqual({ index: 0, sourceSec: 0 });
        expect(locateFrame(clips, 30, 135)).toEqual({
            index: 1,
            sourceSec: 1.5,
        });
        expect(locateFrame(clips, 30, 999)).toBeNull();
    });

    it("moves items", () => {
        expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
        expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    });

    it("makes even dimensions within a max side", () => {
        expect(evenDimensions(1921, 1081, 1920)).toEqual({
            width: 1920,
            height: 1080,
        });
        expect(evenDimensions(3840, 2160, 1920)).toEqual({
            width: 1920,
            height: 1080,
        });
        expect(evenDimensions(0, 0)).toEqual({ width: 1280, height: 720 });
    });
});
