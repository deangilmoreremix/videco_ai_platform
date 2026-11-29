/**
 * Canvas pipeline for the image editor (browser-only; call from effects or
 * handlers). Order: orient (rotate/flip) -> crop + resize with 2D filters ->
 * WebGL sharpen -> text layers.
 */
import {
    Adjustments,
    AspectPresetId,
    Rect,
    Size,
    TextLayer,
    buildFilterString,
    editedFileName,
    hasTransparency,
    outputFormat,
    outputSize,
    rotatedSize,
    textFont,
    textLayerBox,
} from "src/lib/imageEditing";
import { sharpenCanvasInPlace } from "src/lib/webglFilters";

export type Drawable = HTMLCanvasElement | ImageBitmap | HTMLImageElement;

export type EditState = {
    rotation: number;
    flipH: boolean;
    flipV: boolean;
    aspect: AspectPresetId;
    /** in oriented-image pixels; null until the image is known */
    crop: Rect | null;
    maxWidth: number | null;
    adjustments: Adjustments;
    textLayers: TextLayer[];
};

const sizeOf = (d: Drawable): Size => ({
    width: (d as HTMLImageElement).naturalWidth || d.width,
    height: (d as HTMLImageElement).naturalHeight || d.height,
});

function canvas2d(width: number, height: number, target?: HTMLCanvasElement) {
    const canvas = target ?? document.createElement("canvas");
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is not available");
    return { canvas, ctx };
}

/** Decode a blob to something drawable (ImageBitmap, or <img> fallback). */
export async function decodeImage(blob: Blob): Promise<Drawable> {
    if (typeof createImageBitmap === "function") {
        try {
            return await createImageBitmap(blob);
        } catch {
            // fall through (e.g. SVG)
        }
    }
    const url = URL.createObjectURL(blob);
    try {
        const img = new Image();
        img.decoding = "async";
        img.src = url;
        await img.decode();
        return img;
    } finally {
        // decoded pixels stay available after revoking
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}

/** Working-image caps: large photos are downscaled right after decoding. */
export const MAX_EDGE = 4096;
export const MAX_PIXELS = 16 * 1024 * 1024;

/**
 * Downscale to MAX_EDGE / MAX_PIXELS (keeping aspect). Releases the input
 * when it returns a new canvas.
 */
export function limitImageSize(d: Drawable): {
    image: Drawable;
    scaled: boolean;
} {
    const { width, height } = sizeOf(d);
    const scale = Math.min(
        1,
        MAX_EDGE / Math.max(width, height),
        Math.sqrt(MAX_PIXELS / (width * height)),
    );
    if (scale >= 1) return { image: d, scaled: false };
    const w = Math.max(1, Math.floor(width * scale));
    const h = Math.max(1, Math.floor(height * scale));
    const { canvas, ctx } = canvas2d(w, h);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(d, 0, 0, w, h);
    releaseImage(d);
    return { image: canvas, scaled: true };
}

let filterSupport: boolean | undefined;
/** Canvas 2D `ctx.filter` (missing in Safari before 18). */
export function supportsCanvasFilter(): boolean {
    if (filterSupport !== undefined) return filterSupport;
    if (typeof document === "undefined") return false;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx || typeof ctx.filter !== "string") return (filterSupport = false);
    ctx.filter = "brightness(50%)";
    return (filterSupport = ctx.filter === "brightness(50%)");
}

export function releaseImage(d: Drawable | null | undefined) {
    if (d && "close" in d && typeof d.close === "function") d.close();
}

/** Whether any pixel is translucent (sampled on a <=512px copy). */
export function isOpaque(d: Drawable): boolean {
    const { width, height } = sizeOf(d);
    const s = Math.min(1, 512 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * s));
    const h = Math.max(1, Math.round(height * s));
    const { ctx } = canvas2d(w, h);
    ctx.drawImage(d, 0, 0, w, h);
    return !hasTransparency(ctx.getImageData(0, 0, w, h).data);
}

/**
 * Rotate (multiples of 90) then flip in screen space. Returns a new canvas
 * the size of the rotated image.
 */
export function orientImage(
    src: Drawable,
    rotation: number,
    flipH: boolean,
    flipV: boolean,
): HTMLCanvasElement {
    const s = sizeOf(src);
    const o = rotatedSize(s, rotation);
    const { canvas, ctx } = canvas2d(o.width, o.height);
    ctx.translate(o.width / 2, o.height / 2);
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(src, -s.width / 2, -s.height / 2);
    return canvas;
}

