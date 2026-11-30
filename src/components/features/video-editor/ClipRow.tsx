import {
    Box,
    Flex,
    HStack,
    IconButton,
    NumberDecrementStepper,
    NumberIncrementStepper,
    NumberInput,
    NumberInputField,
    NumberInputStepper,
    RangeSlider,
    RangeSliderFilledTrack,
    RangeSliderThumb,
    RangeSliderTrack,
    Text,
    Tooltip,
} from "@chakra-ui/react";
import React from "react";
import { FiArrowDown, FiArrowUp, FiTrash2 } from "react-icons/fi";
import { MIN_CLIP_SEC } from "src/remotion/lib";
import type { EditorClip } from "./types";

type Props = {
    clip: EditorClip;
    index: number;
    count: number;
    onChange: (next: EditorClip) => void;
    onMove: (delta: -1 | 1) => void;
    onDelete: () => void;
};

const round = (n: number) => Math.round(n * 10) / 10;

export const ClipRow: React.FC<Props> = ({
    clip,
    index,
    count,
    onChange,
    onMove,
    onDelete,
}) => {
    const max = clip.durationSec || Math.max(clip.trimEndSec, 1);
    const setTrim = (start: number, end: number) => {
        const s = Math.min(Math.max(0, start), max - MIN_CLIP_SEC);
        const e = Math.max(Math.min(max, end), s + MIN_CLIP_SEC);
        onChange({ ...clip, trimStartSec: round(s), trimEndSec: round(e) });
    };

    return (
        <Box borderWidth="1px" borderColor="gray.200" rounded="md" p={3}>
            <Flex align="center" justify="space-between" mb={2} gap={2}>
                <Text fontSize="sm" fontWeight="semibold" noOfLines={1}>
                    {index + 1}. {clip.name}
                </Text>
                <HStack spacing={1}>
                    <Text fontSize="xs" color="gray.500" mr={2}>
                        {(clip.trimEndSec - clip.trimStartSec).toFixed(1)}s
                    </Text>
                    <Tooltip label="Move up">
                        <IconButton
                            aria-label="Move clip up"
                            size="xs"
                            variant="ghost"
                            icon={<FiArrowUp />}
                            isDisabled={index === 0}
                            onClick={() => onMove(-1)}
                        />
                    </Tooltip>
                    <Tooltip label="Move down">
                        <IconButton
                            aria-label="Move clip down"
                            size="xs"
                            variant="ghost"
                            icon={<FiArrowDown />}
                            isDisabled={index === count - 1}
                            onClick={() => onMove(1)}
                        />
                    </Tooltip>
                    <Tooltip label="Delete clip">
                        <IconButton
                            aria-label="Delete clip"
                            size="xs"
                            variant="ghost"
                            colorScheme="red"
                            icon={<FiTrash2 />}
                            isDisabled={count <= 1}
                            onClick={onDelete}
                        />
                    </Tooltip>
                </HStack>
            </Flex>
            <Box px={2}>
                <RangeSlider
                    aria-label={["Trim in", "Trim out"]}
                    min={0}
                    max={max}
                    step={0.1}
                    minStepsBetweenThumbs={1}
                    value={[clip.trimStartSec, clip.trimEndSec]}
                    onChange={([s, e]) => setTrim(s, e)}
                >
                    <RangeSliderTrack>
                        <RangeSliderFilledTrack bg="#05405A" />
                    </RangeSliderTrack>
                    <RangeSliderThumb index={0} />
                    <RangeSliderThumb index={1} />
                </RangeSlider>
            </Box>
            <HStack spacing={3} mt={1}>
                <TrimInput
                    label="In"
                    value={clip.trimStartSec}
                    max={max}
                    onChange={(v) => setTrim(v, clip.trimEndSec)}
                />
                <TrimInput
                    label="Out"
                    value={clip.trimEndSec}
                    max={max}
                    onChange={(v) => setTrim(clip.trimStartSec, v)}
                />
                <Text fontSize="xs" color="gray.500">
                    of {max.toFixed(1)}s
                </Text>
            </HStack>
        </Box>
    );
};

const TrimInput: React.FC<{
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
            w="80px"
            min={0}
            max={max}
            step={0.1}
            precision={1}
            value={value}
            onChange={(_, n) => {
                if (Number.isFinite(n)) onChange(n);
            }}
        >
            <NumberInputField aria-label={`Trim ${label}`} />
            <NumberInputStepper>
                <NumberIncrementStepper />
                <NumberDecrementStepper />
            </NumberInputStepper>
        </NumberInput>
    </HStack>
);
