/**
 * PersonalizedVideo: the classic Videco personalized intro, then the main
 * video.
 *
 * 0 .. introSec        the prospect's website (screenshot, or a scroll
 *                      recording) with a slow zoom, the talking head as a
 *                      round picture-in-picture bubble bottom-left (muted:
 *                      the main video plays in full afterwards) and a title
 *                      card "{greeting} {firstName}" springing in.
 * introSec .. end      the talking-head video full-frame with its audio,
 *                      optional captions and logo.
 *
 * Duration = introSec + main video duration (mainDurationSec, or read from
 * the file in the browser; the server worker must pass mainDurationSec).
 * Same element rules as EditedVideo (web-renderer compatible).
 */
import type { Caption } from "@remotion/captions";
import { Video } from "@remotion/media";
import React, { useMemo } from "react";
import {
    AbsoluteFill,
    Img,
    Sequence,
    interpolate,
    spring,
    useCurrentFrame,
    useVideoConfig,
    type CalculateMetadataFunction,
} from "remotion";
import { CaptionsLayer } from "../components/Captions";
import {
    personalizedDurationInFrames,
    secToFrames,
    type CaptionStyle,
} from "../lib";
import { getMediaDurationSec } from "../media-duration";
import { sanitizePersonalizedVideoProps } from "../sanitize";

export { sanitizePersonalizedVideoProps };

export type PersonalizedVideoProps = {
    firstName: string;
    greeting: string;
    /** Website screenshot, used when there is no backgroundVideoUrl. */
    backgroundImageUrl?: string;
    /** Website scroll recording (muted, cover). Wins over the image. */
    backgroundVideoUrl?: string;
    /** The user's main (talking-head) video. */
    talkingHeadUrl: string;
    /** Full length of talkingHeadUrl in seconds. Required on the server. */
    mainDurationSec?: number;
    brand: { primaryColor: string; textColor: string };
    introSec: number;
    logoUrl?: string;
    /** Captions timed against talkingHeadUrl (shown after the intro). */
    captions?: Caption[];
    captionStyle?: CaptionStyle;
    width: number;
    height: number;
    fps: number;
};

const Intro: React.FC<PersonalizedVideoProps> = ({
    firstName,
    greeting,
    backgroundImageUrl,
    backgroundVideoUrl,
    talkingHeadUrl,
    brand,
    introSec,
    logoUrl,
}) => {
    const frame = useCurrentFrame();
    const { fps, width, height } = useVideoConfig();
    const introFrames = Math.max(1, secToFrames(introSec, fps));
    const short = Math.min(width, height);

    const zoom = interpolate(frame, [0, introFrames], [1, 1.12], {
        extrapolateRight: "clamp",
    });
    const titleIn = spring({ frame, fps, config: { damping: 14 } });
    const bubbleIn = spring({
        frame: frame - Math.round(fps * 0.2),
        fps,
        config: { damping: 12 },
    });
    const fadeOut = interpolate(
        frame,
        [introFrames - Math.round(fps * 0.3), introFrames],
        [1, 0],
        { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
    );

    const bubble = Math.round(short * 0.38);
    const margin = Math.round(short * 0.05);
    const title = `${greeting} ${firstName}`.trim();

    return (
        <AbsoluteFill
            style={{ backgroundColor: brand.primaryColor, opacity: fadeOut }}
        >
            <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
                {backgroundVideoUrl ? (
                    <Video
                        src={backgroundVideoUrl}
                        muted
                        objectFit="cover"
                        style={{ width: "100%", height: "100%" }}
                    />
                ) : backgroundImageUrl ? (
                    <Img
                        src={backgroundImageUrl}
                        crossOrigin="anonymous"
                        style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                            objectPosition: "top",
                        }}
                    />
                ) : null}
            </AbsoluteFill>

            <AbsoluteFill
                style={{
                    justifyContent: "flex-start",
                    alignItems: "center",
                    paddingTop: Math.round(height * 0.1),
                }}
            >
                <div
                    style={{
                        transform: `translateY(${interpolate(
                            titleIn,
                            [0, 1],
                            [-height * 0.15, 0],
                        )}px) scale(${interpolate(titleIn, [0, 1], [0.8, 1])})`,
                        opacity: titleIn,
                        backgroundColor: brand.primaryColor,
                        color: brand.textColor,
                        borderRadius: Math.round(short * 0.03),
                        padding: `${Math.round(short * 0.03)}px ${Math.round(
                            short * 0.06,
                        )}px`,
                        fontFamily:
                            "Inter, 'Helvetica Neue', Arial, Helvetica, sans-serif",
                        fontWeight: 800,
                        fontSize: Math.round(short * 0.09),
                        boxShadow: "0 12px 32px rgba(0,0,0,0.35)",
                        textAlign: "center",
                    }}
                >
                    {title}
                </div>
            </AbsoluteFill>

            <div
                style={{
                    position: "absolute",
                    left: margin,
                    top: height - bubble - margin,
                    width: bubble,
                    height: bubble,
                    borderRadius: bubble / 2,
                    overflow: "hidden",
                    border: `${Math.max(2, Math.round(short * 0.01))}px solid ${
                        brand.primaryColor
                    }`,
                    boxShadow: "0 10px 30px rgba(0,0,0,0.4)",
                    transform: `scale(${bubbleIn})`,
                    backgroundColor: "#000000",
                }}
            >
                {talkingHeadUrl ? (
                    <Video
                        src={talkingHeadUrl}
                        muted
                        objectFit="cover"
                        style={{ width: "100%", height: "100%" }}
                    />
                ) : null}
            </div>

            {logoUrl ? (
                <Img
                    src={logoUrl}
                    crossOrigin="anonymous"
                    style={{
                        position: "absolute",
                        right: margin,
                        top: margin,
                        width: Math.round(short * 0.18),
                        height: Math.round(short * 0.18),
                        objectFit: "contain",
                    }}
                />
            ) : null}
        </AbsoluteFill>
    );
};

