import {
    Box,
    Menu,
    MenuButton,
    MenuDivider,
    MenuGroup,
    MenuItem,
    MenuItemOption,
    MenuList,
    MenuOptionGroup,
} from "@chakra-ui/react";
import React from "react";
import { FiSettings } from "react-icons/fi";
import type { Chapter } from "src/lib/playbackTypes";
import { formatTime } from "./format";
import { PLAYBACK_RATES } from "./hooks/usePlayerShortcuts";

const menuListProps = {
    zIndex: 1000,
    bg: "rgba(20, 20, 20, 0.95)",
    color: "white",
    borderColor: "whiteAlpha.300",
    minW: "auto",
    maxH: "260px",
    overflowY: "auto" as const,
    fontSize: "sm",
};
const itemProps = {
    bg: "transparent",
    _hover: { bg: "whiteAlpha.200" },
    _focus: { bg: "whiteAlpha.200" },
};

const rateLabel = (r: number) => (r === 1 ? "Normal" : `${r}x`);

export const SpeedMenu = ({
    rate,
    onChange,
    onOpenChange,
}: {
    rate: number;
    onChange: (rate: number) => void;
    onOpenChange: (open: boolean) => void;
}) => (
    <Menu
        isLazy
        placement="top"
        onOpen={() => onOpenChange(true)}
        onClose={() => onOpenChange(false)}
    >
        <MenuButton
            type="button"
            aria-label={`Playback speed: ${rateLabel(rate)}`}
            cursor="pointer"
            color="white"
            fontSize="sm"
            fontWeight="semibold"
            mx={2}
            minW="32px"
            textAlign="center"
            data-testid="speed-button"
        >
            {rate}x
        </MenuButton>
        <MenuList {...menuListProps} aria-label="Playback speed">
            <MenuOptionGroup
                type="radio"
                value={String(rate)}
                onChange={(v) => onChange(Number(v))}
            >
                {PLAYBACK_RATES.map((r) => (
                    <MenuItemOption key={r} value={String(r)} {...itemProps}>
                        {rateLabel(r)}
                    </MenuItemOption>
                ))}
            </MenuOptionGroup>
        </MenuList>
    </Menu>
);

export const SettingsMenu = ({
    evenVolumeAvailable,
    evenVolume,
    onEvenVolumeChange,
    chapters,
    currentChapter,
    onSeek,
    onOpenChange,
}: {
    evenVolumeAvailable: boolean;
    evenVolume: boolean;
    onEvenVolumeChange: (on: boolean) => void;
    chapters: Chapter[];
    currentChapter: Chapter | null;
    onSeek: (sec: number) => void;
    onOpenChange: (open: boolean) => void;
}) => {
    if (!evenVolumeAvailable && !chapters.length) return null;
    return (
        <Menu
            isLazy
            placement="top-end"
            closeOnSelect={false}
            onOpen={() => onOpenChange(true)}
            onClose={() => onOpenChange(false)}
        >
            <MenuButton
                type="button"
                aria-label="Settings"
                cursor="pointer"
                color="white"
                mx={2}
                data-testid="settings-button"
            >
                <FiSettings size="18" />
            </MenuButton>
            <MenuList {...menuListProps} aria-label="Player settings">
                {evenVolumeAvailable && (
                    <MenuOptionGroup
                        type="checkbox"
                        value={evenVolume ? ["even"] : []}
                        onChange={(v) =>
                            onEvenVolumeChange(
                                Array.isArray(v) && v.includes("even"),
                            )
                        }
                    >
                        <MenuItemOption
                            value="even"
                            data-testid="even-volume-toggle"
                            {...itemProps}
                        >
                            Even volume
                        </MenuItemOption>
                    </MenuOptionGroup>
                )}
                {evenVolumeAvailable && chapters.length > 0 && (
                    <MenuDivider borderColor="whiteAlpha.300" />
                )}
                {chapters.length > 0 && (
                    <MenuGroup title="Chapters" fontSize="xs" color="gray.300">
                        {chapters.map((c) => (
                            <MenuItem
                                key={`${c.startSec}-${c.title}`}
                                {...itemProps}
                                fontWeight={
                                    currentChapter === c ? "bold" : "normal"
                                }
                                aria-current={
                                    currentChapter === c ? "true" : undefined
                                }
                                data-testid="chapter-item"
                                onClick={() => onSeek(c.startSec)}
                            >
                                <Box as="span" color="gray.400" mr={2}>
                                    {formatTime(c.startSec)}
                                </Box>
                                {c.title}
                            </MenuItem>
                        ))}
                    </MenuGroup>
                )}
            </MenuList>
        </Menu>
    );
};
