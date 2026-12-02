import {
    Box,
    Image,
    Slider,
    SliderFilledTrack,
    SliderThumb,
    SliderTrack,
    useMediaQuery,
    useToast,
} from "@chakra-ui/react";
import dynamic from "next/dynamic";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { useState } from "react";
import {
    FiCircle,
    FiMaximize,
    FiMinimize,
    FiPause,
    FiPlay,
    FiVolume2,
    FiVolumeX,
} from "react-icons/fi";
import {
    MdClosedCaption,
    MdClosedCaptionOff,
    MdPictureInPictureAlt,
} from "react-icons/md";
import ReactPlayer from "react-player";
import { submitForm, submitFeedback } from "src/services";
import { useEditorStore, InteractiveElementType } from "src/store/editor";
import { SettingsHover } from "./settings-hover";
import { useAnalytics } from "src/hooks/useAnalytics";
import { InteractiveButton } from "./elements/button";
import { parseStoredCaptions, toCaptionLines } from "src/lib/captions";
import { chapterAt, parseChapters } from "src/lib/chapters";
import {
    overlayHasContent,
    type CaptionStyle,
    type Chapter,
    type Personalization,
    type ViewerOverlayConfig,
} from "src/lib/playbackTypes";
import { InteractiveQuestions } from "./elements/questions";
import { InteractiveCalendar } from "./elements/calendar";
import { InteractiveForm } from "./elements/form";
import { EndScreen } from "./elements/end";
import { CaptionsOverlay } from "./captions-overlay";
import { ChapterMarkers } from "./chapter-markers";
import { SettingsMenu, SpeedMenu } from "./controls-menus";
import { formatTime, spokenTime } from "./format";
import { CAPTIONS_PREF, readPref, writePref } from "./player-prefs";
import { useAutoHideControls } from "./hooks/useAutoHideControls";
import {
    CAPTION_TRACK_LABEL,
    useCaptionVttUrl,
    useNativeCaptionTrackMode,
} from "./hooks/useCaptionTrack";
import { evenVolumeAvailable, useEvenVolume } from "./hooks/useEvenVolume";
import { useElementBox } from "./hooks/useElementBox";
import { useFullscreen } from "./hooks/useFullscreen";
import { useMediaSession } from "./hooks/useMediaSession";
import { usePictureInPicture } from "./hooks/usePictureInPicture";
import {
    stepRate,
    usePlayerShortcuts,
    type PlayerAction,
} from "./hooks/usePlayerShortcuts";

// Remotion is only downloaded for videos that have an overlay.
const ViewerOverlayLayer = dynamic(() => import("./ViewerOverlayLayer"), {
    ssr: false,
});

const NO_PERSONALIZATION: Personalization = {};

type PlayerTypes = {
    videoUrl: string;
    platform: string;
    preview: string;
    playerRef: React.RefObject<ReactPlayer>;
    onPlayerPlay?: () => void;
    playing: boolean;
    embeded?: boolean;
    videcoBrandingRemoved?: boolean;
    elements?: InteractiveElementType[];
    isEditor?: boolean;
    setDuration: (value: number) => void;
    width?: string | number;
    id?: string | number;
    height?: string | number;
    endCTA?: { link?: string; text?: string; title?: string };
    setPlaying: (value: boolean) => void;
    onClickPreiveiw?: () => void;
    setVideo: (value: unknown) => void;
    /** AI captions as stored on videos.captions; shown over the video. */
    captions?: unknown;
    /** "tiktok" highlights the word being spoken. Default "line". */
    captionStyle?: CaptionStyle;
    /** Timeline chapters (validated again here). */
    chapters?: Chapter[];
    /** Owner's live overlay (greeting, logo, stickers). */
    overlay?: ViewerOverlayConfig | null;
    /** Viewer fields for the overlay, already cleaned. */
    personalization?: Personalization;
    /** Default for the viewer's "Even volume" toggle. Default true. */
    evenVolume?: boolean;
    /** Video title for the lock screen / media keys. */
    title?: string;
    /** Artwork for the lock screen; defaults to `preview`. */
    poster?: string;
    /** Owner's player colors. When given (even null), the editor store's
     * `meta.player` is ignored, so a viewer's stale store can't leak in. */
    playerColors?: { bg?: string | null; color?: string | null } | null;
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const validHex = (value: unknown): string | undefined =>
    typeof value === "string" && HEX_COLOR.test(value) ? value : undefined;

const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, v));

