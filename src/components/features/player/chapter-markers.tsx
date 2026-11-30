import { Box, Tooltip } from "@chakra-ui/react";
import React from "react";
import type { Chapter } from "src/lib/playbackTypes";
import { formatTime } from "./format";

type Props = {
    chapters: Chapter[];
    durationSec: number;
    onSeek: (sec: number) => void;
    /** Tooltips render here so they stay visible in fullscreen. */
    portalRef?: React.RefObject<HTMLElement>;
};

/** Clickable chapter ticks over the seek bar. */
export const ChapterMarkers = ({
    chapters,
    durationSec,
    onSeek,
    portalRef,
}: Props) => {
    if (!chapters.length || !(durationSec > 0)) return null;
    return (
        <Box
            pos="absolute"
            left={0}
            top="50%"
            width="97%"
            height={0}
            pointerEvents="none"
            data-testid="chapter-markers"
        >
            {chapters
                .filter((c) => c.startSec > 0 && c.startSec < durationSec)
                .map((c) => (
                    <Tooltip
                        key={`${c.startSec}-${c.title}`}
                        label={`${c.title} (${formatTime(c.startSec)})`}
                        placement="top"
                        hasArrow
                        portalProps={
                            portalRef ? { containerRef: portalRef } : undefined
                        }
                    >
                        <Box
                            as="button"
                            type="button"
                            data-testid="chapter-marker"
                            aria-label={`Chapter: ${c.title}, ${formatTime(
                                c.startSec,
                            )}`}
                            pos="absolute"
                            style={{
                                left: `${(c.startSec / durationSec) * 100}%`,
                            }}
                            top="-6px"
                            w="4px"
                            h="12px"
                            ml="-2px"
                            bg="white"
                            opacity={0.9}
                            rounded="sm"
                            pointerEvents="auto"
                            cursor="pointer"
                            zIndex={2}
                            _hover={{ transform: "scaleY(1.4)" }}
                            onClick={(e: React.MouseEvent) => {
                                e.stopPropagation();
                                onSeek(c.startSec);
                            }}
                        />
                    </Tooltip>
                ))}
        </Box>
    );
};
