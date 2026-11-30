import {
    Box,
    Button,
    HStack,
    IconButton,
    Input,
    Stack,
    Text,
    useToast,
} from "@chakra-ui/react";
import { useRouter } from "next/router";
import React, { useEffect, useRef, useState } from "react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { parseStoredCaptions, type Caption } from "src/lib/captions";
import {
    MAX_CHAPTERS,
    MAX_CHAPTER_TITLE,
    formatChapterTime,
    parseChapterTime,
    parseChapters,
    suggestChaptersFromCaptions,
} from "src/lib/chapters";
import type { Chapter } from "src/lib/playbackTypes";
import { supabase } from "src/services";
import { updateVideoRow } from "./save-video";

type ChaptersPanelProps = {
    /** Called after chapters are saved, to refresh the preview player. */
    onChange?: (chapters: Chapter[]) => void;
};

/** A row being edited: the time stays text until it parses. */
type Row = { key: number; time: string; title: string };

let rowKey = 0;
const toRows = (chapters: Chapter[]): Row[] =>
    chapters.map((c) => ({
        key: ++rowKey,
        time: formatChapterTime(c.startSec),
        title: c.title,
    }));

/**
 * Chapters for the open video: list, edit, add, remove, suggest from the
 * AI captions, and save to videos.chapters (validated by parseChapters).
 */
export const ChaptersPanel: React.FC<ChaptersPanelProps> = ({ onChange }) => {
    const router = useRouter();
    const toast = useToast();
    const videoId = router.query.id as string | undefined;

    const [rows, setRows] = useState<Row[]>([]);
    const [captions, setCaptions] = useState<Caption[]>([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    // Bumped when the video changes, so a save for the previous video
    // can't update this one's state.
    const videoToken = useRef(0);

    useEffect(() => {
        if (!videoId) return;
        // Don't show or write the previous video's chapters while loading.
        let stale = false;
        videoToken.current++;
        setRows([]);
        setCaptions([]);
        setError("");
        setLoading(true);
        supabase
            .from("videos")
            .select("chapters, captions")
            .eq("id", videoId)
            .maybeSingle()
            .then(({ data, error: dbError }) => {
                if (stale) return;
                setLoading(false);
                if (dbError) {
                    setError("Couldn't load the chapters.");
                    return;
                }
                setRows(toRows(parseChapters(data?.chapters)));
                setCaptions(parseStoredCaptions(data?.captions)?.items ?? []);
            });
        return () => {
            stale = true;
        };
    }, [videoId]);

    const badTime = (r: Row) => parseChapterTime(r.time) === null;
    const invalid = rows.some((r) => badTime(r) || !r.title.trim());

    const update = (key: number, patch: Partial<Row>) =>
        setRows((prev) =>
            prev.map((r) => (r.key === key ? { ...r, ...patch } : r)),
        );

    const add = () => {
        const last = rows
            .map((r) => parseChapterTime(r.time))
            .filter((n): n is number => n !== null)
            .reduce((a, b) => Math.max(a, b), -30);
        setRows((prev) => [
            ...prev,
            {
                key: ++rowKey,
                time: formatChapterTime(prev.length ? last + 30 : 0),
                title: "",
            },
        ]);
    };

    const suggest = () => {
        const suggested = suggestChaptersFromCaptions(captions);
        if (!suggested.length) {
            setError("No chapters could be suggested from the captions.");
            return;
        }
        setError("");
        setRows(toRows(suggested));
    };

    const save = async () => {
        if (invalid) {
            setError("Each chapter needs a time (m:ss) and a title.");
            return;
        }
        const token = videoToken.current;
        const chapters = parseChapters(
            rows.map((r) => ({
                startSec: parseChapterTime(r.time),
                title: r.title,
            })),
        );
        setSaving(true);
        setError("");
        try {
            await updateVideoRow(videoId, {
                chapters: chapters.length ? chapters : null,
            });
            if (token !== videoToken.current) return;
            setRows(toRows(chapters));
            onChange?.(chapters);
            toast({ title: "Chapters saved", status: "success" });
        } catch (e) {
            if (token !== videoToken.current) return;
            console.error("[chapters]", e);
            setError("Couldn't save. Try again.");
        } finally {
            setSaving(false);
        }
    };

    const hasCaptions = captions.length > 0;

    return (
        <Box>
            <Text fontWeight="bold">Chapters</Text>
            <Text fontWeight="thin" fontSize="12" mb={4}>
                Viewers see chapter markers on the timeline and can jump between
                them. Times are minutes:seconds from the start.
            </Text>

            <Stack spacing={2} mb={3}>
                {rows.map((r, i) => (
                    <HStack key={r.key} spacing={2}>
                        <Input
                            aria-label={`Chapter ${i + 1} start time`}
                            value={r.time}
                            onChange={(e) =>
                                update(r.key, { time: e.target.value })
                            }
                            isInvalid={badTime(r)}
                            placeholder="0:00"
                            w="80px"
                            size="sm"
                        />
                        <Input
                            aria-label={`Chapter ${i + 1} title`}
                            value={r.title}
                            maxLength={MAX_CHAPTER_TITLE}
                            onChange={(e) =>
                                update(r.key, { title: e.target.value })
                            }
                            isInvalid={!r.title.trim()}
                            placeholder="Chapter title"
                            size="sm"
                        />
                        <IconButton
                            aria-label={`Remove chapter ${i + 1}`}
                            icon={<FiTrash2 />}
                            size="sm"
                            variant="ghost"
                            colorScheme="red"
                            onClick={() =>
                                setRows((prev) =>
                                    prev.filter((x) => x.key !== r.key),
                                )
                            }
                        />
                    </HStack>
                ))}
                {!rows.length && !loading && (
                    <Text fontSize="sm" color="gray.500">
                        No chapters yet.
                    </Text>
                )}
            </Stack>

            {error && (
                <Text color="red.500" fontSize="sm" mb={3} role="alert">
                    {error}
                </Text>
            )}

            <HStack spacing={3} flexWrap="wrap">
                <Button
                    leftIcon={<FiPlus />}
                    size="sm"
                    variant="outline"
                    onClick={add}
                    isDisabled={loading || rows.length >= MAX_CHAPTERS}
                >
                    Add chapter
                </Button>
                <Button
                    size="sm"
                    variant="outline"
                    onClick={suggest}
                    isDisabled={loading || !hasCaptions}
                >
                    Suggest from captions
                </Button>
                <Button
                    size="sm"
                    colorScheme="teal"
                    onClick={save}
                    isLoading={saving}
                    isDisabled={loading || !videoId}
                >
                    Save
                </Button>
            </HStack>
            {!hasCaptions && !loading && (
                <Text fontSize="xs" color="gray.500" mt={2}>
                    Generate captions first to get chapter suggestions.
                </Text>
            )}
        </Box>
    );
};
