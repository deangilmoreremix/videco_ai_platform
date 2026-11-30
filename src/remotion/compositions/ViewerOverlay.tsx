/**
 * ViewerOverlay: a transparent layer drawn over the viewer's playing video
 * (no video of its own). The viewer player keeps a paused @remotion/player
 * on top of the <video> and seeks it to the video's current frame, so the
 * overlay follows play, pause, seek and speed exactly.
 *
 * - greeting: "Hi |FNAME|" filled from the viewer's (cleaned) share-link
 *   fields, springing in at startSec and fading out at the end of its window;
 * - logo: the owner's logo in a corner for the whole video;
 * - stickers: bundled or uploaded Lottie animations in their time windows.
 *
 * Every prop is re-sanitised here (sanitizeViewerOverlayProps). Text is
 * rendered as React text only. Relative imports only (worker bundle).
 */
import React, { useMemo } from "react";
import {
    AbsoluteFill,
    Sequence,
    interpolate,
    spring,
    useCurrentFrame,
    useVideoConfig,
    type CalculateMetadataFunction,
} from "remotion";
import { LogoOverlay } from "../components/Logo";
import { LottieSticker } from "../components/LottieSticker";
import { placeBox, secToFrames, type Placement } from "../lib";
import { DEFAULT_OVERLAY_BRAND, sanitizeViewerOverlayProps } from "../sanitize";
import { fillTemplate } from "../../lib/personalization";
import type {
    OverlayPosition,
    Personalization,
    ViewerOverlayConfig,
} from "../../lib/playbackTypes";

export { sanitizeViewerOverlayProps };

export type ViewerOverlayProps = ViewerOverlayConfig & {
    /** The viewer's fields (fname / lname / company), cleaned again here. */
    personalization?: Personalization;
    /** Origin that bundled "/lottie/..." stickers resolve against. */
    assetOrigin?: string;
    width: number;
    height: number;
    fps: number;
    durationInFrames: number;
};

/** placeBox, plus "top" / "bottom" (centred horizontally). */
export function placeOverlay(
    position: OverlayPosition,
    sizePct: number,
    width: number,
    height: number,
): Placement {
    if (position === "top" || position === "bottom") {
        const box = placeBox("top-left", sizePct, width, height);
        const margin = box.top;
        return {
            size: box.size,
            left: Math.round((width - box.size) / 2),
            top: position === "top" ? margin : height - box.size - margin,
        };
    }
    return placeBox(position, sizePct, width, height);
}

const FONT = "Inter, 'Helvetica Neue', Arial, Helvetica, sans-serif";

function alignFor(position: OverlayPosition, height: number) {
    const pad = Math.round(height * 0.08);
    const vertical = position.startsWith("top")
        ? { justifyContent: "flex-start", paddingTop: pad }
        : position.startsWith("bottom")
        ? // Clear of the caption line at the bottom.
          {
              justifyContent: "flex-end",
              paddingBottom: Math.round(height * 0.2),
          }
        : { justifyContent: "center" };
    const horizontal = position.endsWith("left")
        ? { alignItems: "flex-start", paddingLeft: pad }
        : position.endsWith("right")
        ? { alignItems: "flex-end", paddingRight: pad }
        : { alignItems: "center" };
    return { ...vertical, ...horizontal } as React.CSSProperties;
}

