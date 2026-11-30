/**
 * @jest-environment node
 */
import {
    captionWordsForLine,
    captionsToSrt,
    captionsToVtt,
    toCaptionLines,
    type Caption,
} from "src/lib/captions";
import {
    chapterAt,
    chaptersToVtt,
    formatChapterTime,
    parseChapterTime,
    parseChapters,
    suggestChaptersFromCaptions,
} from "src/lib/chapters";
import {
    cleanEmail,
    cleanJobTitle,
    cleanName,
    cleanPersonalization,
    fillTemplate,
} from "src/lib/personalization";
import { overlayHasContent } from "src/lib/playbackTypes";

const w = (text: string, startMs: number, endMs: number): Caption => ({
    text,
    startMs,
    endMs,
    timestampMs: null,
    confidence: null,
});

const sentence = [
    w("And", 760, 1040),
    w(" so", 1040, 1440),
    w(" my", 1440, 1780),
    w(" fellow", 1780, 2280),
    w(" Americans,", 2280, 3000),
    // long pause
    w(" ask", 5000, 5400),
    w(" not", 5400, 5800),
];

describe("captionsToVtt", () => {
    it("has a WEBVTT header, '.' milliseconds and SRT's timings", () => {
        const vtt = captionsToVtt(sentence);
        expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
        const vttTimes = vtt.match(
            /\d\d:\d\d:\d\d\.\d{3} --> \d\d:\d\d:\d\d\.\d{3}/g,
        );
        const srtTimes = captionsToSrt(sentence).match(
            /\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}/g,
        );
        expect(vttTimes).not.toBeNull();
        expect(vttTimes).toEqual(srtTimes.map((t) => t.replace(/,/g, ".")));
        expect(vtt).toContain("00:00:00.760 --> ");
        expect(vtt).not.toMatch(/\d,\d{3}/);
    });

    it("escapes markup in cue text", () => {
        const vtt = captionsToVtt([w("<b>hi</b> -->", 0, 500)]);
        expect(vtt).not.toContain("<b>");
        expect(vtt).toContain("&lt;b&gt;hi&lt;/b&gt; --&gt;");
    });

    it("collapses newlines so a cue can't inject another cue", () => {
        const vtt = captionsToVtt([
            w("hi\n\n99\n00:00:00.000 --> 00:09:00.000\nINJECTED", 0, 500),
        ]);
        const cues = vtt.split("\n\n").filter((b) => b.includes("-->"));
        expect(cues).toHaveLength(1);
        expect(vtt).toContain(
            "hi 99 00:00:00.000 --&gt; 00:09:00.000 INJECTED",
        );
        const chapters = chaptersToVtt(
            [{ startSec: 0, title: "A\u2028\u2028B --> C" }],
            10,
        );
        expect(
            chapters.split("\n\n").filter((b) => b.includes("-->")),
        ).toHaveLength(1);
        expect(chapters).toContain("\nA B --&gt; C\n");
    });

    it("is just the header with no captions", () => {
        expect(captionsToVtt([])).toBe("WEBVTT\n");
    });
});

describe("captionWordsForLine", () => {
    it("returns the trimmed words inside a line's range", () => {
        const lines = toCaptionLines(sentence);
        expect(lines.length).toBeGreaterThanOrEqual(2);
        const words = captionWordsForLine(sentence, lines[0]);
        expect(words[0]).toEqual({ text: "And", startMs: 760, endMs: 1040 });
        expect(words.map((x) => x.text)).not.toContain("ask");
        const last = captionWordsForLine(sentence, lines[lines.length - 1]);
        expect(last.map((x) => x.text)).toEqual(["ask", "not"]);
    });

    it("joins back to the line text", () => {
        for (const line of toCaptionLines(sentence)) {
            expect(
                captionWordsForLine(sentence, line)
                    .map((x) => x.text)
                    .join(" "),
            ).toBe(line.text);
        }
    });
});

describe("parseChapters", () => {
    it("validates, sorts, de-duplicates and trims", () => {
        const out = parseChapters([
            { startSec: 90, title: "  Pricing  " },
            { startSec: 0, title: "Intro" },
            { startSec: 90, title: "Duplicate start" },
            { startSec: -1, title: "Negative" },
            { startSec: NaN, title: "NaN" },
            { startSec: "5", title: "String time" },
            { startSec: 30, title: "   " },
            { startSec: 45, title: "x".repeat(100) },
            null,
            "junk",
            { startSec: 60, title: "Tab\tand\nnewline" },
        ]);
        expect(out).toEqual([
            { startSec: 0, title: "Intro" },
            { startSec: 45, title: "x".repeat(60) },
            { startSec: 60, title: "Tab and newline" },
            { startSec: 90, title: "Pricing" },
        ]);
    });

    it("caps at 50 and rejects non-arrays", () => {
        const many = Array.from({ length: 80 }, (_, i) => ({
            startSec: i,
            title: `C${i}`,
        }));
        expect(parseChapters(many)).toHaveLength(50);
        expect(parseChapters({ startSec: 0, title: "x" })).toEqual([]);
        expect(parseChapters(null)).toEqual([]);
    });
});

