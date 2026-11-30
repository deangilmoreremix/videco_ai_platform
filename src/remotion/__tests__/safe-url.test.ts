/** @jest-environment node */
import { safeAssetUrl, safeHttpUrl } from "../safe-url";
import { sanitizeEditedVideoProps } from "../sanitize";

describe("safe URLs at the composition boundary", () => {
    it("only lets absolute http(s) through", () => {
        expect(safeHttpUrl("https://x.test/a.mp4")).toBe(
            "https://x.test/a.mp4",
        );
        expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
        expect(safeHttpUrl("data:video/mp4;base64,AAAA")).toBeUndefined();
        expect(safeHttpUrl("blob:https://x.test/123")).toBeUndefined();
        expect(safeHttpUrl("/lottie/wave.json")).toBeUndefined();
        expect(safeHttpUrl(42)).toBeUndefined();
    });

    it("resolves bundled stickers only against an app origin", () => {
        expect(safeAssetUrl("/lottie/wave.json", "https://app.test")).toBe(
            "https://app.test/lottie/wave.json",
        );
        // node: no window origin
        expect(safeAssetUrl("/lottie/wave.json")).toBeUndefined();
        expect(
            safeAssetUrl("/other/x.json", "https://app.test"),
        ).toBeUndefined();
        expect(
            safeAssetUrl("/lottie/../x.json", "https://app.test"),
        ).toBeUndefined();
    });

    it("drops bad clips, logo and stickers", () => {
        const out = sanitizeEditedVideoProps({
            clips: [
                { src: "https://x.test/a.mp4", trimStartSec: 0, trimEndSec: 1 },
                {
                    src: "blob:https://x.test/1",
                    trimStartSec: 0,
                    trimEndSec: 1,
                },
            ],
            logo: { url: "javascript:x", position: "top-left", sizePct: 10 },
            overlays: [
                {
                    lottieUrl: "/lottie/arrow.json",
                    startSec: 0,
                    durationSec: 1,
                    position: "center",
                    sizePct: 10,
                },
                {
                    lottieUrl: "data:application/json,{}",
                    startSec: 0,
                    durationSec: 1,
                    position: "center",
                    sizePct: 10,
                },
            ],
            assetOrigin: "https://app.test",
            width: 640,
            height: 360,
            fps: 30,
        });
        expect(out.clips.map((c) => c.src)).toEqual(["https://x.test/a.mp4"]);
        expect(out.captionsSrc).toBe("https://x.test/a.mp4");
        expect(out.logo).toBeUndefined();
        expect(out.overlays?.map((o) => o.lottieUrl)).toEqual([
            "https://app.test/lottie/arrow.json",
        ]);
    });
});