export const Player = ({
    videoUrl,
    playerRef,
    onPlayerPlay,
    id,
    playing,
    isEditor = false,
    endCTA,
    preview,
    embeded = false,
    width = "100%",
    height = "400px",
    setDuration,
    videcoBrandingRemoved = false,
    elements,
    setVideo,
    captions,
    setPlaying: onPlayingChange,
    captionStyle = "line",
    chapters,
    overlay,
    personalization,
    evenVolume = true,
    title,
    poster,
    playerColors,
}: PlayerTypes) => {
    const storedCaptions = useMemo(
        () => parseStoredCaptions(captions),
        [captions],
    );
    const captionItems = useMemo(
        () => (storedCaptions?.items.length ? storedCaptions.items : null),
        [storedCaptions],
    );
    const captionLines = useMemo(
        () => (captionItems ? toCaptionLines(captionItems) : []),
        [captionItems],
    );
    const chapterList = useMemo(() => parseChapters(chapters), [chapters]);

    const [_activeElement, setActiveElement] = useState(null);
    const [updatedPlaying, setUpdatedPlaying] = useState(playing);
    const [isVolueClicked, setIsVolueClicked] = useState(false);
    const [formSubmitting, setFormSubmitting] = useState(false);
    const [playedSeconds, setPlayedSeconds] = useState(0);
    const [formSubmitted, setFormSubmitted] = useState(false);
    const [playerButtonHover, setPlayerButtonHover] = useState(false);
    const [answerSubmitted, setAnswerSubmitted] = useState(false);
    const [stoppedByForm, setStoppedByForm] = useState(false);
    const [showEnd, setShowEnd] = useState(false);
    const [hideForm, setHideForm] = useState(false);
    const [hideQuestion, setHideQuestion] = useState(false);
    const [activeAnswerType, setActiveAnswerType] = useState("list");
    const [_previewFinished, setPreviewFinished] = useState(false);
    const [isLargerThan800] = useMediaQuery("(min-width: 670px)");

    const [volumeBar, setVolumeBar] = useState(1);
    const [muted, setMuted] = useState(false);
    const lastVolume = useRef(1);
    const [rate, setRate] = useState(1);
    const [durationSec, setDurationSec] = useState(0);
    const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
    const [captionsOn, setCaptionsOn] = useState(true);
    // One flag per menu: closing one must not count as closing the other.
    const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
    const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
    const [evenVolumeOn, setEvenVolumeOn] = useState(evenVolume);
    const previewShown = useRef(!!preview);

    const { updateInteractiveElements, meta, video } = useEditorStore();
    const playerBg = validHex(
        (playerColors !== undefined ? playerColors : meta.player)?.bg,
    );
    const { updateClickAnalytics } = useAnalytics();

    const constraintsRef = useRef<HTMLDivElement>(null);
    const duration = durationSec || Number(video?.duration) || 0;

    // --- Play state: one path for the UI, keys, media session and PiP. ---
    const onPlayingChangeRef = useRef(onPlayingChange);
    onPlayingChangeRef.current = onPlayingChange;
    const playingRef = useRef(updatedPlaying);
    playingRef.current = updatedPlaying;

    const setPlaying = useCallback(
        (next: boolean) => {
            if (next && previewShown.current) {
                // Dismiss react-player's light preview so the video mounts.
                previewShown.current = false;
                (
                    playerRef.current as unknown as {
                        handleClickPreview?: (e?: unknown) => void;
                    }
                )?.handleClickPreview?.();
            }
            setUpdatedPlaying(next);
            if (playingRef.current !== next) onPlayingChangeRef.current?.(next);
            playingRef.current = next;
        },
        [playerRef],
    );

    // Follow later changes of the parent's `playing` (the first value seeds
    // the state above).
    const seenPlayingProp = useRef(playing);
    useEffect(() => {
        if (seenPlayingProp.current === playing) return;
        seenPlayingProp.current = playing;
        if (playing !== playingRef.current) setPlaying(playing);
    }, [playing, setPlaying]);

    useEffect(() => setEvenVolumeOn(evenVolume), [evenVolume]);

    // Viewer's captions choice.
    useEffect(() => {
        if (readPref(CAPTIONS_PREF) === "off") setCaptionsOn(false);
    }, []);
    const toggleCaptions = useCallback(() => {
        setCaptionsOn((on) => {
            writePref(CAPTIONS_PREF, on ? "off" : "on");
            return !on;
        });
    }, []);

    // --- Seeking, volume, speed ---
    const seekTo = useCallback(
        (sec: number) => {
            const p = playerRef.current;
            if (!p) return;
            const d = duration || Number(p.getDuration()) || 0;
            const t = d > 0 ? clamp(sec, 0, Math.max(0, d - 0.05)) : sec;
            p.seekTo(Math.max(0, t), "seconds");
            setPlayedSeconds(Math.max(0, t));
        },
        [playerRef, duration],
    );
    const seekBy = useCallback(
        (delta: number) => {
            const now = Number(playerRef.current?.getCurrentTime());
            seekTo((Number.isFinite(now) ? now : playedSeconds) + delta);
        },
        [playerRef, playedSeconds, seekTo],
    );

    const setVolume = useCallback((v: number) => {
        const next = clamp(Math.round(v * 100) / 100, 0, 1);
        setVolumeBar(next);
        if (next > 0) {
            lastVolume.current = next;
            setMuted(false);
        }
    }, []);
    const isSilent = muted || volumeBar === 0;
    const toggleMute = useCallback(() => {
        if (isSilent) {
            setMuted(false);
            if (volumeBar === 0) setVolumeBar(lastVolume.current || 1);
        } else {
            setMuted(true);
        }
    }, [isSilent, volumeBar]);

    // --- Media element features ---
    const fullscreen = useFullscreen(constraintsRef, videoEl);
    const toast = useToast();
    const onPipError = useCallback(() => {
        if (!toast.isActive("pip-error")) {
            toast({
                id: "pip-error",
                title: "Picture-in-picture isn't available right now.",
                status: "info",
                duration: 3000,
            });
        }
    }, [toast]);
    const pip = usePictureInPicture(videoEl, onPipError);
    const overlayBox = useElementBox(
        overlayHasContent(overlay) ? videoEl : null,
        constraintsRef,
    );
    const vttUrl = useCaptionVttUrl(captionItems);
    useNativeCaptionTrackMode(
        videoEl,
        vttUrl,
        captionsOn,
        storedCaptions?.language || "en",
    );
    // crossOrigin only where even volume can run (storage origin, not iOS).
    const corsSafe = evenVolumeAvailable(videoUrl);
    const even = useEvenVolume(videoEl, evenVolumeOn, videoUrl);

    useMediaSession({
        enabled: !isEditor,
        title,
        artwork: poster || preview,
        playing: updatedPlaying,
        onPlay: () => setPlaying(true),
        onPause: () => setPlaying(false),
        onSeekBy: seekBy,
        onSeekTo: seekTo,
    });

    const controls = useAutoHideControls(
        updatedPlaying,
        speedMenuOpen || settingsMenuOpen,
    );

    const onAction = useCallback(
        (a: PlayerAction) => {
            controls.show();
            switch (a.type) {
                case "togglePlay":
                    setShowEnd(false);
                    setPlaying(!playingRef.current);
                    break;
                case "seekBy":
                    seekBy(a.sec);
                    break;
                case "volumeBy":
                    setVolume((isSilent ? 0 : volumeBar) + a.delta);
                    break;
                case "toggleMute":
                    toggleMute();
                    break;
                case "toggleFullscreen":
                    fullscreen.toggle();
                    break;
                case "toggleCaptions":
                    if (captionLines.length) toggleCaptions();
                    break;
                case "speed":
                    setRate((r) => stepRate(r, a.dir));
                    break;
            }
        },
        [
            controls,
            setPlaying,
            seekBy,
            setVolume,
            isSilent,
            volumeBar,
            toggleMute,
            fullscreen,
            captionLines.length,
            toggleCaptions,
        ],
    );
    const onShortcutKeyDown = usePlayerShortcuts(onAction);

    const fileConfig = useMemo(
        () => ({
            attributes: corsSafe ? { crossOrigin: "anonymous" } : {},
            tracks: vttUrl
                ? [
                      {
                          kind: "captions",
                          src: vttUrl,
                          srcLang: storedCaptions?.language || "en",
                          label: CAPTION_TRACK_LABEL,
                          default: false,
                      },
                  ]
                : [],
        }),
        [corsSafe, vttUrl, storedCaptions?.language],
    );

    const handleVolumeChange = async (val) => {
        setVolume(val);
    };
    const handleDragEnd = (e, data) => {
        setActiveElement(e);
        const updatedActiveElement = {
            ...e,
            defaultPosition: {
                x: data.x,
                y: data.y,
            },
        };

        updateInteractiveElements(updatedActiveElement);
    };
    const handleDragStart = (e, _data) => {
        setActiveElement(e);
    };

    const addOpacityToHexColor = (hexColor, opacity) => {
        !hexColor && (hexColor = "#000000");
        // Convert hex to RGB
        const hex = hexColor?.replace(/^#/, "");
        const r = parseInt(hex.substring(0, 2), 16);
        const g = parseInt(hex.substring(2, 4), 16);
        const b = parseInt(hex.substring(4, 6), 16);

        // Ensure opacity is in the range [0, 1]
        const normalizedOpacity = Math.max(0, Math.min(1, opacity));

        // Create rgba string
        const rgbaColor = `rgba(${r}, ${g}, ${b}, ${normalizedOpacity})`;

        return rgbaColor;
    };

    React.useEffect(() => {
        const findForms = elements?.filter(
            (element) => element?.type === "form",
        );
        findForms?.map((element) => {
            if (
                Number(element?.time) <=
                    Number(playerRef.current?.getCurrentTime()) &&
                Number(element?.endTime) >=
                    Number(playerRef.current?.getCurrentTime())
            ) {
                if (!stoppedByForm) {
                    setPlaying(false);
                    setStoppedByForm(true);
                }
            }
        });
    }, [playerRef.current?.getCurrentTime()]);

    const currentChapter = chapterList.length
        ? chapterAt(chapterList, playedSeconds)
        : null;
    const progress = duration > 0 ? clamp(playedSeconds / duration, 0, 1) : 0;
    const showControls = controls.visible;
    const hasOverlay = overlayHasContent(overlay);
    // The end screen and its CTAs must not sit under the overlay.
    const showOverlay = hasOverlay && !!videoEl && !showEnd;
    // The overlay letterboxes like `contain`, so the video must too, or the
    // overlay would be misplaced against a cropped (cover) picture.
    const objectFit = hasOverlay || !isLargerThan800 ? "contain" : "cover";
    const iconButton = {
        as: "button" as const,
        type: "button" as const,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        color: "white",
        bg: "transparent",
        border: 0,
        p: 0,
        mx: 2,
    };

    return (
        <Box
            bg="white"
            height={height}
            // maxW="900px"
            // maxH="450px"
            ref={constraintsRef}
            margin={"0 auto"}
            sx={{
                video: { objectFit },
                "&:fullscreen": {
                    width: "100%",
                    height: "100%",
                    borderRadius: 0,
                    background: "black",
                },
                "&:fullscreen video": { objectFit: "contain" },
            }}
            justifyContent="center"
            tabIndex={0}
            role="region"
            aria-label={title ? `Video player: ${title}` : "Video player"}
            outline="none"
            _focusVisible={{ boxShadow: "0 0 0 3px rgba(66, 153, 225, 0.6)" }}
            onKeyDown={(e) => {
                controls.show();
                onShortcutKeyDown(e);
            }}
            onFocus={controls.show}
            onMouseEnter={controls.show}
            onMouseMove={controls.show}
            onTouchStart={controls.show}
            onMouseLeave={() => {
                controls.hide();
                setIsVolueClicked(false);
            }}
            flexDirection="column"
            pos="relative"
            id="player-wrapper-embed"
            display="flex"
            rounded="24px"
            width={width}
        >
            <>
                {/* Video Elements */}
                {elements &&
                    elements?.map((element) =>
                        Number(element?.time) <=
                            Number(playerRef.current?.getCurrentTime()) &&
                        Number(element?.endTime) >=
                            Number(playerRef.current?.getCurrentTime()) ? (
                            <>
                                {element?.type === "link" && (
                                    <InteractiveButton
                                        handleDragEnd={handleDragEnd}
                                        element={element}
                                        id={id as string}
                                        handleDragStart={handleDragStart}
                                        embeded={embeded}
                                        constraintsRef={constraintsRef}
                                        isLargerThan800={isLargerThan800}
                                        updateClickAnalytics={
                                            updateClickAnalytics
                                        }
                                    />
                                )}
                                {element?.type === "questions" &&
                                    !hideQuestion && (
                                        <InteractiveQuestions
                                            setFormSubmitting={
                                                setFormSubmitting
                                            }
                                            element={element}
                                            isLargerThan800={isLargerThan800}
                                            submitFormData={async (
                                                _endpoint,
                                                data,
                                            ) => {
                                                await submitFeedback(data);
                                            }}
                                            id={id as string}
                                            setAnswerSubmitted={
                                                setAnswerSubmitted
                                            }
                                            setActiveAnswerType={
                                                setActiveAnswerType
                                            }
                                            setHideQuestion={setHideQuestion}
                                            answerSubmitted={answerSubmitted}
                                            activeAnswerType={activeAnswerType}
                                        />
                                    )}
                                {element?.type === "calander" && (
                                    <InteractiveCalendar
                                        element={element}
                                        isLargerThan800={isLargerThan800}
                                    />
                                )}
                                {element?.type === "form" && !hideForm && (
                                    <InteractiveForm
                                        element={element}
                                        isLargerThan800={isLargerThan800}
                                        setFormSubmitting={setFormSubmitting}
                                        submitFormData={async (
                                            _endpoint,
                                            data,
                                        ) => {
                                            await submitForm(data);
                                        }}
                                        id={id as string}
                                        setFormSubmitted={setFormSubmitted}
                                        setHideForm={setHideForm}
                                        formSubmitted={formSubmitted}
                                        formSubmitting={formSubmitting}
                                        setUpdatedPlaying={setPlaying}
                                        isEditor={isEditor}
                                    />
                                )}
                            </>
                        ) : null,
                    )}
                <>
                    {showEnd && (
                        <EndScreen
                            endCTA={endCTA}
                            videcoBrandingRemoved={videcoBrandingRemoved}
                            playerButtonHover={playerButtonHover}
                            setUpdatedPlaying={setPlaying}
                            updatedPlaying={updatedPlaying}
                            setShowEnd={setShowEnd}
                            setPlayerButtonHover={setPlayerButtonHover}
                        />
                    )}
                </>
            </>
            <ReactPlayer
                // A new element when the CORS mode changes: an element that
                // fed Web Audio can't go back to plain cross-origin playback.
                key={corsSafe ? "cors" : "plain"}
                width="100%"
                height="100vh"
                onEnded={() => {
                    setShowEnd(true);
                    setPlaying(false);
                }}
                playsinline
                config={{
                    youtube: {
                        playerVars: {
                            controls: 0,
                            modestbranding: 1,
                            rel: 0,
                        },
                    },
                    file: fileConfig,
                }}
                onClickPreview={() => {
                    previewShown.current = false;
                    setPlaying(true);
                    setPreviewFinished(true);
                }}
                onReady={() => {
                    const internal = playerRef.current?.getInternalPlayer();
                    setVideoEl(
                        typeof HTMLVideoElement !== "undefined" &&
                            internal instanceof HTMLVideoElement
                            ? internal
                            : null,
                    );
                }}
                onPlay={() => {
                    onPlayerPlay?.();
                    setShowEnd(false);
                    // Started outside our controls (PiP window, media keys).
                    if (!playingRef.current) setPlaying(true);
                }}
                onPause={() => {
                    if (playingRef.current) setPlaying(false);
                }}
                onPlaybackRateChange={(r: number) => {
                    if (Number.isFinite(r) && r > 0) setRate(r);
                }}
                controls={false}
                ref={playerRef}
                light={preview ?? false}
                volume={volumeBar}
                muted={muted}
                playbackRate={rate}
                style={{
                    border: "0",
                    objectFit,
                    borderRadius: "24px",
                    backgroundColor: "transparent",
                    overflow: "hidden",
                    padding: "0",
                }}
                onProgress={(e) => {
                    setPlayedSeconds(e.playedSeconds);
                }}
                // Captions need finer timing than the 1s default.
                progressInterval={captionLines.length ? 100 : 1000}
                onDuration={(e) => {
                    setDuration(e);
                    setDurationSec(Number(e) || 0);
                    setVideo({ ...video, duration: Number(e) });
                }}
                // (`autoplay` was an unknown prop React warned about; playback
                // is driven by `playing`.)
                playing={updatedPlaying}
                url={videoUrl}
            />
            {/* Live personalized overlay, just under the captions */}
            {showOverlay && (
                <Box
                    pos="absolute"
                    // Exactly over the <video> (its box can differ from the
                    // wrapper's); the composition letterboxes inside it.
                    left={overlayBox ? `${overlayBox.left}px` : 0}
                    top={overlayBox ? `${overlayBox.top}px` : 0}
                    width={overlayBox ? `${overlayBox.width}px` : "100%"}
                    height={overlayBox ? `${overlayBox.height}px` : "100%"}
                    overflow="hidden"
                    zIndex={970}
                    pointerEvents="none"
                    data-testid="viewer-overlay"
                >
                    <ViewerOverlayLayer
                        config={overlay as ViewerOverlayConfig}
                        personalization={personalization ?? NO_PERSONALIZATION}
                        videoEl={videoEl}
                        durationSec={duration}
                    />
                </Box>
            )}
            {/* AI captions */}
            {captionsOn && captionItems && (
                <CaptionsOverlay
                    items={captionItems}
                    lines={captionLines}
                    positionMs={playedSeconds * 1000}
                    captionStyle={captionStyle}
                    lifted={showControls}
                    large={isLargerThan800}
                />
            )}
            {/* Controls: hidden visually, never unmounted, so keyboard focus
                inside them is kept. */}
            {
                <Box
                    {...controls.focusProps}
                    pos="absolute"
                    left="50%"
                    zIndex={990}
                    display="flex"
                    transform="translate(-50%, -0%)"
                    bottom="0"
                    rounded="2xl"
                    background={
                        "linear-gradient(to top, rgba(0,0,0,.75), rgba(0,0,0,.35))"
                    }
                    opacity={showControls ? 0.9 : 0}
                    visibility={showControls ? "visible" : "hidden"}
                    transition={
                        showControls
                            ? "opacity 0.15s"
                            : "opacity 0.3s, visibility 0s linear 0.3s"
                    }
                    aria-hidden={showControls ? undefined : true}
                    data-visible={showControls ? "true" : "false"}
                    padding="15px"
                    w="100%"
                    justifyContent="space-between"
                    alignItems="center"
                    verticalAlign={"middle"}
                    data-testid="player-controls"
                >
                    <Box
                        display="flex"
                        boxShadow="xl"
                        justifyContent="space-between"
                        alignItems="center"
                        color="white"
                    >
                        <Box
                            display="flex"
                            justifyContent="center"
                            alignItems="center"
                        >
                            <Box
                                {...iconButton}
                                onClick={() => {
                                    setShowEnd(false);
                                    setPlaying(!updatedPlaying);
                                }}
                                aria-label={updatedPlaying ? "Pause" : "Play"}
                                data-testid="play-button"
                                mx={0}
                                mr={3}
                            >
                                {updatedPlaying ? (
                                    <FiPause
                                        size="20"
                                        color="white"
                                        fill={
                                            playerButtonHover
                                                ? "white"
                                                : "transparent"
                                        }
                                        onMouseEnter={() =>
                                            setPlayerButtonHover(true)
                                        }
                                        onMouseLeave={() =>
                                            setPlayerButtonHover(false)
                                        }
                                        cursor={"pointer"}
                                    />
                                ) : (
                                    <FiPlay
                                        size="20"
                                        color="white"
                                        fill={
                                            playerButtonHover
                                                ? "white"
                                                : "transparent"
                                        }
                                        id="player-play"
                                        onMouseEnter={() =>
                                            setPlayerButtonHover(true)
                                        }
                                        onMouseLeave={() =>
                                            setPlayerButtonHover(false)
                                        }
                                        cursor={"pointer"}
                                    />
                                )}
                            </Box>
                        </Box>
                    </Box>
                    {/* Timeline */}
                    <Box w="full" pos="relative" zIndex={500} top="3px">
                        <Slider
                            aria-label="Seek"
                            aria-valuetext={`${spokenTime(
                                playedSeconds,
                            )} of ${spokenTime(duration)}`}
                            focusThumbOnChange={false}
                            defaultValue={0}
                            value={progress}
                            step={0.01}
                            ml={0}
                            width="97%"
                            max={1}
                            onChange={(val) => {
                                playerRef.current?.seekTo(val);
                            }}
                        >
                            <SliderTrack
                                bg={addOpacityToHexColor(
                                    playerBg ?? "#ffffff",
                                    0.4,
                                )}
                            >
                                <SliderFilledTrack bg={playerBg ?? "white"} />
                            </SliderTrack>
                            <SliderThumb boxSize={4}>
                                <Box as={FiCircle} />
                            </SliderThumb>
                        </Slider>
                        <ChapterMarkers
                            chapters={chapterList}
                            durationSec={duration}
                            onSeek={seekTo}
                            portalRef={constraintsRef}
                        />
                        {!embeded &&
                            elements &&
                            elements?.map((element) => (
                                <SettingsHover
                                    activeElement={element}
                                    playerRef={playerRef}
                                />
                            ))}
                    </Box>
                    {!videcoBrandingRemoved && (
                        <Box mr={3} bg="white" opacity={0.8} p={2} rounded="md">
                            <Image h={3} src="/logo.svg" />
                        </Box>
                    )}
                    {/* Time & chapter */}
                    <Box
                        color="white"
                        fontSize="sm"
                        whiteSpace="nowrap"
                        display="flex"
                        alignItems="center"
                        data-testid="player-time"
                    >
                        <time dateTime={`PT${Math.round(playedSeconds)}S`}>
                            {formatTime(playedSeconds)}
                        </time>
                        {duration > 0 && (
                            <>
                                <Box as="span" mx="3px" aria-hidden>
                                    /
                                </Box>
                                <time dateTime={`PT${Math.round(duration)}S`}>
                                    {formatTime(duration)}
                                </time>
                            </>
                        )}
                        {currentChapter && isLargerThan800 && (
                            <Box
                                as="span"
                                ml={2}
                                maxW="160px"
                                overflow="hidden"
                                textOverflow="ellipsis"
                                data-testid="current-chapter"
                            >
                                {"· "}
                                {currentChapter.title}
                            </Box>
                        )}
                    </Box>
                    <SpeedMenu
                        rate={rate}
                        onChange={setRate}
                        onOpenChange={setSpeedMenuOpen}
                    />
                    {captionLines.length > 0 && (
                        <Box
                            {...iconButton}
                            aria-label={
                                captionsOn
                                    ? "Turn captions off"
                                    : "Turn captions on"
                            }
                            aria-pressed={captionsOn}
                            data-testid="captions-button"
                            onClick={toggleCaptions}
                        >
                            {captionsOn ? (
                                <MdClosedCaption size="22" />
                            ) : (
                                <MdClosedCaptionOff size="22" />
                            )}
                        </Box>
                    )}
                    <SettingsMenu
                        evenVolumeAvailable={even.allowed}
                        evenVolume={evenVolumeOn}
                        onEvenVolumeChange={setEvenVolumeOn}
                        chapters={chapterList}
                        currentChapter={currentChapter}
                        onSeek={seekTo}
                        onOpenChange={setSettingsMenuOpen}
                    />
                    {pip.supported && (
                        <Box
                            {...iconButton}
                            aria-label={
                                pip.active
                                    ? "Exit picture-in-picture"
                                    : "Picture-in-picture"
                            }
                            data-testid="pip-button"
                            onClick={pip.toggle}
                        >
                            <MdPictureInPictureAlt size="20" />
                        </Box>
                    )}
                    <Box display="flex" mt="0" mx={2}>
                        {isVolueClicked && showControls && (
                            <Box
                                pos="absolute"
                                bottom="30px"
                                right="20px"
                                // Own dark backing: the popup sits above the
                                // scrim, and a white track vanishes on a
                                // bright frame.
                                bg="rgba(0,0,0,.6)"
                                rounded="md"
                                px={1.5}
                                py={2}
                                data-testid="volume-popup"
                            >
                                <Slider
                                    colorScheme="green"
                                    aria-label="Volume"
                                    aria-valuetext={`${Math.round(
                                        (isSilent ? 0 : volumeBar) * 100,
                                    )}%`}
                                    defaultValue={100}
                                    min={0}
                                    step={0.01}
                                    max={1}
                                    value={isSilent ? 0 : volumeBar}
                                    onChange={handleVolumeChange}
                                    orientation="vertical"
                                    minH="32"
                                >
                                    <SliderTrack
                                        bg={addOpacityToHexColor(
                                            playerBg ?? "#ffffff",
                                            0.4,
                                        )}
                                    >
                                        <SliderFilledTrack
                                            bg={playerBg ?? "white"}
                                        />
                                    </SliderTrack>
                                    <SliderThumb />
                                </Slider>
                            </Box>
                        )}
                        <Box
                            {...iconButton}
                            mx={0}
                            aria-label={isSilent ? "Unmute" : "Mute"}
                            data-testid="mute-button"
                            onClick={toggleMute}
                            onMouseEnter={() => setIsVolueClicked(true)}
                            onFocus={() => setIsVolueClicked(true)}
                        >
                            {isSilent ? (
                                <FiVolumeX size="20" color="white" />
                            ) : (
                                <FiVolume2 size="20" color="white" />
                            )}
                        </Box>
                    </Box>
                    {fullscreen.supported && (
                        <Box
                            {...iconButton}
                            mr={0}
                            aria-label={
                                fullscreen.isFullscreen
                                    ? "Exit fullscreen"
                                    : "Fullscreen"
                            }
                            data-testid="fullscreen-button"
                            onClick={fullscreen.toggle}
                        >
                            {fullscreen.isFullscreen ? (
                                <FiMinimize size="20" />
                            ) : (
                                <FiMaximize size="20" />
                            )}
                        </Box>
                    )}
                </Box>
            }
        </Box>
    );
};
