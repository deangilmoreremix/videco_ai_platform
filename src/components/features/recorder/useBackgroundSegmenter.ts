import { useCallback, useEffect, useRef, useState } from "react";
import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import type { SegmenterDelegate } from "./segmenter";

export type SegmenterStatus = "idle" | "loading" | "ready" | "error";

export interface BackgroundSegmenterState {
    status: SegmenterStatus;
    delegate: SegmenterDelegate | null;
    error: string | null;
    segmenter: ImageSegmenter | null;
    /** Call when segmentation fails at runtime; retries once on CPU. */
    reportFailure: (err: unknown) => void;
}

const describe = (err: unknown): string => {
    // A failed <script>/fetch of the WASM or model surfaces as a bare Event.
    if (typeof Event !== "undefined" && err instanceof Event) {
        return "the background model could not be downloaded";
    }
    return (err as Error)?.message || String(err || "unknown error");
};

/**
 * Loads the MediaPipe selfie segmenter the first time `wanted` becomes true
 * and keeps it until unmount (it is expensive to create).
 */
export function useBackgroundSegmenter(
    wanted: boolean,
): BackgroundSegmenterState {
    const [status, setStatus] = useState<SegmenterStatus>("idle");
    const [delegate, setDelegate] = useState<SegmenterDelegate | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [segmenter, setSegmenter] = useState<ImageSegmenter | null>(null);
    const current = useRef<ImageSegmenter | null>(null);
    const alive = useRef(true);
    const cpuRetried = useRef(false);

    const load = useCallback(async (delegates: SegmenterDelegate[] | null) => {
        setStatus("loading");
        setError(null);
        try {
            const { loadSelfieSegmenter } = await import("./segmenter");
            const loaded = await loadSelfieSegmenter(delegates ?? undefined);
            if (!alive.current) {
                loaded.segmenter.close();
                return;
            }
            current.current?.close();
            current.current = loaded.segmenter;
            setSegmenter(loaded.segmenter);
            setDelegate(loaded.delegate);
            setStatus("ready");
        } catch (err) {
            if (!alive.current) return;
            setStatus("error");
            setError(describe(err));
        }
    }, []);

    useEffect(() => {
        if (wanted && status === "idle" && typeof window !== "undefined") {
            load(null);
        }
    }, [wanted, status, load]);

    const reportFailure = useCallback(
        (err: unknown) => {
            const failed = current.current;
            current.current = null;
            setSegmenter(null);
            try {
                failed?.close();
            } catch {
                // ignore
            }
            if (delegate === "GPU" && !cpuRetried.current) {
                cpuRetried.current = true;
                load(["CPU"]);
                return;
            }
            setStatus("error");
            setError(describe(err));
        },
        [delegate, load],
    );

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            try {
                current.current?.close();
            } catch {
                // ignore
            }
            current.current = null;
        };
    }, []);

    return { status, delegate, error, segmenter, reportFailure };
}
