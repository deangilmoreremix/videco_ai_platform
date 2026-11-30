import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    Box,
    Button,
    Center,
    Flex,
    HStack,
    Link,
    Modal,
    ModalBody,
    ModalCloseButton,
    ModalContent,
    ModalFooter,
    ModalHeader,
    ModalOverlay,
    Spinner,
    Stack,
    Tab,
    TabList,
    TabPanel,
    TabPanels,
    Tabs,
    Text,
} from "@chakra-ui/react";
import {
    AspectPresetId,
    aspectRatioOf,
    buildFilterString,
    outputSize,
} from "src/lib/imageEditing";
import { OpenverseImage } from "src/lib/openverse";
import { isWebGLAvailable } from "src/lib/webglFilters";
import { AdjustPanel, BackgroundPanel, CropPanel, TextPanel } from "./Panels";
import { CropView } from "./CropView";
import { OutputPreview } from "./OutputPreview";
import { StockImagePicker } from "./StockImagePicker";
import { exportEdit, supportsCanvasFilter } from "./render";
import { BackgroundFill, useBackgroundRemoval } from "./useBackgroundRemoval";
import {
    EditorSource,
    useEditState,
    useEditorImage,
    useOrientedCanvas,
} from "./useImageEditor";

export type ImageEditorSaveMeta = {
    /** Credit line when the image came from Openverse */
    attribution?: string;
    stockImage?: OpenverseImage;
    width: number;
    height: number;
};

export type ImageEditorProps = {
    isOpen: boolean;
    onClose: () => void;
    /** File/Blob, image URL, or Openverse image. Omit to show the picker. */
    source?: File | Blob | string | OpenverseImage | null;
    onSave: (file: File, meta: ImageEditorSaveMeta) => void | Promise<void>;
    title?: string;
    defaultAspect?: AspectPresetId;
    /** null = keep original size */
    defaultMaxWidth?: number | null;
    /**
     * Existing credit for a URL `source` (e.g. re-editing a stock image that
     * was saved earlier). Shown and returned on save while that source is
     * being edited; dropped if the user switches to another image.
     */
    attribution?: string;
};

const TABS = ["Crop & size", "Adjust", "Text", "Background"] as const;
const CHECKER =
    "repeating-conic-gradient(#e2e8f0 0% 25%, #f7fafc 0% 50%) 50% / 16px 16px";

function toEditorSource(s: ImageEditorProps["source"]): EditorSource | null {
    if (!s) return null;
    if (typeof s === "string") return { kind: "url", url: s };
    if (typeof Blob !== "undefined" && s instanceof Blob) {
        return { kind: "file", file: s };
    }
    return { kind: "stock", image: s as OpenverseImage };
}

export const ImageEditor: React.FC<ImageEditorProps> = (props) => (
    <Modal
        isOpen={props.isOpen}
        onClose={props.onClose}
        size="6xl"
        closeOnOverlayClick={false}
        scrollBehavior="inside"
    >
        <ModalOverlay />
        {/* Body mounts only while open, so every open starts fresh. */}
        {props.isOpen && <ImageEditorContent {...props} />}
    </Modal>
);

