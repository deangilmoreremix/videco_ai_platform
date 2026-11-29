/**
 * Pure helpers shared by the Remotion compositions, the browser editor and
 * the server render worker. No React, no DOM, no Node APIs: keep it that way
 * so it can be unit-tested and bundled anywhere.
 *
 * Time conventions: props use seconds (`*Sec`), captions use milliseconds
 * (`*Ms`, the @remotion/captions format), Remotion uses frames. Every clip's
 * on-timeline length is rounded to whole frames once (clipFrameLayout) and
 * everything else (caption offsets, totals) is derived from that layout so
 * the preview, the browser export and the server render agree to the frame.
 */
import { createTikTokStyleCaptions } from "@remotion/captions";
import type { Caption, TikTokPage } from "@remotion/captions";

export type { Caption, TikTokPage };

export type EditClip = {
    src: string;
    /** Seconds into the source where the clip starts. */
    trimStartSec: number;
    /** Seconds into the source where the clip ends (exclusive). */
    trimEndSec: number;
    /**
     * Full duration of the source file in seconds, when known. Used to clamp
     * trimEndSec and to fill it in when it is missing (<= trimStartSec).
     */
    durationSec?: number;
};

export type CaptionStyle = "line" | "tiktok";

export type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type OverlayPosition = Corner | "center";

/** Shortest clip we allow, in seconds (also used by the editor's sliders). */
export const MIN_CLIP_SEC = 0.1;

export function secToFrames(sec: number, fps: number): number {
    return Math.round(Math.max(0, sec || 0) * fps);
}

export function framesToSec(frames: number, fps: number): number {
    return frames / fps;
}

/**
 * Normalise a clip's trims: clamp to [0, durationSec], fill a missing end
 * from durationSec, and keep at least MIN_CLIP_SEC.
 */
export function normalizeClip(clip: EditClip): EditClip {
    const dur =
        clip.durationSec && Number.isFinite(clip.durationSec)
            ? clip.durationSec
            : undefined;
    let start = Math.max(0, Number(clip.trimStartSec) || 0);
    let end = Number(clip.trimEndSec);
    if (!Number.isFinite(end) || end <= start) end = dur ?? start;
    if (dur !== undefined) {
        end = Math.min(end, dur);
        start = Math.min(start, Math.max(0, dur - MIN_CLIP_SEC));
    }
    if (end - start < MIN_CLIP_SEC) end = start + MIN_CLIP_SEC;
    return { ...clip, trimStartSec: start, trimEndSec: end };
}

export type ClipLayout = {
    /** Frame on the output timeline where the clip starts. */
    from: number;
    durationInFrames: number;
    /** Source frames skipped before the clip (Video's trimBefore). */
    trimBefore: number;
};

/** Where each clip lands on the output timeline (back-to-back, no gaps). */
export function clipFrameLayout(clips: EditClip[], fps: number): ClipLayout[] {
    let from = 0;
    return clips.map((raw) => {
        const clip = normalizeClip(raw);
        const trimBefore = secToFrames(clip.trimStartSec, fps);
        const end = secToFrames(clip.trimEndSec, fps);
        const durationInFrames = Math.max(1, end - trimBefore);
        const layout = { from, durationInFrames, trimBefore };
        from += durationInFrames;
        return layout;
    });
}

export function totalDurationInFrames(clips: EditClip[], fps: number): number {
    const layout = clipFrameLayout(clips, fps);
    const total = layout.reduce((sum, l) => sum + l.durationInFrames, 0);
    return Math.max(1, total);
}

/** PersonalizedVideo: intro + the whole main video. */
export function personalizedDurationInFrames(
    introSec: number,
    mainDurationSec: number,
    fps: number,
): number {
    return Math.max(
        1,
        secToFrames(introSec, fps) + secToFrames(mainDurationSec, fps),
    );
}

/**
 * Map captions (timed against the source file `captionsSrc`) onto the edited
 * timeline. Every clip cut from that source gets the captions that overlap
 * its trim window, clipped to the window and shifted to where the clip plays.
 * Clips from other sources get no captions. Result is sorted by startMs.
 */
export function offsetCaptionsForClips(
    captions: Caption[],
    clips: EditClip[],
    fps: number,
    captionsSrc: string | undefined = clips[0]?.src,
): Caption[] {
    if (!captions?.length || !clips.length || !captionsSrc) return [];
    const layout = clipFrameLayout(clips, fps);
    const out: Caption[] = [];
    clips.forEach((clip, i) => {
        if (clip.src !== captionsSrc) return;
        const { from, durationInFrames, trimBefore } = layout[i];
        const winStart = (trimBefore / fps) * 1000;
        const winEnd = ((trimBefore + durationInFrames) / fps) * 1000;
        const shift = (from / fps) * 1000 - winStart;
        for (const c of captions) {
            if (c.endMs <= winStart || c.startMs >= winEnd) continue;
            const startMs = Math.max(c.startMs, winStart) + shift;
            const endMs = Math.min(c.endMs, winEnd) + shift;
            if (endMs - startMs <= 0) continue;
            out.push({
                ...c,
                startMs: Math.round(startMs),
                endMs: Math.round(endMs),
                timestampMs:
                    c.timestampMs === null || c.timestampMs === undefined
                        ? null
                        : Math.round(
                              Math.min(
                                  Math.max(c.timestampMs, winStart),
                                  winEnd,
                              ) + shift,
                          ),
            });
        }
    });
    return out.sort((a, b) => a.startMs - b.startMs);
}

