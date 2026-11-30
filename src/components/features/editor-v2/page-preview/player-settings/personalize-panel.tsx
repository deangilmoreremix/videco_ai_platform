import {
    Box,
    Button,
    Divider,
    FormControl,
    FormLabel,
    HStack,
    IconButton,
    Image,
    Input,
    Select,
    Stack,
    Switch,
    Text,
    useToast,
} from "@chakra-ui/react";
import { useSession } from "@supabase/auth-helpers-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { FiPlus, FiTrash2, FiUpload } from "react-icons/fi";
import { useBrandKit } from "src/hooks/getBrandKit";
import {
    overlayHasContent,
    type OverlayCorner,
    type OverlayPosition,
    type Personalization,
    type ViewerOverlayConfig,
} from "src/lib/playbackTypes";
import { cleanName } from "src/lib/personalization";
import {
    DEFAULT_OVERLAY_BRAND,
    OVERLAY_LIMITS,
    safeHexColor,
    sanitizeViewerOverlayConfig,
} from "src/remotion/sanitize";
import { supabase, uploadToStorage } from "src/services";
import { BUNDLED_STICKERS } from "src/components/features/video-editor/stickers";
import { updateVideoRow } from "./save-video";

// Remotion is heavy and browser-only: only load it when this panel opens.
const OverlayPreview = dynamic(() => import("./overlay-preview"), {
    ssr: false,
});

const TAGS = [
    { tag: "|FNAME|", label: "First name" },
    { tag: "|LNAME|", label: "Last name" },
    { tag: "|COMPANY|", label: "Company" },
];

const POSITION_LABELS: Record<OverlayPosition, string> = {
    top: "Top",
    center: "Center",
    bottom: "Bottom",
    "top-left": "Top left",
    "top-right": "Top right",
    "bottom-left": "Bottom left",
    "bottom-right": "Bottom right",
};
const POSITIONS = Object.keys(POSITION_LABELS) as OverlayPosition[];
const CORNERS: OverlayCorner[] = [
    "top-left",
    "top-right",
    "bottom-left",
    "bottom-right",
];

const MAX_LOGO_BYTES = 5 * 1024 * 1024;

type Draft = {
    greetingOn: boolean;
    template: string;
    fallbackName: string;
    greetingStart: number;
    greetingDuration: number;
    greetingPosition: OverlayPosition;
    logo: ViewerOverlayConfig["logo"];
    stickers: NonNullable<ViewerOverlayConfig["stickers"]>;
    primaryColor: string;
    textColor: string;
};

const emptyDraft = (brand = DEFAULT_OVERLAY_BRAND): Draft => ({
    greetingOn: true,
    template: "Hi |FNAME|!",
    fallbackName: "there",
    greetingStart: 0.5,
    greetingDuration: 4,
    greetingPosition: "top",
    logo: null,
    stickers: [],
    primaryColor: brand.primaryColor,
    textColor: brand.textColor,
});

function draftFromConfig(
    c: ViewerOverlayConfig | null,
    brand: typeof DEFAULT_OVERLAY_BRAND,
): Draft {
    if (!c) return emptyDraft(brand);
    const base = emptyDraft(brand);
    return {
        greetingOn: !!c.greeting,
        template: c.greeting?.template ?? base.template,
        fallbackName: c.greeting?.fallbackName ?? base.fallbackName,
        greetingStart: c.greeting?.startSec ?? base.greetingStart,
        greetingDuration: c.greeting?.durationSec ?? base.greetingDuration,
        greetingPosition: c.greeting?.position ?? base.greetingPosition,
        logo: c.logo ?? null,
        stickers: c.stickers ?? [],
        primaryColor: c.brand?.primaryColor ?? brand.primaryColor,
        textColor: c.brand?.textColor ?? brand.textColor,
    };
}

