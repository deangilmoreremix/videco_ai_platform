/**
 * personalized_intro: render PersonalizedVideo for one lead.
 *
 * Inputs are resolved server-side from rows the job's user owns (template
 * video, ai_videos / leads row, brand_kit). Every remote input is
 * downloaded through the SSRF guard and served to the render browser from
 * a loopback asset server, so the composition only receives absolute
 * http(s) URLs (what src/remotion/sanitize.ts accepts) that point at
 * already-checked local copies.
 */
import { captionItemsFrom } from "../captions";
import { PermanentJobError, type PersonalizedIntroPayload } from "../jobs";
import { convertImage } from "../media/ffmpeg";
import { startAssetServer } from "../remotion/asset-server";
import type { RemotionRuntime } from "../remotion/render";
import type { JobContext, JobHandler } from "../runner";
import { parseCaptureResult, parseRenderResult, runSandboxTask } from "../sandbox/tasks";
import { serializePolicy } from "../ssrf";
import {
    fetchInput,
    getBrand,
    getOwnedAiVideo,
    getOwnedLead,
    getOwnedVideo,
    throwIfAborted,
    uploadOwned,
    type Deps,
} from "../services";
import { evenDimensions, fetchVideoAsMp4, isBigintId, isUuid, mergeJsonColumn, rawPayload } from "./common";

/** Builds the PersonalizedVideo input props (exported for tests). */
export function buildPersonalizedProps(input: {
    payload: PersonalizedIntroPayload;
    talkingHeadUrl: string;
    mainDurationSec: number;
    sourceWidth: number;
    sourceHeight: number;
    brand: { primaryColor: string; textColor: string };
    backgroundImageUrl?: string;
    backgroundVideoUrl?: string;
    logoUrl?: string;
    captions?: ReturnType<typeof captionItemsFrom>;
}): Record<string, unknown> {
    const { payload } = input;
    const dims =
        payload.width && payload.height
            ? evenDimensions(payload.width, payload.height)
            : evenDimensions(input.sourceWidth, input.sourceHeight);
    return {
        firstName: payload.first_name,
        greeting: payload.greeting,
        backgroundImageUrl: input.backgroundImageUrl,
        backgroundVideoUrl: input.backgroundVideoUrl,
        talkingHeadUrl: input.talkingHeadUrl,
        mainDurationSec: input.mainDurationSec,
        brand: input.brand,
        introSec: payload.intro_sec,
        logoUrl: input.logoUrl,
        captions: input.captions ?? [],
        captionStyle: payload.caption_style,
        width: dims.width,
        height: dims.height,
        fps: payload.fps,
    };
}

