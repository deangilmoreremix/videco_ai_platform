/**
 * Draws the owner's live overlay (ViewerOverlay composition) over the
 * playing <video>. Load it with next/dynamic (ssr: false) only when the
 * overlay has content, so other videos never download Remotion.
 *
 * The Remotion player is never played: it stays paused and is seeked to the
 * video's current frame (only when the frame changes) by a
 * requestAnimationFrame loop that runs only while the video plays or seeks,
 * plus single syncs on seeked / loadedmetadata / ratechange / pause. So it
 * follows play, pause, seek, speed and fullscreen exactly. It fills its parent and never takes pointer events.
 */
import { Player, type PlayerRef } from "@remotion/player";
import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
    Personalization,
    ViewerOverlayConfig,
} from "src/lib/playbackTypes";
import {
    ViewerOverlay,
    type ViewerOverlayProps,
} from "src/remotion/compositions/ViewerOverlay";

const FPS = 30;
const FALLBACK_SIZE = { width: 1280, height: 720 };

export type ViewerOverlayLayerProps = {
    config: ViewerOverlayConfig;
    personalization: Personalization;
    videoEl: HTMLVideoElement | null;
    durationSec: number;
};

function videoSize(el: HTMLVideoElement | null) {
    if (el && el.videoWidth > 0 && el.videoHeight > 0) {
        return { width: el.videoWidth, height: el.videoHeight };
    }
    return FALLBACK_SIZE;
}

const noError = () => null;

export default function ViewerOverlayLayer(props: ViewerOverlayLayerProps) {
    const { config, personalization, videoEl, durationSec } = props;
    const playerRef = useRef<PlayerRef>(null);
    const [size, setSize] = useState(() => videoSize(videoEl));
    const [origin, setOrigin] = useState<string | undefined>(undefined);

    useEffect(() => {
        if (typeof window !== "undefined") setOrigin(window.location.origin);
    }, []);

    // Composition size follows the video's intrinsic size (it changes when
    // the source changes or metadata arrives).
    useEffect(() => {
        if (!videoEl) return;
        const update = () => setSize(videoSize(videoEl));
        update();
        videoEl.addEventListener("loadedmetadata", update);
        videoEl.addEventListener("resize", update);
        return () => {
            videoEl.removeEventListener("loadedmetadata", update);
            videoEl.removeEventListener("resize", update);
        };
    }, [videoEl]);

    const durationInFrames = Math.max(
        1,
        Math.ceil((Number.isFinite(durationSec) ? durationSec : 0) * FPS),
    );
    const ready = !!videoEl && Number.isFinite(durationSec) && durationSec > 0;

    // Follow the video: seek only when its frame changes. The rAF loop runs
    // only while the video plays or seeks (no 60 Hz work on an idle embed);
    // single syncs cover seeked / metadata / rate / pause.
    useEffect(() => {
        // `origin` is a dependency so this re-runs once the Player has
        // mounted (it renders only after origin is known).
        if (!ready || !videoEl || !origin) return;
        let raf = 0;
        let lastFrame = -1;
        const sync = () => {
            const player = playerRef.current;
            if (!player) return;
            const frame = Math.min(
                durationInFrames - 1,
                Math.max(0, Math.floor((videoEl.currentTime || 0) * FPS)),
            );
            if (frame !== lastFrame) {
                lastFrame = frame;
                if (player.isPlaying()) player.pause();
                player.seekTo(frame);
            }
        };
        const active = () => !videoEl.paused || videoEl.seeking;
        const tick = () => {
            raf = 0;
            sync();
            // Stop after the tick where the video is no longer moving.
            if (active()) raf = requestAnimationFrame(tick);
        };
        const startLoop = () => {
            if (!raf) raf = requestAnimationFrame(tick);
        };
        const startEvents = ["play", "playing", "seeking"];
        const syncEvents = ["seeked", "loadedmetadata", "ratechange", "pause"];
        startEvents.forEach((e) => videoEl.addEventListener(e, startLoop));
        syncEvents.forEach((e) => videoEl.addEventListener(e, sync));
        // First frame after the Player mounts, and resume if already playing.
        sync();
        if (active()) startLoop();
        return () => {
            startEvents.forEach((e) =>
                videoEl.removeEventListener(e, startLoop),
            );
            syncEvents.forEach((e) => videoEl.removeEventListener(e, sync));
            if (raf) cancelAnimationFrame(raf);
            raf = 0;
        };
    }, [ready, videoEl, durationInFrames, origin]);

    const inputProps: ViewerOverlayProps = useMemo(
        () => ({
            ...config,
            personalization,
            assetOrigin: origin,
            width: size.width,
            height: size.height,
            fps: FPS,
            durationInFrames,
        }),
        [config, personalization, origin, size, durationInFrames],
    );

    // The bundled /lottie stickers need the origin; wait for it too.
    if (!ready || !origin) return null;

    return (
        <Player
            ref={playerRef}
            component={ViewerOverlay}
            inputProps={inputProps}
            durationInFrames={durationInFrames}
            compositionWidth={size.width}
            compositionHeight={size.height}
            fps={FPS}
            controls={false}
            autoPlay={false}
            loop={false}
            clickToPlay={false}
            doubleClickToFullscreen={false}
            spaceKeyToPlayOrPause={false}
            allowFullscreen={false}
            initiallyMuted
            numberOfSharedAudioTags={0}
            // The viewer player owns the Media Session.
            browserMediaControlsBehavior={{ mode: "do-nothing" }}
            // A broken sticker must never break playback.
            errorFallback={noError}
            acknowledgeRemotionLicense
            style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                background: "transparent",
                pointerEvents: "none",
            }}
        />
    );
}
