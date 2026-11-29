/**
 * @jest-environment node
 */
import {
    BG_REMOVAL_MAX_BYTES,
    backgroundRemovalErrorMessage,
    canRemoveBackground,
} from "src/lib/backgroundRemoval";

const file = (type: string, size = 10) =>
    ({ type, size, name: "x" } as unknown as File);

describe("canRemoveBackground", () => {
    it("accepts supported image types", () => {
        for (const t of [
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/webp",
        ]) {
            expect(canRemoveBackground(file(t))).toBe(true);
        }
    });
    it("rejects other types and oversized files", () => {
        expect(canRemoveBackground(file("image/gif"))).toBe(false);
        expect(canRemoveBackground(file("image/heic"))).toBe(false);
        expect(canRemoveBackground(file("video/mp4"))).toBe(false);
        expect(
            canRemoveBackground(file("image/png", BG_REMOVAL_MAX_BYTES + 1)),
        ).toBe(false);
    });
});

describe("backgroundRemovalErrorMessage", () => {
    it("explains known error codes", () => {
        expect(
            backgroundRemovalErrorMessage({ code: "image-too-large" }),
        ).toMatch(/too large/);
        expect(
            backgroundRemovalErrorMessage({ code: "model-load-failed" }),
        ).toMatch(/download/);
    });
    it("has a generic fallback", () => {
        expect(backgroundRemovalErrorMessage(new Error("boom"))).toBe(
            "Background removal failed.",
        );
    });
});