const Greeting: React.FC<{
    text: string;
    position: OverlayPosition;
    durationInFrames: number;
    brand: { primaryColor: string; textColor: string };
}> = ({ text, position, durationInFrames, brand }) => {
    const frame = useCurrentFrame();
    const { fps, width, height } = useVideoConfig();
    const short = Math.min(width, height);
    const titleIn = spring({ frame, fps, config: { damping: 14 } });
    const fadeFrames = Math.min(
        Math.round(fps * 0.4),
        Math.floor(durationInFrames / 2),
    );
    const fadeOut =
        fadeFrames > 0
            ? interpolate(
                  frame,
                  [durationInFrames - fadeFrames, durationInFrames],
                  [1, 0],
                  { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
              )
            : 1;
    const fromY = position.startsWith("bottom")
        ? height * 0.15
        : -height * 0.15;

    return (
        <AbsoluteFill style={alignFor(position, height)}>
            <div
                data-overlay="greeting"
                style={{
                    transform: `translateY(${interpolate(
                        titleIn,
                        [0, 1],
                        [fromY, 0],
                    )}px) scale(${interpolate(titleIn, [0, 1], [0.8, 1])})`,
                    opacity: Math.min(titleIn, fadeOut),
                    backgroundColor: brand.primaryColor,
                    color: brand.textColor,
                    borderRadius: Math.round(short * 0.03),
                    padding: `${Math.round(short * 0.025)}px ${Math.round(
                        short * 0.05,
                    )}px`,
                    fontFamily: FONT,
                    fontWeight: 800,
                    fontSize: Math.round(short * 0.075),
                    lineHeight: 1.15,
                    boxShadow: "0 12px 32px rgba(0,0,0,0.35)",
                    textAlign: "center",
                    maxWidth: "86%",
                    overflowWrap: "anywhere",
                    whiteSpace: "pre-wrap",
                }}
            >
                {text}
            </div>
        </AbsoluteFill>
    );
};

export const ViewerOverlay: React.FC<ViewerOverlayProps> = (rawProps) => {
    const props = useMemo(
        () => sanitizeViewerOverlayProps(rawProps),
        [rawProps],
    );
    const { fps, width, height } = useVideoConfig();
    const brand = props.brand ?? DEFAULT_OVERLAY_BRAND;
    const greeting = props.greeting;
    const greetingText = useMemo(
        () =>
            greeting
                ? fillTemplate(
                      greeting.template,
                      props.personalization || {},
                      greeting.fallbackName || "there",
                  )
                : "",
        [greeting, props.personalization],
    );

    return (
        <AbsoluteFill style={{ backgroundColor: "transparent" }}>
            {(props.stickers || []).map((s) => {
                const box = placeOverlay(s.position, s.sizePct, width, height);
                return (
                    <Sequence
                        key={s.id}
                        from={secToFrames(s.startSec, fps)}
                        durationInFrames={Math.max(
                            1,
                            secToFrames(s.durationSec, fps),
                        )}
                        name={`Sticker ${s.id}`}
                        layout="none"
                    >
                        <div
                            data-overlay="sticker"
                            style={{
                                position: "absolute",
                                left: box.left,
                                top: box.top,
                                width: box.size,
                                height: box.size,
                            }}
                        >
                            <LottieSticker
                                url={s.lottieUrl}
                                style={{ width: "100%", height: "100%" }}
                            />
                        </div>
                    </Sequence>
                );
            })}

            {greeting && greetingText ? (
                <Sequence
                    from={secToFrames(greeting.startSec, fps)}
                    durationInFrames={Math.max(
                        1,
                        secToFrames(greeting.durationSec, fps),
                    )}
                    name="Greeting"
                >
                    <Greeting
                        text={greetingText}
                        position={greeting.position}
                        durationInFrames={Math.max(
                            1,
                            secToFrames(greeting.durationSec, fps),
                        )}
                        brand={brand}
                    />
                </Sequence>
            ) : null}

            {props.logo ? (
                <LogoOverlay
                    url={props.logo.url}
                    position={props.logo.position}
                    sizePct={props.logo.sizePct}
                />
            ) : null}
        </AbsoluteFill>
    );
};

export const calculateViewerOverlayMetadata: CalculateMetadataFunction<
    ViewerOverlayProps
> = ({ props }) => {
    const resolved = sanitizeViewerOverlayProps(props);
    return {
        durationInFrames: resolved.durationInFrames,
        width: resolved.width,
        height: resolved.height,
        fps: resolved.fps,
        props: resolved,
    };
};
