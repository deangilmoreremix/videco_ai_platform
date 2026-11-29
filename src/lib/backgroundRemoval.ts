/**
 * Image background removal that runs in the user's browser (@bg0/browser,
 * BiRefNet via WebGPU with a WASM fallback). No hosted API or per-image cost.
 *
 * The library and its model (~94 MB "fast" tier, cached after first use) load
 * lazily, only when the user asks for it.
 */
export type BackgroundRemovalProgress = {
    stage: "preparing" | "downloading" | "processing" | "finishing";
    /** 0..1 */
    progress: number;
    message: string;
};

/** @bg0/browser 0.1.1 rejects images over 40 MB (MAX_IMAGE_BYTES). */
export const BG_REMOVAL_MAX_BYTES = 40 * 1024 * 1024;

/** File types @bg0/browser 0.1.1 accepts (no HEIC/HEIF). */
export function canRemoveBackground(file: File): boolean {
    return (
        /^image\/(png|jpe?g|webp)$/i.test(file.type) &&
        file.size <= BG_REMOVAL_MAX_BYTES
    );
}

/** Returns a transparent PNG File named after the original. */
export async function removeImageBackground(
    file: File,
    opts: {
        quality?: "fast" | "quality";
        onProgress?: (p: BackgroundRemovalProgress) => void;
        signal?: AbortSignal;
    } = {},
): Promise<File> {
    const { removeBackground } = await import("@bg0/browser");
    const result = await removeBackground(file, {
        quality: opts.quality ?? "fast",
        onProgress: opts.onProgress,
        signal: opts.signal,
    });
    const base = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([result.blob], `${base}-no-bg.png`, { type: "image/png" });
}

/** Friendly message for the library's error codes. */
export function backgroundRemovalErrorMessage(error: unknown): string {
    const code = (error as { code?: string })?.code;
    switch (code) {
        case "unsupported-image":
            return "That image type isn't supported. Use PNG, JPG or WebP.";
        case "image-too-large":
            return "That image is too large (max 40 MB).";
        case "model-load-failed":
            return "Couldn't download the background-removal model. Check your connection and try again.";
        case "out-of-memory":
            return "Your device ran out of memory. Try a smaller image.";
        case "cancelled":
            return "Cancelled.";
        default:
            return "Background removal failed.";
    }
}

/**
 * Put a transparent PNG on a solid background colour (Canvas). Thumbnails
 * over a video usually look better with a backdrop than with transparency.
 */
export async function fillTransparentBackground(
    file: File,
    color: string,
): Promise<File> {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is not available");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new Error("Could not encode the image");
    return new File([blob], file.name, { type: "image/png" });
}