function pillPath(ctx: CanvasRenderingContext2D, r: Rect) {
    const radius = Math.min(r.height / 2, r.width / 2);
    ctx.beginPath();
    ctx.moveTo(r.x + radius, r.y);
    ctx.lineTo(r.x + r.width - radius, r.y);
    ctx.arc(
        r.x + r.width - radius,
        r.y + radius,
        radius,
        -Math.PI / 2,
        Math.PI / 2,
    );
    ctx.lineTo(r.x + radius, r.y + r.height);
    ctx.arc(r.x + radius, r.y + radius, radius, Math.PI / 2, -Math.PI / 2);
    ctx.closePath();
}

/** Draw text layers; returns their boxes normalised to 0..1 of the canvas. */
export function drawTextLayers(
    ctx: CanvasRenderingContext2D,
    layers: TextLayer[],
    out: Size,
    scale: number,
): Rect[] {
    const boxes: Rect[] = [];
    ctx.save();
    ctx.filter = "none";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const layer of layers) {
        const text = layer.text || " ";
        ctx.font = textFont(layer, scale);
        const box = textLayerBox(
            layer,
            ctx.measureText(text).width,
            out,
            scale,
        );
        if (layer.background) {
            ctx.fillStyle = layer.background;
            pillPath(ctx, box);
            ctx.fill();
        }
        ctx.fillStyle = layer.color;
        ctx.fillText(text, layer.x * out.width, layer.y * out.height);
        boxes.push({
            x: box.x / out.width,
            y: box.y / out.height,
            width: box.width / out.width,
            height: box.height / out.height,
        });
    }
    ctx.restore();
    return boxes;
}

export type RenderResult = {
    canvas: HTMLCanvasElement;
    size: Size;
    textBoxes: Rect[];
    sharpened: boolean;
};

/**
 * Render the edit at `scale` of the final output size (1 = export).
 * `opaqueSource` lets blur keep hard, opaque edges.
 */
export function renderEdit(
    oriented: HTMLCanvasElement,
    state: EditState,
    opts: {
        scale?: number;
        target?: HTMLCanvasElement;
        opaqueSource?: boolean;
    },
): RenderResult {
    const crop = state.crop ?? {
        x: 0,
        y: 0,
        width: oriented.width,
        height: oriented.height,
    };
    const finalSize = outputSize(crop, state.maxWidth);
    const scale = opts.scale ?? 1;
    const size = {
        width: Math.max(1, Math.round(finalSize.width * scale)),
        height: Math.max(1, Math.round(finalSize.height * scale)),
    };
    const { canvas, ctx } = canvas2d(size.width, size.height, opts.target);
    ctx.save();
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    const adj = state.adjustments;
    const draw = () =>
        ctx.drawImage(
            oriented,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            size.width,
            size.height,
        );
    ctx.filter = buildFilterString(adj, scale);
    draw();
    if (adj.blur > 0 && opts.opaqueSource) {
        // Blur fades edges to transparent; back them with the unblurred,
        // colour-adjusted image so the output stays opaque (and JPEG).
        ctx.globalCompositeOperation = "destination-over";
        ctx.filter = buildFilterString({ ...adj, blur: 0 }, scale);
        draw();
    }
    ctx.restore();
    const sharpened =
        adj.sharpen > 0 ? sharpenCanvasInPlace(canvas, adj.sharpen) : false;
    const textBoxes = drawTextLayers(ctx, state.textLayers, size, scale);
    return { canvas, size, textBoxes, sharpened };
}

/** Final File: PNG if anything is translucent, else JPEG 0.9. */
export async function exportEdit(
    oriented: HTMLCanvasElement,
    state: EditState,
    opts: { opaqueSource?: boolean; fileName?: string },
): Promise<File> {
    const { canvas, size } = renderEdit(oriented, state, {
        scale: 1,
        opaqueSource: opts.opaqueSource,
    });
    const ctx = canvas.getContext("2d");
    const transparent = hasTransparency(
        ctx.getImageData(0, 0, size.width, size.height).data,
    );
    const fmt = outputFormat(transparent);
    const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, fmt.type, fmt.quality),
    );
    if (!blob) throw new Error("Couldn't encode the image");
    return new File([blob], editedFileName(opts.fileName, fmt.ext), {
        type: fmt.type,
    });
}
