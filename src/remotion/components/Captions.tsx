import type { Caption } from "@remotion/captions";
import React, { useMemo } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { activeCaptionPage, captionPages, type CaptionStyle } from "../lib";

type Props = {
    /** Captions timed against this layer's timeline, in ms. */
    captions: Caption[];
    captionStyle?: CaptionStyle;
    highlightColor?: string;
};

/**
 * Burned-in captions. Only CSS the web renderer supports is used (color,
 * font, text-shadow, background-color, border-radius, padding), so the
 * browser export matches the preview.
 */
export const CaptionsLayer: React.FC<Props> = ({
    captions,
    captionStyle = "line",
    highlightColor = "#FFE14D",
}) => {
    const frame = useCurrentFrame();
    const { fps, width, height } = useVideoConfig();
    const pages = useMemo(
        () => captionPages(captions, captionStyle),
        [captions, captionStyle],
    );
    const timeMs = (frame / fps) * 1000;
    const active = activeCaptionPage(pages, timeMs);
    if (!active) return null;

    const short = Math.min(width, height);
    const tiktok = captionStyle === "tiktok";
    const fontSize = Math.round(short * (tiktok ? 0.085 : 0.055));
    const words = active.page.tokens.filter((t) => t.text.trim().length > 0);

    return (
        <AbsoluteFill
            style={{
                justifyContent: tiktok ? "center" : "flex-end",
                alignItems: "center",
                paddingBottom: tiktok ? 0 : Math.round(height * 0.07),
                paddingLeft: Math.round(width * 0.06),
                paddingRight: Math.round(width * 0.06),
                top: tiktok ? "35%" : 0,
            }}
        >
            <div
                style={{
                    fontFamily:
                        "Inter, 'Helvetica Neue', Arial, Helvetica, sans-serif",
                    fontWeight: tiktok ? 900 : 600,
                    fontSize,
                    lineHeight: 1.25,
                    textAlign: "center",
                    color: "#ffffff",
                    textTransform: tiktok ? "uppercase" : "none",
                    textShadow: tiktok
                        ? "0 0 8px rgba(0,0,0,0.9), 0 4px 0 rgba(0,0,0,0.85)"
                        : "0 2px 4px rgba(0,0,0,0.6)",
                    backgroundColor: tiktok
                        ? "transparent"
                        : "rgba(0,0,0,0.55)",
                    borderRadius: tiktok ? 0 : Math.round(fontSize * 0.3),
                    padding: tiktok
                        ? 0
                        : `${Math.round(fontSize * 0.2)}px ${Math.round(
                              fontSize * 0.5,
                          )}px`,
                }}
            >
                {words.map((token, i) => {
                    const isActive =
                        tiktok && token.fromMs <= timeMs && token.toMs > timeMs;
                    return (
                        <React.Fragment key={`${token.fromMs}-${i}`}>
                            {i > 0 ? " " : null}
                            <span
                                style={{
                                    color: isActive
                                        ? highlightColor
                                        : "#ffffff",
                                }}
                            >
                                {token.text.trim()}
                            </span>
                        </React.Fragment>
                    );
                })}
            </div>
        </AbsoluteFill>
    );
};
