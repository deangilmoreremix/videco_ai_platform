import {
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";
import {
    Adjustments,
    AspectPresetId,
    DEFAULT_ADJUSTMENTS,
    Rect,
    Size,
    TextLayer,
    aspectRatioOf,
    centeredCrop,
    clampRect,
    rotatedSize,
    rotationDelta,
} from "src/lib/imageEditing";
import {
    OPENVERSE_TIMEOUT_MS,
    OpenverseImage,
    timeoutSignal,
} from "src/lib/openverse";
import {
    Drawable,
    EditState,
    decodeImage,
    isOpaque,
    limitImageSize,
    orientImage,
    releaseImage,
} from "./render";

// ---------------------------------------------------------------------------
// Edit state
// ---------------------------------------------------------------------------

type Action =
    | { type: "aspect"; aspect: AspectPresetId; size: Size }
    | { type: "crop"; crop: Rect }
    | { type: "rotate"; delta: number; size: Size }
    | { type: "flip"; axis: "h" | "v"; size: Size }
    | { type: "maxWidth"; maxWidth: number | null }
    | { type: "adjust"; key: keyof Adjustments; value: number }
    | { type: "addText"; layer: TextLayer }
    | { type: "updateText"; id: string; patch: Partial<TextLayer> }
    | { type: "removeText"; id: string }
    | { type: "reset"; size: Size | null };

export type EditorDefaults = {
    aspect: AspectPresetId;
    maxWidth: number | null;
};

export function initialEditState(
    defaults: EditorDefaults,
    size: Size | null,
): EditState {
    return {
        rotation: 0,
        flipH: false,
        flipV: false,
        aspect: defaults.aspect,
        crop: size ? centeredCrop(size, aspectRatioOf(defaults.aspect)) : null,
        maxWidth: defaults.maxWidth,
        adjustments: DEFAULT_ADJUSTMENTS,
        textLayers: [],
    };
}

function makeReducer(defaults: EditorDefaults) {
    return (state: EditState, action: Action): EditState => {
        switch (action.type) {
            case "aspect": {
                const bounds = rotatedSize(action.size, state.rotation);
                const ratio = aspectRatioOf(action.aspect);
                return {
                    ...state,
                    aspect: action.aspect,
                    // Free keeps the current box; a ratio starts from the
                    // largest centred box so the result is predictable.
                    crop:
                        !ratio && state.crop
                            ? state.crop
                            : centeredCrop(bounds, ratio),
                };
            }
            case "crop":
                return { ...state, crop: action.crop };
            case "rotate": {
                const delta = rotationDelta(
                    action.delta,
                    state.flipH,
                    state.flipV,
                );
                const rotation = (((state.rotation + delta) % 360) + 360) % 360;
                return {
                    ...state,
                    rotation,
                    crop: centeredCrop(
                        rotatedSize(action.size, rotation),
                        aspectRatioOf(state.aspect),
                    ),
                };
            }
            case "flip": {
                // Mirror the crop so it keeps covering the same content.
                const b = rotatedSize(action.size, state.rotation);
                const c = state.crop;
                if (action.axis === "h") {
                    return {
                        ...state,
                        flipH: !state.flipH,
                        crop: c && { ...c, x: b.width - c.x - c.width },
                    };
                }
                return {
                    ...state,
                    flipV: !state.flipV,
                    crop: c && { ...c, y: b.height - c.y - c.height },
                };
            }
            case "maxWidth":
                return { ...state, maxWidth: action.maxWidth };
            case "adjust":
                return {
                    ...state,
                    adjustments: {
                        ...state.adjustments,
                        [action.key]: action.value,
                    },
                };
            case "addText":
                return {
                    ...state,
                    textLayers: [...state.textLayers, action.layer],
                };
            case "updateText":
                return {
                    ...state,
                    textLayers: state.textLayers.map((l) =>
                        l.id === action.id ? { ...l, ...action.patch } : l,
                    ),
                };
            case "removeText":
                return {
                    ...state,
                    textLayers: state.textLayers.filter(
                        (l) => l.id !== action.id,
                    ),
                };
            case "reset":
                return initialEditState(defaults, action.size);
            default:
                return state;
        }
    };
}

let textSeq = 0;

/** Edit state + stable action callbacks for a base image of `size`. */
export function useEditState(
    defaults: EditorDefaults,
    size: Size | null,
    /** a new value (e.g. a newly loaded image) resets all edits */
    resetToken?: unknown,
) {
    const reducer = useMemo(
        () => makeReducer(defaults),
        [defaults.aspect, defaults.maxWidth],
    );
    const [state, dispatch] = useReducer(reducer, null, () =>
        initialEditState(defaults, size),
    );

    const sizeKey = size ? `${size.width}x${size.height}` : "";
    useEffect(() => {
        if (size) dispatch({ type: "reset", size });
    }, [sizeKey, resetToken]);

    const bounds = useMemo(
        () => (size ? rotatedSize(size, state.rotation) : null),
        [sizeKey, state.rotation],
    );

    const actions = useMemo(
        () => ({
            setAspect: (aspect: AspectPresetId) =>
                size && dispatch({ type: "aspect", aspect, size }),
            setCrop: (crop: Rect) =>
                bounds &&
                dispatch({ type: "crop", crop: clampRect(crop, bounds, 1) }),
            rotate: (delta: number) =>
                size && dispatch({ type: "rotate", delta, size }),
            flip: (axis: "h" | "v") =>
                size && dispatch({ type: "flip", axis, size }),
            setMaxWidth: (maxWidth: number | null) =>
                dispatch({ type: "maxWidth", maxWidth }),
            adjust: (key: keyof Adjustments, value: number) =>
                dispatch({ type: "adjust", key, value }),
            addText: (patch: Partial<TextLayer> = {}): string => {
                const id = `text-${Date.now().toString(36)}-${++textSeq}`;
                dispatch({
                    type: "addText",
                    layer: {
                        id,
                        text: "Your title",
                        x: 0.5,
                        y: 0.82,
                        fontSize: 72,
                        color: "#ffffff",
                        bold: true,
                        background: "rgba(0, 0, 0, 0.6)",
                        ...patch,
                    },
                });
                return id;
            },
            updateText: (id: string, patch: Partial<TextLayer>) =>
                dispatch({ type: "updateText", id, patch }),
            removeText: (id: string) => dispatch({ type: "removeText", id }),
            reset: () => dispatch({ type: "reset", size }),
        }),
        [sizeKey, bounds],
    );

    return { state, bounds, ...actions };
}

// ---------------------------------------------------------------------------
// Source image
// ---------------------------------------------------------------------------

export type EditorSource =
    | { kind: "file"; file: File | Blob }
    | { kind: "url"; url: string }
    | { kind: "stock"; image: OpenverseImage };

type Loaded = {
    image: Drawable;
    /** original-resolution file (used for background removal) */
    file: File;
    opaque: boolean;
    size: Size;
    /** decoded image was larger than the working-size cap */
    scaled: boolean;
};

/** Remote images larger than this are refused. */
export const MAX_REMOTE_BYTES = 25 * 1024 * 1024;

type LoadErrorCode = "timeout" | "too_large" | "not_image" | "http";
class LoadError extends Error {
    code: LoadErrorCode;
    constructor(code: LoadErrorCode, message: string) {
        super(message);
        Object.setPrototypeOf(this, LoadError.prototype);
        this.code = code;
    }
}

const abortError = () =>
    Object.assign(new Error("Aborted"), { name: "AbortError" });

function loadErrorMessage(e: unknown): string {
    switch ((e as LoadError)?.code) {
        case "timeout":
            return "Loading the image timed out. Try again or pick another image.";
        case "too_large":
            return `That image is too large to edit here (max ${Math.round(
                MAX_REMOTE_BYTES / (1024 * 1024),
            )} MB).`;
        case "not_image":
            return "That link isn't an image.";
        default:
            return "Couldn't load that image. Try another one or upload a file.";
    }
}

const fileFrom = (blob: Blob, name: string) =>
    blob instanceof File
        ? blob
        : new File([blob], name, { type: blob.type || "image/png" });

/** Read a response body, refusing anything over `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Blob> {
    const type = res.headers.get("content-type") || "";
    const length = Number(res.headers.get("content-length"));
    if (length > max) throw new LoadError("too_large", "Too large");
    const reader = res.body?.getReader();
    if (!reader) {
        const blob = await res.blob();
        if (blob.size > max) throw new LoadError("too_large", "Too large");
        return blob;
    }
    const chunks: BlobPart[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
            reader.cancel().catch(() => undefined);
            throw new LoadError("too_large", "Too large");
        }
        chunks.push(value as Uint8Array<ArrayBuffer>);
    }
    return new Blob(chunks, { type: type.split(";")[0] });
}

async function fetchImageBlob(url: string, signal: AbortSignal) {
    const t = timeoutSignal(signal, OPENVERSE_TIMEOUT_MS);
    try {
        const res = await fetch(url, { mode: "cors", signal: t.signal });
        if (!res.ok) throw new LoadError("http", `HTTP ${res.status}`);
        const blob = await readCapped(res, MAX_REMOTE_BYTES);
        if (blob.type && !blob.type.startsWith("image/")) {
            throw new LoadError("not_image", `Not an image (${blob.type})`);
        }
        return blob;
    } catch (e) {
        if (t.timedOut()) throw new LoadError("timeout", "Timed out");
        throw e;
    } finally {
        t.cleanup();
    }
}

async function loadBlob(
    blob: Blob,
    name: string,
    signal?: AbortSignal,
): Promise<Loaded> {
    const decoded = await decodeImage(blob);
    if (signal?.aborted) {
        releaseImage(decoded);
        throw abortError();
    }
    const { image, scaled } = limitImageSize(decoded);
    return {
        image,
        file: fileFrom(blob, name),
        opaque: isOpaque(image),
        size: {
            width: (image as HTMLImageElement).naturalWidth || image.width,
            height: (image as HTMLImageElement).naturalHeight || image.height,
        },
        scaled,
    };
}

/**
 * Loads the source into a drawable image. Remote images are fetched as blobs
 * (time-limited, size-capped) so the canvas is never tainted; a stock image
 * whose full-size host blocks CORS falls back to the Openverse thumbnail.
 * Every decoded bitmap is released when replaced, reset or unmounted.
 */
export function useEditorImage(source: EditorSource | null) {
    const [original, setOriginal] = useState<Loaded | null>(null);
    const [current, setCurrent] = useState<Loaded | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const originalRef = useRef<Loaded | null>(null);
    const currentRef = useRef<Loaded | null>(null);
    // Bumped by restore/source change so in-flight replace() results drop.
    const replaceToken = useRef(0);

    const swapCurrent = useCallback((next: Loaded | null) => {
        const prev = currentRef.current;
        currentRef.current = next;
        if (prev && prev !== next && prev !== originalRef.current) {
            releaseImage(prev.image);
        }
        setCurrent(next);
    }, []);

    useEffect(() => {
        if (!source) return;
        const ctrl = new AbortController();
        setLoading(true);
        setError("");
        setNotice("");
        setOriginal(null);
        setCurrent(null);
        (async () => {
            if (source.kind === "file") {
                const name = (source.file as File).name || "image.png";
                return loadBlob(source.file, name, ctrl.signal);
            }
            if (source.kind === "url") {
                const blob = await fetchImageBlob(source.url, ctrl.signal);
                const name =
                    source.url.split("?")[0].split("/").pop() || "image";
                return loadBlob(blob, name, ctrl.signal);
            }
            const name = `openverse-${source.image.id}`;
            try {
                const blob = await fetchImageBlob(
                    source.image.url,
                    ctrl.signal,
                );
                return await loadBlob(blob, name, ctrl.signal);
            } catch (e) {
                if (ctrl.signal.aborted) throw e;
                const blob = await fetchImageBlob(
                    source.image.thumbnail,
                    ctrl.signal,
                );
                const result = await loadBlob(blob, name, ctrl.signal);
                setNotice(
                    `The full-size image couldn't be loaded for editing (its host blocks it or it's too large), so the smaller Openverse preview (${result.size.width}x${result.size.height}) is used instead.`,
                );
                return result;
            }
        })()
            .then((result) => {
                if (ctrl.signal.aborted) return releaseImage(result.image);
                originalRef.current = result;
                currentRef.current = result;
                setOriginal(result);
                setCurrent(result);
                if (result.scaled) {
                    setNotice((n) =>
                        [
                            n,
                            `Large image reduced to ${result.size.width}x${result.size.height} for editing.`,
                        ]
                            .filter(Boolean)
                            .join(" "),
                    );
                }
            })
            .catch((e) => {
                if (ctrl.signal.aborted) return;
                console.log("image editor load failed..", e);
                setError(loadErrorMessage(e));
            })
            .finally(() => {
                if (!ctrl.signal.aborted) setLoading(false);
            });
        return () => {
            ctrl.abort();
            replaceToken.current++;
            const cur = currentRef.current;
            const orig = originalRef.current;
            if (cur && cur !== orig) releaseImage(cur.image);
            releaseImage(orig?.image);
            currentRef.current = null;
            originalRef.current = null;
        };
    }, [source]);

    /** Swap the working image (e.g. after background removal). */
    const replace = useCallback(
        async (blob: File, signal?: AbortSignal) => {
            const token = ++replaceToken.current;
            const next = await loadBlob(blob, blob.name, signal);
            if (
                token !== replaceToken.current ||
                signal?.aborted ||
                !originalRef.current
            ) {
                releaseImage(next.image);
                return;
            }
            swapCurrent(next);
        },
        [swapCurrent],
    );

    /** Back to the loaded image; drops any pending replace(). */
    const restore = useCallback(() => {
        replaceToken.current++;
        swapCurrent(originalRef.current);
    }, [swapCurrent]);

    return {
        current,
        original,
        loading,
        error,
        notice,
        setNotice,
        replace,
        restore,
    };
}

/**
 * Oriented (rotated/flipped) canvas, recomputed only when those change.
 * Returns an error instead of throwing (e.g. canvas allocation failure).
 */
export function useOrientedCanvas(
    image: Drawable | null,
    rotation: number,
    flipH: boolean,
    flipV: boolean,
): { canvas: HTMLCanvasElement | null; error: string } {
    return useMemo(() => {
        if (!image || typeof document === "undefined") {
            return { canvas: null, error: "" };
        }
        try {
            return {
                canvas: orientImage(image, rotation, flipH, flipV),
                error: "",
            };
        } catch (e) {
            console.log("image editor orient failed..", e);
            return {
                canvas: null,
                error: "This image is too large for your browser to edit. Try a smaller one.",
            };
        }
    }, [image, rotation, flipH, flipV]);
}
