/** @jest-environment node */
import { stripLottieExpressions } from "../components/LottieSticker";
import { safeBundledAssetUrl } from "../safe-url";
import {
    sanitizeEditedVideoProps,
    sanitizeViewerOverlayConfig,
    sanitizeViewerOverlayProps,
} from "../sanitize";

describe("sanitizeViewerOverlayConfig", () => {
    it("rejects non-objects", () => {
        expect(sanitizeViewerOverlayConfig(null)).toBeNull();
        expect(sanitizeViewerOverlayConfig("x")).toBeNull();
        expect(sanitizeViewerOverlayConfig([1])).toBeNull();
    });

    it("clamps numbers and whitelists positions", () => {
        const out = sanitizeViewerOverlayConfig({
            greeting: {
                template: "  Hi |FNAME|!\u0000 ",
                fallbackName: "<b>",
                startSec: -5,
                durationSec: 9999,
                position: "middle-ish",
            },
            logo: {
                url: "https://cdn.test/logo.png",
                position: "center",
                sizePct: 500,
            },
            stickers: [
                {
                    id: "a",
                    lottieUrl: "/lottie/wave.json",
                    startSec: "3",
                    durationSec: 0.1,
                    position: "top",
                    sizePct: 1,
                },
            ],
            brand: { primaryColor: "red", textColor: "#FFF" },
        });
        expect(out.greeting).toEqual({
            template: "Hi |FNAME|!",
            startSec: 0,
            durationSec: 600,
            position: "top",
        });
        expect(out.logo).toEqual({
            url: "https://cdn.test/logo.png",
            position: "top-right",
            sizePct: 50,
        });
        expect(out.stickers).toEqual([
            {
                id: "a",
                lottieUrl: "/lottie/wave.json",
                startSec: 3,
                durationSec: 0.5,
                position: "top",
                sizePct: 3,
            },
        ]);
        expect(out.brand).toEqual({
            primaryColor: "#05405A",
            textColor: "#FFF",
        });
        expect(out.version).toBe(1);
    });

    it("drops bad URLs, data: and javascript:", () => {
        const out = sanitizeViewerOverlayConfig({
            logo: {
                url: "javascript:alert(1)",
                position: "top-left",
                sizePct: 10,
            },
            stickers: [
                { id: "1", lottieUrl: "data:application/json,{}" },
                { id: "2", lottieUrl: "javascript:alert(1)" },
                { id: "3", lottieUrl: "/lottie/../../etc/passwd" },
                { id: "4", lottieUrl: "/other/wave.json" },
                { id: "5", lottieUrl: "blob:https://x.test/1" },
                { id: "6", lottieUrl: "https://cdn.test/s.json" },
            ],
        });
        expect(out.logo).toBeNull();
        // Remote Lottie files are refused too (lottie-web can eval them).
        expect(out.stickers).toEqual([]);
        expect(
            sanitizeViewerOverlayConfig({
                stickers: [{ id: "ok", lottieUrl: "/lottie/wave.json" }],
            }).stickers.map((s) => s.lottieUrl),
        ).toEqual(["/lottie/wave.json"]);
        expect(
            sanitizeViewerOverlayConfig({
                logo: { url: "data:image/png;base64,AAAA" },
            }).logo,
        ).toBeNull();
    });

    it("caps stickers at 10, the template at 80 and fixes ids", () => {
        const out = sanitizeViewerOverlayConfig({
            greeting: { template: "x".repeat(200) },
            stickers: Array.from({ length: 15 }, () => ({
                id: "same",
                lottieUrl: "/lottie/arrow.json",
            })),
        });
        expect(out.greeting.template).toHaveLength(80);
        expect(out.stickers).toHaveLength(10);
        expect(new Set(out.stickers.map((s) => s.id)).size).toBe(10);
        // Empty template: no greeting.
        expect(
            sanitizeViewerOverlayConfig({ greeting: { template: "   " } })
                .greeting,
        ).toBeNull();
    });
});

