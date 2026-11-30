/**
 * media_convert:
 * - webm_to_mp4: H.264/AAC MP4 with the moov atom first (duration header);
 *   with replace=true the owned videos row points at the new file and the
 *   old one is pushed onto previous_urls (as the video editor does).
 * - image_convert: ImageMagick resize/convert to png/jpeg/webp.
 */
import { PermanentJobError } from "../jobs";
import { convertImage } from "../media/ffmpeg";
import type { JobHandler } from "../runner";
import { fetchInput, getOwnedVideo, throwIfAborted, uploadOwned, type Deps } from "../services";
import { fetchVideoAsMp4 } from "./common";

const IMAGE_TYPES = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;

export function mediaConvertHandler(deps: Deps): JobHandler<"media_convert"> {
    return {
        async run({ payload, userId, tmp, signal, job }) {
            if (payload.operation === "webm_to_mp4") {
                let src = payload.source_url;
                let video: Awaited<ReturnType<typeof getOwnedVideo>> | null = null;
                if (payload.video_id) {
                    video = await getOwnedVideo(deps, payload.video_id, userId);
                    src = src ?? video.url ?? video.final_url ?? undefined;
                }
                if (!src) throw new PermanentJobError("No source video");
                const { file, probe } = await fetchVideoAsMp4(deps, src, tmp, "converted", {
                    userId,
                    signal,
                    maxSec: deps.config.limits.convertMaxSourceSec,
                    // User-supplied URLs get the lower media_convert cap.
                    maxBytes: payload.source_url ? deps.config.mediaConvertMaxBytes : undefined,
                });
                const uploaded = await uploadOwned(deps, userId, "media_convert", job.id, file, "video/mp4", "", signal);
                if (payload.replace && video) {
                    throwIfAborted(signal);
                    await replaceVideoUrl(deps, video.id, userId, uploaded.url);
                }
                return {
                    outputs: [uploaded.url],
                    url: uploaded.url,
                    path: uploaded.path,
                    duration_sec: probe.durationSec,
                    width: probe.width,
                    height: probe.height,
                    replaced: !!(payload.replace && video),
                };
            }

            const raw = tmp.file("source.img");
            await fetchInput(deps, payload.source_url, raw, {
                userId,
                signal,
                maxBytes: Math.min(50 * 1024 * 1024, deps.config.mediaConvertMaxBytes),
            });
            const ext = payload.format === "jpeg" ? "jpg" : payload.format;
            const out = tmp.file(`converted.${ext}`);
            await convertImage(raw, out, {
                format: payload.format,
                maxWidth: payload.max_width,
                maxHeight: payload.max_height,
                quality: payload.quality,
                signal,
            });
            const uploaded = await uploadOwned(deps, userId, "media_convert", job.id, out, IMAGE_TYPES[payload.format], "", signal);
            return { outputs: [uploaded.url], url: uploaded.url, path: uploaded.path };
        },
    };
}

async function replaceVideoUrl(deps: Deps, videoId: string, userId: string, url: string) {
    const { data, error } = await deps.db
        .from("videos")
        .select("url, final_url, show_captions, previous_urls")
        .eq("id", videoId)
        .eq("user_id", userId)
        .maybeSingle();
    const row = (data ?? {}) as { url?: string; final_url?: string; show_captions?: boolean; previous_urls?: unknown[] };
    const patch: Record<string, unknown> = { url, final_url: url };
    // previous_urls exists once 20261201_videco_video_versions is applied.
    if (!error && Array.isArray(row.previous_urls)) {
        patch.previous_urls = [
            ...row.previous_urls,
            { url: row.url ?? null, final_url: row.final_url ?? null, show_captions: row.show_captions ?? true, replaced_at: new Date().toISOString() },
        ].slice(-20);
    }
    const { error: upErr } = await deps.db.from("videos").update(patch).eq("id", videoId).eq("user_id", userId);
    if (upErr) throw new Error(`videos update failed: ${upErr.message}`);
}
