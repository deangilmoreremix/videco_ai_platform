/**
 * @jest-environment node
 */
import {
    BACKGROUND_PRESETS,
    NO_AUDIO_WARNING_MS,
    baseMimeType,
    buildMaskLut,
    checkRecorderSupport,
    clientToCanvas,
    computeRms,
    computeRmsFromBytes,
    containRect,
    coverCrop,
    draggedPipRect,
    elapsedMs,
    extensionForMime,
    fitOutputSize,
    formatDuration,
    gradientLine,
    isSoftwareRenderer,
    maskAlpha,
    mediaErrorMessage,
    micWarning,
    nearestCorner,
    pickRecordingMimeType,
    pipRect,
    pointInRect,
    rmsToLevel,
    segmentationInterval,
    smoothLevel,
} from "src/lib/recording";

describe("pickRecordingMimeType", () => {
    it("prefers vp9/opus webm", () => {
        expect(pickRecordingMimeType(() => true)).toBe(
            "video/webm;codecs=vp9,opus",
        );
    });

    it("falls back to mp4 on Safari-like browsers", () => {
        const safari = (t: string) => t.startsWith("video/mp4");
        expect(pickRecordingMimeType(safari)).toBe(
            "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
        );
    });

    it("falls back to plain webm when codecs are unknown", () => {
        expect(pickRecordingMimeType((t) => t === "video/webm")).toBe(
            "video/webm",
        );
    });

    it("returns '' when nothing matches and null without isTypeSupported", () => {
        expect(pickRecordingMimeType(() => false)).toBe("");
        expect(pickRecordingMimeType(undefined)).toBeNull();
    });

    it("survives isTypeSupported throwing", () => {
        const flaky = (t: string) => {
            if (t.includes("vp9")) throw new Error("boom");
            return true;
        };
        expect(pickRecordingMimeType(flaky)).toBe("video/webm;codecs=vp8,opus");
    });
});

describe("mime helpers", () => {
    it("strips codecs and picks extensions", () => {
        expect(baseMimeType("video/webm;codecs=vp9,opus")).toBe("video/webm");
        expect(baseMimeType("")).toBe("video/webm");
        expect(extensionForMime("video/mp4;codecs=avc1")).toBe("mp4");
        expect(extensionForMime("video/x-matroska")).toBe("webm");
    });
});

describe("RMS and levels", () => {
    it("computes RMS", () => {
        expect(computeRms([])).toBe(0);
        expect(computeRms([1, -1, 1, -1])).toBeCloseTo(1);
        expect(computeRms([0.5, -0.5])).toBeCloseTo(0.5);
        expect(computeRmsFromBytes([128, 128])).toBe(0);
        expect(computeRmsFromBytes([255, 1])).toBeCloseTo(127 / 128);
    });

    it("maps RMS to a 0-100 dB scale", () => {
        expect(rmsToLevel(0)).toBe(0);
        expect(rmsToLevel(NaN)).toBe(0);
        expect(rmsToLevel(1)).toBe(100);
        expect(rmsToLevel(2)).toBe(100);
        expect(rmsToLevel(0.001)).toBe(0); // -60 dB
        expect(rmsToLevel(0.0316)).toBe(50); // ~-30 dB
    });

    it("smooths with fast attack and slow release", () => {
        expect(smoothLevel(0, 100)).toBeGreaterThan(50);
        expect(smoothLevel(100, 0)).toBeGreaterThan(50);
    });

    it("warns about mute and silence", () => {
        const base = { hasMic: true, muted: false, level: 40, silentForMs: 0 };
        expect(micWarning(base)).toBeNull();
        expect(micWarning({ ...base, hasMic: false })).toBe("no-mic");
        expect(micWarning({ ...base, muted: true, level: 0 })).toBe("muted");
        expect(micWarning({ ...base, muted: true })).toBe("muted-talking");
        expect(
            micWarning({ ...base, level: 0, silentForMs: NO_AUDIO_WARNING_MS }),
        ).toBe("no-audio");
    });
});

describe("formatDuration / elapsedMs", () => {
    it("formats", () => {
        expect(formatDuration(0)).toBe("0:00");
        expect(formatDuration(999)).toBe("0:00");
        expect(formatDuration(65_000)).toBe("1:05");
        expect(formatDuration(600_000)).toBe("10:00");
        expect(formatDuration(3_725_000)).toBe("1:02:05");
        expect(formatDuration(-5)).toBe("0:00");
    });

    it("excludes paused time", () => {
        expect(
            elapsedMs({ startedAt: null, pausedTotal: 0, pausedAt: null }, 5),
        ).toBe(0);
        expect(
            elapsedMs(
                { startedAt: 1000, pausedTotal: 500, pausedAt: null },
                4000,
            ),
        ).toBe(2500);
        expect(
            elapsedMs(
                { startedAt: 1000, pausedTotal: 0, pausedAt: 2000 },
                9000,
            ),
        ).toBe(1000);
    });
});

