/**
 * Video chapters (videos.chapters): validation, lookup, WebVTT export and
 * suggestions from AI captions. Pure: no React, no DOM.
 */
import type { Caption } from "@remotion/captions";
import type { Chapter } from "./playbackTypes";

export type { Chapter };

export const MAX_CHAPTERS = 50;
export const MAX_CHAPTER_TITLE = 60;

/** Control characters (C0, DEL, C1) never belong in a title. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

function cleanTitle(value: unknown): string {
    if (typeof value !== "string") return "";
    return value
        .replace(CONTROL_CHARS, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_CHAPTER_TITLE)
        .trim();
}

/**
 * Accept only well-formed chapters (data comes from the database or the
 * editor): entries need a finite startSec >= 0 and a non-empty title.
 * Sorted by start, one chapter per start time (the first wins), at most 50.
 */
export function parseChapters(raw: unknown): Chapter[] {
    if (!Array.isArray(raw)) return [];
    const valid: Chapter[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== "object") continue;
        const e = entry as { startSec?: unknown; title?: unknown };
        const start = typeof e.startSec === "number" ? e.startSec : NaN;
        if (!Number.isFinite(start) || start < 0) continue;
        const title = cleanTitle(e.title);
        if (!title) continue;
        // Millisecond precision is plenty, and keeps de-duplication stable.
        valid.push({ startSec: Math.round(start * 1000) / 1000, title });
    }
    // Stable sort keeps the first-listed entry for duplicate start times.
    valid.sort((a, b) => a.startSec - b.startSec);
    const out: Chapter[] = [];
    for (const c of valid) {
        if (out.length && out[out.length - 1].startSec === c.startSec) continue;
        out.push(c);
        if (out.length >= MAX_CHAPTERS) break;
    }
    return out;
}

/** The chapter playing at `sec` (the last one starting at or before it). */
export function chapterAt(chapters: Chapter[], sec: number): Chapter | null {
    if (!chapters?.length || !Number.isFinite(sec)) return null;
    let lo = 0;
    let hi = chapters.length - 1;
    let found: Chapter | null = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (chapters[mid].startSec <= sec) {
            found = chapters[mid];
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return found;
}

function vttTime(sec: number): string {
    const t = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(t / 3600000);
    const m = Math.floor((t % 3600000) / 60000);
    const s = Math.floor((t % 60000) / 1000);
    const ms = t % 1000;
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return `${p(h)}:${p(m)}:${p(s)}.${p(ms, 3)}`;
}

/**
 * WebVTT chapters track (<track kind="chapters">). Each chapter ends where
 * the next starts; the last ends at durationSec. Chapters at or after the
 * end are left out.
 */
export function chaptersToVtt(
    chapters: Chapter[],
    durationSec: number,
): string {
    const list = parseChapters(chapters);
    const end =
        Number.isFinite(durationSec) && durationSec > 0 ? durationSec : null;
    const cues: string[] = [];
    list.forEach((c, i) => {
        const next = list[i + 1];
        // Without a usable duration, the last chapter still gets a cue: it
        // runs for an hour (players clamp cues to the media's length).
        const stop = next ? next.startSec : end ?? c.startSec + 3600;
        if (stop <= c.startSec) return;
        if (end !== null && c.startSec >= end) return;
        const title = c.title
            // A newline would end the cue; a blank line could start a new one.
            .replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
        cues.push(
            `${cues.length + 1}\n${vttTime(c.startSec)} --> ${vttTime(
                end !== null ? Math.min(stop, end) : stop,
            )}\n${title}\n`,
        );
    });
    return ["WEBVTT\n", ...cues].join("\n");
}

const TITLE_WORDS = 6;
// Built at runtime: the TS target (es5) rejects the u flag in literals.
const TRAILING_PUNCTUATION = new RegExp("[\\s\\p{P}]+$", "u");

function titleFromWords(words: string[]): string {
    let text = words
        .slice(0, TITLE_WORDS)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    // Cut long titles at a word boundary, not mid-word.
    if (text.length > MAX_CHAPTER_TITLE) {
        const cut = text.slice(0, MAX_CHAPTER_TITLE + 1);
        const space = cut.lastIndexOf(" ");
        text =
            space > 0 ? cut.slice(0, space) : cut.slice(0, MAX_CHAPTER_TITLE);
    }
    // No trailing punctuation ("so,", "today." or "—").
    text = text.replace(TRAILING_PUNCTUATION, "");
    if (!text) return "";
    const first = text.charAt(0).toLocaleUpperCase();
    return cleanTitle(first + text.slice(1));
}

/**
 * Suggest chapters from word captions: a new chapter starts at a pause of
 * at least `pauseMs` once the current chapter is `minLenSec` long. The
 * first chapter starts at 0. Titles are the chapter's first ~6 words.
 */
export function suggestChaptersFromCaptions(
    items: Caption[],
    opts: { minLenSec?: number; pauseMs?: number } = {},
): Chapter[] {
    const minLenSec = opts.minLenSec ?? 30;
    const pauseMs = opts.pauseMs ?? 1500;
    const words = (items || [])
        .filter(
            (c) =>
                c &&
                typeof c.text === "string" &&
                c.text.trim() !== "" &&
                Number.isFinite(c.startMs) &&
                Number.isFinite(c.endMs),
        )
        .slice()
        .sort((a, b) => a.startMs - b.startMs);
    if (!words.length) return [];

    const groups: { startSec: number; words: string[] }[] = [
        { startSec: 0, words: [] },
    ];
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const current = groups[groups.length - 1];
        const prev = words[i - 1];
        if (prev && current.words.length) {
            const gap = w.startMs - prev.endMs;
            const len = w.startMs / 1000 - current.startSec;
            if (gap >= pauseMs && len >= minLenSec) {
                groups.push({ startSec: w.startMs / 1000, words: [] });
            }
        }
        groups[groups.length - 1].words.push(w.text.trim());
    }

    return parseChapters(
        groups.map((g, i) => ({
            startSec: g.startSec,
            title: titleFromWords(g.words) || `Chapter ${i + 1}`,
        })),
    );
}

/** "m:ss" (or "h:mm:ss" from an hour), for chapter lists and inputs. */
export function formatChapterTime(sec: number): string {
    const t = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    const p = (n: number) => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

/** Parse "ss", "m:ss" or "h:mm:ss" (seconds may have decimals); null if invalid. */
export function parseChapterTime(value: string): number | null {
    if (typeof value !== "string") return null;
    const v = value.trim();
    if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(v)) return null;
    const parts = v.split(":");
    const nums = parts.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return null;
    // Minutes and seconds after the first field must be < 60.
    if (nums.slice(1).some((n) => n >= 60)) return null;
    return nums.reduce((acc, n) => acc * 60 + n, 0);
}