function configFromDraft(d: Draft): ViewerOverlayConfig {
    return sanitizeViewerOverlayConfig({
        version: 1,
        greeting: d.greetingOn
            ? {
                  template: d.template,
                  fallbackName: d.fallbackName,
                  startSec: d.greetingStart,
                  durationSec: d.greetingDuration,
                  position: d.greetingPosition,
              }
            : null,
        logo: d.logo,
        stickers: d.stickers,
        brand: { primaryColor: d.primaryColor, textColor: d.textColor },
    }) as ViewerOverlayConfig;
}

type PersonalizePanelProps = {
    /**
     * Called after the overlay is saved, and when the sample name changes,
     * to refresh the page preview's player.
     */
    onChange?: (
        overlay: ViewerOverlayConfig | null,
        personalization: Personalization,
    ) => void;
};

const NumberField: React.FC<{
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    onChange: (n: number) => void;
}> = ({ label, value, min, max, step = 0.5, onChange }) => (
    <FormControl>
        <FormLabel fontSize="xs" mb={1}>
            {label}
        </FormLabel>
        <Input
            type="number"
            size="sm"
            value={Number.isFinite(value) ? value : ""}
            min={min}
            max={max}
            step={step}
            onChange={(e) => onChange(Number(e.target.value))}
        />
    </FormControl>
);

const PositionField: React.FC<{
    label: string;
    value: OverlayPosition;
    options: OverlayPosition[];
    onChange: (p: OverlayPosition) => void;
}> = ({ label, value, options, onChange }) => (
    <FormControl>
        <FormLabel fontSize="xs" mb={1}>
            {label}
        </FormLabel>
        <Select
            size="sm"
            value={value}
            onChange={(e) => onChange(e.target.value as OverlayPosition)}
        >
            {options.map((p) => (
                <option key={p} value={p}>
                    {POSITION_LABELS[p]}
                </option>
            ))}
        </Select>
    </FormControl>
);

/**
 * Live personalized overlay for the open video: a greeting that uses the
 * viewer's name from the share link, a logo and Lottie stickers, drawn over
 * the video while it plays. Saved to videos.overlay (sanitised).
 */
