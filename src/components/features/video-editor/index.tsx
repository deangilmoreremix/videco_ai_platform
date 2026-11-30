/**
 * "Edit video": trim / split / reorder / merge clips, burn in captions, add a
 * logo and Lottie stickers, preview with @remotion/player and export in the
 * browser with @remotion/web-renderer. The result is uploaded and replaces
 * videos.url / final_url; the previous file is kept in previous_urls so the
 * user can revert.
 *
 * Heavy: load this module with next/dynamic ({ ssr: false }) only when the
 * editor opens.
 */
import {
    Alert,
    AlertDescription,
    AlertIcon,
    Box,
    Button,
    Divider,
    Flex,
    HStack,
    Modal,
    ModalBody,
    ModalCloseButton,
    ModalContent,
    ModalFooter,
    ModalHeader,
    ModalOverlay,
    Progress,
    Spinner,
    Stack,
    Text,
    useToast,
} from "@chakra-ui/react";
import { Player, type PlayerRef } from "@remotion/player";
import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { FiPlus, FiRotateCcw, FiScissors } from "react-icons/fi";
import { parseStoredCaptions, type StoredCaptions } from "src/lib/captions";
import {
    EditedVideo,
    sanitizeEditedVideoProps,
    type EditedVideoLogo,
    type EditedVideoProps,
} from "src/remotion/compositions";
import {
    evenDimensions,
    locateFrame,
    moveItem,
    offsetCaptionsForClips,
    splitClip,
    totalDurationInFrames,
    type CaptionStyle,
} from "src/remotion/lib";
import { getVideoMetadata } from "src/remotion/media-duration";
import { safeHttpUrl } from "src/remotion/safe-url";
import { uploadToStorage } from "src/services";
import { ClipRow } from "./ClipRow";
import { exportEditedVideo, ExportUnsupportedError } from "./exportVideo";
import { CaptionsPanel, LogoPanel, PanelTitle, StickersPanel } from "./Panels";
import { absoluteStickerUrl } from "./stickers";
import { newId, type EditorClip, type EditorSticker } from "./types";
import {
    currentFile,
    loadVideoRow,
    revertTargetIndex,
    revertToPreviousVersion,
    saveEditedVersion,
    type VideoRowForEditor,
} from "./versions";

const FPS = 30;

export type VideoEditorModalProps = {
    isOpen: boolean;
    onClose: () => void;
    videoId: string;
    /** Called after the row points at a new file (export or revert). */
    onVideoChanged?: (change: {
        url: string;
        showCaptions: boolean;
        /** The row's captions after the change (timed to the new file). */
        captions: StoredCaptions | null;
    }) => void;
};

type Phase =
    | { kind: "idle" }
    | { kind: "rendering"; progress: number }
    | { kind: "uploading" }
    | { kind: "saving" };

const errorMessage = (e: unknown) =>
    e instanceof Error ? e.message : String(e ?? "Something went wrong");

