/**
 * Read a media file's duration in the BROWSER from an HTMLVideoElement's
 * metadata. The server render worker has no DOM: it must pass durations in
 * props (`clips[].durationSec` / `mainDurationSec`), and calculateMetadata
 * then never calls this.
 */
export async function getMediaDurationSec(
    src: string,
    timeoutMs = 20000,
): Promise<number> {
    return (await getVideoMetadata(src, timeoutMs)).durationSec;
}

export type VideoMetadata = {
    durationSec: number;
    /** 0 for audio-only files. */
    width: number;
    height: number;
};

/** Duration and intrinsic size of a video, from its metadata (browser only). */
export async function getVideoMetadata(
    src: string,
    timeoutMs = 20000,
): Promise<VideoMetadata> {
    if (typeof document === "undefined") {
        throw new Error(
            `No DOM to read the duration of ${src}. Pass durationSec / mainDurationSec in the props.`,
        );
    }
    return new Promise<VideoMetadata>((resolve, reject) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.muted = true;
        video.crossOrigin = "anonymous";
        let done = false;
        let w = 0;
        let h = 0;
        const finish = (err: Error | null, value?: number) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            video.removeAttribute("src");
            video.load();
            if (err) reject(err);
            else
                resolve({
                    durationSec: value as number,
                    width: w,
                    height: h,
                });
        };
        const timer = setTimeout(
            () => finish(new Error(`Timed out reading duration of ${src}`)),
            timeoutMs,
        );
        const check = () => {
            const d = video.duration;
            if (Number.isFinite(d) && d > 0) finish(null, d);
        };
        video.addEventListener("loadedmetadata", () => {
            w = video.videoWidth;
            h = video.videoHeight;
            if (Number.isFinite(video.duration) && video.duration > 0) {
                check();
                return;
            }
            // MediaRecorder WebM files report Infinity until the end is
            // reached: seek far ahead so the browser computes it.
            video.addEventListener("durationchange", check);
            video.addEventListener("timeupdate", check);
            video.currentTime = 1e7;
        });
        video.addEventListener("error", () =>
            finish(new Error(`Could not load ${src} to read its duration`)),
        );
        video.src = src;
    });
}