describe("chapterAt / chaptersToVtt", () => {
    const chapters = [
        { startSec: 0, title: "Intro" },
        { startSec: 30, title: "Demo" },
        { startSec: 75.5, title: "Q&A <live>" },
    ];

    it("finds the chapter playing at a time", () => {
        expect(chapterAt(chapters, 0)?.title).toBe("Intro");
        expect(chapterAt(chapters, 29.99)?.title).toBe("Intro");
        expect(chapterAt(chapters, 30)?.title).toBe("Demo");
        expect(chapterAt(chapters, 500)?.title).toBe("Q&A <live>");
        expect(chapterAt([{ startSec: 10, title: "Late" }], 5)).toBeNull();
        expect(chapterAt([], 5)).toBeNull();
    });

    it("writes a chapters track ending at the duration", () => {
        expect(chaptersToVtt(chapters, 100)).toBe(
            "WEBVTT\n\n" +
                "1\n00:00:00.000 --> 00:00:30.000\nIntro\n\n" +
                "2\n00:00:30.000 --> 00:01:15.500\nDemo\n\n" +
                "3\n00:01:15.500 --> 00:01:40.000\nQ&amp;A &lt;live&gt;\n",
        );
    });

    it("drops chapters at or after the end", () => {
        const vtt = chaptersToVtt(chapters, 60);
        expect(vtt).toContain("00:00:30.000 --> 00:01:00.000");
        expect(vtt).not.toContain("Q&amp;A");
    });
});

describe("chapter times", () => {
    it("formats and parses m:ss", () => {
        expect(formatChapterTime(0)).toBe("0:00");
        expect(formatChapterTime(75.9)).toBe("1:15");
        expect(formatChapterTime(3725)).toBe("1:02:05");
        expect(parseChapterTime("1:15")).toBe(75);
        expect(parseChapterTime("90")).toBe(90);
        expect(parseChapterTime("1:02:05")).toBe(3725);
        expect(parseChapterTime("1:75")).toBeNull();
        expect(parseChapterTime("abc")).toBeNull();
        expect(parseChapterTime("-5")).toBeNull();
    });
});

describe("suggestChaptersFromCaptions", () => {
    // Words every 500 ms, with long pauses at 20 s, 40 s and 70 s.
    const speech = (fromSec: number, toSec: number, words: string[]) => {
        const out: Caption[] = [];
        let i = 0;
        for (let t = fromSec * 1000; t < toSec * 1000; t += 500) {
            out.push(w(` ${words[i % words.length]}`, t, t + 400));
            i++;
        }
        return out;
    };
    const items = [
        ...speech(2, 20, [
            "welcome",
            "to",
            "the",
            "product",
            "tour",
            "today,",
            "friends",
        ]),
        ...speech(22, 40, ["pricing", "is", "simple"]),
        ...speech(42, 70, [
            "now",
            "let's",
            "look",
            "at",
            "the",
            "dashboard",
            "together.",
        ]),
        ...speech(73, 90, ["questions?"]),
        // Overlapping start (sorted in), no pause: stays in the last chapter.
        w(" tail", 89000, 89400),
    ];

    it("splits at pauses once a chapter is long enough; first starts at 0", () => {
        const out = suggestChaptersFromCaptions(items);
        // 20 s and 40 s pauses: chapter too short (<30 s) at 22 s; at 42 s
        // the chapter is 42 s long, so it splits. 73 s: 31 s long, splits.
        expect(out.map((c) => c.startSec)).toEqual([0, 42, 73]);
        expect(out[0].title).toBe("Welcome to the product tour today");
        expect(out[1].title).toBe("Now let's look at the dashboard");
        // Long words: cut at a word boundary, trailing "?" dropped.
        expect(out[2].title).toBe(
            "Questions? questions? questions? questions? questions",
        );
    });

    it("respects options and handles empty input", () => {
        const out = suggestChaptersFromCaptions(items, {
            minLenSec: 10,
            pauseMs: 1500,
        });
        expect(out.map((c) => c.startSec)).toEqual([0, 22, 42, 73]);
        expect(out[1].title).toBe("Pricing is simple pricing is simple");
        expect(suggestChaptersFromCaptions([])).toEqual([]);
        expect(
            suggestChaptersFromCaptions(items, { pauseMs: 5000 }).length,
        ).toBe(1);
    });
});

