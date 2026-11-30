import {
    Box,
    Button,
    FormControl,
    FormLabel,
    HStack,
    Progress,
    Radio,
    RadioGroup,
    Stack,
    Switch,
    Text,
    useToast,
} from "@chakra-ui/react";
import { useRouter } from "next/router";
import React, { useEffect, useRef, useState } from "react";
import {
    CAPTION_MODEL_SIZE_MB,
    CaptionModelChoice,
    CaptionProgress,
    CaptionsUnsupportedError,
    StoredCaptions,
    captionsToSrt,
    generateCaptions,
    parseStoredCaptions,
    toCaptionLines,
} from "src/lib/captions";
import type { CaptionStyle } from "src/lib/playbackTypes";
import { supabase } from "src/services";
import { updateVideoRow } from "./save-video";

const STAGE_LABEL: Record<CaptionProgress["stage"], string> = {
    checking: "Checking your browser…",
    downloading: "Downloading the speech model (first time only)…",
    "preparing-audio": "Reading the audio…",
    transcribing: "Transcribing…",
};

type CaptionsPanelProps = {
    /** Called after captions or their visibility change, to refresh the player. */
    onChange?: (captions: StoredCaptions | null, show: boolean) => void;
    /** Called after the caption style is saved, to refresh the player. */
    onStyleChange?: (style: CaptionStyle) => void;
};

/**
 * Generate AI captions for the open video in the browser (Whisper on WebGPU),
 * store them on videos.captions, and let the owner hide or download them.
 */
