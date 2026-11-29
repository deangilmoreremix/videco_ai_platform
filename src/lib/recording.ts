/**
 * Pure helpers for the in-browser recorder
 * (src/components/features/recorder). Nothing in this file touches the DOM,
 * so it is safe to import during SSR and easy to unit-test.
 */

export type RecorderSourceMode = "camera" | "screen" | "screen-camera";
export type BackgroundEffect = "none" | "blur" | "replace";
export type PipCorner =
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right";
export type MediaKind = "camera" | "microphone" | "screen";

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface Size {
    width: number;
    height: number;
}

/** Ten minutes. */
export const DEFAULT_MAX_DURATION_MS = 10 * 60 * 1000;
export const COUNTDOWN_SECONDS = 3;
export const CAPTURE_FPS = 30;
/** Level (0-100) below which the mic is considered silent. */
export const SILENCE_LEVEL = 6;
/** How long the mic must be silent before we warn the user. */
export const NO_AUDIO_WARNING_MS = 4000;

export const SEGMENTER_WASM_URL =
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";
export const SEGMENTER_MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";

/** Ordered by preference; the first one the browser supports wins. */
export const RECORDING_MIME_CANDIDATES = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=h264,opus",
    "video/webm",
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4;codecs=avc1,mp4a",
    "video/mp4",
] as const;

/**
 * Returns the first supported mime type, "" when the browser can record but
 * none of the candidates is reported as supported (let MediaRecorder pick),
 * or null when `isTypeSupported` is not available at all.
 */
export function pickRecordingMimeType(
    isTypeSupported: ((type: string) => boolean) | undefined | null,
    candidates: readonly string[] = RECORDING_MIME_CANDIDATES,
): string | null {
    if (typeof isTypeSupported !== "function") {
        return null;
    }
    for (const type of candidates) {
        try {
            if (isTypeSupported(type)) {
                return type;
            }
        } catch {
            // Some browsers throw on unknown codec strings.
        }
    }
    return "";
}

/** "video/webm;codecs=vp9,opus" -> "video/webm". Defaults to video/webm. */
export function baseMimeType(mime: string | null | undefined): string {
    const base = (mime || "").split(";")[0].trim().toLowerCase();
    return base || "video/webm";
}

export function extensionForMime(mime: string | null | undefined): string {
    return baseMimeType(mime).includes("mp4") ? "mp4" : "webm";
}

/** Root-mean-square of time-domain samples in the range [-1, 1]. */
export function computeRms(samples: ArrayLike<number>): number {
    const n = samples.length;
    if (!n) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const v = samples[i];
        sum += v * v;
    }
    return Math.sqrt(sum / n);
}

/** Same as computeRms for the unsigned 8-bit samples of getByteTimeDomainData. */
export function computeRmsFromBytes(samples: ArrayLike<number>): number {
    const n = samples.length;
    if (!n) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const v = (samples[i] - 128) / 128;
        sum += v * v;
    }
    return Math.sqrt(sum / n);
}

/**
 * Maps an RMS amplitude to a 0-100 meter level on a dB scale:
 * floorDb (default -60 dBFS) -> 0, 0 dBFS -> 100.
 */
export function rmsToLevel(rms: number, floorDb = -60): number {
    if (!Number.isFinite(rms) || rms <= 0) return 0;
    const db = 20 * Math.log10(rms);
    const level = ((db - floorDb) / -floorDb) * 100;
    return Math.round(Math.min(100, Math.max(0, level)));
}

/** Exponential smoothing with a fast attack and slow release (VU-style). */
export function smoothLevel(previous: number, next: number): number {
    const factor = next > previous ? 0.6 : 0.15;
    return previous + (next - previous) * factor;
}

export type MicWarning =
    | "muted"
    | "muted-talking"
    | "no-audio"
    | "no-mic"
    | null;

export function micWarning(opts: {
    hasMic: boolean;
    muted: boolean;
    level: number;
    silentForMs: number;
}): MicWarning {
    if (!opts.hasMic) return "no-mic";
    if (opts.muted) {
        return opts.level > SILENCE_LEVEL * 2 ? "muted-talking" : "muted";
    }
    if (opts.silentForMs >= NO_AUDIO_WARNING_MS) return "no-audio";
    return null;
}

/** 65_000 -> "1:05", 3_725_000 -> "1:02:05". */
export function formatDuration(ms: number): string {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = String(s).padStart(2, "0");
    if (h > 0) {
        return `${h}:${String(m).padStart(2, "0")}:${ss}`;
    }
    return `${m}:${ss}`;
}

export interface ElapsedState {
    startedAt: number | null;
    /** Total time spent paused before the current pause (if any). */
    pausedTotal: number;
    /** Timestamp of the current pause, null when running. */
    pausedAt: number | null;
}

