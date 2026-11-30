import React from "react";
import {
    Box,
    Button,
    ButtonGroup,
    Checkbox,
    FormControl,
    FormLabel,
    HStack,
    IconButton,
    Input,
    Progress,
    Select,
    Slider,
    SliderFilledTrack,
    SliderThumb,
    SliderTrack,
    Stack,
    Text,
    Wrap,
    WrapItem,
} from "@chakra-ui/react";
import {
    ASPECT_PRESETS,
    Adjustments,
    AspectPresetId,
    Size,
    TextLayer,
} from "src/lib/imageEditing";
import { BackgroundRemovalProgress } from "src/lib/backgroundRemoval";
import { BackgroundFill, bgRemovalLimitText } from "./useBackgroundRemoval";

// ---------------------------------------------------------------------------

type CropPanelProps = {
    aspect: AspectPresetId;
    maxWidth: number | null;
    output: Size | null;
    onAspect: (a: AspectPresetId) => void;
    onRotate: (delta: number) => void;
    onFlip: (axis: "h" | "v") => void;
    onMaxWidth: (w: number | null) => void;
};

export const MAX_WIDTH_OPTIONS = [640, 1280, 1920, 2560];

export const CropPanel: React.FC<CropPanelProps> = ({
    aspect,
    maxWidth,
    output,
    onAspect,
    onRotate,
    onFlip,
    onMaxWidth,
}) => (
    <Stack spacing={4}>
        <Box>
            <Text fontSize="sm" fontWeight="semibold" mb={2}>
                Aspect ratio
            </Text>
            <Wrap spacing={2}>
                {ASPECT_PRESETS.map((p) => (
                    <WrapItem key={p.id}>
                        <Button
                            size="xs"
                            variant={aspect === p.id ? "solid" : "outline"}
                            colorScheme={aspect === p.id ? "teal" : "gray"}
                            onClick={() => onAspect(p.id)}
                            aria-pressed={aspect === p.id}
                        >
                            {p.label}
                        </Button>
                    </WrapItem>
                ))}
            </Wrap>
        </Box>
        <Box>
            <Text fontSize="sm" fontWeight="semibold" mb={2}>
                Rotate and flip
            </Text>
            <ButtonGroup size="xs" variant="outline" isAttached={false}>
                <IconButton
                    aria-label="Rotate left"
                    icon={<span aria-hidden>&#8634;</span>}
                    onClick={() => onRotate(-90)}
                />
                <IconButton
                    aria-label="Rotate right"
                    icon={<span aria-hidden>&#8635;</span>}
                    onClick={() => onRotate(90)}
                />
                <Button onClick={() => onFlip("h")}>Flip H</Button>
                <Button onClick={() => onFlip("v")}>Flip V</Button>
            </ButtonGroup>
        </Box>
        <FormControl>
            <FormLabel fontSize="sm" fontWeight="semibold" mb={1}>
                Output max width
            </FormLabel>
            <Select
                size="sm"
                value={maxWidth == null ? "original" : String(maxWidth)}
                onChange={(e) =>
                    onMaxWidth(
                        e.target.value === "original"
                            ? null
                            : Number(e.target.value),
                    )
                }
                aria-label="Output max width"
            >
                {MAX_WIDTH_OPTIONS.map((w) => (
                    <option key={w} value={w}>
                        {w}px{w === 1280 ? " (thumbnail)" : ""}
                    </option>
                ))}
                <option value="original">Original size</option>
            </Select>
            {output && (
                <Text
                    fontSize="xs"
                    color="gray.500"
                    mt={1}
                    data-testid="output-size"
                >
                    Output: {output.width} x {output.height}px
                </Text>
            )}
        </FormControl>
    </Stack>
);

// ---------------------------------------------------------------------------

const ADJUST_CONTROLS: {
    key: keyof Adjustments;
    label: string;
    min: number;
    max: number;
    step: number;
    unit: string;
}[] = [
    {
        key: "brightness",
        label: "Brightness",
        min: 0,
        max: 200,
        step: 1,
        unit: "%",
    },
    {
        key: "contrast",
        label: "Contrast",
        min: 0,
        max: 200,
        step: 1,
        unit: "%",
    },
    {
        key: "saturation",
        label: "Saturation",
        min: 0,
        max: 200,
        step: 1,
        unit: "%",
    },
    {
        key: "grayscale",
        label: "Grayscale",
        min: 0,
        max: 100,
        step: 1,
        unit: "%",
    },
    { key: "blur", label: "Blur", min: 0, max: 20, step: 0.5, unit: "px" },
    { key: "sharpen", label: "Sharpen", min: 0, max: 2, step: 0.05, unit: "" },
];

export const LabeledSlider: React.FC<{
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    unit?: string;
    isDisabled?: boolean;
    onChange: (v: number) => void;
}> = ({ label, value, min, max, step, unit = "", isDisabled, onChange }) => (
    <Box>
        <HStack justify="space-between" mb={1}>
            <Text fontSize="sm">{label}</Text>
            <Text
                fontSize="xs"
                color="gray.500"
                sx={{ fontVariantNumeric: "tabular-nums" }}
            >
                {Math.round(value * 100) / 100}
                {unit}
            </Text>
        </HStack>
        <Slider
            aria-label={label}
            value={value}
            min={min}
            max={max}
            step={step}
            isDisabled={isDisabled}
            onChange={onChange}
            focusThumbOnChange={false}
        >
            <SliderTrack>
                <SliderFilledTrack bg="teal.400" />
            </SliderTrack>
            <SliderThumb />
        </Slider>
    </Box>
);

export const AdjustPanel: React.FC<{
    adjustments: Adjustments;
    webgl: boolean;
    /** Canvas 2D ctx.filter support (brightness ... blur) */
    filterSupported: boolean;
    onChange: (key: keyof Adjustments, v: number) => void;
}> = ({ adjustments, webgl, filterSupported, onChange }) => (
    <Stack spacing={3}>
        {ADJUST_CONTROLS.map((c) => (
            <LabeledSlider
                key={c.key}
                label={c.label}
                value={adjustments[c.key]}
                min={c.min}
                max={c.max}
                step={c.step}
                unit={c.unit}
                isDisabled={c.key === "sharpen" ? !webgl : !filterSupported}
                onChange={(v) => onChange(c.key, v)}
            />
        ))}
        {!filterSupported && (
            <Text fontSize="xs" color="gray.500">
                Colour and blur adjustments aren&apos;t supported in this
                browser. Try a recent Chrome, Edge, Firefox or Safari.
            </Text>
        )}
        {!webgl && (
            <Text fontSize="xs" color="gray.500">
                Sharpen needs WebGL, which isn&apos;t available in this browser.
            </Text>
        )}
    </Stack>
);

// ---------------------------------------------------------------------------

export const TextPanel: React.FC<{
    layers: TextLayer[];
    selectedId: string | null;
    onSelect: (id: string | null) => void;
    onAdd: () => void;
    onUpdate: (id: string, patch: Partial<TextLayer>) => void;
    onRemove: (id: string) => void;
}> = ({ layers, selectedId, onSelect, onAdd, onUpdate, onRemove }) => {
    const layer = layers.find((l) => l.id === selectedId) ?? null;
    return (
        <Stack spacing={3}>
            <HStack justify="space-between">
                <Text fontSize="sm" fontWeight="semibold">
                    Text layers
                </Text>
                <Button size="xs" colorScheme="teal" onClick={onAdd}>
                    Add text
                </Button>
            </HStack>
            {!layers.length && (
                <Text fontSize="xs" color="gray.500">
                    Add a title, then drag it on the preview to position it.
                </Text>
            )}
            <Wrap spacing={1}>
                {layers.map((l, i) => (
                    <WrapItem key={l.id}>
                        <Button
                            size="xs"
                            variant={l.id === selectedId ? "solid" : "outline"}
                            onClick={() => onSelect(l.id)}
                            maxW="140px"
                        >
                            <Text noOfLines={1}>
                                {l.text || `Text ${i + 1}`}
                            </Text>
                        </Button>
                    </WrapItem>
                ))}
            </Wrap>
            {layer && (
                <Stack
                    spacing={3}
                    borderTop="1px solid"
                    borderColor="gray.100"
                    pt={3}
                >
                    <Input
                        size="sm"
                        value={layer.text}
                        onChange={(e) =>
                            onUpdate(layer.id, { text: e.target.value })
                        }
                        aria-label="Text content"
                    />
                    <LabeledSlider
                        label="Font size"
                        value={layer.fontSize}
                        min={12}
                        max={300}
                        step={1}
                        unit="px"
                        onChange={(v) => onUpdate(layer.id, { fontSize: v })}
                    />
                    <HStack>
                        <Text fontSize="sm" flex={1}>
                            Colour
                        </Text>
                        <Input
                            type="color"
                            size="sm"
                            w="56px"
                            p={1}
                            value={layer.color}
                            onChange={(e) =>
                                onUpdate(layer.id, { color: e.target.value })
                            }
                            aria-label="Text colour"
                        />
                    </HStack>
                    <Checkbox
                        size="sm"
                        isChecked={layer.bold}
                        onChange={(e) =>
                            onUpdate(layer.id, { bold: e.target.checked })
                        }
                    >
                        Bold
                    </Checkbox>
                    <HStack>
                        <Checkbox
                            size="sm"
                            flex={1}
                            isChecked={!!layer.background}
                            onChange={(e) =>
                                onUpdate(layer.id, {
                                    background: e.target.checked
                                        ? "rgba(0, 0, 0, 0.6)"
                                        : null,
                                })
                            }
                        >
                            Background pill
                        </Checkbox>
                        {layer.background && (
                            <Input
                                type="color"
                                size="sm"
                                w="56px"
                                p={1}
                                value={
                                    /^#[0-9a-f]{6}$/i.test(layer.background)
                                        ? layer.background
                                        : "#000000"
                                }
                                onChange={(e) =>
                                    onUpdate(layer.id, {
                                        background: e.target.value,
                                    })
                                }
                                aria-label="Pill colour"
                            />
                        )}
                    </HStack>
                    <Button
                        size="xs"
                        variant="ghost"
                        colorScheme="red"
                        alignSelf="flex-start"
                        onClick={() => onRemove(layer.id)}
                    >
                        Delete text
                    </Button>
                </Stack>
            )}
        </Stack>
    );
};

// ---------------------------------------------------------------------------

export const BackgroundPanel: React.FC<{
    fill: BackgroundFill;
    customColor: string;
    progress: BackgroundRemovalProgress | null;
    error: string;
    canRestore: boolean;
    onFill: (f: BackgroundFill) => void;
    onCustomColor: (c: string) => void;
    onRemove: () => void;
    onCancel: () => void;
    onRestore: () => void;
}> = ({
    fill,
    customColor,
    progress,
    error,
    canRestore,
    onFill,
    onCustomColor,
    onRemove,
    onCancel,
    onRestore,
}) => (
    <Stack spacing={3}>
        <Text fontSize="xs" color="gray.500">
            Runs on your computer ({bgRemovalLimitText()}). The first use
            downloads a ~94 MB model, which is then reused.
        </Text>
        <HStack>
            <Select
                size="sm"
                value={fill}
                isDisabled={!!progress}
                onChange={(e) => onFill(e.target.value as BackgroundFill)}
                aria-label="Background fill"
            >
                <option value="transparent">Transparent</option>
                <option value="white">White</option>
                <option value="black">Black</option>
                <option value="custom">Custom colour</option>
            </Select>
            {fill === "custom" && (
                <Input
                    size="sm"
                    type="color"
                    w="56px"
                    p={1}
                    value={customColor}
                    isDisabled={!!progress}
                    onChange={(e) => onCustomColor(e.target.value)}
                    aria-label="Custom background colour"
                />
            )}
        </HStack>
        {progress ? (
            <>
                <Progress
                    size="sm"
                    colorScheme="teal"
                    value={Math.round(progress.progress * 100)}
                    isIndeterminate={!progress.progress}
                />
                <HStack justify="space-between">
                    <Text fontSize="xs">
                        {progress.message || "Removing background..."}
                    </Text>
                    <Button size="xs" variant="ghost" onClick={onCancel}>
                        Cancel
                    </Button>
                </HStack>
            </>
        ) : (
            <HStack>
                <Button size="sm" colorScheme="teal" onClick={onRemove}>
                    Remove background
                </Button>
                {canRestore && (
                    <Button size="sm" variant="ghost" onClick={onRestore}>
                        Restore original
                    </Button>
                )}
            </HStack>
        )}
        {error && (
            <Text fontSize="sm" color="orange.600" role="status">
                {error}
            </Text>
        )}
    </Stack>
);
