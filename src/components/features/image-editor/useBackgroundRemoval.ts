import { useCallback, useEffect, useRef, useState } from "react";
import {
    BG_REMOVAL_MAX_BYTES,
    BackgroundRemovalProgress,
    backgroundRemovalErrorMessage,
    canRemoveBackground,
    fillTransparentBackground,
    removeImageBackground,
} from "src/lib/backgroundRemoval";

export type BackgroundFill = "transparent" | "white" | "black" | "custom";

export const bgRemovalLimitText = () =>
    `PNG, JPG or WebP under ${Math.round(
        BG_REMOVAL_MAX_BYTES / (1024 * 1024),
    )} MB`;

/**
 * Runs in-browser background removal on `file` and hands the result to
 * `onResult`. Cancels on unmount; stale runs are ignored.
 */
export function useBackgroundRemoval(
    onResult: (file: File, signal: AbortSignal) => Promise<void>,
) {
    const [progress, setProgress] = useState<BackgroundRemovalProgress | null>(
        null,
    );
    const [error, setError] = useState("");
    const ctrl = useRef<AbortController | null>(null);

    useEffect(() => () => ctrl.current?.abort(), []);

    const run = useCallback(
        async (file: File, fill: BackgroundFill, customColor: string) => {
            setError("");
            if (!canRemoveBackground(file)) {
                setError(`Background removal needs a ${bgRemovalLimitText()}.`);
                return;
            }
            ctrl.current?.abort();
            const c = new AbortController();
            ctrl.current = c;
            setProgress({ stage: "preparing", progress: 0, message: "" });
            try {
                let out = await removeImageBackground(file, {
                    onProgress: (p) => !c.signal.aborted && setProgress(p),
                    signal: c.signal,
                });
                if (fill !== "transparent") {
                    out = await fillTransparentBackground(
                        out,
                        fill === "custom" ? customColor : fill,
                    );
                }
                if (!c.signal.aborted) await onResult(out, c.signal);
            } catch (e) {
                if (!c.signal.aborted) {
                    console.log("background removal failed..", e);
                    setError(backgroundRemovalErrorMessage(e));
                }
            } finally {
                if (ctrl.current === c) {
                    ctrl.current = null;
                    setProgress(null);
                }
            }
        },
        [onResult],
    );

    const cancel = useCallback(() => {
        ctrl.current?.abort();
        ctrl.current = null;
        setProgress(null);
    }, []);

    return { run, cancel, progress, error, busy: !!progress };
}
