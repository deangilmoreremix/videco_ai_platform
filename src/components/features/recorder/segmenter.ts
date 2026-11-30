import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import {
    SEGMENTER_MODEL_URL,
    SEGMENTER_WASM_URL,
    isSoftwareRenderer,
} from "src/lib/recording";

export type SegmenterDelegate = "GPU" | "CPU";

export interface LoadedSegmenter {
    segmenter: ImageSegmenter;
    delegate: SegmenterDelegate;
}

/**
 * GPU first, unless WebGL is software-rendered (VMs, no GPU, blocklisted
 * drivers): there the CPU delegate is ~5x faster (27ms vs 130ms per 720p
 * frame measured on SwiftShader).
 */
export function preferredDelegates(): SegmenterDelegate[] {
    try {
        const gl = document.createElement("canvas").getContext("webgl2");
        if (!gl) return ["CPU"];
        const info = gl.getExtension("WEBGL_debug_renderer_info");
        const renderer = info
            ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
            : gl.getParameter(gl.RENDERER);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        return isSoftwareRenderer(String(renderer)) ? ["CPU"] : ["GPU", "CPU"];
    } catch {
        return ["GPU", "CPU"];
    }
}

/**
 * Lazily loads MediaPipe's selfie segmenter in VIDEO mode. Tries the GPU
 * delegate first and falls back to CPU. Browser-only: never call during SSR.
 */
export async function loadSelfieSegmenter(
    delegates: SegmenterDelegate[] = preferredDelegates(),
): Promise<LoadedSegmenter> {
    if (typeof window === "undefined") {
        throw new Error(
            "Background effects are only available in the browser.",
        );
    }
    const vision = await import("@mediapipe/tasks-vision");
    const fileset = await vision.FilesetResolver.forVisionTasks(
        SEGMENTER_WASM_URL,
    );
    let lastError: unknown = null;
    for (const delegate of delegates) {
        try {
            const segmenter = await vision.ImageSegmenter.createFromOptions(
                fileset,
                {
                    baseOptions: {
                        modelAssetPath: SEGMENTER_MODEL_URL,
                        delegate,
                    },
                    runningMode: "VIDEO",
                    outputCategoryMask: false,
                    outputConfidenceMasks: true,
                },
            );
            return { segmenter, delegate };
        } catch (err) {
            lastError = err;
        }
    }
    throw lastError ?? new Error("Could not start background segmentation.");
}
