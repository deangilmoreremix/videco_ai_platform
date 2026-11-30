/**
 * @jest-environment node
 */
import {
    DEFAULT_ADJUSTMENTS,
    aspectRatioOf,
    buildFilterString,
    centeredCrop,
    clampRect,
    editedFileName,
    fitAspectInRect,
    hasTransparency,
    moveRect,
    outputFormat,
    outputSize,
    resizeRect,
    rotatedSize,
    rotationDelta,
    sharpenKernel,
    textLayerBox,
} from "src/lib/imageEditing";

const bounds = { width: 1000, height: 800 };
const ratio = (r: { width: number; height: number }) => r.width / r.height;
const inside = (r: { x: number; y: number; width: number; height: number }) =>
    r.x >= -1e-9 &&
    r.y >= -1e-9 &&
    r.x + r.width <= bounds.width + 1e-9 &&
    r.y + r.height <= bounds.height + 1e-9;

describe("centeredCrop", () => {
    it("returns the full image for free aspect", () => {
        expect(centeredCrop(bounds, null)).toEqual({
            x: 0,
            y: 0,
            width: 1000,
            height: 800,
        });
    });
    it("fits 16:9 by width and centres vertically", () => {
        const r = centeredCrop(bounds, 16 / 9);
        expect(r.width).toBe(1000);
        expect(r.height).toBeCloseTo(562.5);
        expect(r.y).toBeCloseTo((800 - 562.5) / 2);
    });
    it("fits 9:16 by height and centres horizontally", () => {
        const r = centeredCrop(bounds, aspectRatioOf("9:16"));
        expect(r.height).toBe(800);
        expect(r.width).toBeCloseTo(450);
        expect(r.x).toBeCloseTo(275);
    });
});

describe("clampRect / moveRect", () => {
    it("shrinks oversize rects and pulls them inside", () => {
        expect(
            clampRect({ x: -50, y: 700, width: 2000, height: 300 }, bounds),
        ).toEqual({ x: 0, y: 500, width: 1000, height: 300 });
    });
    it("enforces a minimum size", () => {
        const r = clampRect({ x: 10, y: 10, width: 2, height: 2 }, bounds);
        expect(r.width).toBe(16);
        expect(r.height).toBe(16);
    });
    it("moves without resizing and stops at edges", () => {
        const r = moveRect(
            { x: 900, y: 0, width: 100, height: 100 },
            50,
            -20,
            bounds,
        );
        expect(r).toEqual({ x: 900, y: 0, width: 100, height: 100 });
        expect(
            moveRect({ x: 100, y: 100, width: 50, height: 50 }, 10, 20, bounds),
        ).toEqual({ x: 110, y: 120, width: 50, height: 50 });
    });
});

describe("fitAspectInRect", () => {
    it("keeps the centre and the requested ratio", () => {
        const r = fitAspectInRect(
            { x: 100, y: 100, width: 400, height: 400 },
            16 / 9,
            bounds,
        );
        expect(ratio(r)).toBeCloseTo(16 / 9);
        expect(r.x + r.width / 2).toBeCloseTo(300);
        expect(r.y + r.height / 2).toBeCloseTo(300);
    });
});

describe("resizeRect", () => {
    const start = { x: 200, y: 200, width: 320, height: 180 };
    it("free resize moves only the dragged edges", () => {
        expect(resizeRect(start, "se", 30, 40, null, bounds)).toEqual({
            x: 200,
            y: 200,
            width: 350,
            height: 220,
        });
        expect(resizeRect(start, "w", -50, 99, null, bounds)).toEqual({
            x: 150,
            y: 200,
            width: 370,
            height: 180,
        });
    });
    it("respects the minimum size", () => {
        const r = resizeRect(start, "nw", 1000, 1000, null, bounds);
        expect(r.width).toBe(16);
        expect(r.height).toBe(16);
    });
    it("locks aspect on corner drags, anchoring the opposite corner", () => {
        const r = resizeRect(start, "nw", -160, -10, 16 / 9, bounds);
        expect(ratio(r)).toBeCloseTo(16 / 9);
        expect(r.x + r.width).toBeCloseTo(520);
        expect(r.y + r.height).toBeCloseTo(380);
        expect(r.width).toBeCloseTo(480);
    });
    it("locks aspect on edge drags around the centre", () => {
        const r = resizeRect(start, "e", 160, 0, 16 / 9, bounds);
        expect(r.x).toBe(200);
        expect(r.width).toBeCloseTo(480);
        expect(r.height).toBeCloseTo(270);
        expect(r.y + r.height / 2).toBeCloseTo(290);
    });
    it("never leaves bounds and keeps the ratio when hitting edges", () => {
        for (const h of ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const) {
            const r = resizeRect(start, h, 5000, 5000, 16 / 9, bounds);
            const r2 = resizeRect(start, h, -5000, -5000, 16 / 9, bounds);
            for (const x of [r, r2]) {
                expect(inside(x)).toBe(true);
                expect(ratio(x)).toBeCloseTo(16 / 9, 5);
            }
        }
    });
});

