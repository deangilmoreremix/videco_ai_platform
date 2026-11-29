/**
 * Pure geometry and filter helpers for the image editor. No DOM access, so
 * everything here is unit-testable in node and safe to import during SSR.
 */

export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };

export type AspectPresetId = "free" | "16:9" | "1:1" | "4:5" | "9:16";

export const ASPECT_PRESETS: {
    id: AspectPresetId;
    label: string;
    ratio: number | null;
}[] = [
    { id: "free", label: "Free", ratio: null },
    { id: "16:9", label: "16:9 Thumbnail", ratio: 16 / 9 },
    { id: "1:1", label: "1:1", ratio: 1 },
    { id: "4:5", label: "4:5", ratio: 4 / 5 },
    { id: "9:16", label: "9:16", ratio: 9 / 16 },
];

export function aspectRatioOf(id: AspectPresetId): number | null {
    return ASPECT_PRESETS.find((p) => p.id === id)?.ratio ?? null;
}

/** Smallest crop edge in source pixels. */
export const MIN_CROP_SIZE = 16;

export const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, v));

/** Largest rect with `aspect` (w/h) centred in `bounds`; whole image if null. */
export function centeredCrop(bounds: Size, aspect: number | null): Rect {
    const { width: W, height: H } = bounds;
    if (!aspect) return { x: 0, y: 0, width: W, height: H };
    let width = W;
    let height = W / aspect;
    if (height > H) {
        height = H;
        width = H * aspect;
    }
    return { x: (W - width) / 2, y: (H - height) / 2, width, height };
}

/** Keep a rect inside bounds (shrinking it if needed) with a minimum size. */
export function clampRect(
    rect: Rect,
    bounds: Size,
    minSize = MIN_CROP_SIZE,
): Rect {
    const minW = Math.min(minSize, bounds.width);
    const minH = Math.min(minSize, bounds.height);
    const width = clamp(rect.width, minW, bounds.width);
    const height = clamp(rect.height, minH, bounds.height);
    return {
        x: clamp(rect.x, 0, bounds.width - width),
        y: clamp(rect.y, 0, bounds.height - height),
        width,
        height,
    };
}

/** Move a rect by (dx, dy) without leaving bounds or changing its size. */
export function moveRect(
    rect: Rect,
    dx: number,
    dy: number,
    bounds: Size,
): Rect {
    return clampRect({ ...rect, x: rect.x + dx, y: rect.y + dy }, bounds, 0);
}

/**
 * Largest rect of `aspect` that fits inside `rect`, sharing its centre.
 * Used when switching presets so the crop stays where the user put it.
 */
export function fitAspectInRect(
    rect: Rect,
    aspect: number | null,
    bounds: Size,
): Rect {
    if (!aspect) return clampRect(rect, bounds);
    let width = rect.width;
    let height = width / aspect;
    if (height > rect.height) {
        height = rect.height;
        width = height * aspect;
    }
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    return clampRect(
        { x: cx - width / 2, y: cy - height / 2, width, height },
        bounds,
        0,
    );
}

/** Crop-box handle: any combination of n/s and e/w ("n", "se", ...). */
export type CropHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * Resize `start` by dragging `handle` by (dx, dy) source pixels. The opposite
 * edge/corner stays anchored; with an aspect ratio, edge handles grow the
 * other axis around the centre. Result always fits within bounds.
 */
export function resizeRect(
    start: Rect,
    handle: CropHandle,
    dx: number,
    dy: number,
    aspect: number | null,
    bounds: Size,
    minSize = MIN_CROP_SIZE,
): Rect {
    const W = bounds.width;
    const H = bounds.height;
    const hasN = handle.includes("n");
    const hasS = handle.includes("s");
    const hasE = handle.includes("e");
    const hasW = handle.includes("w");
    let left = start.x;
    let top = start.y;
    let right = start.x + start.width;
    let bottom = start.y + start.height;
    if (hasW) left = clamp(left + dx, 0, right - minSize);
    if (hasE) right = clamp(right + dx, left + minSize, W);
    if (hasN) top = clamp(top + dy, 0, bottom - minSize);
    if (hasS) bottom = clamp(bottom + dy, top + minSize, H);

    if (!aspect) {
        return { x: left, y: top, width: right - left, height: bottom - top };
    }

    let width = right - left;
    let height = bottom - top;
    const horizontal = hasE || hasW;
    const vertical = hasN || hasS;
    if (horizontal && !vertical) height = width / aspect;
    else if (vertical && !horizontal) width = height * aspect;
    else if (width / height > aspect) height = width / aspect;
    else width = height * aspect;

    // Anchors: the fixed edge, or the start centre for the free axis.
    const cx = start.x + start.width / 2;
    const cy = start.y + start.height / 2;
    const anchorRight = start.x + start.width;
    const anchorBottom = start.y + start.height;
    const maxW = hasW
        ? anchorRight
        : hasE
        ? W - start.x
        : 2 * Math.min(cx, W - cx);
    const maxH = hasN
        ? anchorBottom
        : hasS
        ? H - start.y
        : 2 * Math.min(cy, H - cy);
    const scale = Math.min(1, maxW / width, maxH / height);
    width *= scale;
    height *= scale;

    const x = hasW ? anchorRight - width : hasE ? start.x : cx - width / 2;
    const y = hasN ? anchorBottom - height : hasS ? start.y : cy - height / 2;
    return clampRect({ x, y, width, height }, bounds, 0);
}

