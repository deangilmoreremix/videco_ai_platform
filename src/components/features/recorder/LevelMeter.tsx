import React from "react";
import { Box } from "@chakra-ui/react";

interface LevelMeterProps {
    level: number;
    muted?: boolean;
    label?: string;
}

/** Horizontal microphone input meter (0-100). */
export const LevelMeter: React.FC<LevelMeterProps> = React.memo(
    function LevelMeter({ level, muted, label = "Microphone input level" }) {
        const value = Math.max(0, Math.min(100, Math.round(level)));
        const color = muted
            ? "gray.400"
            : value > 85
            ? "red.400"
            : value > 60
            ? "yellow.400"
            : "green.400";
        return (
            <Box
                role="meter"
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={value}
                aria-valuetext={muted ? `Muted, ${value}%` : `${value}%`}
                h="8px"
                w="full"
                bg="gray.200"
                borderRadius="full"
                overflow="hidden"
            >
                <Box
                    h="full"
                    bg={color}
                    borderRadius="full"
                    style={{
                        transform: `scaleX(${value / 100})`,
                        transformOrigin: "left center",
                        transition: "transform 80ms linear",
                    }}
                />
            </Box>
        );
    },
);
