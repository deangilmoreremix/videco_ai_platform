import { useCallback, useEffect, useRef, useState } from "react";
import {
    ElapsedState,
    baseMimeType,
    elapsedMs,
    pickRecordingMimeType,
} from "src/lib/recording";

export type SessionState = "inactive" | "recording" | "paused";

export interface RecordingResult {
    blob: Blob;
    mimeType: string;
    durationMs: number;
}

interface Options {
    maxDurationMs: number;
    onComplete: (result: RecordingResult) => void;
    onError: (message: string) => void;
}

/** MediaRecorder lifecycle with pause-aware elapsed timer and auto-stop. */
export function useMediaRecorderSession({
    maxDurationMs,
    onComplete,
    onError,
}: Options) {
    const [state, setState] = useState<SessionState>("inactive");
    const [elapsed, setElapsed] = useState(0);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const clock = useRef<ElapsedState>({
        startedAt: null,
        pausedTotal: 0,
        pausedAt: null,
    });
    const discardRef = useRef(false);
    const callbacks = useRef({ onComplete, onError });
    callbacks.current = { onComplete, onError };

    const clearTimer = () => {
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = null;
    };

    const stop = useCallback(() => {
        const rec = recorderRef.current;
        if (rec && rec.state !== "inactive") {
            try {
                rec.requestData?.();
            } catch {
                // ignore
            }
            rec.stop();
        }
    }, []);

    const start = useCallback(
        (stream: MediaStream): boolean => {
            if (typeof MediaRecorder === "undefined") {
                callbacks.current.onError(
                    "This browser cannot record video (MediaRecorder is missing).",
                );
                return false;
            }
            const mimeType = pickRecordingMimeType(
                MediaRecorder.isTypeSupported?.bind(MediaRecorder),
            );
            let rec: MediaRecorder;
            try {
                rec = new MediaRecorder(stream, {
                    ...(mimeType ? { mimeType } : {}),
                    videoBitsPerSecond: 4_000_000,
                    audioBitsPerSecond: 128_000,
                });
            } catch (err) {
                callbacks.current.onError(
                    `Could not start recording: ${
                        (err as Error)?.message || "unsupported format"
                    }`,
                );
                return false;
            }
            chunksRef.current = [];
            discardRef.current = false;
            rec.ondataavailable = (e) => {
                if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
            };
            rec.onerror = (e) => {
                const err = (e as unknown as { error?: Error }).error;
                // A failed recording is discarded, never shown for review:
                // the stop event that follows must not report partial chunks
                // through onComplete on top of this error.
                discardRef.current = true;
                chunksRef.current = [];
                clearTimer();
                if (rec.state !== "inactive") {
                    try {
                        rec.stop();
                    } catch {
                        // already stopping
                    }
                }
                callbacks.current.onError(
                    `Recording failed${
                        err?.message ? `: ${err.message}` : "."
                    }`,
                );
            };
            rec.onstop = () => {
                clearTimer();
                const duration = elapsedMs(clock.current, performance.now());
                recorderRef.current = null;
                setState("inactive");
                if (discardRef.current) return;
                const type = baseMimeType(rec.mimeType || mimeType);
                const blob = new Blob(chunksRef.current, { type });
                chunksRef.current = [];
                if (!blob.size) {
                    callbacks.current.onError(
                        "The recording is empty. Please try again.",
                    );
                    return;
                }
                callbacks.current.onComplete({
                    blob,
                    mimeType: type,
                    durationMs: duration,
                });
            };
            try {
                rec.start(1000);
            } catch (err) {
                callbacks.current.onError(
                    `Could not start recording: ${(err as Error)?.message}`,
                );
                return false;
            }
            recorderRef.current = rec;
            clock.current = {
                startedAt: performance.now(),
                pausedTotal: 0,
                pausedAt: null,
            };
            setElapsed(0);
            setState("recording");
            clearTimer();
            timerRef.current = setInterval(() => {
                const ms = elapsedMs(clock.current, performance.now());
                setElapsed(ms);
                if (ms >= maxDurationMs) stop();
            }, 250);
            return true;
        },
        [maxDurationMs, stop],
    );

    const pause = useCallback(() => {
        const rec = recorderRef.current;
        if (!rec || rec.state !== "recording") return;
        rec.pause();
        clock.current.pausedAt = performance.now();
        setState("paused");
    }, []);

    const resume = useCallback(() => {
        const rec = recorderRef.current;
        if (!rec || rec.state !== "paused") return;
        rec.resume();
        const c = clock.current;
        if (c.pausedAt != null) {
            c.pausedTotal += performance.now() - c.pausedAt;
            c.pausedAt = null;
        }
        setState("recording");
    }, []);

    /** Stops without producing a result (used on unmount). */
    const discard = useCallback(() => {
        discardRef.current = true;
        clearTimer();
        const rec = recorderRef.current;
        if (rec && rec.state !== "inactive") {
            try {
                rec.stop();
            } catch {
                // ignore
            }
        }
        recorderRef.current = null;
        chunksRef.current = [];
    }, []);

    useEffect(() => discard, [discard]);

    return { state, elapsed, start, pause, resume, stop, discard };
}
