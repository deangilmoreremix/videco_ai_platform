import React, { useEffect, useRef, useState } from "react";
import {
    Box,
    Button,
    FormControl,
    FormLabel,
    HStack,
    Image,
    Input,
    Link,
    Progress,
    Select,
    Switch,
    Text,
} from "@chakra-ui/react";
import { supabase, uploadToStorage } from "src/services";
import {
    BG_REMOVAL_MAX_BYTES,
    BackgroundRemovalProgress,
    backgroundRemovalErrorMessage,
    canRemoveBackground,
    fillTransparentBackground,
    removeImageBackground,
} from "src/lib/backgroundRemoval";
import { useRouter } from "next/router";
import dynamic from "next/dynamic";
import type { ImageEditorSaveMeta } from "src/components/features/image-editor";
import type { OpenverseImage } from "src/lib/openverse";

// Loaded on demand: the editor (Canvas/WebGL, stock search) isn't needed
// until the user opens it.
const ImageEditor = dynamic(
    () =>
        import("src/components/features/image-editor/ImageEditor").then(
            (m) => m.ImageEditor,
        ),
    { ssr: false },
);

const BG_LIMIT_MB = Math.round(BG_REMOVAL_MAX_BYTES / (1024 * 1024));

type EditorSourceInput = File | string | OpenverseImage | null;

interface VideoPreviewProps {
    src: string;
}

