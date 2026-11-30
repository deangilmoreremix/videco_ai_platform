/**
 * EditedVideo: clips back-to-back with trims, optional burned-in captions,
 * a logo and Lottie stickers.
 *
 * Shared by the browser editor (@remotion/player preview +
 * @remotion/web-renderer export) and the server render worker
 * (@remotion/bundler + @remotion/renderer, entry src/remotion/index.ts).
 * Only use elements the web renderer supports: <Video> from @remotion/media
 * (not OffthreadVideo / Html5Video), <Img>, <Lottie>.
 */
import type { Caption } from "@remotion/captions";
import { Video } from "@remotion/media";
import React, { useMemo } from "react";
import {
    AbsoluteFill,
    Sequence,
    Series,
    type CalculateMetadataFunction,
} from "remotion";
import { CaptionsLayer } from "../components/Captions";
import { LogoOverlay } from "../components/Logo";
import { LottieSticker } from "../components/LottieSticker";
import {
    clipFrameLayout,
    normalizeClip,
    offsetCaptionsForClips,
    placeBox,
    secToFrames,
    totalDurationInFrames,
    type CaptionStyle,
    type Corner,
    type EditClip,
    type OverlayPosition,
} from "../lib";
import { getMediaDurationSec } from "../media-duration";
import { sanitizeEditedVideoProps } from "../sanitize";

export { sanitizeEditedVideoProps };

export type EditedVideoOverlay = {
    /** Stable id (used as the React key so stickers keep their state). */
    id?: string;
    /** Absolute http(s) URL, or a bundled "/lottie/<name>.json" path. */
    lottieUrl: string;
    startSec: number;
    durationSec: number;
    position: OverlayPosition;
    /** Box side as % of the frame width. */
    sizePct: number;
};

export type EditedVideoLogo = {
    url: string;
    position: Corner;
    /** Box side as % of the frame width (logo is fit inside, aspect kept). */
    sizePct: number;
};

export type EditedVideoProps = {
    /** Played in order. durationSec (full source length) is optional. */
    clips: EditClip[];
    /** Word-level captions timed against the source `captionsSrc`. */
    captions?: Caption[];
    /** Which clip source the captions belong to. Default: clips[0].src. */
    captionsSrc?: string;
    captionStyle?: CaptionStyle;
    showCaptions?: boolean;
    logo?: EditedVideoLogo;
    overlays?: EditedVideoOverlay[];
    /**
     * Origin that bundled "/lottie/..." sticker paths resolve against.
     * Default: the browser's origin. The server worker must pass it.
     */
    assetOrigin?: string;
    width: number;
    height: number;
    fps: number;
};

export const EditedVideo: React.FC<EditedVideoProps> = (rawProps) => {
    const {
        clips,
        captions,
        captionsSrc,
        captionStyle = "line",
        showCaptions = true,
        logo,
        overlays,
        width,
        height,
        fps,
    } = useMemo(() => sanitizeEditedVideoProps(rawProps), [rawProps]);
    const layout = useMemo(() => clipFrameLayout(clips, fps), [clips, fps]);
    const timelineCaptions = useMemo(
        () =>
            showCaptions && captions?.length
                ? offsetCaptionsForClips(
                      captions,
                      clips,
                      fps,
                      captionsSrc ?? "",
                  )
                : [],
        [showCaptions, captions, clips, fps, captionsSrc],
    );

    return (
        <AbsoluteFill style={{ backgroundColor: "#000000" }}>
            <Series>
                {clips.map((clip, i) => (
                    <Series.Sequence
                        key={`${i}-${clip.src}`}
                        durationInFrames={layout[i].durationInFrames}
                        premountFor={fps}
                        name={`Clip ${i + 1}`}
                    >
                        <Video
                            src={clip.src}
                            trimBefore={layout[i].trimBefore}
                            objectFit="contain"
                            style={{ width: "100%", height: "100%" }}
                        />
                    </Series.Sequence>
                ))}
            </Series>

            {timelineCaptions.length > 0 && (
                <CaptionsLayer
                    captions={timelineCaptions}
                    captionStyle={captionStyle}
                />
            )}

            {(overlays || []).map((o, i) => {
                const box = placeBox(o.position, o.sizePct, width, height);
                return (
                    <Sequence
                        key={o.id ?? `overlay-${i}`}
                        from={secToFrames(o.startSec, fps)}
                        durationInFrames={Math.max(
                            1,
                            secToFrames(o.durationSec, fps),
                        )}
                        name={`Sticker ${i + 1}`}
                        layout="none"
                    >
                        <div
                            style={{
                                position: "absolute",
                                left: box.left,
                                top: box.top,
                                width: box.size,
                                height: box.size,
                            }}
                        >
                            <LottieSticker
                                url={o.lottieUrl}
                                style={{ width: "100%", height: "100%" }}
                            />
                        </div>
                    </Sequence>
                );
            })}

            {logo?.url ? <LogoOverlay {...logo} /> : null}
        </AbsoluteFill>
    );
};

/**
 * Fill in each clip's source duration when its trim end is missing (reads
 * it from the file in the browser; the server worker must pass durationSec),
 * normalise the trims and compute durationInFrames.
 */
export async function resolveEditedVideoProps(
    props: EditedVideoProps,
): Promise<EditedVideoProps> {
    const safe = sanitizeEditedVideoProps(props);
    const clips = await Promise.all(
        safe.clips.map(async (clip) => {
            const needsDuration =
                !clip.durationSec &&
                !(Number(clip.trimEndSec) > Number(clip.trimStartSec));
            const durationSec = needsDuration
                ? await getMediaDurationSec(clip.src)
                : clip.durationSec;
            return normalizeClip({ ...clip, durationSec });
        }),
    );
    return { ...safe, clips };
}

export const calculateEditedVideoMetadata: CalculateMetadataFunction<
    EditedVideoProps
> = async ({ props }) => {
    const resolved = await resolveEditedVideoProps(props);
    return {
        durationInFrames: totalDurationInFrames(resolved.clips, resolved.fps),
        width: resolved.width,
        height: resolved.height,
        fps: resolved.fps,
        props: resolved,
    };
};
