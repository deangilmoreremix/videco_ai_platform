import { useEffect, useRef, useState } from "react";
import {
    SILENCE_LEVEL,
    computeRms,
    rmsToLevel,
    smoothLevel,
} from "src/lib/recording";

export interface MicLevel {
    /** 0-100 */
    level: number;
    /** Milliseconds the input has been below SILENCE_LEVEL. */
    silentForMs: number;
}

const UPDATE_INTERVAL_MS = 66;

/**
 * Live input level of an audio track via a Web Audio AnalyserNode. Analyses a
 * clone of the track so the meter keeps working while the original is muted
 * (track.enabled = false), which lets us warn "you're muted but talking".
 */
export function useMicLevel(track: MediaStreamTrack | null): MicLevel {
    const [state, setState] = useState<MicLevel>({ level: 0, silentForMs: 0 });
    const smoothed = useRef(0);

    useEffect(() => {
        smoothed.current = 0;
        setState({ level: 0, silentForMs: 0 });
        if (!track || typeof window === "undefined") return;
        const Ctx: typeof AudioContext =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
                .webkitAudioContext;
        if (!Ctx) return;

        let cancelled = false;
        let timer: ReturnType<typeof setInterval> | null = null;
        const clone = track.clone();
        clone.enabled = true;
        let ctx: AudioContext | null = null;
        try {
            ctx = new Ctx();
            const source = ctx.createMediaStreamSource(
                new MediaStream([clone]),
            );
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 1024;
            source.connect(analyser);
            const buf = new Float32Array(analyser.fftSize);
            let silentSince = performance.now();
            // Autoplay policies may start the context suspended.
            ctx.resume?.().catch(() => undefined);
            timer = setInterval(() => {
                if (cancelled) return;
                analyser.getFloatTimeDomainData(buf);
                const raw = rmsToLevel(computeRms(buf));
                smoothed.current = smoothLevel(smoothed.current, raw);
                const level = Math.round(smoothed.current);
                const now = performance.now();
                if (raw > SILENCE_LEVEL) silentSince = now;
                setState({ level, silentForMs: now - silentSince });
            }, UPDATE_INTERVAL_MS);
        } catch {
            // No meter is better than a crash.
        }

        return () => {
            cancelled = true;
            if (timer) clearInterval(timer);
            clone.stop();
            ctx?.close().catch(() => undefined);
        };
    }, [track]);

    return state;
}
