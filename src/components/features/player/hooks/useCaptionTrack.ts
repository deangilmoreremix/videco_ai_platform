import { useEffect, useState } from "react";
import type { Caption } from "src/lib/captions";
import { captionsToVtt } from "src/lib/captions";

export const CAPTION_TRACK_LABEL = "Captions";

/**
 * A WebVTT Blob URL for the native <track>. Revoked when the captions change
 * and on unmount.
 */
export function useCaptionVttUrl(items: Caption[] | null): string | null {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        if (!items?.length || typeof URL?.createObjectURL !== "function") {
            setUrl(null);
            return;
        }
        let next: string | null = null;
        try {
            next = URL.createObjectURL(
                new Blob([captionsToVtt(items)], { type: "text/vtt" }),
            );
        } catch {
            next = null;
        }
        setUrl(next);
        return () => {
            if (next) URL.revokeObjectURL(next);
        };
    }, [items]);
    return url;
}

function findTrackElement(videoEl: HTMLVideoElement): HTMLTrackElement | null {
    const els = videoEl.getElementsByTagName("track");
    for (let i = 0; i < els.length; i++) {
        if (els[i].label === CAPTION_TRACK_LABEL) return els[i];
    }
    return null;
}

/**
 * Keep the native caption track hidden (the overlay draws captions), but
 * show it in iOS native video fullscreen, where the overlay can't draw.
 *
 * react-player renders the <track> from config.file.tracks, but memoizes
 * config per URL, so later caption changes would be ignored: this also keeps
 * the element's src current, adding the element itself if it is missing.
 */
export function useNativeCaptionTrackMode(
    videoEl: HTMLVideoElement | null,
    vttUrl: string | null,
    captionsOn: boolean,
    srcLang = "en",
) {
    useEffect(() => {
        if (!videoEl) return;
        if (!vttUrl) {
            const existing = findTrackElement(videoEl);
            if (existing?.track) existing.track.mode = "disabled";
            return;
        }
        let el = findTrackElement(videoEl);
        let created: HTMLTrackElement | null = null;
        if (!el) {
            el = document.createElement("track");
            el.kind = "captions";
            el.label = CAPTION_TRACK_LABEL;
            el.srclang = srcLang;
            el.default = false;
            videoEl.appendChild(el);
            created = el;
        }
        if (el.getAttribute("src") !== vttUrl) el.src = vttUrl;
        const trackEl = el;

        let nativeFs = !!(
            videoEl as HTMLVideoElement & {
                webkitDisplayingFullscreen?: boolean;
            }
        ).webkitDisplayingFullscreen;
        const apply = () => {
            const t = trackEl.track;
            if (!t) return;
            const want = nativeFs && captionsOn ? "showing" : "hidden";
            if (t.mode !== want) t.mode = want;
        };
        const begin = () => {
            nativeFs = true;
            apply();
        };
        const end = () => {
            nativeFs = false;
            apply();
        };
        apply();
        videoEl.addEventListener("loadedmetadata", apply);
        videoEl.addEventListener("webkitbeginfullscreen", begin);
        videoEl.addEventListener("webkitendfullscreen", end);
        return () => {
            videoEl.removeEventListener("loadedmetadata", apply);
            videoEl.removeEventListener("webkitbeginfullscreen", begin);
            videoEl.removeEventListener("webkitendfullscreen", end);
            if (created) created.remove();
        };
    }, [videoEl, vttUrl, captionsOn, srcLang]);
}
