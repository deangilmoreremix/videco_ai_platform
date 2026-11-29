import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import {
    BackgroundEffect,
    CAPTURE_FPS,
    PipCorner,
    Rect,
    buildMaskLut,
    containRect,
    coverCrop,
    pipRect,
    segmentationInterval,
} from "src/lib/recording";

type FrameSource = HTMLCanvasElement | HTMLVideoElement;

/** requestVideoFrameCallback is missing from older DOM typings and browsers. */
type VideoWithRvfc = Omit<
    HTMLVideoElement,
    "requestVideoFrameCallback" | "cancelVideoFrameCallback"
> & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (handle: number) => void;
};

export interface CompositorOptions {
    /** Called once when segmentation throws; the effect is then disabled. */
    onSegmentationError?: (err: unknown) => void;
}

const MAX_CAMERA_LAYER_WIDTH = 1280;
// Generous threshold: rAF at 60Hz draws every other frame (~30fps) while
// requestVideoFrameCallback at 30fps is never throttled by jitter.
const FRAME_INTERVAL_MS = 1000 / (CAPTURE_FPS * 1.5);

/** Ticks at ~30fps from a worker so recording keeps going in hidden tabs. */
function createWorkerTicker(onTick: () => void): () => void {
    if (typeof Worker === "undefined" || typeof Blob === "undefined") {
        return () => undefined;
    }
    try {
        const src = `setInterval(function(){postMessage(0)},${Math.round(
            1000 / CAPTURE_FPS,
        )});`;
        const url = URL.createObjectURL(
            new Blob([src], { type: "application/javascript" }),
        );
        const worker = new Worker(url);
        worker.onmessage = onTick;
        return () => {
            worker.terminate();
            URL.revokeObjectURL(url);
        };
    } catch {
        return () => undefined;
    }
}

function supportsCanvasFilter(ctx: CanvasRenderingContext2D): boolean {
    try {
        if (typeof ctx.filter !== "string") return false;
        ctx.filter = "blur(2px)";
        const ok = ctx.filter === "blur(2px)";
        ctx.filter = "none";
        return ok;
    } catch {
        return false;
    }
}

function videoReady(v: HTMLVideoElement | null | undefined): boolean {
    return !!v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;
}

/**
 * Draws camera / screen / picture-in-picture onto the output canvas, applying
 * the background effect (blur or replacement) to the camera using a MediaPipe
 * confidence mask. Imperative on purpose: it runs every frame and must not
 * trigger React renders.
 */
export class Compositor {
    private readonly canvas: HTMLCanvasElement;
    private readonly ctx: CanvasRenderingContext2D;
    private readonly options: CompositorOptions;

    private camera: HTMLVideoElement | null = null;
    private screen: HTMLVideoElement | null = null;
    private effect: BackgroundEffect = "none";
    private background: CanvasImageSource | null = null;
    private backgroundSize = { width: 0, height: 0 };
    private segmenter: ImageSegmenter | null = null;
    private corner: PipCorner = "bottom-right";
    private dragRect: Rect | null = null;

    private layer: HTMLCanvasElement;
    private layerCtx: CanvasRenderingContext2D;
    private mask: HTMLCanvasElement;
    private maskCtx: CanvasRenderingContext2D;
    private maskData: ImageData | null = null;
    private tiny: HTMLCanvasElement;
    private tinyCtx: CanvasRenderingContext2D;
    private readonly lut = buildMaskLut();
    private readonly hasFilter: boolean;

    private running = false;
    private rafId: number | null = null;
    private rvfcId: number | null = null;
    private rvfcVideo: VideoWithRvfc | null = null;
    private stopWorker: () => void = () => undefined;
    private lastDraw = 0;
    private lastSegmentTs = 0;
    /** Exponential moving average of segmentation cost (ms). */
    private segmentCost = 0;
    private lastCameraTime = -1;
    private hasMask = false;
    private segmentationFailed = false;

