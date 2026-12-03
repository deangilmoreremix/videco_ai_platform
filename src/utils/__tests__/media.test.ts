/**
 * @jest-environment node
 */
import { getGifPreviewUrl } from "src/utils/media";

const DEFAULT = "/default_thumb.png";

describe("getGifPreviewUrl", () => {
    it("falls back to the default thumbnail for empty values", () => {
        expect(getGifPreviewUrl(null)).toBe(DEFAULT);
        expect(getGifPreviewUrl(undefined)).toBe(DEFAULT);
        expect(getGifPreviewUrl("")).toBe(DEFAULT);
        expect(getGifPreviewUrl("   ")).toBe(DEFAULT);
    });

    it("keeps the default for the stored default thumbnail", () => {
        expect(getGifPreviewUrl("/default_thumb.png")).toBe(DEFAULT);
    });

    it("never uses a video file as an image", () => {
        expect(getGifPreviewUrl("https://cdn.example.com/a/video.mp4")).toBe(
            DEFAULT,
        );
        expect(getGifPreviewUrl("user-uploads/u1/clip.webm")).toBe(DEFAULT);
        // Other URL schemes are not storage paths.
        expect(getGifPreviewUrl("javascript:alert(1).png")).toBe(DEFAULT);
    });

    it.each([
        "https://cdn.example.com/thumbs/a.png",
        "https://cdn.example.com/thumbs/a.gif",
        "https://cdn.example.com/thumbs/a.webp",
        "https://cdn.example.com/thumbs/a.JPG?width=300",
        "http://cdn.example.com/thumbs/a.jpeg",
    ])("returns the http(s) image %s unchanged", (url) => {
        expect(getGifPreviewUrl(url)).toBe(url);
    });

    it("turns a storage image path into a public storage URL", () => {
        expect(getGifPreviewUrl("user-uploads/u1/thumb.png")).toBe(
            "https://example.supabase.co/storage/v1/object/public/user-uploads/u1/thumb.png",
        );
    });

    it("puts a path without a bucket in the default bucket", () => {
        // normalizeMediaUrl only reads the first segment as a bucket when it
        // has a "-" (bucket names like user-uploads); otherwise user-uploads.
        expect(getGifPreviewUrl("u1/thumb.png")).toBe(
            "https://example.supabase.co/storage/v1/object/public/user-uploads/u1/thumb.png",
        );
        expect(getGifPreviewUrl("thumb.png")).toBe(
            "https://example.supabase.co/storage/v1/object/public/user-uploads/thumb.png",
        );
        expect(getGifPreviewUrl("my-folder/thumb.png")).toBe(
            "https://example.supabase.co/storage/v1/object/public/my-folder/thumb.png",
        );
    });

    it("is idempotent (callers may pass an already resolved URL)", () => {
        const once = getGifPreviewUrl("user-uploads/u1/thumb.gif");
        expect(getGifPreviewUrl(once)).toBe(once);
        expect(getGifPreviewUrl(getGifPreviewUrl(null))).toBe(DEFAULT);
    });
});
