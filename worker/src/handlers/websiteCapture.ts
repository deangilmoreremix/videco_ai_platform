/** website_capture: SSRF-guarded Chromium screenshot of a lead's website (sandboxed child). */
import type { JobHandler } from "../runner";
import { parseCaptureResult, runSandboxTask } from "../sandbox/tasks";
import { getOwnedAiVideo, getOwnedLead, uploadOwned, type Deps } from "../services";
import { serializePolicy } from "../ssrf";
import { mergeJsonColumn } from "./common";

export function websiteCaptureHandler(deps: Deps): JobHandler<"website_capture"> {
    return {
        async run({ payload, userId, tmp, signal, job, log }) {
            if (payload.ai_video_id) await getOwnedAiVideo(deps, payload.ai_video_id, userId);
            if (payload.lead_id) await getOwnedLead(deps, payload.lead_id, userId);
            const out = tmp.file("capture.png");
            const res = parseCaptureResult(
                await runSandboxTask(
                    "capture",
                    {
                        url: payload.url,
                        outFile: out,
                        policy: serializePolicy(deps.policy),
                        timeoutMs: deps.config.capture.timeoutMs,
                        maxBytes: deps.config.capture.maxBytes,
                        width: payload.width ?? deps.config.capture.width,
                        height: payload.height ?? deps.config.capture.height,
                        fullPage: payload.full_page,
                        executablePath: deps.config.capture.chromiumExecutable,
                        chromiumSandbox: deps.config.capture.chromiumSandbox,
                    },
                    { dir: tmp.dir, signal, timeoutMs: deps.config.capture.timeoutMs * 3 },
                ),
            );
            log.info("website captured", { bytes: res.bytes, blocked_requests: res.blockedRequests });
            const uploaded = await uploadOwned(deps, userId, "website_capture", job.id, out, "image/png", "", signal);
            // Usable as PersonalizedVideo backgroundImageUrl.
            if (payload.ai_video_id) {
                await mergeJsonColumn(
                    deps,
                    "ai_videos",
                    "contact",
                    payload.ai_video_id,
                    userId,
                    { website_screenshot_url: uploaded.url },
                    signal,
                );
            }
            if (payload.lead_id) {
                await mergeJsonColumn(deps, "leads", "data", payload.lead_id, userId, { website_screenshot_url: uploaded.url }, signal);
            }
            return {
                outputs: [uploaded.url],
                url: uploaded.url,
                path: uploaded.path,
                final_url: res.finalUrl,
                title: res.title,
                bytes: res.bytes,
            };
        },
    };
}
