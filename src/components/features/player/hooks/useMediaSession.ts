import { useEffect, useRef } from "react";

type Options = {
    enabled?: boolean;
    title?: string;
    artwork?: string;
    playing: boolean;
    onPlay: () => void;
    onPause: () => void;
    /** Relative seek in seconds (negative for back). */
    onSeekBy: (sec: number) => void;
    onSeekTo: (sec: number) => void;
};

function hasMediaSession(): boolean {
    return typeof navigator !== "undefined" && "mediaSession" in navigator;
}

/** Lock-screen / media-key controls and metadata (Media Session API). */
export function useMediaSession({
    enabled = true,
    title,
    artwork,
    playing,
    onPlay,
    onPause,
    onSeekBy,
    onSeekTo,
}: Options) {
    // Handlers read the latest callbacks without re-registering every render.
    const cb = useRef({ onPlay, onPause, onSeekBy, onSeekTo });
    cb.current = { onPlay, onPause, onSeekBy, onSeekTo };

    useEffect(() => {
        if (!enabled || !hasMediaSession()) return;
        const ms = navigator.mediaSession;
        try {
            if (typeof MediaMetadata !== "undefined") {
                ms.metadata = new MediaMetadata({
                    title: title || "Video",
                    artwork: artwork
                        ? [
                              {
                                  src: new URL(
                                      artwork,
                                      window.location.href,
                                  ).toString(),
                              },
                          ]
                        : [],
                });
            }
        } catch {
            // Bad artwork URL; leave metadata as is.
        }
    }, [enabled, title, artwork]);

    useEffect(() => {
        if (!enabled || !hasMediaSession()) return;
        const ms = navigator.mediaSession;
        const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
            ["play", () => cb.current.onPlay()],
            ["pause", () => cb.current.onPause()],
            ["seekbackward", (d) => cb.current.onSeekBy(-(d.seekOffset || 10))],
            ["seekforward", (d) => cb.current.onSeekBy(d.seekOffset || 10)],
            [
                "seekto",
                (d) => {
                    if (typeof d.seekTime === "number")
                        cb.current.onSeekTo(d.seekTime);
                },
            ],
        ];
        for (const [action, handler] of handlers) {
            try {
                ms.setActionHandler(action, handler);
            } catch {
                // Action not supported by this browser.
            }
        }
        return () => {
            for (const [action] of handlers) {
                try {
                    ms.setActionHandler(action, null);
                } catch {
                    // ignore
                }
            }
        };
    }, [enabled]);

    // Clear what this player set, so the lock screen doesn't keep a stale
    // title / state after the player goes away.
    useEffect(() => {
        if (!enabled || !hasMediaSession()) return;
        return () => {
            try {
                navigator.mediaSession.metadata = null;
                navigator.mediaSession.playbackState = "none";
            } catch {
                // ignore
            }
        };
    }, [enabled]);

    useEffect(() => {
        if (!enabled || !hasMediaSession()) return;
        try {
            navigator.mediaSession.playbackState = playing
                ? "playing"
                : "paused";
        } catch {
            // ignore
        }
    }, [enabled, playing]);
}
