import { describe, expect, it } from "vitest";
import { isJobKind, PayloadError, validatePayload } from "../src/jobs";

const VID = "0f0e0d0c-0b0a-4908-8706-050403020100";

describe("validatePayload", () => {
    it("rejects unknown kinds and non-object payloads", () => {
        expect(isJobKind("personalized_intro")).toBe(true);
        expect(isJobKind("rm -rf")).toBe(false);
        expect(() => validatePayload("shell", {})).toThrow(PayloadError);
        expect(() => validatePayload("transcribe", null)).toThrow(/object/);
        expect(() => validatePayload("transcribe", [])).toThrow(/object/);
    });

    describe("personalized_intro", () => {
        it("applies defaults and normalises ids/website", () => {
            const p = validatePayload("personalized_intro", {
                video_id: VID.toUpperCase(),
                ai_video_id: 42,
                first_name: "  Ada\n",
                website: "acme.com/about",
            });
            expect(p).toMatchObject({
                video_id: VID,
                ai_video_id: "42",
                first_name: "Ada",
                greeting: "Hey",
                website: "https://acme.com/about",
                intro_sec: 3,
                fps: 30,
                caption_style: "line",
                use_captions: false,
            });
        });

        it.each([
            [{ first_name: "A" }, /video_id is required/],
            [{ video_id: "1", first_name: "A" }, /uuid/],
            [{ video_id: VID }, /first_name is required/],
            [{ video_id: VID, first_name: "x".repeat(81) }, /longer than 80/],
            [{ video_id: VID, first_name: "A", ai_video_id: "1; drop table" }, /positive integer/],
            [{ video_id: VID, first_name: "A", ai_video_id: -1 }, /positive integer/],
            [{ video_id: VID, first_name: "A", intro_sec: 99 }, /intro_sec/],
            [{ video_id: VID, first_name: "A", fps: 29.97 }, /integer/],
            [{ video_id: VID, first_name: "A", website: "javascript:alert(1)" }, /http or https/],
            [{ video_id: VID, first_name: "A", logo_url: "file:///etc/passwd" }, /http or https/],
            [{ video_id: VID, first_name: "A", background_image_url: "data:image/png;base64,AAA" }, /http or https/],
            [{ video_id: VID, first_name: "A", background_video_url: "https://u:p@x.com/a.mp4" }, /credentials/],
            [{ video_id: VID, first_name: "A", brand: { primary_color: "red", text_color: "#fff" } }, /hex/],
            [{ video_id: VID, first_name: "A", caption_style: "karaoke" }, /caption_style/],
            [{ video_id: VID, first_name: "A", use_captions: "yes" }, /boolean/],
            [{ video_id: VID, first_name: "A", website: `https://x.com/${"a".repeat(3000)}` }, /2048/],
        ])("rejects %j", (payload, msg) => {
            expect(() => validatePayload("personalized_intro", payload)).toThrow(msg);
        });

        it("bounds render size", () => {
            expect(() => validatePayload("personalized_intro", { video_id: VID, first_name: "A", width: 3840, height: 2160 })).toThrow(/width/);
        });

        it("rounds dimensions to even numbers", () => {
            const p = validatePayload("personalized_intro", { video_id: VID, first_name: "A", width: 1279, height: 719 });
            expect(p.width).toBe(1280);
            expect(p.height).toBe(720);
        });
    });

    it("website_capture requires an http(s) url", () => {
        expect(validatePayload("website_capture", { url: "example.com" }).url).toBe("https://example.com/");
        expect(() => validatePayload("website_capture", {})).toThrow(/url is required/);
        expect(() => validatePayload("website_capture", { url: "ftp://example.com" })).toThrow(/http/);
        expect(() => validatePayload("website_capture", { url: "https://x.com", width: 99999 })).toThrow(/width/);
    });

    it("transcribe allowlists models", () => {
        expect(validatePayload("transcribe", { video_id: VID })).toEqual({
            video_id: VID,
            language: undefined,
            model: undefined,
            save: true,
        });
        expect(() => validatePayload("transcribe", { video_id: VID, model: "large-v3" })).toThrow(/model/);
        expect(() => validatePayload("transcribe", { video_id: VID, model: "../../x" })).toThrow(/model/);
    });

    it("media_convert validates per operation", () => {
        expect(validatePayload("media_convert", { operation: "webm_to_mp4", video_id: VID, replace: true })).toMatchObject({
            operation: "webm_to_mp4",
            replace: true,
        });
        expect(() => validatePayload("media_convert", { operation: "webm_to_mp4" })).toThrow(/video_id or source_url/);
        expect(() =>
            validatePayload("media_convert", { operation: "webm_to_mp4", source_url: "https://x.com/a.webm", replace: true }),
        ).toThrow(/replace needs video_id/);
        expect(validatePayload("media_convert", { operation: "image_convert", source_url: "https://x.com/a.png" })).toMatchObject({
            format: "jpeg",
            quality: 85,
        });
        expect(() =>
            validatePayload("media_convert", { operation: "image_convert", source_url: "https://x.com/a.png", format: "svg" }),
        ).toThrow(/format/);
        expect(() => validatePayload("media_convert", { operation: "exec" })).toThrow(/operation/);
    });

    it("caps payload size", () => {
        expect(() =>
            validatePayload("transcribe", { video_id: VID, junk: "x".repeat(70000) }),
        ).toThrow(/too large/);
    });
});
