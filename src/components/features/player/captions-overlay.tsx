import { Box } from "@chakra-ui/react";
import React, { useMemo } from "react";
import type { CaptionStyle } from "src/lib/playbackTypes";
import {
    activeCaptionLine,
    captionWordsForLine,
    type Caption,
    type CaptionLine,
} from "src/lib/captions";

/** Same colours as src/remotion/components/Captions.tsx. */
export const TIKTOK_HIGHLIGHT = "#FFE14D";
const TIKTOK_TEXT = "#ffffff";
const TIKTOK_SHADOW = "0 0 8px rgba(0,0,0,0.9), 0 4px 0 rgba(0,0,0,0.85)";

type Props = {
    items: Caption[];
    lines: CaptionLine[];
    positionMs: number;
    captionStyle: CaptionStyle;
    /** Raise above the controls bar while it shows. */
    lifted: boolean;
    large: boolean;
};

export const CaptionsOverlay = ({
    items,
    lines,
    positionMs,
    captionStyle,
    lifted,
    large,
}: Props) => {
    const line = lines.length ? activeCaptionLine(lines, positionMs) : null;
    const tiktok = captionStyle === "tiktok";
    const words = useMemo(
        () => (line && tiktok ? captionWordsForLine(items, line) : []),
        [items, line, tiktok],
    );
    if (!line) return null;

    const common = {
        pos: "absolute" as const,
        left: "50%",
        bottom: lifted ? "88px" : "32px",
        transform: "translateX(-50%)",
        zIndex: 980,
        maxW: "85%",
        textAlign: "center" as const,
        pointerEvents: "none" as const,
        "aria-live": "polite" as const,
        "data-testid": "player-caption",
    };

    if (tiktok && words.length) {
        return (
            <Box
                {...common}
                data-caption-style="tiktok"
                px={2}
                color={TIKTOK_TEXT}
                fontSize={large ? "3xl" : "xl"}
                fontWeight={900}
                textTransform="uppercase"
                lineHeight={1.25}
                textShadow={TIKTOK_SHADOW}
            >
                {words.map((w, i) => {
                    const active =
                        w.startMs <= positionMs && w.endMs > positionMs;
                    return (
                        <React.Fragment key={`${w.startMs}-${i}`}>
                            {i > 0 ? " " : null}
                            <span
                                data-active={active ? "true" : undefined}
                                style={{
                                    color: active
                                        ? TIKTOK_HIGHLIGHT
                                        : TIKTOK_TEXT,
                                }}
                            >
                                {w.text}
                            </span>
                        </React.Fragment>
                    );
                })}
            </Box>
        );
    }

    return (
        <Box
            {...common}
            data-caption-style="line"
            px={4}
            py={2}
            rounded="lg"
            bg="rgba(0, 0, 0, 0.7)"
            color="white"
            fontSize={large ? "xl" : "md"}
            fontWeight="semibold"
            lineHeight="short"
        >
            {line.text}
        </Box>
    );
};