/** Size after rotating by a multiple of 90 degrees. */
export function rotatedSize(size: Size, rotation: number): Size {
    const quarter = (((rotation / 90) % 4) + 4) % 4 | 0;
    return quarter % 2 === 1
        ? { width: size.height, height: size.width }
        : { width: size.width, height: size.height };
}

/** Output pixels for a crop, scaled down (never up) to `maxWidth`. */
export function outputSize(crop: Size, maxWidth?: number | null): Size {
    const scale =
        maxWidth && maxWidth > 0 && crop.width > maxWidth
            ? maxWidth / crop.width
            : 1;
    return {
        width: Math.max(1, Math.round(crop.width * scale)),
        height: Math.max(1, Math.round(crop.height * scale)),
    };
}

export type Adjustments = {
    /** percent, 100 = unchanged */
    brightness: number;
    /** percent, 100 = unchanged */
    contrast: number;
    /** percent, 100 = unchanged */
    saturation: number;
    /** percent, 0 = none */
    grayscale: number;
    /** px at output resolution, 0 = none */
    blur: number;
    /** 0..1 WebGL unsharp strength, 0 = none */
    sharpen: number;
};

export const DEFAULT_ADJUSTMENTS: Adjustments = {
    brightness: 100,
    contrast: 100,
    saturation: 100,
    grayscale: 0,
    blur: 0,
    sharpen: 0,
};

/**
 * Canvas 2D / CSS filter string. Sharpen is not a CSS filter (WebGL does it).
 * `blurScale` scales the blur radius for previews drawn smaller than output.
 */
export function buildFilterString(adj: Adjustments, blurScale = 1): string {
    const parts: string[] = [];
    if (adj.brightness !== 100) parts.push(`brightness(${adj.brightness}%)`);
    if (adj.contrast !== 100) parts.push(`contrast(${adj.contrast}%)`);
    if (adj.saturation !== 100) parts.push(`saturate(${adj.saturation}%)`);
    if (adj.grayscale > 0) parts.push(`grayscale(${adj.grayscale}%)`);
    const blur = Math.round(adj.blur * blurScale * 100) / 100;
    if (blur > 0) parts.push(`blur(${blur}px)`);
    return parts.length ? parts.join(" ") : "none";
}

/** 3x3 sharpen kernel (row-major) for a strength in 0..1+. */
export function sharpenKernel(amount: number): number[] {
    const a = Math.max(0, amount);
    return [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0];
}

export type TextLayer = {
    id: string;
    text: string;
    /** centre, 0..1 of output width/height */
    x: number;
    y: number;
    /** px at output resolution */
    fontSize: number;
    color: string;
    bold: boolean;
    /** pill colour behind the text, or null */
    background: string | null;
};

export function textFont(layer: TextLayer, scale = 1): string {
    const size = Math.max(1, Math.round(layer.fontSize * scale));
    return `${
        layer.bold ? "700" : "400"
    } ${size}px Inter, "Helvetica Neue", Arial, sans-serif`;
}

/** Pill padding around text, as a fraction of the font size. */
export const TEXT_PAD_X = 0.45;
export const TEXT_PAD_Y = 0.25;

/** Box of a text layer in output px, given its measured text width. */
export function textLayerBox(
    layer: TextLayer,
    textWidth: number,
    out: Size,
    scale = 1,
): Rect {
    const size = layer.fontSize * scale;
    const lineHeight = size * 1.2;
    const width = textWidth + (layer.background ? size * TEXT_PAD_X * 2 : 0);
    const height = lineHeight + (layer.background ? size * TEXT_PAD_Y * 2 : 0);
    return {
        x: layer.x * out.width - width / 2,
        y: layer.y * out.height - height / 2,
        width,
        height,
    };
}

export const pointInRect = (px: number, py: number, r: Rect) =>
    px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;

/** True if any pixel in RGBA data is not fully opaque. */
export function hasTransparency(data: ArrayLike<number>): boolean {
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 255) return true;
    }
    return false;
}

export function outputFormat(transparent: boolean): {
    type: "image/png" | "image/jpeg";
    quality?: number;
    ext: "png" | "jpg";
} {
    return transparent
        ? { type: "image/png", ext: "png" }
        : { type: "image/jpeg", quality: 0.9, ext: "jpg" };
}

/** "My Photo.final.png" -> "my-photo-final-edited.jpg" */
export function editedFileName(original: string | undefined, ext: string) {
    const base =
        (original || "image")
            .replace(/\.[^.]+$/, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 60) || "image";
    return `${base.replace(/-edited$/, "")}-edited.${ext}`;
}

/**
 * Stored rotation change for a user's "rotate by `delta`" click. The image
 * is drawn as flip(rotate(src)), so with exactly one flip active a stored
 * +90 shows up on screen as -90; negate it to keep rotate-right going right.
 */
export function rotationDelta(
    delta: number,
    flipH: boolean,
    flipV: boolean,
): number {
    return flipH !== flipV ? -delta : delta;
}