export const PersonalizedVideo: React.FC<PersonalizedVideoProps> = (
    rawProps,
) => {
    const props = useMemo(
        () => sanitizePersonalizedVideoProps(rawProps),
        [rawProps],
    );
    const { fps, width, height } = useVideoConfig();
    const introFrames = Math.max(1, secToFrames(props.introSec, fps));
    const margin = Math.round(Math.min(width, height) * 0.04);
    const logoSize = Math.round(Math.min(width, height) * 0.14);

    return (
        <AbsoluteFill style={{ backgroundColor: "#000000" }}>
            <Sequence durationInFrames={introFrames} name="Intro">
                <Intro {...props} />
            </Sequence>
            <Sequence from={introFrames} name="Main video" premountFor={fps}>
                {props.talkingHeadUrl ? (
                    <Video
                        src={props.talkingHeadUrl}
                        objectFit="contain"
                        style={{ width: "100%", height: "100%" }}
                    />
                ) : null}
                {props.captions?.length ? (
                    <CaptionsLayer
                        captions={props.captions}
                        captionStyle={props.captionStyle}
                    />
                ) : null}
                {props.logoUrl ? (
                    <Img
                        src={props.logoUrl}
                        crossOrigin="anonymous"
                        style={{
                            position: "absolute",
                            right: margin,
                            top: margin,
                            width: logoSize,
                            height: logoSize,
                            objectFit: "contain",
                        }}
                    />
                ) : null}
            </Sequence>
        </AbsoluteFill>
    );
};

export async function resolvePersonalizedVideoProps(
    props: PersonalizedVideoProps,
): Promise<PersonalizedVideoProps> {
    props = sanitizePersonalizedVideoProps(props);
    if (!props.talkingHeadUrl) {
        throw new Error("PersonalizedVideo: talkingHeadUrl must be http(s).");
    }
    const mainDurationSec =
        props.mainDurationSec && props.mainDurationSec > 0
            ? props.mainDurationSec
            : await getMediaDurationSec(props.talkingHeadUrl);
    return { ...props, mainDurationSec };
}

export const calculatePersonalizedVideoMetadata: CalculateMetadataFunction<
    PersonalizedVideoProps
> = async ({ props }) => {
    const resolved = await resolvePersonalizedVideoProps(props);
    return {
        durationInFrames: personalizedDurationInFrames(
            resolved.introSec,
            resolved.mainDurationSec as number,
            resolved.fps,
        ),
        width: resolved.width,
        height: resolved.height,
        fps: resolved.fps,
        props: resolved,
    };
};