/** Shift every caption by deltaMs (e.g. the PersonalizedVideo intro). */
export function shiftCaptions(captions: Caption[], deltaMs: number): Caption[] {
    return (captions || []).map((c) => ({
        ...c,
        startMs: c.startMs + deltaMs,
        endMs: c.endMs + deltaMs,
        timestampMs:
            c.timestampMs === null || c.timestampMs === undefined
                ? null
                : c.timestampMs + deltaMs,
    }));
}

/** How long words are combined into one page for each caption style. */
export const CAPTION_COMBINE_MS: Record<CaptionStyle, number> = {
    line: 2400,
    tiktok: 800,
};

/** How long a page stays after its last word ends. */
export const CAPTION_HOLD_MS = 400;

export type CaptionPageTiming = {
    page: TikTokPage;
    /** Absolute start/end on the timeline, ms. */
    startMs: number;
    endMs: number;
};

/**
 * Group word-level captions into pages (createTikTokStyleCaptions) and give
 * each page an end that never overlaps the next page. 'tiktok' gives short
 * pages for word-by-word highlighting, 'line' gives subtitle-length lines.
 * Whisper captions carry a leading space per word, which pages keep.
 */
export function captionPages(
    captions: Caption[],
    style: CaptionStyle = "line",
): CaptionPageTiming[] {
    if (!captions?.length) return [];
    const sorted = [...captions].sort((a, b) => a.startMs - b.startMs);
    const { pages } = createTikTokStyleCaptions({
        captions: sorted,
        combineTokensWithinMilliseconds: CAPTION_COMBINE_MS[style],
        // Never keep a page on screen across a long pause.
        breakOnSilenceAfterMilliseconds: 1000,
    });
    return pages
        .map((page, i) => {
            const next = pages[i + 1];
            const lastToken = page.tokens[page.tokens.length - 1];
            // Hold a page briefly after its last word, but not through a
            // long pause (createTikTokStyleCaptions stretches durationMs to
            // the next page).
            const naturalEnd = lastToken
                ? Math.min(
                      lastToken.toMs + CAPTION_HOLD_MS,
                      Math.max(page.startMs + page.durationMs, lastToken.toMs),
                  )
                : page.startMs + page.durationMs;
            const endMs = next
                ? Math.min(naturalEnd, next.startMs)
                : naturalEnd;
            return { page, startMs: page.startMs, endMs };
        })
        .filter((p) => p.endMs > p.startMs);
}

/** The page visible at timeMs, or null. Pages must be sorted. */
export function activeCaptionPage(
    pages: CaptionPageTiming[],
    timeMs: number,
): CaptionPageTiming | null {
    let lo = 0;
    let hi = pages.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const p = pages[mid];
        if (timeMs < p.startMs) hi = mid - 1;
        else if (timeMs >= p.endMs) lo = mid + 1;
        else return p;
    }
    return null;
}

export type Placement = {
    left: number;
    top: number;
    /** Square box side in px; content is drawn with object-fit: contain. */
    size: number;
};

/**
 * Place a square box of `sizePct` % of the frame width in a corner (or the
 * center), with a margin of 4 % of the shorter side.
 */
export function placeBox(
    position: OverlayPosition,
    sizePct: number,
    width: number,
    height: number,
): Placement {
    const pct = Math.min(100, Math.max(1, Number(sizePct) || 0));
    const size = Math.round(Math.min((pct / 100) * width, width, height));
    const margin = Math.round(Math.min(width, height) * 0.04);
    const right = width - size - margin;
    const bottom = height - size - margin;
    switch (position) {
        case "top-left":
            return { left: margin, top: margin, size };
        case "top-right":
            return { left: right, top: margin, size };
        case "bottom-left":
            return { left: margin, top: bottom, size };
        case "bottom-right":
            return { left: right, top: bottom, size };
        case "center":
        default:
            return {
                left: Math.round((width - size) / 2),
                top: Math.round((height - size) / 2),
                size,
            };
    }
}

/** Split clip `index` at `atSecInSource` (source time) into two clips. */
export function splitClip(
    clips: EditClip[],
    index: number,
    atSecInSource: number,
): EditClip[] {
    const clip = clips[index];
    if (!clip) return clips;
    const n = normalizeClip(clip);
    if (
        atSecInSource - n.trimStartSec < MIN_CLIP_SEC ||
        n.trimEndSec - atSecInSource < MIN_CLIP_SEC
    ) {
        return clips;
    }
    const first = { ...n, trimEndSec: atSecInSource };
    const second = { ...n, trimStartSec: atSecInSource };
    return [...clips.slice(0, index), first, second, ...clips.slice(index + 1)];
}

/**
 * Which clip plays at output frame `frame`, and the matching source time.
 * Used for "split at playhead".
 */
export function locateFrame(
    clips: EditClip[],
    fps: number,
    frame: number,
): { index: number; sourceSec: number } | null {
    const layout = clipFrameLayout(clips, fps);
    for (let i = 0; i < layout.length; i++) {
        const l = layout[i];
        if (frame >= l.from && frame < l.from + l.durationInFrames) {
            return {
                index: i,
                sourceSec: (l.trimBefore + (frame - l.from)) / fps,
            };
        }
    }
    return null;
}

/** Move an item one step up (-1) or down (+1). */
export function moveItem<T>(items: T[], index: number, delta: -1 | 1): T[] {
    const to = index + delta;
    if (to < 0 || to >= items.length) return items;
    const next = [...items];
    [next[index], next[to]] = [next[to], next[index]];
    return next;
}

/** Even dimensions (H.264 needs them), at most maxSide on the long edge. */
export function evenDimensions(
    width: number,
    height: number,
    maxSide = 1920,
): { width: number; height: number } {
    const w0 = Math.max(2, width || 1280);
    const h0 = Math.max(2, height || 720);
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
    return { width: even(w0), height: even(h0) };
}