export const VideoPreview: React.FC<VideoPreviewProps> = ({ src: _src }) => {
    // Thumbnails go to Supabase Storage like other media (upstream used
    // next-s3-upload, which needs AWS credentials this deploy doesn't have).
    const fileInput = useRef<HTMLInputElement>(null);
    const [uploading, setUploading] = useState(false);
    const [uploaded, setUploaded] = useState(false);
    const router = useRouter();
    const [preview, setPreview] = useState<string>("");
    const [_url, setUrl] = useState<string>("");
    // Background removal runs locally in the browser (BG0).
    const [removeBg, setRemoveBg] = useState(false);
    const [fill, setFill] = useState<
        "transparent" | "white" | "black" | "custom"
    >("transparent");
    const [customColor, setCustomColor] = useState("#05405A");
    const [bgProgress, setBgProgress] =
        useState<BackgroundRemovalProgress | null>(null);
    const [notice, setNotice] = useState("");
    // Background removal before the editor opens (quick switch).
    const [preparing, setPreparing] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [editorOpen, setEditorOpen] = useState(false);
    const [editorSource, setEditorSource] = useState<EditorSourceInput>(null);
    // Credit for an Openverse image. Kept in memory only: there is no DB
    // column for it, so it is lost on reload.
    const [attribution, setAttribution] = useState("");
    const busy = uploading || preparing || removing || !!bgProgress;
    const videoId =
        router.isReady && typeof router.query.id === "string"
            ? router.query.id
            : null;

    // One operation (prepare / upload / remove) at a time. Starting one
    // aborts the previous and resets the busy flags; a superseded operation
    // never touches state, so it can't restore an old preview.
    const opId = useRef(0);
    const opCtrl = useRef<AbortController | null>(null);
    const resetBusy = () => {
        setPreparing(false);
        setUploading(false);
        setRemoving(false);
        setBgProgress(null);
    };
    const beginOp = () => {
        opCtrl.current?.abort();
        const ctrl = new AbortController();
        opCtrl.current = ctrl;
        const id = ++opId.current;
        resetBusy();
        return {
            signal: ctrl.signal,
            isCurrent: () => id === opId.current && !ctrl.signal.aborted,
        };
    };
    type Op = ReturnType<typeof beginOp>;
    const endOp = (op: Op) => {
        if (!op.isCurrent()) return;
        opCtrl.current = null;
        resetBusy();
    };
    useEffect(
        () => () => {
            opId.current++;
            opCtrl.current?.abort();
        },
        [],
    );

    useEffect(() => {
        if (!videoId) return;
        // Ignore the result if an upload/remove started meanwhile.
        const startId = opId.current;
        let cancelled = false;
        (async () => {
            const { data, error } = await supabase
                .from("videos")
                .select("preview, url")
                .eq("id", videoId)
                .single();
            if (cancelled || startId !== opId.current) return;
            if (error) {
                console.log("error..", error);
                return;
            }
            setPreview(data?.preview || "");
            setUrl(data?.url || "");
            setAttribution("");
        })().catch((error) => console.log("error..", error));
        return () => {
            cancelled = true;
        };
    }, [videoId]);

    /**
     * Persist videos.preview; supabase reports failures in `error`. The
     * operation's signal cancels the request when it is superseded or the
     * component unmounts. That narrows, but can't close, the window for a
     * stale write: a request the server already received may still commit.
     * Strict ordering would need a row version check on the server.
     */
    const savePreviewUrl = async (value: string, op: Op) => {
        if (!videoId) throw new Error("The video isn't loaded yet.");
        const { data, error } = await supabase
            .from("videos")
            .update({ preview: value })
            .eq("id", videoId)
            .select("id")
            .abortSignal(op.signal);
        if (!op.isCurrent()) return;
        if (error || !data?.length) {
            console.log("preview update failed..", error);
            throw new Error(
                "Couldn't save the preview to this video. Please try again.",
            );
        }
    };

    const prepareImage = async (file: File, op: Op): Promise<File> => {
        if (!removeBg) return file;
        if (!canRemoveBackground(file)) {
            setNotice(
                `Background removal needs a PNG, JPG or WebP under ${BG_LIMIT_MB} MB. Using the original.`,
            );
            return file;
        }
        try {
            const cutout = await removeImageBackground(file, {
                onProgress: (p) => op.isCurrent() && setBgProgress(p),
                signal: op.signal,
            });
            if (fill === "transparent") return cutout;
            const color = fill === "custom" ? customColor : fill;
            return await fillTransparentBackground(cutout, color);
        } catch (error) {
            if (!op.isCurrent()) return file;
            console.log("background removal failed..", error);
            setNotice(
                `${backgroundRemovalErrorMessage(error)} Using the original.`,
            );
            return file;
        } finally {
            if (op.isCurrent()) setBgProgress(null);
        }
    };

    const openEditor = (src: EditorSourceInput) => {
        setEditorSource(src);
        setEditorOpen(true);
    };

    // A chosen file is (optionally) background-removed, then edited.
    const handleFileChosen = async (file?: File) => {
        if (!file || busy || !videoId) return;
        const op = beginOp();
        setNotice("");
        setPreparing(true);
        try {
            const prepared = await prepareImage(file, op);
            if (op.isCurrent()) openEditor(prepared);
        } finally {
            endOp(op);
        }
    };

    /** Upload + save; throws a user-facing Error on failure. */
    const uploadPreview = async (file: File, credit: string) => {
        if (!videoId) throw new Error("The video isn't loaded yet.");
        const op = beginOp();
        setNotice("");
        setUploading(true);
        try {
            let uploadedData: { url: string };
            try {
                uploadedData = await uploadToStorage(file);
            } catch (error) {
                console.log("upload failed..", error);
                throw new Error("Upload failed. Please try again.");
            }
            if (!op.isCurrent()) return;
            await savePreviewUrl(uploadedData.url, op);
            if (!op.isCurrent()) return;
            setUploaded(true);
            setPreview(uploadedData.url);
            setAttribution(credit);
        } finally {
            endOp(op);
        }
    };

    // The editor stays open (with its edits) until the upload succeeds; a
    // thrown error is shown inside it.
    const handleEditorSave = async (file: File, meta: ImageEditorSaveMeta) => {
        await uploadPreview(file, meta.attribution || "");
        setEditorOpen(false);
    };

    const handleRemove = async () => {
        if (busy || !videoId) return;
        const op = beginOp();
        setNotice("");
        setRemoving(true);
        try {
            await savePreviewUrl("", op);
            if (!op.isCurrent()) return;
            setPreview("");
            setUploaded(false);
            setAttribution("");
        } catch (error) {
            if (op.isCurrent()) {
                setNotice(
                    (error as Error).message ||
                        "Couldn't remove the preview. Please try again.",
                );
            }
        } finally {
            endOp(op);
        }
    };

    return (
        <Box
            width="full"
            height="auto"
            position="relative"
            mt={2}
            display="flex"
            flexDir="column"
            alignItems="center"
        >
            {/* <FileInput accept=".mp4" onChange={handleChangeStatus} /> */}
            <Box
                display="flex"
                alignItems="center"
                justifyContent="center"
                border="1px dashed #000000"
                mb={4}
                mt={4}
                w="full"
                flexDirection="column"
            >
                <input
                    ref={fileInput}
                    type="file"
                    accept=".jpg, .jpeg, .png, .webp"
                    hidden
                    onChange={(e) => {
                        handleFileChosen(e.target.files?.[0]);
                        // allow choosing the same file again
                        e.target.value = "";
                    }}
                />

                <Button
                    p={12}
                    w="full"
                    onClick={() => fileInput.current?.click()}
                    isDisabled={busy || !videoId}
                    fontWeight="normal"
                    fontSize="large"
                    position="relative"
                    zIndex={1}
                >
                    {bgProgress
                        ? bgProgress.message || "Removing background..."
                        : uploading
                        ? "Uploading..."
                        : removing
                        ? "Removing..."
                        : uploaded
                        ? "Uploaded"
                        : preview
                        ? "Change preview image"
                        : "Click to upload preview image"}
                </Button>

                {(uploading || preparing) && (
                    <Progress
                        w="full"
                        colorScheme="teal"
                        size="sm"
                        value={
                            bgProgress
                                ? Math.round(bgProgress.progress * 100)
                                : undefined
                        }
                        isIndeterminate={!bgProgress}
                    />
                )}
            </Box>
            <HStack w="full" mb={4} spacing={2}>
                <Button
                    size="sm"
                    flex={1}
                    variant="outline"
                    onClick={() => openEditor(null)}
                    isDisabled={busy || !videoId}
                >
                    Find a free image
                </Button>
                {preview && (
                    <Button
                        size="sm"
                        flex={1}
                        variant="outline"
                        onClick={() => openEditor(preview)}
                        isDisabled={busy || !videoId}
                    >
                        Edit current image
                    </Button>
                )}
            </HStack>
            <Box w="full" mb={4}>
                <FormControl display="flex" alignItems="center">
                    <FormLabel htmlFor="remove-bg" mb="0" fontSize="sm">
                        Remove background
                    </FormLabel>
                    <Switch
                        id="remove-bg"
                        isChecked={removeBg}
                        isDisabled={busy}
                        onChange={(e) => setRemoveBg(e.target.checked)}
                    />
                </FormControl>
                {removeBg && (
                    <>
                        <Text fontSize="xs" color="gray.500" mt={1}>
                            Applied to uploaded files before editing. Runs on
                            your computer (PNG, JPG or WebP under {BG_LIMIT_MB}{" "}
                            MB). The first use downloads a ~94 MB model, which
                            is then reused.
                        </Text>
                        <HStack mt={2}>
                            <Select
                                size="sm"
                                value={fill}
                                isDisabled={busy}
                                onChange={(e) =>
                                    setFill(e.target.value as typeof fill)
                                }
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
                                    isDisabled={busy}
                                    onChange={(e) =>
                                        setCustomColor(e.target.value)
                                    }
                                    aria-label="Custom background colour"
                                />
                            )}
                        </HStack>
                    </>
                )}
                {notice && (
                    <Text fontSize="sm" color="orange.600" mt={2} role="status">
                        {notice}
                    </Text>
                )}
            </Box>
            {preview && (
                <>
                    <Image
                        src={preview}
                        objectFit="cover"
                        width="full"
                        height="300px"
                    />
                    {attribution && (
                        <Text
                            fontSize="xs"
                            color="gray.600"
                            mt={1}
                            alignSelf="flex-start"
                        >
                            Image credit: {attribution}{" "}
                            <Link
                                color="teal.600"
                                onClick={() =>
                                    navigator.clipboard
                                        ?.writeText(attribution)
                                        .catch(() => undefined)
                                }
                            >
                                Copy
                            </Link>
                        </Text>
                    )}
                    <Button
                        mt={2}
                        onClick={handleRemove}
                        isDisabled={busy || !videoId}
                        float="left"
                        variant="ghost"
                        textDecor="underline"
                    >
                        Remove Preview Image
                    </Button>
                </>
            )}
            {editorOpen && (
                <ImageEditor
                    isOpen={editorOpen}
                    onClose={() => setEditorOpen(false)}
                    source={editorSource}
                    onSave={handleEditorSave}
                    title="Edit thumbnail"
                    defaultAspect="16:9"
                    defaultMaxWidth={1280}
                    attribution={
                        typeof editorSource === "string"
                            ? attribution
                            : undefined
                    }
                />
            )}
        </Box>
    );
};
