import { evenVolumeAllowed } from "../useEvenVolume";

const SUPA = "https://abc.supabase.co";

describe("evenVolumeAllowed", () => {
    it("allows only videos on the Supabase origin", () => {
        expect(
            evenVolumeAllowed(
                `${SUPA}/storage/v1/object/public/videos/a.mp4`,
                SUPA,
            ),
        ).toBe(true);
        expect(evenVolumeAllowed(`${SUPA}/x.mp4?token=1`, `${SUPA}/`)).toBe(
            true,
        );
    });

    it("rejects other origins, schemes and bad input", () => {
        expect(
            evenVolumeAllowed("https://www.youtube.com/watch?v=x", SUPA),
        ).toBe(false);
        expect(
            evenVolumeAllowed("https://videco.s3.amazonaws.com/a.mp4", SUPA),
        ).toBe(false);
        // Same host, different port or scheme is a different origin.
        expect(evenVolumeAllowed("http://abc.supabase.co/a.mp4", SUPA)).toBe(
            false,
        );
        expect(
            evenVolumeAllowed("https://abc.supabase.co:8443/a.mp4", SUPA),
        ).toBe(false);
        // Look-alike hosts.
        expect(
            evenVolumeAllowed("https://abc.supabase.co.evil.com/a.mp4", SUPA),
        ).toBe(false);
        expect(evenVolumeAllowed("blob:https://abc.supabase.co/1", SUPA)).toBe(
            false,
        );
        expect(evenVolumeAllowed("/relative.mp4", SUPA)).toBe(false);
        expect(evenVolumeAllowed("", SUPA)).toBe(false);
        expect(evenVolumeAllowed(null, SUPA)).toBe(false);
        expect(evenVolumeAllowed(`${SUPA}/a.mp4`, "")).toBe(false);
        expect(evenVolumeAllowed(`${SUPA}/a.mp4`, "not a url")).toBe(false);
    });

    it("defaults to NEXT_PUBLIC_SUPABASE_URL", () => {
        const env = process.env.NEXT_PUBLIC_SUPABASE_URL as string;
        expect(evenVolumeAllowed(`${new URL(env).origin}/v.mp4`)).toBe(true);
        expect(evenVolumeAllowed("https://elsewhere.example/v.mp4")).toBe(
            false,
        );
    });
});

import {
    evenVolumeAvailable,
    isAppleMobileWebKit,
    resumeIfNeeded,
} from "../useEvenVolume";

describe("isAppleMobileWebKit", () => {
    it("detects iPhone, iPod and iPad, including iPadOS desktop mode", () => {
        expect(
            isAppleMobileWebKit({
                userAgent:
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120 Mobile/15E148",
            }),
        ).toBe(true);
        expect(
            isAppleMobileWebKit({
                userAgent: "Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)",
            }),
        ).toBe(true);
        expect(
            isAppleMobileWebKit({
                userAgent:
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
                platform: "MacIntel",
                maxTouchPoints: 5,
            }),
        ).toBe(true);
    });

    it("leaves desktop Mac, Android and Windows alone", () => {
        expect(
            isAppleMobileWebKit({
                userAgent:
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
                platform: "MacIntel",
                maxTouchPoints: 0,
            }),
        ).toBe(false);
        expect(
            isAppleMobileWebKit({
                userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)",
                maxTouchPoints: 5,
            }),
        ).toBe(false);
        expect(
            isAppleMobileWebKit({
                userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                platform: "Win32",
            }),
        ).toBe(false);
        expect(isAppleMobileWebKit(null)).toBe(false);
    });

    it("evenVolumeAvailable needs the storage origin and a non-iOS browser", () => {
        const supa = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL as string)
            .origin;
        const url = `${supa}/v.mp4`;
        expect(
            evenVolumeAvailable(url, {
                userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
            }),
        ).toBe(true);
        expect(
            evenVolumeAvailable(url, {
                userAgent:
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
            }),
        ).toBe(false);
        expect(
            evenVolumeAvailable("https://other.example/v.mp4", {
                userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
            }),
        ).toBe(false);
    });
});

describe("resumeIfNeeded", () => {
    it.each([
        ["suspended", 1],
        ["interrupted", 1],
        ["running", 0],
        ["closed", 0],
    ])("state %s -> %i resume calls", (state, calls) => {
        const resume = jest.fn(() => Promise.resolve());
        resumeIfNeeded({ state, resume } as unknown as AudioContext);
        expect(resume).toHaveBeenCalledTimes(calls);
    });
});
