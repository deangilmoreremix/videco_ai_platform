import {
    Box,
    Button,
    Flex,
    FormControl,
    FormLabel,
    HStack,
    IconButton,
    Image,
    NumberInput,
    NumberInputField,
    Select,
    Slider,
    SliderFilledTrack,
    SliderThumb,
    SliderTrack,
    Stack,
    Switch,
    Text,
} from "@chakra-ui/react";
import React, { useRef, useState } from "react";
import { FiPlus, FiTrash2, FiUpload } from "react-icons/fi";
import type { EditedVideoLogo } from "src/remotion/compositions";
import type { CaptionStyle, Corner, OverlayPosition } from "src/remotion/lib";
import { BUNDLED_STICKERS } from "./stickers";
import { newId, type EditorSticker } from "./types";

const CORNERS: { value: Corner; label: string }[] = [
    { value: "top-left", label: "Top left" },
    { value: "top-right", label: "Top right" },
    { value: "bottom-left", label: "Bottom left" },
    { value: "bottom-right", label: "Bottom right" },
];
const POSITIONS: { value: OverlayPosition; label: string }[] = [
    ...CORNERS,
    { value: "center", label: "Center" },
];

export const PanelTitle: React.FC<{ children: React.ReactNode }> = ({
    children,
}) => (
    <Text fontWeight="semibold" fontSize="sm" mb={2}>
        {children}
    </Text>
);

export const CaptionsPanel: React.FC<{
    available: boolean;
    burnIn: boolean;
    style: CaptionStyle;
    onBurnIn: (v: boolean) => void;
    onStyle: (v: CaptionStyle) => void;
}> = ({ available, burnIn, style, onBurnIn, onStyle }) => (
    <Box>
        <PanelTitle>Captions</PanelTitle>
        <FormControl display="flex" alignItems="center" isDisabled={!available}>
            <Switch
                id="burn-captions"
                isChecked={available && burnIn}
                onChange={(e) => onBurnIn(e.target.checked)}
                mr={2}
            />
            <FormLabel htmlFor="burn-captions" mb={0} fontSize="sm">
                Burn in captions
            </FormLabel>
        </FormControl>
        {!available ? (
            <Text fontSize="xs" color="gray.500" mt={1}>
                This video has no captions yet. Generate them from the Captions
                button in the preview first.
            </Text>
        ) : burnIn ? (
            <>
                <Select
                    size="sm"
                    mt={2}
                    value={style}
                    onChange={(e) => onStyle(e.target.value as CaptionStyle)}
                >
                    <option value="line">Subtitle lines</option>
                    <option value="tiktok">Word by word (TikTok style)</option>
                </Select>
                <Text fontSize="xs" color="gray.500" mt={1}>
                    The captions become part of the video, so the player&apos;s
                    own captions are turned off when you save.
                </Text>
            </>
        ) : null}
    </Box>
);

export const LogoPanel: React.FC<{
    logo: EditedVideoLogo | null;
    uploading: boolean;
    onUpload: (file: File) => void;
    onChange: (logo: EditedVideoLogo | null) => void;
}> = ({ logo, uploading, onUpload, onChange }) => {
    const input = useRef<HTMLInputElement>(null);
    return (
        <Box>
            <PanelTitle>Logo</PanelTitle>
            <input
                ref={input}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUpload(file);
                    e.target.value = "";
                }}
            />
            {logo ? (
                <Stack spacing={2}>
                    <HStack>
                        <Image
                            src={logo.url}
                            alt="Logo"
                            boxSize="40px"
                            objectFit="contain"
                            bg="gray.100"
                            rounded="md"
                        />
                        <Button
                            size="xs"
                            onClick={() => input.current?.click()}
                            isLoading={uploading}
                        >
                            Replace
                        </Button>
                        <IconButton
                            aria-label="Remove logo"
                            size="xs"
                            variant="ghost"
                            colorScheme="red"
                            icon={<FiTrash2 />}
                            onClick={() => onChange(null)}
                        />
                    </HStack>
                    <Select
                        size="sm"
                        value={logo.position}
                        onChange={(e) =>
                            onChange({
                                ...logo,
                                position: e.target.value as Corner,
                            })
                        }
                    >
                        {CORNERS.map((c) => (
                            <option key={c.value} value={c.value}>
                                {c.label}
                            </option>
                        ))}
                    </Select>
                    <SizeSlider
                        value={logo.sizePct}
                        onChange={(sizePct) => onChange({ ...logo, sizePct })}
                    />
                </Stack>
            ) : (
                <Button
                    size="sm"
                    leftIcon={<FiUpload />}
                    onClick={() => input.current?.click()}
                    isLoading={uploading}
                >
                    Upload logo
                </Button>
            )}
        </Box>
    );
};

