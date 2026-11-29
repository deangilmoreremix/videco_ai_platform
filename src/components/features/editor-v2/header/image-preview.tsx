import React, { useEffect, useRef, useState } from "react";
import {
    Box,
    Button,
    FormControl,
    FormLabel,
    HStack,
    Image,
    Input,
    Progress,
    Select,
    Switch,
    Text,
} from "@chakra-ui/react";
import { supabase, uploadToStorage } from "src/services";
import {
    BackgroundRemovalProgress,
    backgroundRemovalErrorMessage,
    canRemoveBackground,
    fillTransparentBackground,
    removeImageBackground,
} from "src/lib/backgroundRemoval";
import { useRouter } from "next/router";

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

    const fetchPreview = async () => {
        try {
            const { data } = await supabase
                .from("videos")
                .select("preview, url")
                .eq("id", router.query.id)
                .single();
            if (data) {
                setPreview(data.preview);
                setUrl(data.url);
            }
        } catch (error) {
            console.log("error..", error);
        }
    };
    useEffect(() => {
        fetchPreview();
    }, []);

    // called every time a file's `status` changes
    const prepareImage = async (file: File): Promise<File> => {
        if (!removeBg) return file;
        if (!canRemoveBackground(file)) {
            setNotice(
                "Background removal needs a PNG, JPG or WebP under 60 MB. Uploading the original.",
            );
            return file;
        }
        try {
            const cutout = await removeImageBackground(file, {
                onProgress: setBgProgress,
            });
            if (fill === "transparent") return cutout;
            const color = fill === "custom" ? customColor : fill;
            return await fillTransparentBackground(cutout, color);
        } catch (error) {
            console.log("background removal failed..", error);
            setNotice(
                `${backgroundRemovalErrorMessage(
                    error,
                )} Uploading the original.`,
            );
            return file;
        } finally {
            setBgProgress(null);
        }
    };

    const handleChangeStatus = async (file?: File) => {
        if (!file) return;
        setNotice("");
        setUploading(true);
        let uploadedData: { url: string };
        try {
            uploadedData = await uploadToStorage(await prepareImage(file));
        } catch (error) {
            console.log("upload failed..", error);
            setUploading(false);
            return;
        }
        setUploading(false);
        setUploaded(true);
        setPreview(uploadedData.url);
        try {
            await supabase
                .from("videos")
                .update({
                    preview: uploadedData.url,
                })
                .eq("id", router.query.id);
        } catch (error) {
            console.log("error..", error);
        }
    };

    const handleRemove = async () => {
        try {
            await supabase
                .from("videos")
                .update({
                    preview: "",
                })
                .eq("id", router.query.id);
            setPreview("");
        } catch (error) {
            console.log("error..", error);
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
                    onChange={(e) => handleChangeStatus(e.target.files?.[0])}
                />

                <Button
                    p={12}
                    w="full"
                    onClick={() => fileInput.current?.click()}
                    fontWeight="normal"
                    fontSize="large"
                    position="relative"
                    zIndex={1}
                >
                    {bgProgress
                        ? bgProgress.message || "Removing background..."
                        : uploading
                        ? "Uploading..."
                        : uploaded
                        ? "Uploaded"
                        : preview
                        ? "Change preview image"
                        : "Click to upload preview image"}
                </Button>

                {uploading && (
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
            <Box w="full" mb={4}>
                <FormControl display="flex" alignItems="center">
                    <FormLabel htmlFor="remove-bg" mb="0" fontSize="sm">
                        Remove background
                    </FormLabel>
                    <Switch
                        id="remove-bg"
                        isChecked={removeBg}
                        isDisabled={uploading}
                        onChange={(e) => setRemoveBg(e.target.checked)}
                    />
                </FormControl>
                {removeBg && (
                    <>
                        <Text fontSize="xs" color="gray.500" mt={1}>
                            Runs on your computer. The first use downloads a ~94
                            MB model, which is then reused.
                        </Text>
                        <HStack mt={2}>
                            <Select
                                size="sm"
                                value={fill}
                                isDisabled={uploading}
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
                                    isDisabled={uploading}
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
                    <Button
                        mt={2}
                        onClick={handleRemove}
                        float="left"
                        variant="ghost"
                        textDecor="underline"
                    >
                        Remove Preview Image
                    </Button>
                </>
            )}
        </Box>
    );
};