describe("bundled-only sticker URLs", () => {
    it("accepts the app's own /lottie files and nothing else", () => {
        const o = "https://app.test";
        expect(safeBundledAssetUrl("/lottie/wave.json", o)).toBe(
            "https://app.test/lottie/wave.json",
        );
        expect(
            safeBundledAssetUrl("https://app.test/lottie/wave.json", o),
        ).toBe("https://app.test/lottie/wave.json");
        expect(
            safeBundledAssetUrl("https://evil.test/lottie/wave.json", o),
        ).toBeUndefined();
        expect(
            safeBundledAssetUrl("https://app.test/uploads/x.json", o),
        ).toBeUndefined();
        expect(
            safeBundledAssetUrl("https://app.test/lottie/../x.json", o),
        ).toBeUndefined();
        expect(
            safeBundledAssetUrl("https://app.test/lottie/w.json?x=1", o),
        ).toBeUndefined();
        expect(
            safeBundledAssetUrl("https://app.test.evil/lottie/w.json", o),
        ).toBeUndefined();
        expect(
            safeBundledAssetUrl("/lottie/wave.json", undefined),
        ).toBeUndefined();
    });

    it("applies to EditedVideo stickers", () => {
        const sticker = (lottieUrl: string) => ({
            lottieUrl,
            startSec: 0,
            durationSec: 1,
            position: "center" as const,
            sizePct: 10,
        });
        const out = sanitizeEditedVideoProps({
            clips: [
                { src: "https://x.test/a.mp4", trimStartSec: 0, trimEndSec: 1 },
            ],
            overlays: [
                sticker("/lottie/arrow.json"),
                sticker("https://app.test/lottie/wave.json"),
                sticker("https://cdn.evil/anim.json"),
            ],
            assetOrigin: "https://app.test",
            width: 640,
            height: 360,
            fps: 30,
        });
        expect(out.overlays.map((o) => o.lottieUrl)).toEqual([
            "https://app.test/lottie/arrow.json",
            "https://app.test/lottie/wave.json",
        ]);
    });
});

describe("stripLottieExpressions", () => {
    it("removes string x keys only", () => {
        const data = {
            layers: [
                {
                    ks: { p: { a: 0, k: [1, 2], x: "eval('pwn')" } },
                    x: { a: 0, k: 5 },
                },
            ],
        };
        stripLottieExpressions(data);
        expect(data.layers[0].ks.p).toEqual({ a: 0, k: [1, 2] });
        expect(data.layers[0].x).toEqual({ a: 0, k: 5 });
    });
});

describe("sanitizeViewerOverlayProps", () => {
    it("resolves bundled stickers and re-cleans personalization", () => {
        const out = sanitizeViewerOverlayProps({
            version: 1,
            stickers: [
                {
                    id: "w",
                    lottieUrl: "/lottie/wave.json",
                    startSec: 0,
                    durationSec: 2,
                    position: "center",
                    sizePct: 10,
                },
            ],
            personalization: { fname: "<script>", company: "Acme" },
            assetOrigin: "https://app.test",
            width: 0,
            height: 99999,
            fps: 30,
            durationInFrames: 0,
        });
        expect(out.stickers[0].lottieUrl).toBe(
            "https://app.test/lottie/wave.json",
        );
        expect(out.personalization).toEqual({ company: "Acme" });
        expect(out.width).toBe(1280);
        expect(out.height).toBe(7680);
        expect(out.durationInFrames).toBe(1);
    });

    it("is idempotent (calculateMetadata output is sanitized again)", () => {
        const props = {
            version: 1 as const,
            greeting: {
                template: "Hi |FNAME|",
                startSec: 0,
                durationSec: 2,
                position: "top" as const,
            },
            stickers: [
                {
                    id: "w",
                    lottieUrl: "/lottie/wave.json",
                    startSec: 0,
                    durationSec: 2,
                    position: "center" as const,
                    sizePct: 10,
                },
                {
                    id: "x",
                    lottieUrl: "https://evil.test/lottie/wave.json",
                    startSec: 0,
                    durationSec: 2,
                    position: "center" as const,
                    sizePct: 10,
                },
            ],
            personalization: { fname: "Alex" },
            assetOrigin: "https://app.test",
            width: 640,
            height: 360,
            fps: 30,
            durationInFrames: 60,
        };
        const once = sanitizeViewerOverlayProps(props);
        expect(once.stickers.map((s) => s.lottieUrl)).toEqual([
            "https://app.test/lottie/wave.json",
        ]);
        expect(sanitizeViewerOverlayProps(once)).toEqual(once);
    });

    it("drops bundled stickers without a safe origin", () => {
        const out = sanitizeViewerOverlayProps({
            version: 1,
            stickers: [
                {
                    id: "w",
                    lottieUrl: "/lottie/wave.json",
                    startSec: 0,
                    durationSec: 2,
                    position: "center",
                    sizePct: 10,
                },
            ],
            assetOrigin: "javascript:alert(1)",
            width: 1280,
            height: 720,
            fps: 30,
            durationInFrames: 90,
        });
        expect(out.stickers).toEqual([]);
        expect(out.durationInFrames).toBe(90);
    });
});