const ImageEditorContent: React.FC<ImageEditorProps> = ({
    onClose,
    source: sourceProp,
    onSave,
    title = "Edit image",
    defaultAspect = "16:9",
    defaultMaxWidth = 1280,
    attribution: attributionProp,
}) => {
    const fileInput = useRef<HTMLInputElement>(null);
    const [source, setSource] = useState<EditorSource | null>(() =>
        toEditorSource(sourceProp),
    );
    const lastProp = useRef(sourceProp);
    useEffect(() => {
        if (lastProp.current === sourceProp) return;
        lastProp.current = sourceProp;
        setSource(toEditorSource(sourceProp));
    }, [sourceProp]);

    const img = useEditorImage(source);
    const base = img.current;
    const defaults = useMemo(
        () => ({ aspect: defaultAspect, maxWidth: defaultMaxWidth }),
        [defaultAspect, defaultMaxWidth],
    );
    const edit = useEditState(defaults, base?.size ?? null, img.original);
    const { state } = edit;
    const { canvas: oriented, error: orientError } = useOrientedCanvas(
        base?.image ?? null,
        state.rotation,
        state.flipH,
        state.flipV,
    );

    const [tab, setTab] = useState(0);
    const [selectedText, setSelectedText] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState("");
    const [fill, setFill] = useState<BackgroundFill>("transparent");
    const [customColor, setCustomColor] = useState("#05405A");
    const webgl = useMemo(() => isWebGLAvailable(), []);
    const filterSupported = useMemo(() => supportsCanvasFilter(), []);
    const [renderError, setRenderError] = useState("");
    const viewError = img.error || orientError || renderError;

    const bg = useBackgroundRemoval(img.replace);
    const stock = source?.kind === "stock" ? source.image : null;
    const credit =
        stock?.attribution ??
        (source?.kind === "url" &&
        typeof sourceProp === "string" &&
        source.url === sourceProp
            ? attributionProp || undefined
            : undefined);

    const output =
        state.crop && oriented ? outputSize(state.crop, state.maxWidth) : null;

    const handleAddText = useCallback(() => {
        const fontSize = Math.max(
            24,
            Math.round((output?.width ?? 1280) * 0.06),
        );
        setSelectedText(edit.addText({ fontSize }));
        setTab(2);
    }, [edit.addText, output?.width]);

    const handleReset = () => {
        bg.cancel();
        img.restore();
        edit.reset();
        setSelectedText(null);
    };

    const handleSave = async () => {
        if (!oriented || !base) return;
        setSaving(true);
        setSaveError("");
        let file: File;
        try {
            file = await exportEdit(oriented, state, {
                opaqueSource: base.opaque,
                fileName: base.file.name,
            });
        } catch (e) {
            console.log("image editor export failed..", e);
            setSaveError("Couldn't create the image. Please try again.");
            setSaving(false);
            return;
        }
        try {
            const size = outputSize(state.crop, state.maxWidth);
            // The caller may upload here; on failure the editor stays open
            // with the edits intact.
            await onSave(file, {
                attribution: credit,
                stockImage: stock ?? undefined,
                width: size.width,
                height: size.height,
            });
        } catch (e) {
            console.log("image editor save failed..", e);
            setSaveError(
                (e instanceof Error && e.message) ||
                    "Couldn't save the image. Please try again.",
            );
        } finally {
            setSaving(false);
        }
    };

    const pickFile = (file?: File) => {
        if (file) setSource({ kind: "file", file });
    };

    const showSourceStep = !source;
    const ready = !!(base && oriented && state.crop && edit.bounds);

    return (
        <ModalContent data-testid="image-editor">
            <ModalHeader>
                {showSourceStep ? "Choose an image" : title}
            </ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
                <input
                    ref={fileInput}
                    type="file"
                    accept=".jpg, .jpeg, .png, .webp"
                    hidden
                    onChange={(e) => {
                        pickFile(e.target.files?.[0]);
                        e.target.value = "";
                    }}
                />
                {showSourceStep ? (
                    <Stack spacing={4}>
                        <Button
                            variant="outline"
                            py={8}
                            borderStyle="dashed"
                            onClick={() => fileInput.current?.click()}
                        >
                            Upload from your computer
                        </Button>
                        <Text fontSize="sm" fontWeight="semibold">
                            Or find a free image
                        </Text>
                        <StockImagePicker
                            autoFocus
                            onPick={(image) =>
                                setSource({ kind: "stock", image })
                            }
                        />
                    </Stack>
                ) : (
                    <Flex gap={6} direction={{ base: "column", lg: "row" }}>
                        <Stack flex={1} minW={0} spacing={2}>
                            <Center
                                bg={CHECKER}
                                borderRadius="md"
                                minH="320px"
                                p={3}
                                overflow="hidden"
                            >
                                {viewError ? (
                                    <Text color="red.500" role="alert">
                                        {viewError}
                                    </Text>
                                ) : !ready ? (
                                    <Spinner />
                                ) : tab === 0 ? (
                                    <CropView
                                        image={oriented}
                                        bounds={edit.bounds}
                                        crop={state.crop}
                                        aspect={aspectRatioOf(state.aspect)}
                                        filter={
                                            filterSupported
                                                ? buildFilterString({
                                                      ...state.adjustments,
                                                      blur: 0,
                                                  })
                                                : "none"
                                        }
                                        onChange={edit.setCrop}
                                    />
                                ) : (
                                    <OutputPreview
                                        oriented={oriented}
                                        state={state}
                                        opaqueSource={base.opaque}
                                        selectedTextId={selectedText}
                                        onSelectText={setSelectedText}
                                        onMoveText={edit.updateText}
                                        onError={setRenderError}
                                    />
                                )}
                            </Center>
                            {img.notice && (
                                <Text
                                    fontSize="sm"
                                    color="orange.600"
                                    role="status"
                                >
                                    {img.notice}
                                </Text>
                            )}
                            {credit && (
                                <Text
                                    fontSize="xs"
                                    color="gray.600"
                                    data-testid="attribution"
                                >
                                    {credit}
                                    {stock?.foreign_landing_url && (
                                        <>
                                            {" "}
                                            <Link
                                                href={stock.foreign_landing_url}
                                                isExternal
                                                color="teal.600"
                                            >
                                                Source
                                            </Link>
                                        </>
                                    )}
                                    {stock?.license_url && (
                                        <>
                                            {" "}
                                            <Link
                                                href={stock.license_url}
                                                isExternal
                                                color="teal.600"
                                            >
                                                License
                                            </Link>
                                        </>
                                    )}
                                </Text>
                            )}
                            <HStack>
                                <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => setSource(null)}
                                    isDisabled={saving || bg.busy}
                                >
                                    Choose a different image
                                </Button>
                            </HStack>
                        </Stack>
                        <Box w={{ base: "full", lg: "300px" }} flexShrink={0}>
                            <Tabs
                                size="sm"
                                variant="soft-rounded"
                                colorScheme="teal"
                                index={tab}
                                onChange={setTab}
                                isLazy
                            >
                                <TabList flexWrap="wrap" gap={1}>
                                    {TABS.map((t) => (
                                        <Tab key={t} isDisabled={!ready}>
                                            {t}
                                        </Tab>
                                    ))}
                                </TabList>
                                <TabPanels>
                                    <TabPanel px={0}>
                                        <CropPanel
                                            aspect={state.aspect}
                                            maxWidth={state.maxWidth}
                                            output={output}
                                            onAspect={edit.setAspect}
                                            onRotate={edit.rotate}
                                            onFlip={edit.flip}
                                            onMaxWidth={edit.setMaxWidth}
                                        />
                                    </TabPanel>
                                    <TabPanel px={0}>
                                        <AdjustPanel
                                            adjustments={state.adjustments}
                                            webgl={webgl}
                                            filterSupported={filterSupported}
                                            onChange={edit.adjust}
                                        />
                                    </TabPanel>
                                    <TabPanel px={0}>
                                        <TextPanel
                                            layers={state.textLayers}
                                            selectedId={selectedText}
                                            onSelect={setSelectedText}
                                            onAdd={handleAddText}
                                            onUpdate={edit.updateText}
                                            onRemove={(id) => {
                                                edit.removeText(id);
                                                setSelectedText(null);
                                            }}
                                        />
                                    </TabPanel>
                                    <TabPanel px={0}>
                                        <BackgroundPanel
                                            fill={fill}
                                            customColor={customColor}
                                            progress={bg.progress}
                                            error={bg.error}
                                            canRestore={
                                                !!base && base !== img.original
                                            }
                                            onFill={setFill}
                                            onCustomColor={setCustomColor}
                                            onRemove={() =>
                                                img.original &&
                                                bg.run(
                                                    img.original.file,
                                                    fill,
                                                    customColor,
                                                )
                                            }
                                            onCancel={bg.cancel}
                                            onRestore={img.restore}
                                        />
                                    </TabPanel>
                                </TabPanels>
                            </Tabs>
                        </Box>
                    </Flex>
                )}
            </ModalBody>
            <ModalFooter gap={2}>
                {saveError && (
                    <Text fontSize="sm" color="red.500" mr="auto" role="alert">
                        {saveError}
                    </Text>
                )}
                {!showSourceStep && (
                    <Button
                        variant="ghost"
                        onClick={handleReset}
                        isDisabled={!ready || saving}
                        mr={saveError ? 0 : "auto"}
                    >
                        Reset
                    </Button>
                )}
                <Button variant="ghost" onClick={onClose} isDisabled={saving}>
                    Cancel
                </Button>
                {!showSourceStep && (
                    <Button
                        colorScheme="teal"
                        onClick={handleSave}
                        isLoading={saving}
                        isDisabled={!ready || bg.busy}
                    >
                        Save
                    </Button>
                )}
            </ModalFooter>
        </ModalContent>
    );
};

export default ImageEditor;