    constructor(canvas: HTMLCanvasElement, options: CompositorOptions = {}) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");
        this.options = options;
        this.layer = document.createElement("canvas");
        this.layerCtx = this.layer.getContext("2d");
        this.mask = document.createElement("canvas");
        this.maskCtx = this.mask.getContext("2d");
        this.tiny = document.createElement("canvas");
        this.tinyCtx = this.tiny.getContext("2d");
        this.hasFilter = supportsCanvasFilter(this.layerCtx);
    }

    setSources(
        camera: HTMLVideoElement | null,
        screen: HTMLVideoElement | null,
    ) {
        this.camera = camera;
        this.screen = screen;
        this.lastCameraTime = -1;
        this.hasMask = false;
        if (this.running) this.reschedule();
    }

    setEffect(effect: BackgroundEffect) {
        this.effect = effect;
    }

    setBackground(source: CanvasImageSource | null, width = 0, height = 0) {
        this.background = source;
        this.backgroundSize = { width, height };
    }

    setSegmenter(segmenter: ImageSegmenter | null) {
        this.segmenter = segmenter;
        this.segmentationFailed = false;
        this.segmentCost = 0;
        this.hasMask = false;
        this.lastCameraTime = -1;
    }

    /** True while the effect is actually being applied to frames. */
    get effectActive(): boolean {
        return (
            this.effect !== "none" &&
            !!this.segmenter &&
            !this.segmentationFailed &&
            this.hasMask
        );
    }

    setPipCorner(corner: PipCorner) {
        this.corner = corner;
    }

    setDragRect(rect: Rect | null) {
        this.dragRect = rect;
    }

    getPipRect(): Rect {
        return (
            this.dragRect ??
            pipRect(this.canvas.width, this.canvas.height, this.corner)
        );
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.stopWorker = createWorkerTicker(() => {
            // Only drive frames from the worker when the tab is hidden; rAF
            // and requestVideoFrameCallback pause there.
            if (document.hidden) this.drawFrame();
        });
        this.reschedule();
    }

    stop() {
        this.running = false;
        this.cancelScheduled();
        this.stopWorker();
        this.stopWorker = () => undefined;
    }

    dispose() {
        this.stop();
        this.camera = null;
        this.screen = null;
        this.segmenter = null;
        this.background = null;
        this.layer.width = this.layer.height = 0;
        this.mask.width = this.mask.height = 0;
        this.tiny.width = this.tiny.height = 0;
    }

    private cancelScheduled() {
        if (this.rafId != null) cancelAnimationFrame(this.rafId);
        this.rafId = null;
        if (this.rvfcId != null && this.rvfcVideo?.cancelVideoFrameCallback) {
            this.rvfcVideo.cancelVideoFrameCallback(this.rvfcId);
        }
        this.rvfcId = null;
        this.rvfcVideo = null;
    }

    private reschedule() {
        this.cancelScheduled();
        this.scheduleNext();
    }

    private scheduleNext() {
        if (!this.running) return;
        const cam = this.camera as VideoWithRvfc | null;
        // Camera-only: draw exactly when the camera delivers a frame. With a
        // screen involved rAF is used, because a static screen yields few
        // frames and would stall the camera bubble.
        if (
            cam &&
            !this.screen &&
            typeof cam.requestVideoFrameCallback === "function" &&
            !cam.paused
        ) {
            this.rvfcVideo = cam;
            this.rvfcId = cam.requestVideoFrameCallback(this.onFrame);
        } else {
            this.rafId = requestAnimationFrame(this.onFrame);
        }
    }

    private onFrame = () => {
        this.rafId = null;
        this.rvfcId = null;
        this.drawFrame();
        this.scheduleNext();
    };

    /** Draws one output frame (throttled to the capture frame rate). */
    drawFrame() {
        if (!this.running) return;
        const now = performance.now();
        if (now - this.lastDraw < FRAME_INTERVAL_MS) return;
        this.lastDraw = now;

        const { ctx, canvas } = this;
        const W = canvas.width;
        const H = canvas.height;
        if (!W || !H) return;

        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, W, H);

        const screen = videoReady(this.screen) ? this.screen : null;
        const camera = videoReady(this.camera) ? this.camera : null;
        const cameraFrame = camera ? this.cameraFrame(camera, now) : null;

        if (screen) {
            const r = containRect(screen.videoWidth, screen.videoHeight, W, H);
            ctx.drawImage(screen, r.x, r.y, r.w, r.h);
            if (cameraFrame) this.drawBubble(cameraFrame);
        } else if (cameraFrame) {
            const fw = frameWidth(cameraFrame);
            const fh = frameHeight(cameraFrame);
            const c = coverCrop(fw, fh, W, H);
            ctx.drawImage(cameraFrame, c.x, c.y, c.w, c.h, 0, 0, W, H);
        }
    }

    private drawBubble(frame: FrameSource) {
        const { ctx } = this;
        const r = this.getPipRect();
        const c = coverCrop(frameWidth(frame), frameHeight(frame), r.w, r.h);
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        const radius = r.w / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.fillStyle = "#111";
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.drawImage(frame, c.x, c.y, c.w, c.h, r.x, r.y, r.w, r.h);
        ctx.restore();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(2, Math.round(r.w * 0.02));
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.stroke();
    }

    /** Raw camera video, or a layer with the background effect applied. */
    private cameraFrame(video: HTMLVideoElement, now: number): FrameSource {
        if (
            this.effect === "none" ||
            !this.segmenter ||
            this.segmentationFailed ||
            (this.effect === "replace" && !this.background)
        ) {
            return video;
        }

        // Segment only new camera frames, and back off when segmentation is
        // slow so the output frame rate stays smooth (mask is reused).
        if (
            video.currentTime !== this.lastCameraTime &&
            now - this.lastSegmentTs >= segmentationInterval(this.segmentCost)
        ) {
            this.lastCameraTime = video.currentTime;
            this.segment(video, now);
        }
        if (!this.hasMask) return video;

        const scale = Math.min(1, MAX_CAMERA_LAYER_WIDTH / video.videoWidth);
        const lw = Math.round(video.videoWidth * scale);
        const lh = Math.round(video.videoHeight * scale);
        if (this.layer.width !== lw || this.layer.height !== lh) {
            this.layer.width = lw;
            this.layer.height = lh;
        }
        const l = this.layerCtx;
        l.save();
        // 1. mask as alpha
        l.globalCompositeOperation = "copy";
        l.imageSmoothingEnabled = true;
        if (this.hasFilter) l.filter = "blur(2px)";
        l.drawImage(this.mask, 0, 0, lw, lh);
        if (this.hasFilter) l.filter = "none";
        // 2. person only
        l.globalCompositeOperation = "source-in";
        l.drawImage(video, 0, 0, lw, lh);
        // 3. background behind the person
        l.globalCompositeOperation = "destination-over";
        if (this.effect === "blur") {
            this.drawBlurred(l, video, lw, lh);
        } else if (this.background) {
            const { width, height } = this.backgroundSize;
            const c = coverCrop(width, height, lw, lh);
            l.drawImage(this.background, c.x, c.y, c.w, c.h, 0, 0, lw, lh);
        }
        l.restore();
        return this.layer;
    }

    private drawBlurred(
        l: CanvasRenderingContext2D,
        video: HTMLVideoElement,
        lw: number,
        lh: number,
    ) {
        if (this.hasFilter) {
            const radius = Math.max(6, Math.round(lw / 70));
            l.filter = `blur(${radius}px)`;
            // Overdraw the edges so the blur does not fade to transparent.
            const pad = radius * 2;
            l.drawImage(video, -pad, -pad, lw + pad * 2, lh + pad * 2);
            l.filter = "none";
            return;
        }
        // Fallback for browsers without ctx.filter: downscale then upscale.
        const tw = Math.max(8, Math.round(lw / 24));
        const th = Math.max(8, Math.round(lh / 24));
        if (this.tiny.width !== tw || this.tiny.height !== th) {
            this.tiny.width = tw;
            this.tiny.height = th;
        }
        this.tinyCtx.imageSmoothingEnabled = true;
        this.tinyCtx.drawImage(video, 0, 0, tw, th);
        l.imageSmoothingEnabled = true;
        l.imageSmoothingQuality = "high";
        l.drawImage(this.tiny, 0, 0, lw, lh);
    }

    private segment(video: HTMLVideoElement, now: number) {
        const segmenter = this.segmenter;
        if (!segmenter) return;
        // VIDEO mode requires strictly increasing timestamps.
        const ts = Math.max(now, this.lastSegmentTs + 1);
        this.lastSegmentTs = ts;
        const t0 = performance.now();
        try {
            segmenter.segmentForVideo(video, ts, (result) => {
                const m = result.confidenceMasks?.[0];
                if (!m) return;
                const w = m.width;
                const h = m.height;
                const values = m.getAsFloat32Array();
                if (this.mask.width !== w || this.mask.height !== h) {
                    this.mask.width = w;
                    this.mask.height = h;
                    this.maskData = null;
                }
                if (!this.maskData) {
                    this.maskData = this.maskCtx.createImageData(w, h);
                }
                const data = this.maskData.data;
                const lut = this.lut;
                for (let i = 0, j = 3; i < values.length; i++, j += 4) {
                    const v = values[i];
                    data[j] = lut[v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0];
                }
                this.maskCtx.putImageData(this.maskData, 0, 0);
                this.hasMask = true;
            });
            const cost = performance.now() - t0;
            this.segmentCost = this.segmentCost
                ? this.segmentCost * 0.8 + cost * 0.2
                : cost;
        } catch (err) {
            this.segmentationFailed = true;
            this.hasMask = false;
            this.options.onSegmentationError?.(err);
        }
    }
}

function frameWidth(f: FrameSource): number {
    return f instanceof HTMLVideoElement ? f.videoWidth : f.width;
}

function frameHeight(f: FrameSource): number {
    return f instanceof HTMLVideoElement ? f.videoHeight : f.height;
}