export function elapsedMs(state: ElapsedState, now: number): number {
    if (state.startedAt == null) return 0;
    const end = state.pausedAt ?? now;
    return Math.max(0, end - state.startedAt - state.pausedTotal);
}

/** Scales (width, height) down to fit max bounds, keeping even dimensions. */
export function fitOutputSize(
    width: number,
    height: number,
    maxWidth = 1920,
    maxHeight = 1080,
): Size {
    if (!width || !height) return { width: 1280, height: 720 };
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    const even = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);
    return { width: even(width), height: even(height) };
}

/** Source crop for "object-fit: cover" of src into a dst box. */
export function coverCrop(
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
): Rect {
    if (!srcW || !srcH || !dstW || !dstH)
        return { x: 0, y: 0, w: srcW, h: srcH };
    const srcRatio = srcW / srcH;
    const dstRatio = dstW / dstH;
    if (srcRatio > dstRatio) {
        const w = srcH * dstRatio;
        return { x: (srcW - w) / 2, y: 0, w, h: srcH };
    }
    const h = srcW / dstRatio;
    return { x: 0, y: (srcH - h) / 2, w: srcW, h };
}

/** Destination rect for "object-fit: contain" of src inside a dst box. */
export function containRect(
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
): Rect {
    if (!srcW || !srcH) return { x: 0, y: 0, w: dstW, h: dstH };
    const scale = Math.min(dstW / srcW, dstH / srcH);
    const w = srcW * scale;
    const h = srcH * scale;
    return { x: (dstW - w) / 2, y: (dstH - h) / 2, w, h };
}

export const PIP_SIZE_RATIO = 0.28;
export const PIP_MARGIN_RATIO = 0.035;

/** Square rect of the circular camera bubble for a given corner. */
export function pipRect(
    canvasW: number,
    canvasH: number,
    corner: PipCorner,
    sizeRatio = PIP_SIZE_RATIO,
    marginRatio = PIP_MARGIN_RATIO,
): Rect {
    const short = Math.min(canvasW, canvasH);
    const size = Math.round(short * sizeRatio);
    const margin = Math.round(short * marginRatio);
    const left = corner.endsWith("left");
    const top = corner.startsWith("top");
    return {
        x: left ? margin : canvasW - size - margin,
        y: top ? margin : canvasH - size - margin,
        w: size,
        h: size,
    };
}

/** Corner nearest to a point (used to snap the bubble after dragging). */
export function nearestCorner(
    x: number,
    y: number,
    canvasW: number,
    canvasH: number,
): PipCorner {
    const v = y < canvasH / 2 ? "top" : "bottom";
    const h = x < canvasW / 2 ? "left" : "right";
    return `${v}-${h}` as PipCorner;
}

/** Bubble rect centred on a pointer, clamped inside the canvas. */
export function draggedPipRect(
    centerX: number,
    centerY: number,
    canvasW: number,
    canvasH: number,
    sizeRatio = PIP_SIZE_RATIO,
): Rect {
    const size = Math.round(Math.min(canvasW, canvasH) * sizeRatio);
    const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
    return {
        x: clamp(centerX - size / 2, canvasW - size),
        y: clamp(centerY - size / 2, canvasH - size),
        w: size,
        h: size,
    };
}

