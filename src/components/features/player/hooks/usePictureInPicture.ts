import { useCallback, useEffect, useState } from "react";

/** Picture-in-picture for a <video>; `supported` is false where unavailable. */
export function usePictureInPicture(
    videoEl: HTMLVideoElement | null,
    /** Called when the browser refuses (no metadata yet, policy, headless). */
    onError?: (err: unknown) => void,
) {
    const [active, setActive] = useState(false);

    useEffect(() => {
        if (!videoEl) return;
        const enter = () => setActive(true);
        const leave = () => setActive(false);
        videoEl.addEventListener("enterpictureinpicture", enter);
        videoEl.addEventListener("leavepictureinpicture", leave);
        setActive(
            typeof document !== "undefined" &&
                document.pictureInPictureElement === videoEl,
        );
        return () => {
            videoEl.removeEventListener("enterpictureinpicture", enter);
            videoEl.removeEventListener("leavepictureinpicture", leave);
        };
    }, [videoEl]);

    const supported =
        !!videoEl &&
        typeof document !== "undefined" &&
        !!document.pictureInPictureEnabled &&
        typeof videoEl.requestPictureInPicture === "function" &&
        !videoEl.disablePictureInPicture;

    const toggle = useCallback(async () => {
        if (!videoEl) return;
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
            } else {
                await videoEl.requestPictureInPicture();
            }
        } catch (err) {
            onError?.(err);
        }
    }, [videoEl, onError]);

    return { supported, active, toggle };
}