const SizeSlider: React.FC<{
    value: number;
    onChange: (v: number) => void;
    min?: number;
    max?: number;
}> = ({ value, onChange, min = 5, max = 40 }) => (
    <HStack>
        <Text fontSize="xs" color="gray.600" w="32px">
            Size
        </Text>
        <Slider
            aria-label="Size"
            min={min}
            max={max}
            value={value}
            onChange={onChange}
        >
            <SliderTrack>
                <SliderFilledTrack bg="#05405A" />
            </SliderTrack>
            <SliderThumb />
        </Slider>
        <Text fontSize="xs" color="gray.600" w="36px" textAlign="right">
            {value}%
        </Text>
    </HStack>
);

export const StickersPanel: React.FC<{
    stickers: EditorSticker[];
    totalSec: number;
    playheadSec: () => number;
    onChange: (stickers: EditorSticker[]) => void;
}> = ({ stickers, totalSec, playheadSec, onChange }) => {
    const [choice, setChoice] = useState(BUNDLED_STICKERS[0].id);
    const update = (id: string, patch: Partial<EditorSticker>) =>
        onChange(stickers.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    const add = () => {
        const bundled =
            BUNDLED_STICKERS.find((s) => s.id === choice) ||
            BUNDLED_STICKERS[0];
        const start = Math.min(
            Math.max(0, Math.round(playheadSec() * 10) / 10),
            Math.max(0, totalSec - 0.5),
        );
        onChange([
            ...stickers,
            {
                id: newId("sticker"),
                label: bundled.label,
                lottieUrl: bundled.url,
                startSec: start,
                durationSec: Math.min(3, Math.max(0.5, totalSec - start)),
                position: "bottom-right",
                sizePct: 20,
            },
        ]);
    };

    return (
        <Box>
            <PanelTitle>Stickers</PanelTitle>
            <HStack>
                <Select
                    size="sm"
                    value={choice}
                    onChange={(e) => setChoice(e.target.value)}
                >
                    {BUNDLED_STICKERS.map((s) => (
                        <option key={s.id} value={s.id}>
                            {s.label}
                        </option>
                    ))}
                </Select>
                <Button size="sm" leftIcon={<FiPlus />} onClick={add}>
                    Add
                </Button>
            </HStack>
            <Text fontSize="xs" color="gray.500" mt={1}>
                Added at the playhead.
            </Text>
            <Stack spacing={2} mt={2}>
                {stickers.map((s) => (
                    <Box
                        key={s.id}
                        borderWidth="1px"
                        borderColor="gray.200"
                        rounded="md"
                        p={2}
                    >
                        <Flex justify="space-between" align="center">
                            <Text fontSize="sm">{s.label}</Text>
                            <IconButton
                                aria-label="Remove sticker"
                                size="xs"
                                variant="ghost"
                                colorScheme="red"
                                icon={<FiTrash2 />}
                                onClick={() =>
                                    onChange(
                                        stickers.filter((x) => x.id !== s.id),
                                    )
                                }
                            />
                        </Flex>
                        <HStack mt={1}>
                            <SecondsInput
                                label="Start"
                                value={s.startSec}
                                max={totalSec}
                                onChange={(startSec) =>
                                    update(s.id, { startSec })
                                }
                            />
                            <SecondsInput
                                label="For"
                                value={s.durationSec}
                                max={Math.max(0.5, totalSec)}
                                onChange={(durationSec) =>
                                    update(s.id, {
                                        durationSec: Math.max(0.2, durationSec),
                                    })
                                }
                            />
                        </HStack>
                        <Select
                            size="xs"
                            mt={2}
                            value={s.position}
                            onChange={(e) =>
                                update(s.id, {
                                    position: e.target.value as OverlayPosition,
                                })
                            }
                        >
                            {POSITIONS.map((p) => (
                                <option key={p.value} value={p.value}>
                                    {p.label}
                                </option>
                            ))}
                        </Select>
                        <Box mt={1}>
                            <SizeSlider
                                value={s.sizePct}
                                min={8}
                                max={60}
                                onChange={(sizePct) =>
                                    update(s.id, { sizePct })
                                }
                            />
                        </Box>
                    </Box>
                ))}
            </Stack>
        </Box>
    );
};

const SecondsInput: React.FC<{
    label: string;
    value: number;
    max: number;
    onChange: (v: number) => void;
}> = ({ label, value, max, onChange }) => (
    <HStack spacing={1}>
        <Text fontSize="xs" color="gray.600">
            {label}
        </Text>
        <NumberInput
            size="xs"
            w="70px"
            min={0}
            max={max}
            step={0.1}
            precision={1}
            value={value}
            onChange={(_, n) => {
                if (Number.isFinite(n)) onChange(n);
            }}
        >
            <NumberInputField aria-label={`${label} (seconds)`} />
        </NumberInput>
        <Text fontSize="xs" color="gray.500">
            s
        </Text>
    </HStack>
);
