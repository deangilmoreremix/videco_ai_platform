/**
 * Browser export of the EditedVideo composition with @remotion/web-renderer.
 * The renderer is imported lazily so it never loads on SSR or page load.
 */
import { EditedVideo, type EditedVideoProps } from "src/remotion/compositions";
import { totalDurationInFrames } from "src/remotion/lib";

export class ExportUnsupportedError extends Error {}

export type ExportResult = {
    blob: Blob;
    container: "mp4" | "webm";
    extension: "mp4" | "webm";
};

type Format = {
    container: "mp4" | "webm";
    videoCodec: "h264" | "vp8" | "vp9";
    audioCodec: "aac" | "opus";
};

/** MP4 (H.264/AAC) first, WebM as a fallback. */
const FORMATS: Format[] = [
    { container: "mp4", videoCodec: "h264", audioCodec: "aac" },
    { container: "webm", videoCodec: "vp9", audioCodec: "opus" },
    { container: "webm", videoCodec: "vp8", audioCodec: "opus" },
];

export async function pickExportFormat(
    width: number,
    height: number,
): Promise<Format> {
    const { canRenderMediaOnWeb } = await import("@remotion/web-renderer");
    const problems: string[] = [];
    for (const f of FORMATS) {
        const res = await canRenderMediaOnWeb({ ...f, width, height });
        if (res.canRender) return f;
        problems.push(
            ...res.issues
                .filter((i) => i.severity === "error")
                .map((i) => i.message),
        );
    }
    throw new ExportUnsupportedError(
        "This browser can't export video (it needs WebCodecs: recent Chrome, Edge, Firefox 130+ or Safari 26+)." +
            (problems.length
                ? ` Details: ${Array.from(new Set(problems)).join(" ")}`
                : ""),
    );
}

export async function exportEditedVideo(
    props: EditedVideoProps,
    opts: {
        signal?: AbortSignal;
        onProgress?: (progress: number) => void;
    } = {},
): Promise<ExportResult> {
    const format = await pickExportFormat(props.width, props.height);
    const { renderMediaOnWeb } = await import("@remotion/web-renderer");
    const { getBlob } = await renderMediaOnWeb({
        composition: {
            id: "EditedVideo",
            component: EditedVideo,
            durationInFrames: totalDurationInFrames(props.clips, props.fps),
            fps: props.fps,
            width: props.width,
            height: props.height,
            calculateMetadata: null,
            defaultProps: props,
        },
        inputProps: props,
        container: format.container,
        videoCodec: format.videoCodec,
        audioCodec: format.audioCodec,
        videoBitrate: "high",
        signal: opts.signal ?? null,
        onProgress: (p) => opts.onProgress?.(p.progress),
        // The company qualifies for Remotion's Free License (3 people or fewer).
        licenseKey: "free-license",
        isProduction: process.env.NODE_ENV === "production",
    });
    const blob = await getBlob();
    return {
        blob,
        container: format.container,
        extension: format.container,
    };
}