export const PersonalizePanel: React.FC<PersonalizePanelProps> = ({
    onChange,
}) => {
    const router = useRouter();
    const toast = useToast();
    const session = useSession();
    const { getBrandKit } = useBrandKit();
    const videoId = router.query.id as string | undefined;

    const [draft, setDraft] = useState<Draft>(() => emptyDraft());
    const [savedConfig, setSavedConfig] = useState<ViewerOverlayConfig | null>(
        null,
    );
    const [sampleName, setSampleName] = useState("Alex");
    const [loading, setLoading] = useState(false);
    // The stored overlay has been read for the current video.
    const [loaded, setLoaded] = useState(false);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState("");
    const templateRef = useRef<HTMLInputElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    // Bumped when the video changes: saves / uploads for the previous video
    // must not touch this one's state.
    const videoToken = useRef(0);

    const userId = session?.user?.id;

    useEffect(() => {
        if (!videoId) return;
        let stale = false;
        videoToken.current++;
        setDraft(emptyDraft());
        setSavedConfig(null);
        setError("");
        setLoaded(false);
        setLoading(true);
        Promise.all([
            supabase
                .from("videos")
                .select("overlay")
                .eq("id", videoId)
                .maybeSingle(),
            userId
                ? getBrandKit(userId).catch(() => null)
                : Promise.resolve(null),
        ]).then(([{ data, error: dbError }, kits]) => {
            if (stale) return;
            setLoading(false);
            if (dbError) {
                setError("Couldn't load the overlay.");
                return;
            }
            const kit = Array.isArray(kits) ? kits[0] : null;
            const brand = {
                primaryColor: safeHexColor(
                    kit?.primary_color,
                    DEFAULT_OVERLAY_BRAND.primaryColor,
                ),
                textColor: safeHexColor(
                    kit?.primary_text_color,
                    DEFAULT_OVERLAY_BRAND.textColor,
                ),
            };
            const stored = sanitizeViewerOverlayConfig(data?.overlay);
            setSavedConfig(stored && overlayHasContent(stored) ? stored : null);
            setDraft(draftFromConfig(stored, brand));
            setLoaded(true);
        });
        return () => {
            stale = true;
        };
        // getBrandKit is recreated every render; the video and user matter.
    }, [videoId, userId]);

    const config = useMemo(() => configFromDraft(draft), [draft]);
    const personalization = useMemo<Personalization>(() => {
        const fname = cleanName(sampleName);
        return fname ? { fname } : {};
    }, [sampleName]);

    const set = (patch: Partial<Draft>) =>
        setDraft((prev) => ({ ...prev, ...patch }));

    const insertTag = (tag: string) => {
        const el = templateRef.current;
        const start = el?.selectionStart ?? draft.template.length;
        const end = el?.selectionEnd ?? start;
        const next = (
            draft.template.slice(0, start) +
            tag +
            draft.template.slice(end)
        ).slice(0, OVERLAY_LIMITS.templateMax);
        set({ template: next });
        requestAnimationFrame(() => {
            el?.focus();
            const pos = Math.min(start + tag.length, next.length);
            el?.setSelectionRange(pos, pos);
        });
    };

    const uploadLogo = async (file: File | undefined) => {
        if (!file) return;
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
            setError("The logo must be a PNG, JPEG, WebP or GIF image.");
            return;
        }
        if (file.size > MAX_LOGO_BYTES) {
            setError("The logo must be smaller than 5 MB.");
            return;
        }
        const token = videoToken.current;
        setUploading(true);
        setError("");
        try {
            const { url } = await uploadToStorage(file);
            if (token !== videoToken.current) return;
            setDraft((prev) => ({
                ...prev,
                logo: {
                    url,
                    position: prev.logo?.position ?? "top-right",
                    sizePct: prev.logo?.sizePct ?? 12,
                },
            }));
        } catch (e) {
            if (token !== videoToken.current) return;
            console.error("[personalize] logo", e);
            setError("Couldn't upload the logo. Try again.");
        } finally {
            setUploading(false);
            if (fileRef.current) fileRef.current.value = "";
        }
    };

    const addSticker = () => {
        const used = new Set(draft.stickers.map((s) => s.id));
        let n = draft.stickers.length + 1;
        while (used.has(`sticker-${n}`)) n++;
        set({
            stickers: [
                ...draft.stickers,
                {
                    id: `sticker-${n}`,
                    lottieUrl: BUNDLED_STICKERS[0].url,
                    startSec: 1,
                    durationSec: 3,
                    position: "bottom-right",
                    sizePct: 18,
                },
            ],
        });
    };

    const updateSticker = (
        id: string,
        patch: Partial<Draft["stickers"][number]>,
    ) =>
        set({
            stickers: draft.stickers.map((s) =>
                s.id === id ? { ...s, ...patch } : s,
            ),
        });

    const save = async () => {
        const token = videoToken.current;
        const next = overlayHasContent(config) ? config : null;
        setSaving(true);
        setError("");
        try {
            await updateVideoRow(videoId, { overlay: next });
            if (token !== videoToken.current) return;
            // The effect below passes it to the page preview.
            setSavedConfig(next);
            toast({ title: "Overlay saved", status: "success" });
        } catch (e) {
            if (token !== videoToken.current) return;
            console.error("[personalize]", e);
            setError("Couldn't save. Try again.");
        } finally {
            setSaving(false);
        }
    };

    // The page preview shows the saved overlay with the sample name.
    useEffect(() => {
        if (loaded) onChange?.(savedConfig, personalization);
    }, [loaded, savedConfig, personalization]);

    const busy = loading || saving || uploading;
    const logo = draft.logo;

    return (
        <Box>
            <Text fontWeight="bold">Personalized overlay</Text>
            <Text fontWeight="thin" fontSize="12" mb={4}>
                Greets each viewer by name while the video plays. Names come
                from your share link (for example ?fname=Alex), and are checked
                before they are shown.
            </Text>

            {/* Greeting */}
            <FormControl display="flex" alignItems="center" mb={2}>
                <FormLabel htmlFor="overlay-greeting" mb="0" fontSize="sm">
                    Greeting
                </FormLabel>
                <Switch
                    id="overlay-greeting"
                    isChecked={draft.greetingOn}
                    onChange={(e) => set({ greetingOn: e.target.checked })}
                />
            </FormControl>
            {draft.greetingOn && (
                <Stack spacing={2} mb={4}>
                    <Input
                        ref={templateRef}
                        aria-label="Greeting text"
                        size="sm"
                        value={draft.template}
                        maxLength={OVERLAY_LIMITS.templateMax}
                        onChange={(e) => set({ template: e.target.value })}
                        placeholder="Hi |FNAME|!"
                    />
                    <HStack spacing={2} flexWrap="wrap">
                        {TAGS.map((t) => (
                            <Button
                                key={t.tag}
                                size="xs"
                                variant="outline"
                                onClick={() => insertTag(t.tag)}
                            >
                                + {t.label}
                            </Button>
                        ))}
                    </HStack>
                    <HStack spacing={2} align="flex-end">
                        <FormControl>
                            <FormLabel fontSize="xs" mb={1}>
                                If there is no name
                            </FormLabel>
                            <Input
                                size="sm"
                                value={draft.fallbackName}
                                maxLength={30}
                                onChange={(e) =>
                                    set({ fallbackName: e.target.value })
                                }
                                placeholder="there"
                            />
                        </FormControl>
                        <NumberField
                            label="Start (s)"
                            value={draft.greetingStart}
                            min={0}
                            max={OVERLAY_LIMITS.startMax}
                            onChange={(n) => set({ greetingStart: n })}
                        />
                        <NumberField
                            label="Duration (s)"
                            value={draft.greetingDuration}
                            min={OVERLAY_LIMITS.durationMin}
                            max={OVERLAY_LIMITS.durationMax}
                            onChange={(n) => set({ greetingDuration: n })}
                        />
                    </HStack>
                    <PositionField
                        label="Position"
                        value={draft.greetingPosition}
                        options={POSITIONS}
                        onChange={(p) => set({ greetingPosition: p })}
                    />
                </Stack>
            )}

            <Divider my={3} />

            {/* Logo */}
            <Text fontSize="sm" fontWeight="semibold" mb={2}>
                Logo
            </Text>
            <HStack spacing={3} mb={2} align="flex-end">
                {draft.logo ? (
                    <Image
                        src={draft.logo.url}
                        alt="Logo"
                        boxSize="40px"
                        objectFit="contain"
                        bg="gray.100"
                        rounded="md"
                    />
                ) : null}
                <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    hidden
                    onChange={(e) => uploadLogo(e.target.files?.[0])}
                />
                <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<FiUpload />}
                    isLoading={uploading}
                    isDisabled={busy}
                    onClick={() => fileRef.current?.click()}
                >
                    {draft.logo ? "Replace" : "Upload logo"}
                </Button>
                {draft.logo && (
                    <Button
                        size="sm"
                        variant="ghost"
                        colorScheme="red"
                        onClick={() => set({ logo: null })}
                    >
                        Remove
                    </Button>
                )}
            </HStack>
            {logo && (
                <HStack spacing={2} mb={2}>
                    <PositionField
                        label="Corner"
                        value={logo.position}
                        options={CORNERS}
                        onChange={(p) =>
                            set({
                                logo: {
                                    ...logo,
                                    position: p as OverlayCorner,
                                },
                            })
                        }
                    />
                    <NumberField
                        label="Size (% of width)"
                        value={logo.sizePct}
                        min={OVERLAY_LIMITS.sizePctMin}
                        max={OVERLAY_LIMITS.sizePctMax}
                        step={1}
                        onChange={(n) => set({ logo: { ...logo, sizePct: n } })}
                    />
                </HStack>
            )}

            <Divider my={3} />

            {/* Stickers */}
            <Text fontSize="sm" fontWeight="semibold" mb={2}>
                Stickers
            </Text>
            <Stack spacing={3} mb={2}>
                {draft.stickers.map((s, i) => (
                    <Box key={s.id} borderWidth="1px" rounded="md" p={2}>
                        <HStack spacing={2} mb={2}>
                            <Select
                                size="sm"
                                aria-label={`Sticker ${i + 1}`}
                                value={s.lottieUrl}
                                onChange={(e) =>
                                    updateSticker(s.id, {
                                        lottieUrl: e.target.value,
                                    })
                                }
                            >
                                {BUNDLED_STICKERS.map((b) => (
                                    <option key={b.id} value={b.url}>
                                        {b.label}
                                    </option>
                                ))}
                            </Select>
                            <IconButton
                                aria-label={`Remove sticker ${i + 1}`}
                                icon={<FiTrash2 />}
                                size="sm"
                                variant="ghost"
                                colorScheme="red"
                                onClick={() =>
                                    set({
                                        stickers: draft.stickers.filter(
                                            (x) => x.id !== s.id,
                                        ),
                                    })
                                }
                            />
                        </HStack>
                        <HStack spacing={2}>
                            <NumberField
                                label="Start (s)"
                                value={s.startSec}
                                min={0}
                                max={OVERLAY_LIMITS.startMax}
                                onChange={(n) =>
                                    updateSticker(s.id, { startSec: n })
                                }
                            />
                            <NumberField
                                label="Duration (s)"
                                value={s.durationSec}
                                min={OVERLAY_LIMITS.durationMin}
                                max={OVERLAY_LIMITS.durationMax}
                                onChange={(n) =>
                                    updateSticker(s.id, { durationSec: n })
                                }
                            />
                            <NumberField
                                label="Size (%)"
                                value={s.sizePct}
                                min={OVERLAY_LIMITS.sizePctMin}
                                max={OVERLAY_LIMITS.sizePctMax}
                                step={1}
                                onChange={(n) =>
                                    updateSticker(s.id, { sizePct: n })
                                }
                            />
                        </HStack>
                        <Box mt={2}>
                            <PositionField
                                label="Position"
                                value={s.position}
                                options={POSITIONS}
                                onChange={(p) =>
                                    updateSticker(s.id, { position: p })
                                }
                            />
                        </Box>
                    </Box>
                ))}
            </Stack>
            <Button
                size="sm"
                variant="outline"
                leftIcon={<FiPlus />}
                onClick={addSticker}
                isDisabled={draft.stickers.length >= OVERLAY_LIMITS.maxStickers}
                mb={2}
            >
                Add sticker
            </Button>

            <Divider my={3} />

            {/* Brand colours */}
            <HStack spacing={3} mb={4}>
                <FormControl>
                    <FormLabel fontSize="xs" mb={1}>
                        Background colour
                    </FormLabel>
                    <Input
                        type="color"
                        size="sm"
                        p={1}
                        value={draft.primaryColor}
                        onChange={(e) => set({ primaryColor: e.target.value })}
                    />
                </FormControl>
                <FormControl>
                    <FormLabel fontSize="xs" mb={1}>
                        Text colour
                    </FormLabel>
                    <Input
                        type="color"
                        size="sm"
                        p={1}
                        value={draft.textColor}
                        onChange={(e) => set({ textColor: e.target.value })}
                    />
                </FormControl>
            </HStack>

            {/* Live preview */}
            <FormControl mb={2}>
                <FormLabel fontSize="xs" mb={1}>
                    Preview with the name
                </FormLabel>
                <Input
                    size="sm"
                    value={sampleName}
                    maxLength={30}
                    onChange={(e) => setSampleName(e.target.value)}
                    placeholder="Alex"
                />
            </FormControl>
            <Box mb={4}>
                <OverlayPreview
                    config={config}
                    personalization={personalization}
                />
            </Box>

            {error && (
                <Text color="red.500" fontSize="sm" mb={3} role="alert">
                    {error}
                </Text>
            )}

            <Button
                colorScheme="teal"
                size="sm"
                onClick={save}
                isLoading={saving}
                isDisabled={busy || !videoId}
            >
                Save
            </Button>
        </Box>
    );
};
