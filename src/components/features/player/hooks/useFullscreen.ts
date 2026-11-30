import React, { useCallback, useEffect, useState } from "react";

type WebkitDocument = Document & {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
};
type WebkitVideo = HTMLVideoElement & {
    webkitEnterFullscreen?: () => void;
    webkitExitFullscreen?: () => void;
    webkitDisplayingFullscreen?: boolean;
};

function fullscreenElement(): Element | null {
    if (typeof document === "undefined") return null;
    const d = document as WebkitDocument;
    return d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
}

/**
 * Whether the fullscreen button can do anything: element fullscreen is
 * enabled for this document (fullscreenEnabled / webkitFullscreenEnabled,
 * false in an iframe without allowfullscreen), or the video has iOS's
 * webkitEnterFullscreen.
 */
export function fullscreenSupported(
    doc: Document | null,
    videoEl: HTMLVideoElement | null,
): boolean {
    const d = doc as (Document & { webkitFullscreenEnabled?: boolean }) | null;
    return (
        !!d?.fullscreenEnabled ||
        !!d?.webkitFullscreenEnabled ||
        typeof (videoEl as WebkitVideo | null)?.webkitEnterFullscreen ===
            "function"
    );
}

/**
 * Fullscreen on the player wrapper, so captions and overlays stay visible.
 * Falls back to the video's native fullscreen (iOS Safari), where only the
 * video itself is shown.
 */
export function useFullscreen(
    wrapperRef: React.RefObject<HTMLElement>,
    videoEl: HTMLVideoElement | null,
) {
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [nativeVideoFullscreen, setNativeVideoFullscreen] = useState(false);

    useEffect(() => {
        const onChange = () =>
            setIsFullscreen(
                !!wrapperRef.current &&
                    fullscreenElement() === wrapperRef.current,
            );
        document.addEventListener("fullscreenchange", onChange);
        document.addEventListener("webkitfullscreenchange", onChange);
        return () => {
            document.removeEventListener("fullscreenchange", onChange);
            document.removeEventListener("webkitfullscreenchange", onChange);
        };
    }, [wrapperRef]);

    useEffect(() => {
        if (!videoEl) return;
        const begin = () => setNativeVideoFullscreen(true);
        const end = () => setNativeVideoFullscreen(false);
        videoEl.addEventListener("webkitbeginfullscreen", begin);
        videoEl.addEventListener("webkitendfullscreen", end);
        return () => {
            videoEl.removeEventListener("webkitbeginfullscreen", begin);
            videoEl.removeEventListener("webkitendfullscreen", end);
        };
    }, [videoEl]);

    const supported = fullscreenSupported(
        typeof document !== "undefined" ? document : null,
        videoEl,
    );

    const toggle = useCallback(async () => {
        const d = document as WebkitDocument;
        try {
            if (fullscreenElement()) {
                if (d.exitFullscreen) await d.exitFullscreen();
                else await d.webkitExitFullscreen?.();
                return;
            }
            const v = videoEl as WebkitVideo | null;
            if (v?.webkitDisplayingFullscreen) {
                v.webkitExitFullscreen?.();
                return;
            }
            const el = wrapperRef.current as WebkitElement | null;
            try {
                if (el?.requestFullscreen) await el.requestFullscreen();
                else if (el?.webkitRequestFullscreen)
                    await el.webkitRequestFullscreen();
                else throw new Error("no element fullscreen");
            } catch (e) {
                // Element fullscreen refused or missing (iPhone, iframe
                // without allowfullscreen): use the video's own fullscreen.
                if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen();
                else throw e;
            }
        } catch {
            // Refused (no user gesture, iframe without allowfullscreen).
        }
    }, [videoEl, wrapperRef]);

    return {
        isFullscreen: isFullscreen || nativeVideoFullscreen,
        nativeVideoFullscreen,
        supported,
        toggle,
    };
}
