/**
 * Looping preview of a ViewerOverlay over a dark frame, for the
 * Personalize panel. Browser-only: load with next/dynamic (ssr: false).
 */
import { Player } from "@remotion/player";
import React, { useEffect, useMemo, useState } from "react";
import type {
    Personalization,
    ViewerOverlayConfig,
} from "src/lib/playbackTypes";
import {
    ViewerOverlay,
    type ViewerOverlayProps,
} from "src/remotion/compositions/ViewerOverlay";

const FPS = 30;
const WIDTH = 1280;
const HEIGHT = 720;

export default function OverlayPreview({
    config,
    personalization,
}: {
    config: ViewerOverlayConfig;
    personalization: Personalization;
}) {
    const [origin, setOrigin] = useState<string>();
    useEffect(() => setOrigin(window.location.origin), []);

    // Long enough to show every item, plus a second.
    const durationInFrames = useMemo(() => {
        const ends = [
            config.greeting
                ? config.greeting.startSec + config.greeting.durationSec
                : 0,
            ...(config.stickers || []).map((s) => s.startSec + s.durationSec),
            3,
        ];
        return Math.max(1, Math.ceil((Math.max(...ends) + 1) * FPS));
    }, [config]);

    const inputProps: ViewerOverlayProps = useMemo(
        () => ({
            ...config,
            personalization,
            assetOrigin: origin,
            width: WIDTH,
            height: HEIGHT,
            fps: FPS,
            durationInFrames,
        }),
        [config, personalization, origin, durationInFrames],
    );

    if (!origin) return null;
    return (
        <Player
            component={ViewerOverlay}
            inputProps={inputProps}
            durationInFrames={durationInFrames}
            compositionWidth={WIDTH}
            compositionHeight={HEIGHT}
            fps={FPS}
            controls
            loop
            autoPlay
            initiallyMuted
            errorFallback={() => null}
            browserMediaControlsBehavior={{ mode: "do-nothing" }}
            acknowledgeRemotionLicense
            style={{
                width: "100%",
                background: "linear-gradient(135deg, #2d3748 0%, #1a202c 100%)",
                borderRadius: 8,
            }}
        />
    );
}
