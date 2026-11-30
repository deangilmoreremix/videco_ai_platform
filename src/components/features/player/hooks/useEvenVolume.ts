import { useCallback, useEffect, useRef } from "react";

/**
 * Even volume may only run on videos served with CORS from our own storage:
 * routing non-CORS cross-origin media through Web Audio silences it, and a
 * forced crossOrigin attribute can stop such files loading at all. So it is
 * allowed only when the video's origin is the Supabase origin.
 */
export function evenVolumeAllowed(
    videoUrl: string | null | undefined,
    supabaseUrl: string | null | undefined = process.env
        .NEXT_PUBLIC_SUPABASE_URL,
): boolean {
    if (!videoUrl || !supabaseUrl) return false;
    try {
        const v = new URL(videoUrl);
        const s = new URL(supabaseUrl);
        if (v.protocol !== "https:" && v.protocol !== "http:") return false;
        return v.origin === s.origin;
    } catch {
        return false;
    }
}

/**
 * iPhone / iPad WebKit (every browser there). Routing the video through Web
 * Audio breaks lock-screen and background audio on iOS, so even volume is
 * off there. iPadOS reports a Mac user agent; touch points tell it apart.
 */
export function isAppleMobileWebKit(
    nav: {
        userAgent?: string;
        platform?: string;
        maxTouchPoints?: number;
    } | null = typeof navigator !== "undefined" ? navigator : null,
): boolean {
    if (!nav) return false;
    const ua = nav.userAgent || "";
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    const macLike = nav.platform === "MacIntel" || /Macintosh/.test(ua);
    return macLike && (nav.maxTouchPoints ?? 0) > 1;
}

/** Even volume can run for this URL in this browser. */
export function evenVolumeAvailable(
    videoUrl: string | null | undefined,
    nav?: Parameters<typeof isAppleMobileWebKit>[0],
): boolean {
    return evenVolumeAllowed(videoUrl) && !isAppleMobileWebKit(nav);
}

/** Gentle settings: tames loud parts, lifts the result back a little. */
export const EVEN_VOLUME_SETTINGS = {
    threshold: -24,
    knee: 6, // a soft 30 dB knee barely evened out a 26 dB swing in testing
    ratio: 4,
    attack: 0.003,
    release: 0.25,
    makeupGain: 1.2,
} as const;

type Graph = {
    el: HTMLVideoElement;
    ctx: AudioContext;
    source: MediaElementAudioSourceNode;
    compressor: DynamicsCompressorNode;
    gain: GainNode;
};

function audioContextCtor(): typeof AudioContext | null {
    if (typeof window === "undefined") return null;
    return (
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext ??
        null
    );
}

/** Resume a context in any state but running (suspended, iOS "interrupted"). */
export function resumeIfNeeded(
    ctx: BaseAudioContext & { resume?: () => Promise<void> },
) {
    const state = ctx.state as string;
    if (state !== "running" && state !== "closed") {
        ctx.resume?.().catch(() => undefined);
    }
}

/**
 * Evens out loud and quiet parts with a Web Audio compressor:
 * source -> DynamicsCompressor -> Gain -> destination.
 *
 * - Only for allowed URLs (see evenVolumeAllowed); otherwise Web Audio is
 *   never touched.
 * - The AudioContext is created on the first play (a user gesture).
 * - createMediaElementSource can run once per element, so the graph is kept
 *   and turning it off reconnects the source straight to the destination.
 */
export function useEvenVolume(
    videoEl: HTMLVideoElement | null,
    enabled: boolean,
    url: string | null | undefined,
) {
    const allowed = evenVolumeAvailable(url);
    const graphRef = useRef<Graph | null>(null);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;

    const route = useCallback((g: Graph, on: boolean) => {
        try {
            g.source.disconnect();
        } catch {
            // not connected yet
        }
        g.source.connect(on ? g.compressor : g.ctx.destination);
    }, []);

    const teardown = useCallback(() => {
        const g = graphRef.current;
        graphRef.current = null;
        if (g) g.ctx.close().catch(() => undefined);
    }, []);

    // Build (once per element) on a play while enabled; resume if suspended.
    const ensureGraph = useCallback(() => {
        if (!videoEl || !allowed) return;
        let g = graphRef.current;
        if (g && g.el !== videoEl) {
            teardown();
            g = null;
        }
        if (!g) {
            if (!enabledRef.current) return;
            const Ctor = audioContextCtor();
            if (!Ctor) return;
            try {
                const ctx = new Ctor();
                const source = ctx.createMediaElementSource(videoEl);
                const compressor = ctx.createDynamicsCompressor();
                const s = EVEN_VOLUME_SETTINGS;
                compressor.threshold.value = s.threshold;
                compressor.knee.value = s.knee;
                compressor.ratio.value = s.ratio;
                compressor.attack.value = s.attack;
                compressor.release.value = s.release;
                const gain = ctx.createGain();
                gain.gain.value = s.makeupGain;
                compressor.connect(gain);
                gain.connect(ctx.destination);
                g = { el: videoEl, ctx, source, compressor, gain };
                graphRef.current = g;
                // The browser may suspend or interrupt the context (another
                // app took audio, tab in background); get it back while the
                // video plays, or its sound stays silent.
                ctx.addEventListener("statechange", () => {
                    if (!videoEl.paused) resumeIfNeeded(ctx);
                });
                route(g, true);
            } catch (e) {
                console.warn("Even volume unavailable", e);
                return;
            }
        }
        resumeIfNeeded(g.ctx);
    }, [videoEl, allowed, route, teardown]);

    useEffect(() => {
        if (!videoEl || !allowed) return;
        // Unmuting is a user gesture too: a context left suspended or
        // "interrupted" (iOS) would otherwise keep the video silent.
        const onVolume = () => {
            const g = graphRef.current;
            if (g && !videoEl.muted) resumeIfNeeded(g.ctx);
        };
        videoEl.addEventListener("play", ensureGraph);
        videoEl.addEventListener("volumechange", onVolume);
        if (!videoEl.paused) ensureGraph();
        return () => {
            videoEl.removeEventListener("play", ensureGraph);
            videoEl.removeEventListener("volumechange", onVolume);
        };
    }, [videoEl, allowed, ensureGraph]);

    // Toggle without rebuilding.
    useEffect(() => {
        const g = graphRef.current;
        if (g) route(g, enabled && allowed);
        else if (enabled && videoEl && !videoEl.paused) ensureGraph();
    }, [enabled, allowed, route, videoEl, ensureGraph]);

    useEffect(() => teardown, [teardown]);

    return { allowed, active: allowed && enabled };
}