describe("geometry", () => {
    it("fits output size with even dimensions", () => {
        expect(fitOutputSize(3840, 2160)).toEqual({
            width: 1920,
            height: 1080,
        });
        expect(fitOutputSize(640, 480)).toEqual({ width: 640, height: 480 });
        expect(fitOutputSize(1001, 601, 1280, 720)).toEqual({
            width: 1002,
            height: 602,
        });
        expect(fitOutputSize(0, 0)).toEqual({ width: 1280, height: 720 });
    });

    it("crops for cover", () => {
        expect(coverCrop(1920, 1080, 100, 100)).toEqual({
            x: 420,
            y: 0,
            w: 1080,
            h: 1080,
        });
        expect(coverCrop(1000, 1000, 200, 100)).toEqual({
            x: 0,
            y: 250,
            w: 1000,
            h: 500,
        });
    });

    it("letterboxes for contain", () => {
        expect(containRect(1000, 1000, 200, 100)).toEqual({
            x: 50,
            y: 0,
            w: 100,
            h: 100,
        });
    });

    it("places the PIP bubble in each corner", () => {
        const W = 1920;
        const H = 1080;
        const size = Math.round(1080 * 0.28);
        const m = Math.round(1080 * 0.035);
        expect(pipRect(W, H, "top-left")).toEqual({
            x: m,
            y: m,
            w: size,
            h: size,
        });
        expect(pipRect(W, H, "bottom-right")).toEqual({
            x: W - size - m,
            y: H - size - m,
            w: size,
            h: size,
        });
        const tr = pipRect(W, H, "top-right");
        expect(tr.y).toBe(m);
        expect(tr.x + tr.w).toBe(W - m);
    });

    it("snaps to the nearest corner and clamps dragging", () => {
        expect(nearestCorner(10, 10, 100, 100)).toBe("top-left");
        expect(nearestCorner(90, 10, 100, 100)).toBe("top-right");
        expect(nearestCorner(10, 90, 100, 100)).toBe("bottom-left");
        expect(nearestCorner(90, 90, 100, 100)).toBe("bottom-right");
        const r = draggedPipRect(-50, 5000, 1000, 500);
        expect(r.x).toBe(0);
        expect(r.y).toBe(500 - r.h);
        expect(pointInRect(r.x + 1, r.y + 1, r)).toBe(true);
        expect(pointInRect(r.x + r.w + 1, r.y, r)).toBe(false);
    });

    it("converts client to canvas coordinates", () => {
        const b = { left: 10, top: 20, width: 640, height: 360 };
        expect(clientToCanvas(330, 200, b, 1280, 720)).toEqual({
            x: 640,
            y: 360,
        });
        expect(clientToCanvas(1, 1, { ...b, width: 0 }, 1, 1)).toEqual({
            x: 0,
            y: 0,
        });
    });

    it("computes gradient lines", () => {
        expect(gradientLine(0, 100, 50)).toEqual([0, 25, 100, 25]);
        const [x0, y0, x1, y1] = gradientLine(90, 100, 50);
        expect(x0).toBeCloseTo(50);
        expect(y0).toBeCloseTo(0);
        expect(x1).toBeCloseTo(50);
        expect(y1).toBeCloseTo(50);
    });
});

describe("mask alpha", () => {
    it("soft-thresholds confidence", () => {
        expect(maskAlpha(0)).toBe(0);
        expect(maskAlpha(0.2)).toBe(0);
        expect(maskAlpha(0.5)).toBe(128);
        expect(maskAlpha(0.9)).toBe(255);
        const lut = buildMaskLut();
        expect(lut.length).toBe(256);
        expect(lut[0]).toBe(0);
        expect(lut[255]).toBe(255);
        for (let i = 1; i < 256; i++)
            expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
    });
});

describe("support and errors", () => {
    const env = {
        hasMediaDevices: true,
        hasGetUserMedia: true,
        hasGetDisplayMedia: true,
        hasMediaRecorder: true,
        hasCanvasCaptureStream: true,
        isSecureContext: true,
        mode: "screen-camera" as const,
    };

    it("detects unsupported browsers", () => {
        expect(checkRecorderSupport(env).supported).toBe(true);
        expect(
            checkRecorderSupport({ ...env, isSecureContext: false }).supported,
        ).toBe(false);
        expect(
            checkRecorderSupport({ ...env, hasMediaRecorder: false }).reason,
        ).toMatch(/cannot record/);
        expect(
            checkRecorderSupport({ ...env, hasGetDisplayMedia: false }).reason,
        ).toMatch(/Screen recording/);
        expect(
            checkRecorderSupport({
                ...env,
                hasGetDisplayMedia: false,
                mode: "camera",
            }).supported,
        ).toBe(true);
    });

    it("maps media errors to clear messages", () => {
        const e = (name: string) => ({ name, message: "x" });
        expect(mediaErrorMessage(e("NotAllowedError"), "camera")).toMatch(
            /denied/,
        );
        expect(mediaErrorMessage(e("NotAllowedError"), "screen")).toMatch(
            /cancelled/,
        );
        expect(mediaErrorMessage(e("NotFoundError"), "camera")).toMatch(
            /No camera was found/,
        );
        expect(mediaErrorMessage(e("NotReadableError"), "microphone")).toMatch(
            /in use/,
        );
        expect(mediaErrorMessage(new Error("weird"), "camera")).toBe(
            "Could not start your camera: weird",
        );
        expect(mediaErrorMessage(null, "screen")).toBe(
            "Could not start your screen.",
        );
    });

    it("has unique background presets", () => {
        const ids = BACKGROUND_PRESETS.map((p) => p.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).not.toContain("upload");
    });
});

describe("segmentation tuning", () => {
    it("detects software WebGL renderers", () => {
        expect(
            isSoftwareRenderer(
                "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))",
            ),
        ).toBe(true);
        expect(isSoftwareRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(
            true,
        );
        expect(isSoftwareRenderer("ANGLE (Apple, Apple M1, OpenGL 4.1)")).toBe(
            false,
        );
        expect(isSoftwareRenderer(null)).toBe(false);
    });

    it("throttles slow segmentation", () => {
        expect(segmentationInterval(0)).toBe(0);
        expect(segmentationInterval(NaN)).toBe(0);
        expect(segmentationInterval(10)).toBe(20);
        expect(segmentationInterval(1000)).toBe(250);
    });
});