export function pointInRect(x: number, y: number, r: Rect): boolean {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

/** Converts a pointer position on a CSS-scaled canvas to canvas pixels. */
export function clientToCanvas(
    clientX: number,
    clientY: number,
    bounds: { left: number; top: number; width: number; height: number },
    canvasW: number,
    canvasH: number,
): { x: number; y: number } {
    if (!bounds.width || !bounds.height) return { x: 0, y: 0 };
    return {
        x: ((clientX - bounds.left) * canvasW) / bounds.width,
        y: ((clientY - bounds.top) * canvasH) / bounds.height,
    };
}

/**
 * Person confidence -> mask alpha (0-255). A soft threshold removes the
 * low-confidence halo while keeping edges smooth.
 */
export function maskAlpha(confidence: number, low = 0.25, high = 0.75): number {
    if (confidence <= low) return 0;
    if (confidence >= high) return 255;
    const t = (confidence - low) / (high - low);
    return Math.round(t * t * (3 - 2 * t) * 255);
}

export function buildMaskLut(size = 256): Uint8ClampedArray {
    const lut = new Uint8ClampedArray(size);
    for (let i = 0; i < size; i++) {
        lut[i] = maskAlpha(i / (size - 1));
    }
    return lut;
}

export interface BackgroundPreset {
    id: string;
    label: string;
    /** CSS colours; one colour = solid fill, several = linear gradient. */
    colors: string[];
    /** Gradient angle in degrees (0 = left to right). */
    angle?: number;
}

export const BACKGROUND_PRESETS: BackgroundPreset[] = [
    {
        id: "office",
        label: "Soft blue",
        colors: ["#1e3a8a", "#60a5fa"],
        angle: 45,
    },
    {
        id: "sunset",
        label: "Sunset",
        colors: ["#f97316", "#db2777", "#7c3aed"],
        angle: 30,
    },
    { id: "mint", label: "Mint", colors: ["#064e3b", "#34d399"], angle: 90 },
    {
        id: "studio",
        label: "Studio grey",
        colors: ["#111827", "#4b5563"],
        angle: 90,
    },
    { id: "white", label: "White", colors: ["#f8fafc"] },
    { id: "brand", label: "Purple", colors: ["#4c1d95"] },
];

/** Gradient line endpoints for an angle across a w x h box. */
export function gradientLine(
    angleDeg: number,
    w: number,
    h: number,
): [number, number, number, number] {
    const a = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
    const cx = w / 2;
    const cy = h / 2;
    return [cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half];
}

export interface MediaSupport {
    supported: boolean;
    reason?: string;
}

export function checkRecorderSupport(env: {
    hasMediaDevices: boolean;
    hasGetUserMedia: boolean;
    hasGetDisplayMedia: boolean;
    hasMediaRecorder: boolean;
    hasCanvasCaptureStream: boolean;
    isSecureContext: boolean;
    mode: RecorderSourceMode;
}): MediaSupport {
    if (!env.isSecureContext) {
        return {
            supported: false,
            reason: "Recording needs a secure (https) connection.",
        };
    }
    if (!env.hasMediaDevices || !env.hasGetUserMedia) {
        return {
            supported: false,
            reason: "This browser cannot access a camera or microphone. Please use a recent Chrome, Edge, Firefox or Safari.",
        };
    }
    if (!env.hasMediaRecorder || !env.hasCanvasCaptureStream) {
        return {
            supported: false,
            reason: "This browser cannot record video. Please use a recent Chrome, Edge, Firefox or Safari.",
        };
    }
    if (env.mode !== "camera" && !env.hasGetDisplayMedia) {
        return {
            supported: false,
            reason: "Screen recording is not supported in this browser (mobile browsers cannot share the screen). Try camera only.",
        };
    }
    return { supported: true };
}

const KIND_LABEL: Record<MediaKind, string> = {
    camera: "camera",
    microphone: "microphone",
    screen: "screen",
};

/** Human readable message for getUserMedia / getDisplayMedia failures. */
export function mediaErrorMessage(err: unknown, kind: MediaKind): string {
    const name =
        (err && typeof err === "object" && "name" in err
            ? String((err as { name: unknown }).name)
            : "") || "";
    const label = KIND_LABEL[kind];
    switch (name) {
        case "NotAllowedError":
        case "PermissionDeniedError":
            if (kind === "screen") {
                return "Screen sharing was cancelled or blocked. Click start again and pick a screen, window or tab to share.";
            }
            return `Access to your ${label} was denied. Allow ${label} access in your browser's site settings (the icon next to the address bar) and try again.`;
        case "NotFoundError":
        case "DevicesNotFoundError":
            return kind === "screen"
                ? "No screen is available to share."
                : `No ${label} was found. Connect a ${label} and try again.`;
        case "NotReadableError":
        case "TrackStartError":
            return `Your ${label} is in use by another application or could not be started. Close other apps using it and try again.`;
        case "OverconstrainedError":
        case "ConstraintNotSatisfiedError":
            return `The selected ${label} is not available. Pick a different device.`;
        case "AbortError":
            return kind === "screen"
                ? "Screen sharing was cancelled."
                : `Starting the ${label} was interrupted. Please try again.`;
        case "SecurityError":
            return `Access to your ${label} is blocked by the browser's security settings.`;
        case "TypeError":
            return `This browser does not support ${label} capture here.`;
        default: {
            const msg =
                err && typeof err === "object" && "message" in err
                    ? String((err as { message: unknown }).message)
                    : "";
            return `Could not start your ${label}${msg ? `: ${msg}` : "."}`;
        }
    }
}

/**
 * True for software WebGL implementations, where MediaPipe's GPU delegate is
 * several times slower than its CPU (WASM SIMD) path.
 */
export function isSoftwareRenderer(
    renderer: string | null | undefined,
): boolean {
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(
        renderer || "",
    );
}

/**
 * Minimum gap between segmentations given the measured cost, so that a slow
 * segmenter lowers the mask rate instead of the video frame rate.
 */
export function segmentationInterval(avgCostMs: number): number {
    if (!Number.isFinite(avgCostMs) || avgCostMs <= 0) return 0;
    return Math.min(250, avgCostMs * 2);
}