describe("cleanName", () => {
    it("accepts real names", () => {
        expect(cleanName("José María")).toBe("José María");
        expect(cleanName("O'Neil")).toBe("O'Neil");
        expect(cleanName("Anne-Marie")).toBe("Anne-Marie");
        expect(cleanName("  Dr.   Zoë  ")).toBe("Dr. Zoë");
        expect(cleanName("李小龍")).toBe("李小龍");
        expect(cleanName("J.R.")).toBe("J.R.");
        expect(cleanName("Jr.")).toBe("Jr.");
        expect(cleanName("José")).toBe("José");
        // Decomposed é (e + combining acute) is fine too.
        expect(cleanName("Jose\u0301")).toBe("José");
        expect(cleanName("Martin Luther King Jr.")).toBe(
            "Martin Luther King Jr.",
        );
    });

    it("rejects domains, stray dots and Zalgo text", () => {
        expect(cleanName("evil.com")).toBeNull();
        expect(cleanName("www.evil.com")).toBeNull();
        expect(cleanName(".Alex")).toBeNull();
        expect(cleanName("Alex .")).toBeNull();
        expect(cleanName("A\u0301\u0302")).not.toBeNull();
        expect(cleanName("Z\u0337\u0322\u031bal\u0336go")).toBeNull();
    });

    it("cleans emails and job titles", () => {
        expect(cleanEmail(" alex@acme.co.uk ")).toBe("alex@acme.co.uk");
        expect(cleanEmail("alex@acme")).toBeNull();
        expect(cleanEmail("<a>@x.com")).toBeNull();
        expect(cleanEmail("a b@x.com")).toBeNull();
        expect(cleanEmail(`${"a".repeat(75)}@x.com`)).toBeNull();
        expect(cleanJobTitle("VP Sales & Marketing/EMEA")).toBe(
            "VP Sales & Marketing/EMEA",
        );
        expect(cleanJobTitle("Head of R&D, Tier 2.")).toBe(
            "Head of R&D, Tier 2.",
        );
        expect(cleanJobTitle("CEO\u202e")).toBeNull();
        expect(cleanJobTitle("<b>CEO</b>")).toBeNull();
        expect(cleanJobTitle("x".repeat(41))).toBeNull();
    });

    it("rejects markup, control characters, digits and long names", () => {
        expect(cleanName("<script>alert(1)</script>")).toBeNull();
        expect(cleanName("Alex<b>")).toBeNull();
        expect(cleanName("Al\u0000ex")).toBeNull();
        expect(cleanName("Alex\nSmith")).toBeNull();
        expect(cleanName("Al\u202eex")).toBeNull();
        expect(cleanName("R2D2")).toBeNull();
        expect(cleanName("a".repeat(31))).toBeNull();
        expect(cleanName("a".repeat(30))).toBe("a".repeat(30));
        expect(cleanName("   ")).toBeNull();
        expect(cleanName("...")).toBeNull();
        expect(cleanName(42)).toBeNull();
        expect(cleanName(undefined)).toBeNull();
    });

    it("cleans personalization fields", () => {
        expect(
            cleanPersonalization({
                fname: ["Alex", "Bob"],
                lname: "<img src=x>",
                company: "AT&T, Inc. 2",
                other: "ignored",
            }),
        ).toEqual({ fname: "Alex", company: "AT&T, Inc. 2" });
        expect(cleanPersonalization({ company: "x".repeat(41) })).toEqual({});
    });
});

describe("fillTemplate", () => {
    it("replaces every occurrence", () => {
        expect(
            fillTemplate("|FNAME|, |FNAME| from |COMPANY|!", {
                fname: "Alex",
                company: "Acme",
            }),
        ).toBe("Alex, Alex from Acme!");
    });

    it("uses the fallback for a missing or rejected first name", () => {
        expect(fillTemplate("Hi |FNAME|!", {})).toBe("Hi there!");
        expect(
            fillTemplate("Hi |FNAME|!", { fname: "<script>" }, "friend"),
        ).toBe("Hi friend!");
        expect(fillTemplate("Hi |FNAME| |LNAME|!", { fname: "Alex" })).toBe(
            "Hi Alex!",
        );
        expect(fillTemplate("Hi |FNAME|  at |COMPANY| today", {})).toBe(
            "Hi there at today",
        );
    });

    it("caps the output at 80 characters", () => {
        const out = fillTemplate("|FNAME| ".repeat(20), {
            fname: "Bartholomew",
        });
        expect(out.length).toBeLessThanOrEqual(80);
        expect(out.startsWith("Bartholomew Bartholomew")).toBe(true);
    });
});

describe("overlayHasContent", () => {
    it("never throws on malformed configs", () => {
        const bad: unknown[] = [
            null,
            undefined,
            "x",
            42,
            [],
            { greeting: { template: 5 } },
            { greeting: "Hi" },
            { logo: { url: {} } },
            { stickers: "lots" },
            { stickers: {} },
        ];
        for (const b of bad) {
            expect(overlayHasContent(b as never)).toBe(false);
        }
        expect(
            overlayHasContent({
                version: 1,
                greeting: {
                    template: " Hi ",
                    startSec: 0,
                    durationSec: 1,
                    position: "top",
                },
            }),
        ).toBe(true);
        expect(overlayHasContent({ version: 1, stickers: [{} as never] })).toBe(
            true,
        );
    });
});