const VideoEditorModal: React.FC<VideoEditorModalProps> = ({
    isOpen,
    onClose,
    videoId,
    onVideoChanged,
}) => {
    const toast = useToast();
    const playerRef = useRef<PlayerRef>(null);
    const abortRef = useRef<AbortController | null>(null);
    const clipInput = useRef<HTMLInputElement>(null);

    const [row, setRow] = useState<VideoRowForEditor | null>(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [dims, setDims] = useState({ width: 1280, height: 720 });
    const [clips, setClips] = useState<EditorClip[]>([]);
    const [burnCaptions, setBurnCaptions] = useState(false);
    const [captionStyle, setCaptionStyle] = useState<CaptionStyle>("line");
    const [logo, setLogo] = useState<EditedVideoLogo | null>(null);
    const [stickers, setStickers] = useState<EditorSticker[]>([]);
    const [uploadingClip, setUploadingClip] = useState(false);
    const [uploadingLogo, setUploadingLogo] = useState(false);
    const [phase, setPhase] = useState<Phase>({ kind: "idle" });
    const [exportError, setExportError] = useState<string | null>(null);

    const stored = useMemo(() => parseStoredCaptions(row?.captions), [row]);
    const hasCaptions = !!stored?.items.length;
    const sourceUrl = row ? currentFile(row) || "" : "";
    // Only the latest load may write state (videoId can change mid-load).
    const loadToken = useRef(0);

    const load = useCallback(async () => {
        const token = ++loadToken.current;
        const current = () => token === loadToken.current;
        setLoading(true);
        setLoadError(null);
        setRow(null);
        setClips([]);
        try {
            const r = await loadVideoRow(videoId);
            if (!current()) return;
            if (!r) throw new Error("Video not found.");
            const src = currentFile(r);
            if (!src) throw new Error("This video has no file yet.");
            const meta = await getVideoMetadata(src);
            if (!current()) return;
            setRow(r);
            if (meta.width && meta.height) {
                setDims(evenDimensions(meta.width, meta.height, 1920));
            }
            setClips([
                {
                    id: newId("clip"),
                    name: "Original video",
                    src,
                    trimStartSec: 0,
                    trimEndSec: meta.durationSec,
                    durationSec: meta.durationSec,
                },
            ]);
            setStickers([]);
            setLogo(null);
            setBurnCaptions(false);
        } catch (e) {
            if (current()) setLoadError(errorMessage(e));
        } finally {
            if (current()) setLoading(false);
        }
    }, [videoId]);

    useEffect(() => {
        if (isOpen && videoId) load();
        return () => {
            // Invalidate an in-flight load when closing or switching video.
            loadToken.current++;
        };
    }, [isOpen, videoId, load]);

    // Stop an export when the modal unmounts.
    useEffect(() => () => abortRef.current?.abort(), []);

    const durationInFrames = useMemo(
        () => totalDurationInFrames(clips, FPS),
        [clips],
    );
    const totalSec = durationInFrames / FPS;

    const inputProps: EditedVideoProps = useMemo(
        () => ({
            clips: clips.map(
                ({ src, trimStartSec, trimEndSec, durationSec }) => ({
                    src,
                    trimStartSec,
                    trimEndSec,
                    durationSec,
                }),
            ),
            captions: hasCaptions && burnCaptions ? stored.items : [],
            captionsSrc: sourceUrl,
            captionStyle,
            showCaptions: hasCaptions && burnCaptions,
            logo: logo || undefined,
            overlays: stickers.map(
                ({
                    id,
                    lottieUrl,
                    startSec,
                    durationSec,
                    position,
                    sizePct,
                }) => ({
                    id,
                    lottieUrl: absoluteStickerUrl(lottieUrl),
                    startSec,
                    durationSec,
                    position,
                    sizePct,
                }),
            ),
            width: dims.width,
            height: dims.height,
            fps: FPS,
        }),
        [
            clips,
            hasCaptions,
            burnCaptions,
            stored,
            sourceUrl,
            captionStyle,
            logo,
            stickers,
            dims,
        ],
    );

    const playheadFrame = () => playerRef.current?.getCurrentFrame() ?? 0;

    const splitAtPlayhead = () => {
        const at = locateFrame(clips, FPS, playheadFrame());
        if (!at) return;
        const next = splitClip(clips, at.index, at.sourceSec);
        if (next === clips) {
            toast({
                status: "info",
                title: "Move the playhead away from the clip's edges to split it.",
            });
            return;
        }
        const original = clips[at.index];
        setClips(
            next.map((c, i) =>
                i === at.index || i === at.index + 1
                    ? {
                          ...(c as EditorClip),
                          id: i === at.index ? original.id : newId("clip"),
                          name:
                              i === at.index
                                  ? original.name
                                  : `${original.name} (part 2)`,
                      }
                    : (c as EditorClip),
            ),
        );
    };

    const addClip = async (file: File) => {
        setUploadingClip(true);
        try {
            const { url } = await uploadToStorage(file);
            const meta = await getVideoMetadata(url);
            setClips((prev) => [
                ...prev,
                {
                    id: newId("clip"),
                    name: file.name,
                    src: url,
                    trimStartSec: 0,
                    trimEndSec: meta.durationSec,
                    durationSec: meta.durationSec,
                },
            ]);
        } catch (e) {
            toast({
                status: "error",
                title: "Could not add the clip",
                description: errorMessage(e),
            });
        } finally {
            setUploadingClip(false);
        }
    };

    const uploadLogo = async (file: File) => {
        setUploadingLogo(true);
        try {
            const { url } = await uploadToStorage(file);
            setLogo((prev) => ({
                url,
                position: prev?.position ?? "top-right",
                sizePct: prev?.sizePct ?? 15,
            }));
        } catch (e) {
            toast({
                status: "error",
                title: "Could not upload the logo",
                description: errorMessage(e),
            });
        } finally {
            setUploadingLogo(false);
        }
    };

    /**
     * The stored captions re-timed to the exported file (cuts, trims and
     * reordering applied), keeping the other StoredCaptions fields; null
     * when no caption survives the edit.
     */
    const retimedCaptions = (): unknown => {
        if (!row?.captions) return row?.captions ?? null;
        if (!stored) return row.captions;
        const safe = sanitizeEditedVideoProps(inputProps);
        const items = offsetCaptionsForClips(
            stored.items,
            safe.clips,
            FPS,
            safeHttpUrl(sourceUrl) ?? "",
        );
        if (!items.length) return null;
        return { ...(row.captions as object), items };
    };

    const startExport = async () => {
        if (!row || loading || uploadingClip || uploadingLogo) return;
        setExportError(null);
        playerRef.current?.pause();
        const controller = new AbortController();
        abortRef.current = controller;
        setPhase({ kind: "rendering", progress: 0 });
        try {
            const result = await exportEditedVideo(inputProps, {
                signal: controller.signal,
                onProgress: (progress) =>
                    setPhase({ kind: "rendering", progress }),
            });
            if (controller.signal.aborted) return;
            setPhase({ kind: "uploading" });
            const file = new File(
                [result.blob],
                `edited-${Date.now()}.${result.extension}`,
                {
                    type:
                        result.blob.type ||
                        (result.container === "mp4"
                            ? "video/mp4"
                            : "video/webm"),
                },
            );
            const { url } = await uploadToStorage(file);
            setPhase({ kind: "saving" });
            const captionsBurnedIn = !!inputProps.showCaptions;
            const next = await saveEditedVersion(row, url, {
                captions: captionsBurnedIn ? null : retimedCaptions(),
                // Burned in: the player must not draw them a second time.
                showCaptions: captionsBurnedIn ? false : undefined,
            });
            setRow(next);
            onVideoChanged?.({
                url,
                showCaptions: next.show_captions !== false,
                captions: parseStoredCaptions(next.captions),
            });
            toast({
                status: "success",
                title: "Edited video saved",
                description: captionsBurnedIn
                    ? "Captions are now part of the video, so the player's own captions were turned off."
                    : undefined,
            });
            onClose();
        } catch (e) {
            if (controller.signal.aborted) {
                toast({ status: "info", title: "Export cancelled" });
            } else {
                setExportError(
                    e instanceof ExportUnsupportedError
                        ? e.message
                        : `Export failed: ${errorMessage(e)}`,
                );
            }
        } finally {
            abortRef.current = null;
            setPhase({ kind: "idle" });
        }
    };

    const cancelExport = () => abortRef.current?.abort();

    const revert = async () => {
        if (!row || loading || uploadingClip || uploadingLogo) return;
        setPhase({ kind: "saving" });
        try {
            const next = await revertToPreviousVersion(row);
            setRow(next);
            onVideoChanged?.({
                url: currentFile(next) || "",
                showCaptions: next.show_captions !== false,
                captions: parseStoredCaptions(next.captions),
            });
            toast({ status: "success", title: "Previous version restored" });
            onClose();
        } catch (e) {
            toast({
                status: "error",
                title: "Could not revert",
                description: errorMessage(e),
            });
        } finally {
            setPhase({ kind: "idle" });
        }
    };

    const busy = phase.kind !== "idle";
    // Loading or an upload in flight: don't save a half-built edit.
    const blocked = busy || loading || uploadingClip || uploadingLogo || !row;
    const canRevert =
        !!row?.versionsAvailable && revertTargetIndex(row.previous_urls) >= 0;
    const aspect = dims.width / dims.height;

    return (
        <Modal
            isOpen={isOpen}
            onClose={busy ? () => undefined : onClose}
            size="full"
            closeOnOverlayClick={false}
        >
            <ModalOverlay />
            <ModalContent>
                <ModalHeader>Edit video</ModalHeader>
                {!busy && <ModalCloseButton />}
                <ModalBody>
                    {loading ? (
                        <Flex justify="center" py={20}>
                            <Spinner />
                        </Flex>
                    ) : loadError ? (
                        <Alert status="error" rounded="md">
                            <AlertIcon />
                            <AlertDescription>{loadError}</AlertDescription>
                        </Alert>
                    ) : clips.length ? (
                        <Flex
                            gap={6}
                            direction={{ base: "column", lg: "row" }}
                            align="flex-start"
                        >
                            <Box flex="1" minW={0} w="full">
                                <Box
                                    w="full"
                                    maxW={`calc(60vh * ${aspect})`}
                                    mx="auto"
                                    bg="black"
                                    rounded="md"
                                    overflow="hidden"
                                >
                                    <Player
                                        ref={playerRef}
                                        component={EditedVideo}
                                        inputProps={inputProps}
                                        durationInFrames={durationInFrames}
                                        compositionWidth={dims.width}
                                        compositionHeight={dims.height}
                                        fps={FPS}
                                        controls
                                        acknowledgeRemotionLicense
                                        style={{ width: "100%" }}
                                    />
                                </Box>
                                <Flex
                                    mt={4}
                                    mb={2}
                                    justify="space-between"
                                    align="center"
                                    wrap="wrap"
                                    gap={2}
                                >
                                    <Text fontWeight="semibold">
                                        Clips · {totalSec.toFixed(1)}s total
                                    </Text>
                                    <HStack>
                                        <Button
                                            size="sm"
                                            leftIcon={<FiScissors />}
                                            onClick={splitAtPlayhead}
                                            isDisabled={busy}
                                        >
                                            Split at playhead
                                        </Button>
                                        <input
                                            ref={clipInput}
                                            type="file"
                                            accept="video/*"
                                            hidden
                                            onChange={(e) => {
                                                const f = e.target.files?.[0];
                                                if (f) addClip(f);
                                                e.target.value = "";
                                            }}
                                        />
                                        <Button
                                            size="sm"
                                            leftIcon={<FiPlus />}
                                            onClick={() =>
                                                clipInput.current?.click()
                                            }
                                            isLoading={uploadingClip}
                                            loadingText="Uploading"
                                            isDisabled={busy}
                                        >
                                            Add clip
                                        </Button>
                                    </HStack>
                                </Flex>
                                <Stack spacing={2}>
                                    {clips.map((clip, i) => (
                                        <ClipRow
                                            key={clip.id}
                                            clip={clip}
                                            index={i}
                                            count={clips.length}
                                            onChange={(c) =>
                                                setClips((prev) =>
                                                    prev.map((x) =>
                                                        x.id === c.id ? c : x,
                                                    ),
                                                )
                                            }
                                            onMove={(d) =>
                                                setClips((prev) =>
                                                    moveItem(prev, i, d),
                                                )
                                            }
                                            onDelete={() =>
                                                setClips((prev) =>
                                                    prev.filter(
                                                        (x) => x.id !== clip.id,
                                                    ),
                                                )
                                            }
                                        />
                                    ))}
                                </Stack>
                            </Box>
                            <Stack
                                w={{ base: "full", lg: "340px" }}
                                flexShrink={0}
                                spacing={4}
                                divider={<Divider />}
                            >
                                <CaptionsPanel
                                    available={hasCaptions}
                                    burnIn={burnCaptions}
                                    style={captionStyle}
                                    onBurnIn={setBurnCaptions}
                                    onStyle={setCaptionStyle}
                                />
                                <LogoPanel
                                    logo={logo}
                                    uploading={uploadingLogo}
                                    onUpload={uploadLogo}
                                    onChange={setLogo}
                                />
                                <StickersPanel
                                    stickers={stickers}
                                    totalSec={totalSec}
                                    playheadSec={() => playheadFrame() / FPS}
                                    onChange={setStickers}
                                />
                                <Box>
                                    <PanelTitle>Versions</PanelTitle>
                                    {row?.versionsAvailable ? (
                                        <Button
                                            size="sm"
                                            leftIcon={<FiRotateCcw />}
                                            onClick={revert}
                                            isDisabled={!canRevert || blocked}
                                        >
                                            Revert to previous version
                                        </Button>
                                    ) : (
                                        <Text fontSize="xs" color="gray.500">
                                            Version history isn&apos;t enabled
                                            on this project yet, so an export
                                            can&apos;t be undone.
                                        </Text>
                                    )}
                                    {row?.versionsAvailable && !canRevert && (
                                        <Text
                                            fontSize="xs"
                                            color="gray.500"
                                            mt={1}
                                        >
                                            No earlier version yet.
                                        </Text>
                                    )}
                                </Box>
                            </Stack>
                        </Flex>
                    ) : null}
                </ModalBody>
                <ModalFooter flexDir="column" alignItems="stretch" gap={2}>
                    {exportError && (
                        <Alert status="error" rounded="md">
                            <AlertIcon />
                            <AlertDescription fontSize="sm">
                                {exportError}
                            </AlertDescription>
                        </Alert>
                    )}
                    {busy && (
                        <Box>
                            <Text fontSize="sm" mb={1}>
                                {phase.kind === "rendering"
                                    ? `Rendering ${Math.round(
                                          phase.progress * 100,
                                      )}% (keep this tab open)`
                                    : phase.kind === "uploading"
                                    ? "Uploading…"
                                    : "Saving…"}
                            </Text>
                            <Progress
                                size="sm"
                                rounded="md"
                                colorScheme="green"
                                value={
                                    phase.kind === "rendering"
                                        ? phase.progress * 100
                                        : undefined
                                }
                                isIndeterminate={phase.kind !== "rendering"}
                            />
                        </Box>
                    )}
                    <HStack justify="flex-end">
                        {phase.kind === "rendering" ? (
                            <Button variant="outline" onClick={cancelExport}>
                                Cancel export
                            </Button>
                        ) : (
                            <Button
                                variant="ghost"
                                onClick={onClose}
                                isDisabled={busy}
                            >
                                Close
                            </Button>
                        )}
                        <Button
                            bg="#05405A"
                            color="white"
                            _hover={{ bg: "#0a5675" }}
                            onClick={startExport}
                            isLoading={busy}
                            isDisabled={blocked || !clips.length || !!loadError}
                        >
                            Export &amp; save
                        </Button>
                    </HStack>
                </ModalFooter>
            </ModalContent>
        </Modal>
    );
};

export default VideoEditorModal;
