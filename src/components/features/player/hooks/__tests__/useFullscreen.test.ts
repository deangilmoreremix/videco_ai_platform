import { fullscreenSupported } from "../useFullscreen";

describe("fullscreenSupported", () => {
    const video = () => document.createElement("video");
    it("uses the document's fullscreen flags", () => {
        expect(
            fullscreenSupported({ fullscreenEnabled: true } as Document, null),
        ).toBe(true);
        expect(
            fullscreenSupported(
                { webkitFullscreenEnabled: true } as unknown as Document,
                null,
            ),
        ).toBe(true);
        // In an iframe without allowfullscreen the flag is false.
        expect(
            fullscreenSupported(
                { fullscreenEnabled: false } as Document,
                video(),
            ),
        ).toBe(false);
        expect(fullscreenSupported(null, null)).toBe(false);
    });
    it("falls back to the iOS video fullscreen", () => {
        const v = video() as HTMLVideoElement & {
            webkitEnterFullscreen?: () => void;
        };
        v.webkitEnterFullscreen = () => undefined;
        expect(
            fullscreenSupported({ fullscreenEnabled: false } as Document, v),
        ).toBe(true);
    });
});