export const CaptionsPanel: React.FC<CaptionsPanelProps> = ({
    onChange,
    onStyleChange,
}) => {
    const router = useRouter();
    const toast = useToast();
    const videoId = router.query.id as string | undefined;

    const [videoUrl, setVideoUrl] = useState<string>("");
    const [language, setLanguage] = useState<string | null>(null);
    const [captions, setCaptions] = useState<StoredCaptions | null>(null);
    const [show, setShow] = useState(true);
    const [style, setStyle] = useState<CaptionStyle>("line");
    // Bumped per video and per style save, so a slower response for an
    // older video (or an older save) can't overwrite the current one.
    const styleToken = useRef(0);
    const [choice, setChoice] = useState<CaptionModelChoice>("fast");
    const [progress, setProgress] = useState<CaptionProgress | null>(null);
    const [error, setError] = useState<string>("");
    const abortRef = useRef<AbortController | null>(null);
    // A save (visibility / remove / new captions) is in flight.
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!videoId) return;
        // Don't show or write the previous video's captions while loading.
        let stale = false;
        setVideoUrl("");
        setLanguage(null);
        setCaptions(null);
        setShow(true);
        setStyle("line");
        styleToken.current++;
        supabase
            .from("videos")
            .select(
                "url, final_url, language, captions, show_captions, caption_style",
            )
            .eq("id", videoId)
            .maybeSingle()
            .then(({ data }) => {
                if (stale || !data) return;
                setVideoUrl(data.final_url || data.url || "");
                setLanguage(data.language ?? null);
                setCaptions(parseStoredCaptions(data.captions));
                setShow(data.show_captions ?? true);
                setStyle(data.caption_style === "tiktok" ? "tiktok" : "line");
            });
        return () => {
            stale = true;
            abortRef.current?.abort();
        };
    }, [videoId]);

    const save = async (next: StoredCaptions | null, nextShow: boolean) => {
        setSaving(true);
        try {
            const { error: dbError } = await supabase
                .from("videos")
                .update({ captions: next, show_captions: nextShow })
                .eq("id", videoId);
            if (dbError) throw dbError;
            setCaptions(next);
            setShow(nextShow);
            onChange?.(next, nextShow);
        } finally {
            setSaving(false);
        }
    };

    /** Visibility only: never rewrites the captions themselves. */
    const saveVisibility = async (nextShow: boolean) => {
        setSaving(true);
        try {
            const { error: dbError } = await supabase
                .from("videos")
                .update({ show_captions: nextShow })
                .eq("id", videoId);
            if (dbError) throw dbError;
            setShow(nextShow);
            onChange?.(captions, nextShow);
        } finally {
            setSaving(false);
        }
    };

    /** Caption style only (Line / Word highlight). */
    const saveStyle = async (next: CaptionStyle) => {
        const token = ++styleToken.current;
        const forVideo = videoId;
        const previous = style;
        setStyle(next);
        setSaving(true);
        try {
            await updateVideoRow(forVideo, { caption_style: next });
            if (token !== styleToken.current) return;
            onStyleChange?.(next);
        } catch (e) {
            if (token !== styleToken.current) return;
            console.error("[captions] style", e);
            setStyle(previous);
            setError("Couldn't save the caption style. Try again.");
        } finally {
            setSaving(false);
        }
    };

    const generate = async () => {
        if (!videoUrl) {
            setError("This video has no file yet. Upload or record one first.");
            return;
        }
        setError("");
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const result = await generateCaptions(videoUrl, {
                choice,
                language,
                signal: controller.signal,
                onProgress: setProgress,
            });
            if (!result.items.length) {
                setError("No speech was found in this video.");
                return;
            }
            await save(result, true);
            toast({ title: "Captions added", status: "success" });
        } catch (e) {
            if (controller.signal.aborted) {
                setError("Cancelled.");
            } else if (e instanceof CaptionsUnsupportedError) {
                setError(e.message);
            } else {
                console.error("[captions]", e);
                setError(
                    "Couldn't create captions. Check your connection and try again.",
                );
            }
        } finally {
            setProgress(null);
            abortRef.current = null;
        }
    };

    const downloadSrt = () => {
        if (!captions) return;
        const blob = new Blob([captionsToSrt(captions.items)], {
            type: "application/x-subrip",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "captions.srt";
        a.click();
        URL.revokeObjectURL(url);
    };

    const busy = progress !== null;
    const preview = captions ? toCaptionLines(captions.items).slice(0, 3) : [];

    return (
        <Box>
            <Text fontWeight="bold">AI captions</Text>
            <Text fontWeight="thin" fontSize="12" mb={4}>
                Captions are created on your computer, so nothing is sent to a
                transcription service. The speech model downloads once and is
                then reused.
            </Text>

            {/* Quality stays available so captions can be regenerated as Accurate. */}
            <FormControl mb={4} isDisabled={busy || saving}>
                <FormLabel fontSize="sm">Quality</FormLabel>
                <RadioGroup
                    value={choice}
                    onChange={(v) => setChoice(v as CaptionModelChoice)}
                >
                    <Stack>
                        <Radio value="fast">
                            Fast (about {CAPTION_MODEL_SIZE_MB.fast} MB
                            download)
                        </Radio>
                        <Radio value="accurate">
                            Accurate (about {CAPTION_MODEL_SIZE_MB.accurate} MB
                            download)
                        </Radio>
                    </Stack>
                </RadioGroup>
            </FormControl>

            {busy && (
                <Box mb={4}>
                    <Text fontSize="sm" mb={2}>
                        {STAGE_LABEL[progress.stage]}
                    </Text>
                    <Progress
                        size="sm"
                        colorScheme="teal"
                        value={
                            progress.progress === null
                                ? undefined
                                : Math.round(progress.progress * 100)
                        }
                        isIndeterminate={progress.progress === null}
                    />
                </Box>
            )}

            {error && (
                <Text color="red.500" fontSize="sm" mb={3} role="alert">
                    {error}
                </Text>
            )}

            {captions && (
                <Box mb={4}>
                    <FormControl display="flex" alignItems="center" mb={3}>
                        <FormLabel htmlFor="show-captions" mb="0">
                            Show captions to viewers
                        </FormLabel>
                        <Switch
                            id="show-captions"
                            isChecked={show}
                            isDisabled={saving || busy}
                            onChange={(e) =>
                                saveVisibility(e.target.checked).catch(() =>
                                    setError("Couldn't save. Try again."),
                                )
                            }
                        />
                    </FormControl>
                    <FormControl mb={3} isDisabled={saving || busy}>
                        <FormLabel fontSize="sm">Caption style</FormLabel>
                        <RadioGroup
                            value={style}
                            onChange={(v) => saveStyle(v as CaptionStyle)}
                        >
                            <HStack spacing={5}>
                                <Radio value="line">Line</Radio>
                                <Radio value="tiktok">Word highlight</Radio>
                            </HStack>
                        </RadioGroup>
                    </FormControl>
                    <Box
                        bg="gray.50"
                        rounded="md"
                        p={3}
                        fontSize="sm"
                        color="gray.700"
                    >
                        {preview.map((l, i) => (
                            <Text key={i}>“{l.text}”</Text>
                        ))}
                        {captions.items.length > 0 && (
                            <Text color="gray.500" mt={1}>
                                {toCaptionLines(captions.items).length} lines
                            </Text>
                        )}
                    </Box>
                </Box>
            )}

            <HStack spacing={3}>
                {busy ? (
                    <Button
                        variant="outline"
                        onClick={() => abortRef.current?.abort()}
                    >
                        Cancel
                    </Button>
                ) : (
                    <Button
                        colorScheme="teal"
                        onClick={generate}
                        isDisabled={saving}
                    >
                        {captions ? "Regenerate" : "Generate captions"}
                    </Button>
                )}
                {captions && !busy && (
                    <>
                        <Button variant="outline" onClick={downloadSrt}>
                            Download .srt
                        </Button>
                        <Button
                            variant="ghost"
                            colorScheme="red"
                            isDisabled={saving}
                            onClick={() =>
                                save(null, show).catch(() =>
                                    setError("Couldn't save. Try again."),
                                )
                            }
                        >
                            Remove
                        </Button>
                    </>
                )}
            </HStack>
        </Box>
    );
};