describe("sizes", () => {
    it("swaps dimensions on quarter turns", () => {
        const s = { width: 400, height: 300 };
        expect(rotatedSize(s, 90)).toEqual({ width: 300, height: 400 });
        expect(rotatedSize(s, 180)).toEqual(s);
        expect(rotatedSize(s, 270)).toEqual({ width: 300, height: 400 });
        expect(rotatedSize(s, -90)).toEqual({ width: 300, height: 400 });
    });
    it("scales down to max width keeping aspect, never up", () => {
        expect(outputSize({ width: 1920, height: 1080 }, 1280)).toEqual({
            width: 1280,
            height: 720,
        });
        expect(outputSize({ width: 800, height: 450 }, 1280)).toEqual({
            width: 800,
            height: 450,
        });
        expect(outputSize({ width: 999.6, height: 0.2 }, null)).toEqual({
            width: 1000,
            height: 1,
        });
    });
});

describe("buildFilterString", () => {
    it("is 'none' for defaults", () => {
        expect(buildFilterString(DEFAULT_ADJUSTMENTS)).toBe("none");
    });
    it("emits only changed filters, in order, with scaled blur", () => {
        expect(
            buildFilterString(
                {
                    brightness: 120,
                    contrast: 90,
                    saturation: 0,
                    grayscale: 50,
                    blur: 4,
                    sharpen: 1,
                },
                0.5,
            ),
        ).toBe(
            "brightness(120%) contrast(90%) saturate(0%) grayscale(50%) blur(2px)",
        );
    });
    it("sharpen kernel sums to 1", () => {
        const k = sharpenKernel(0.7);
        expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
        expect(k[4]).toBeCloseTo(3.8);
    });
});

describe("text layers", () => {
    it("centres the box on the layer position, with pill padding", () => {
        const layer = {
            id: "a",
            text: "Hi",
            x: 0.5,
            y: 0.5,
            fontSize: 100,
            color: "#fff",
            bold: true,
            background: "#000",
        };
        const box = textLayerBox(layer, 200, { width: 1000, height: 500 });
        expect(box.width).toBeCloseTo(290);
        expect(box.height).toBeCloseTo(170);
        expect(box.x + box.width / 2).toBeCloseTo(500);
        expect(box.y + box.height / 2).toBeCloseTo(250);
    });
});

describe("output", () => {
    it("detects transparency", () => {
        expect(hasTransparency([1, 2, 3, 255, 4, 5, 6, 255])).toBe(false);
        expect(hasTransparency([1, 2, 3, 255, 4, 5, 6, 254])).toBe(true);
    });
    it("uses PNG for transparency else JPEG 0.9", () => {
        expect(outputFormat(true)).toEqual({ type: "image/png", ext: "png" });
        expect(outputFormat(false)).toEqual({
            type: "image/jpeg",
            quality: 0.9,
            ext: "jpg",
        });
    });
    it("builds safe edited file names", () => {
        expect(editedFileName("My Photo.final.PNG", "jpg")).toBe(
            "my-photo-final-edited.jpg",
        );
        expect(editedFileName("x-edited.jpg", "png")).toBe("x-edited.png");
        expect(editedFileName(undefined, "png")).toBe("image-edited.png");
    });
});

describe("rotationDelta", () => {
    // 2x2 matrices for the canvas transform: on-screen = Flip * Rot(theta)
    type M = [number, number, number, number];
    const mul = (a: M, b: M): M =>
        [
            a[0] * b[0] + a[1] * b[2],
            a[0] * b[1] + a[1] * b[3],
            a[2] * b[0] + a[3] * b[2],
            a[2] * b[1] + a[3] * b[3],
        ].map((x) => x + 0) as M; // normalise -0
    const rot = (deg: number): M => {
        const r = (deg * Math.PI) / 180;
        const c = Math.round(Math.cos(r));
        const s = Math.round(Math.sin(r));
        return [c, -s, s, c];
    };
    const flip = (h: boolean, v: boolean): M => [h ? -1 : 1, 0, 0, v ? -1 : 1];
    const screen = (theta: number, h: boolean, v: boolean) =>
        mul(flip(h, v), rot(theta));

    it("rotating right always turns the on-screen image right", () => {
        for (const h of [false, true]) {
            for (const v of [false, true]) {
                for (const theta of [0, 90, 180, 270]) {
                    for (const click of [90, -90]) {
                        const expected = mul(rot(click), screen(theta, h, v));
                        const next = theta + rotationDelta(click, h, v);
                        expect(screen(next, h, v)).toEqual(expected);
                    }
                }
            }
        }
    });
    it("only negates with exactly one flip", () => {
        expect(rotationDelta(90, false, false)).toBe(90);
        expect(rotationDelta(90, true, false)).toBe(-90);
        expect(rotationDelta(90, false, true)).toBe(-90);
        expect(rotationDelta(90, true, true)).toBe(90);
    });
});