export function personalizedIntroHandler(
    deps: Deps,
    getRuntime: () => Promise<RemotionRuntime>,
): JobHandler<"personalized_intro"> {
    return {
        async run(ctx: JobContext<"personalized_intro">) {
            const { payload, userId, tmp, signal, log, job } = ctx;
            const limits = deps.config.limits;
            if ((payload.width ?? 0) > limits.renderMaxSide || (payload.height ?? 0) > limits.renderMaxSide) {
                throw new PermanentJobError(`width/height must be at most ${limits.renderMaxSide}`);
            }
            const video = await getOwnedVideo(deps, payload.video_id, userId);
            if (payload.ai_video_id) await getOwnedAiVideo(deps, payload.ai_video_id, userId);
            if (payload.lead_id) await getOwnedLead(deps, payload.lead_id, userId);
            const talkingSrc = video.url || video.final_url;
            if (!talkingSrc) throw new PermanentJobError("The template video has no file yet");

            const talking = await fetchVideoAsMp4(deps, talkingSrc, tmp, "talking", {
                userId,
                signal,
                maxSec: limits.renderMaxSourceSec,
            });
            log.info("talking head ready", { duration_sec: talking.probe.durationSec });
            const frames = Math.ceil((payload.intro_sec + (talking.probe.durationSec as number)) * payload.fps);
            if (frames > limits.renderMaxFrames) {
                throw new PermanentJobError(`Render too long: ${frames} frames (max ${limits.renderMaxFrames})`);
            }

            // Background: video > image > live capture of the lead's website.
            let bgVideo: string | undefined;
            let bgImage: string | undefined;
            if (payload.background_video_url) {
                bgVideo = (
                    await fetchVideoAsMp4(deps, payload.background_video_url, tmp, "background", {
                        userId,
                        signal,
                        maxSec: limits.renderMaxSourceSec,
                    })
                ).file;
            } else if (payload.background_image_url) {
                const raw = tmp.file("background.img");
                await fetchInput(deps, payload.background_image_url, raw, { userId, signal, maxBytes: 30 * 1024 * 1024 });
                bgImage = tmp.file("background.png");
                await convertImage(raw, bgImage, { format: "png", maxWidth: 2560, maxHeight: 4000, quality: 90, signal });
            } else if (payload.website) {
                const out = tmp.file("website.png");
                try {
                    parseCaptureResult(
                        await runSandboxTask(
                            "capture",
                            {
                                url: payload.website,
                                outFile: out,
                                policy: serializePolicy(deps.policy),
                                timeoutMs: deps.config.capture.timeoutMs,
                                maxBytes: deps.config.capture.maxBytes,
                                width: deps.config.capture.width,
                                height: deps.config.capture.height,
                                executablePath: deps.config.capture.chromiumExecutable,
                                chromiumSandbox: deps.config.capture.chromiumSandbox,
                            },
                            { dir: tmp.dir, signal, timeoutMs: deps.config.capture.timeoutMs * 3 },
                        ),
                    );
                    bgImage = out;
                } catch (err) {
                    if (signal.aborted) throw err;
                    // A dead or blocked website should not cost the lead their video.
                    log.warn("website capture failed; rendering without background", { err });
                }
            }

            let logo: string | undefined;
            if (payload.logo_url) {
                const raw = tmp.file("logo.img");
                await fetchInput(deps, payload.logo_url, raw, { userId, signal, maxBytes: 10 * 1024 * 1024 });
                logo = tmp.file("logo.png");
                await convertImage(raw, logo, { format: "png", maxWidth: 512, maxHeight: 512, quality: 90, signal });
            }

            const brand = payload.brand
                ? { primaryColor: payload.brand.primary_color, textColor: payload.brand.text_color }
                : await getBrand(deps, userId);
            const captions = payload.use_captions ? captionItemsFrom(video.captions) : [];

            const server = await startAssetServer(tmp.dir);
            const outFile = tmp.file("personalized.mp4");
            let meta;
            try {
                const inputProps = buildPersonalizedProps({
                    payload,
                    talkingHeadUrl: server.urlFor(talking.file),
                    mainDurationSec: talking.probe.durationSec as number,
                    sourceWidth: talking.probe.width,
                    sourceHeight: talking.probe.height,
                    brand,
                    backgroundImageUrl: bgImage ? server.urlFor(bgImage) : undefined,
                    backgroundVideoUrl: bgVideo ? server.urlFor(bgVideo) : undefined,
                    logoUrl: logo ? server.urlFor(logo) : undefined,
                    captions,
                });
                const runtime = await getRuntime();
                // Chrome runs in the sandboxed child (no secrets, sandbox uid).
                meta = parseRenderResult(
                    await runSandboxTask(
                        "render",
                        {
                            serveUrl: runtime.serveUrl,
                            browserExecutable: runtime.browserExecutable,
                            compositionId: "PersonalizedVideo",
                            inputProps,
                            outFile,
                            concurrency: deps.config.remotion.concurrency,
                            maxFrames: limits.renderMaxFrames,
                        },
                        { dir: tmp.dir, signal, timeoutMs: deps.config.jobTimeoutMs },
                    ),
                );
            } finally {
                await server.close();
            }

            const uploaded = await uploadOwned(deps, userId, "personalized_intro", job.id, outFile, "video/mp4", "", signal);
            let backgroundUrl: string | undefined;
            if (bgImage && !payload.background_image_url) {
                backgroundUrl = (
                    await uploadOwned(deps, userId, "personalized_intro", job.id, bgImage, "image/png", "-background", signal)
                ).url;
            }

            if (payload.ai_video_id) {
                throwIfAborted(signal);
                const { error } = await deps.db
                    .from("ai_videos")
                    .update({ status: "completed", url: uploaded.url })
                    .eq("id", payload.ai_video_id)
                    .eq("user_id", userId);
                if (error) throw new Error(`ai_videos update failed: ${error.message}`);
            }
            if (payload.lead_id) {
                await mergeJsonColumn(
                    deps,
                    "leads",
                    "data",
                    payload.lead_id,
                    userId,
                    { personalized_video_url: uploaded.url, personalized_job_id: job.id },
                    signal,
                );
            }
            return {
                outputs: [uploaded.url],
                url: uploaded.url,
                path: uploaded.path,
                background_url: backgroundUrl ?? null,
                duration_sec: meta.durationInFrames / meta.fps,
                width: meta.width,
                height: meta.height,
                fps: meta.fps,
            };
        },
        async onFinalFailure({ job, userId, error }) {
            const p = rawPayload(job.payload);
            if (isBigintId(p.ai_video_id)) {
                // notes: shown on the generate step next to "failed".
                await deps.db
                    .from("ai_videos")
                    .update({ status: "failed", notes: error.slice(0, 300) })
                    .eq("id", p.ai_video_id)
                    .eq("user_id", userId);
            }
            if (isUuid(p.lead_id)) {
                await mergeJsonColumn(deps, "leads", "data", p.lead_id, userId, { personalized_job_id: job.id, personalized_failed: true });
            }
        },
    };
}
