import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    Alert,
    AlertDescription,
    AlertIcon,
    Badge,
    Box,
    Button,
    ButtonGroup,
    Flex,
    HStack,
    IconButton,
    Select,
    Spinner,
    Stack,
    Text,
    Tooltip,
    Wrap,
    WrapItem,
} from "@chakra-ui/react";
import {
    FiCamera,
    FiCircle,
    FiImage,
    FiMic,
    FiMicOff,
    FiMonitor,
    FiPause,
    FiPlay,
    FiRefreshCw,
    FiSquare,
    FiUpload,
} from "react-icons/fi";
import {
    BACKGROUND_PRESETS,
    BackgroundEffect,
    COUNTDOWN_SECONDS,
    CAPTURE_FPS,
    DEFAULT_MAX_DURATION_MS,
    PipCorner,
    RecorderSourceMode,
    checkRecorderSupport,
    clientToCanvas,
    draggedPipRect,
    fitOutputSize,
    formatDuration,
    micWarning,
    nearestCorner,
    pointInRect,
} from "src/lib/recording";
import { Compositor } from "./compositor";
import { LevelMeter } from "./LevelMeter";
import {
    BackgroundImage,
    loadImageFile,
    presetCss,
    renderPreset,
} from "./backgrounds";
import { useBackgroundSegmenter } from "./useBackgroundSegmenter";
import { useCaptureSources } from "./useCaptureSources";
import { useMediaDevices } from "./useMediaDevices";
import {
    RecordingResult,
    useMediaRecorderSession,
} from "./useMediaRecorderSession";
import { useMicLevel } from "./useMicLevel";

type RecorderProps = {
    /** Called with a blob: URL of the finished recording (webm or mp4). */
    onFinish: (url: string) => void;
    /** Auto-stop after this many milliseconds. Defaults to 10 minutes. */
    maxDurationMs?: number;
    /** Caller is processing the recording (e.g. uploading); locks the review buttons. */
    busy?: boolean;
    /** Called when the user discards the reviewed recording to record again. */
    onRecordAgain?: () => void;
};

type Phase =
    | "setup"
    | "starting"
    | "live"
    | "countdown"
    | "recording"
    | "finalizing"
    | "review";

interface Preview {
    url: string;
    durationMs: number;
    size: number;
    mimeType: string;
}

const MODES: {
    id: RecorderSourceMode;
    label: string;
    icon: React.ReactElement;
}[] = [
    { id: "camera", label: "Camera", icon: <FiCamera /> },
    { id: "screen", label: "Screen", icon: <FiMonitor /> },
    { id: "screen-camera", label: "Screen + camera", icon: <FiMonitor /> },
];

const EFFECTS: { id: BackgroundEffect; label: string }[] = [
    { id: "none", label: "None" },
    { id: "blur", label: "Blur" },
    { id: "replace", label: "Replace" },
];

const CORNERS: { id: PipCorner; label: string; glyph: string }[] = [
    { id: "top-left", label: "Move camera to top left", glyph: "↖" },
    { id: "top-right", label: "Move camera to top right", glyph: "↗" },
    { id: "bottom-left", label: "Move camera to bottom left", glyph: "↙" },
    { id: "bottom-right", label: "Move camera to bottom right", glyph: "↘" },
];

const MIC_WARNING_TEXT = {
    muted: "You're muted. Your recording will have no sound.",
    "muted-talking": "You're muted, but we can hear you talking.",
    "no-audio":
        "No audio detected. Check that the right microphone is selected and not muted on your device.",
    "no-mic": "No microphone available. Your recording will have no sound.",
};

/**
 * MediaRecorder webm files have no duration header, so Chrome reports
 * Infinity and the scrubber is unusable. Seeking far forward makes the
 * browser compute the real duration; then jump back to the start.
 */
const fixUnknownDuration = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (Number.isFinite(v.duration)) return;
    const reset = () => {
        if (!Number.isFinite(v.duration)) return;
        v.removeEventListener("durationchange", reset);
        v.currentTime = 0;
    };
    v.addEventListener("durationchange", reset);
    v.currentTime = Number.MAX_SAFE_INTEGER;
};

const playVideo = (v: HTMLVideoElement | null, s: MediaStream | null) => {
    if (!v) return;
    if (v.srcObject !== s) v.srcObject = s;
    if (s) v.play().catch(() => undefined);
};

export const Recorder: React.FC<RecorderProps> = ({
    onFinish,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    busy = false,
    onRecordAgain,
}) => {
    const [mode, setMode] = useState<RecorderSourceMode>("camera");
    const [phase, setPhase] = useState<Phase>("setup");
    const [errors, setErrors] = useState<string[]>([]);
    const [notice, setNotice] = useState<string | null>(null);
    const [supportError, setSupportError] = useState<string | null>(null);
    const [cameraId, setCameraId] = useState("");
    const [micId, setMicId] = useState("");
    const [muted, setMuted] = useState(false);
    const [effect, setEffect] = useState<BackgroundEffect>("none");
    const [presetId, setPresetId] = useState(BACKGROUND_PRESETS[0].id);
    const [uploaded, setUploaded] = useState<
        (BackgroundImage & { url: string }) | null
    >(null);
    const [corner, setCorner] = useState<PipCorner>("bottom-right");
    const [countdown, setCountdown] = useState(COUNTDOWN_SECONDS);
    const [preview, setPreview] = useState<Preview | null>(null);
    /** URL of the recording already passed to onFinish (one handoff each). */
    const [handedOffUrl, setHandedOffUrl] = useState<string | null>(null);
    const [effectActive, setEffectActive] = useState(false);

    const canvasRef = useRef<HTMLCanvasElement>(null);
    const cameraVideoRef = useRef<HTMLVideoElement>(null);
    const screenVideoRef = useRef<HTMLVideoElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const compositorRef = useRef<Compositor | null>(null);
    const captureStreamRef = useRef<MediaStream | null>(null);
    const handedOffRef = useRef<string | null>(null);
    const previewRef = useRef<Preview | null>(null);
    const uploadedRef = useRef<string | null>(null);
    const dragging = useRef(false);
    const phaseRef = useRef<Phase>(phase);
    phaseRef.current = phase;
    previewRef.current = preview;
    uploadedRef.current = uploaded?.url ?? null;

    const devices = useMediaDevices();
    const segmenter = useBackgroundSegmenter(effect !== "none");
    const isRecording = phase === "recording";
    const hasPip = mode === "screen-camera";

    const stopCaptureStream = () => {
        captureStreamRef.current?.getTracks().forEach((t) => t.stop());
        captureStreamRef.current = null;
    };

    // ---- recording session -------------------------------------------------
    const sessionStopRef = useRef<() => void>(() => undefined);
    const stopAllRef = useRef<() => void>(() => undefined);
    const sources = useCaptureSources(
        useCallback(() => {
            if (phaseRef.current === "recording") {
                setNotice(
                    "Screen sharing ended, so the recording was stopped.",
                );
                setPhase("finalizing");
                sessionStopRef.current();
            } else if (phaseRef.current !== "review") {
                setNotice("Screen sharing ended.");
                stopAllRef.current();
                setPhase("setup");
            }
        }, []),
    );

    const handleComplete = useCallback(
        ({ blob, durationMs, mimeType }: RecordingResult) => {
            stopCaptureStream();
            compositorRef.current?.stop();
            sources.stopAll();
            if (durationMs >= maxDurationMs - 500) {
                setNotice(
                    `Recording stopped at the ${formatDuration(
                        maxDurationMs,
                    )} limit.`,
                );
            }
            setPreview({
                url: URL.createObjectURL(blob),
                durationMs,
                size: blob.size,
                mimeType,
            });
            setPhase("review");
        },
        [maxDurationMs, sources.stopAll],
    );

    const handleSessionError = useCallback(
        (message: string) => {
            stopCaptureStream();
            setErrors([message]);
            setPhase(sources.camera || sources.screen ? "live" : "setup");
        },
        [sources.camera, sources.screen],
    );

    const session = useMediaRecorderSession({
        maxDurationMs,
        onComplete: handleComplete,
        onError: handleSessionError,
    });
    sessionStopRef.current = session.stop;
    stopAllRef.current = sources.stopAll;

    // ---- support check (client only, avoids SSR mismatch) -----------------
    useEffect(() => {
        const md =
            typeof navigator !== "undefined"
                ? navigator.mediaDevices
                : undefined;
        const res = checkRecorderSupport({
            isSecureContext: window.isSecureContext !== false,
            hasMediaDevices: !!md,
            hasGetUserMedia: typeof md?.getUserMedia === "function",
            hasGetDisplayMedia: typeof md?.getDisplayMedia === "function",
            hasMediaRecorder: typeof window.MediaRecorder !== "undefined",
            hasCanvasCaptureStream:
                typeof HTMLCanvasElement !== "undefined" &&
                typeof HTMLCanvasElement.prototype.captureStream === "function",
            mode,
        });
        setSupportError(res.supported ? null : res.reason);
    }, [mode]);

    // ---- compositor lifecycle ---------------------------------------------
    const segmenterFailRef = useRef(segmenter.reportFailure);
    segmenterFailRef.current = segmenter.reportFailure;
    useEffect(() => {
        if (!canvasRef.current) return;
        const c = new Compositor(canvasRef.current, {
            onSegmentationError: (err) => segmenterFailRef.current(err),
        });
        compositorRef.current = c;
        return () => {
            c.dispose();
            compositorRef.current = null;
        };
    }, []);

    const sizeCanvas = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas || phaseRef.current === "recording") return;
        const screenV = screenVideoRef.current;
        const camV = cameraVideoRef.current;
        const size =
            sources.screen && screenV?.videoWidth
                ? fitOutputSize(
                      screenV.videoWidth,
                      screenV.videoHeight,
                      1920,
                      1080,
                  )
                : sources.camera && camV?.videoWidth
                ? fitOutputSize(camV.videoWidth, camV.videoHeight, 1280, 720)
                : null;
        if (
            size &&
            (canvas.width !== size.width || canvas.height !== size.height)
        ) {
            canvas.width = size.width;
            canvas.height = size.height;
        }
    }, [sources.camera, sources.screen]);

    useEffect(() => {
        const camV = cameraVideoRef.current;
        const screenV = screenVideoRef.current;
        playVideo(camV, sources.camera);
        playVideo(screenV, sources.screen);
        compositorRef.current?.setSources(
            sources.camera ? camV : null,
            sources.screen ? screenV : null,
        );
        sizeCanvas();
        const vids = [camV, screenV].filter(Boolean);
        vids.forEach((v) => {
            v.addEventListener("loadedmetadata", sizeCanvas);
            v.addEventListener("resize", sizeCanvas);
        });
        return () =>
            vids.forEach((v) => {
                v.removeEventListener("loadedmetadata", sizeCanvas);
                v.removeEventListener("resize", sizeCanvas);
            });
    }, [sources.camera, sources.screen, sizeCanvas]);

    const compositorRunning =
        phase === "live" || phase === "countdown" || phase === "recording";
    useEffect(() => {
        const c = compositorRef.current;
        if (!c) return;
        if (compositorRunning) c.start();
        else c.stop();
    }, [compositorRunning]);

    // ---- background effect --------------------------------------------------
    const background = useMemo<BackgroundImage | null>(() => {
        if (typeof document === "undefined" || effect !== "replace")
            return null;
        if (presetId === "upload" && uploaded) return uploaded;
        const preset =
            BACKGROUND_PRESETS.find((p) => p.id === presetId) ??
            BACKGROUND_PRESETS[0];
        return renderPreset(preset);
    }, [effect, presetId, uploaded]);

    useEffect(() => {
        const c = compositorRef.current;
        if (!c) return;
        c.setEffect(effect);
        c.setBackground(
            background?.source ?? null,
            background?.width,
            background?.height,
        );
    }, [effect, background]);

    useEffect(() => {
        compositorRef.current?.setSegmenter(segmenter.segmenter);
    }, [segmenter.segmenter]);

    // Poll (cheaply) whether the effect is really applied, for the badge.
    useEffect(() => {
        if (effect === "none" || !compositorRunning) {
            setEffectActive(false);
            return;
        }
        const id = setInterval(
            () => setEffectActive(!!compositorRef.current?.effectActive),
            500,
        );
        return () => clearInterval(id);
    }, [effect, compositorRunning]);

    useEffect(() => {
        compositorRef.current?.setPipCorner(corner);
    }, [corner]);

    // ---- microphone ----------------------------------------------------------
    const micTrack = useMemo(
        () => sources.mic?.getAudioTracks()[0] ?? null,
        [sources.mic],
    );
    useEffect(() => {
        if (micTrack) micTrack.enabled = !muted;
    }, [micTrack, muted]);
    const mic = useMicLevel(micTrack);
    const warning =
        phase === "live" || phase === "countdown" || phase === "recording"
            ? micWarning({
                  hasMic: !!micTrack,
                  muted,
                  level: mic.level,
                  silentForMs: mic.silentForMs,
              })
            : null;

    // ---- actions --------------------------------------------------------------
    const startPreview = async () => {
        if (supportError) return;
        setErrors([]);
        setNotice(null);
        setPhase("starting");
        const res = await sources.startAll(mode, {
            cameraId: cameraId || undefined,
            micId: micId || undefined,
        });
        setErrors(res.problems.map((p) => p.message));
        if (!res.ok) {
            setPhase("setup");
            return;
        }
        if (
            mode === "screen-camera" &&
            res.problems.some((p) => p.kind === "camera")
        ) {
            setNotice("Recording the screen without the camera bubble.");
        }
        await devices.refresh();
        setPhase("live");
    };

    // Reflect the devices actually in use in the pickers.
    useEffect(() => {
        const id = sources.camera
            ?.getVideoTracks()[0]
            ?.getSettings?.().deviceId;
        if (id) setCameraId(id);
    }, [sources.camera]);
    useEffect(() => {
        const id = micTrack?.getSettings?.().deviceId;
        if (id) setMicId(id);
    }, [micTrack]);

    const changeCamera = async (id: string) => {
        setCameraId(id);
        if (!sources.camera) return;
        const err = await sources.switchCamera(id);
        if (err) setErrors([err]);
    };

    const changeMic = async (id: string) => {
        setMicId(id);
        if (phase === "setup" || phase === "starting") return;
        const err = await sources.switchMic(id);
        if (err) setErrors([err]);
    };

    const backToSetup = () => {
        sources.stopAll();
        setPhase("setup");
        setErrors([]);
    };

    const beginCountdown = () => {
        setErrors([]);
        setNotice(null);
        setCountdown(COUNTDOWN_SECONDS);
        setPhase("countdown");
    };

    const beginRecording = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        compositorRef.current?.drawFrame();
        let stream: MediaStream;
        try {
            stream = canvas.captureStream(CAPTURE_FPS);
        } catch (err) {
            setErrors([
                `Could not capture the video: ${(err as Error)?.message}`,
            ]);
            setPhase("live");
            return;
        }
        const tracks: MediaStreamTrack[] = [...stream.getVideoTracks()];
        if (micTrack && micTrack.readyState === "live") tracks.push(micTrack);
        captureStreamRef.current = stream;
        const ok = session.start(new MediaStream(tracks));
        if (ok) setPhase("recording");
        else {
            stopCaptureStream();
            setPhase("live");
        }
    }, [micTrack, session.start]);

    useEffect(() => {
        if (phase !== "countdown") return;
        if (countdown <= 0) {
            beginRecording();
            return;
        }
        const id = setTimeout(() => setCountdown((n) => n - 1), 1000);
        return () => clearTimeout(id);
    }, [phase, countdown, beginRecording]);

    const stopRecording = () => {
        setPhase("finalizing");
        session.stop();
    };

    const recordAgain = () => {
        if (busy) return;
        // A handed-off URL belongs to the caller now (it revokes it).
        if (preview && handedOffRef.current !== preview.url) {
            URL.revokeObjectURL(preview.url);
        }
        setPreview(null);
        setHandedOffUrl(null);
        onRecordAgain?.();
        setNotice(null);
        setErrors([]);
        setPhase("setup");
    };

    const handleUseRecording = () => {
        // Exactly one handoff per recording, even on double clicks.
        if (!preview || handedOffRef.current === preview.url) return;
        handedOffRef.current = preview.url;
        setHandedOffUrl(preview.url);
        onFinish(preview.url);
    };

    const onPickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try {
            const img = await loadImageFile(file);
            if (uploaded) URL.revokeObjectURL(uploaded.url);
            setUploaded(img);
            setPresetId("upload");
            setEffect("replace");
        } catch (err) {
            setErrors([(err as Error).message]);
        }
    };

    // ---- PIP dragging ---------------------------------------------------------
    const toCanvas = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = e.currentTarget;
        return clientToCanvas(
            e.clientX,
            e.clientY,
            canvas.getBoundingClientRect(),
            canvas.width,
            canvas.height,
        );
    };
    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const c = compositorRef.current;
        if (!hasPip || !sources.camera || !c) return;
        const p = toCanvas(e);
        if (!pointInRect(p.x, p.y, c.getPipRect())) return;
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
    };
    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const c = compositorRef.current;
        if (!hasPip || !sources.camera || !c) return;
        const canvas = e.currentTarget;
        const p = toCanvas(e);
        if (dragging.current) {
            c.setDragRect(
                draggedPipRect(p.x, p.y, canvas.width, canvas.height),
            );
            canvas.style.cursor = "grabbing";
        } else {
            canvas.style.cursor = pointInRect(p.x, p.y, c.getPipRect())
                ? "grab"
                : "default";
        }
    };
    const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const c = compositorRef.current;
        if (!dragging.current || !c) return;
        dragging.current = false;
        const canvas = e.currentTarget;
        const r = c.getPipRect();
        c.setDragRect(null);
        setCorner(
            nearestCorner(
                r.x + r.w / 2,
                r.y + r.h / 2,
                canvas.width,
                canvas.height,
            ),
        );
        canvas.style.cursor = "grab";
    };

    // ---- unmount cleanup --------------------------------------------------------
    useEffect(
        () => () => {
            stopCaptureStream();
            const p = previewRef.current;
            if (p && handedOffRef.current !== p.url) URL.revokeObjectURL(p.url);
            if (uploadedRef.current) URL.revokeObjectURL(uploadedRef.current);
        },
        [],
    );

    // ---- render ---------------------------------------------------------------
    const showStage =
        phase !== "setup" && phase !== "starting" && phase !== "review";
    const controlsLocked =
        phase === "countdown" ||
        phase === "recording" ||
        phase === "finalizing";
    const showCamera = mode !== "screen";
    const remaining = maxDurationMs - session.elapsed;

    return (
        <Stack
            spacing={4}
            w="full"
            data-testid="recorder"
            data-phase={phase}
            data-segmenter-status={segmenter.status}
            data-segmenter-delegate={segmenter.delegate ?? ""}
        >
            {supportError && (
                <Alert status="error" borderRadius="md">
                    <AlertIcon />
                    <AlertDescription>{supportError}</AlertDescription>
                </Alert>
            )}
            {errors.map((msg) => (
                <Alert key={msg} status="error" borderRadius="md" role="alert">
                    <AlertIcon />
                    <AlertDescription>{msg}</AlertDescription>
                </Alert>
            ))}
            {notice && (
                <Alert status="info" borderRadius="md">
                    <AlertIcon />
                    <AlertDescription>{notice}</AlertDescription>
                </Alert>
            )}
            {effect !== "none" && segmenter.status === "error" && showStage && (
                <Alert
                    status="warning"
                    borderRadius="md"
                    data-testid="segmenter-error"
                >
                    <AlertIcon />
                    <AlertDescription>
                        Background effects are unavailable on this device, so
                        your camera is recorded without them. ({segmenter.error}
                        )
                    </AlertDescription>
                </Alert>
            )}

            {(phase === "setup" || phase === "starting") && (
                <Stack
                    spacing={4}
                    align="center"
                    py={8}
                    borderWidth="1px"
                    borderRadius="lg"
                >
                    <Text fontWeight="semibold">
                        What do you want to record?
                    </Text>
                    <ButtonGroup
                        isAttached
                        variant="outline"
                        role="radiogroup"
                        aria-label="Recording source"
                    >
                        {MODES.map((m) => (
                            <Button
                                key={m.id}
                                leftIcon={m.icon}
                                role="radio"
                                aria-checked={mode === m.id}
                                isActive={mode === m.id}
                                colorScheme={mode === m.id ? "purple" : "gray"}
                                onClick={() => setMode(m.id)}
                                isDisabled={phase === "starting"}
                            >
                                {m.label}
                            </Button>
                        ))}
                    </ButtonGroup>
                    <Button
                        colorScheme="purple"
                        onClick={startPreview}
                        isLoading={phase === "starting"}
                        loadingText="Waiting for permission…"
                        isDisabled={!!supportError}
                        data-testid="start-preview"
                    >
                        {mode === "camera"
                            ? "Turn on camera"
                            : "Choose what to share"}
                    </Button>
                    <Text
                        fontSize="sm"
                        color="gray.500"
                        textAlign="center"
                        px={4}
                    >
                        Your browser will ask for permission to use your
                        {mode === "screen"
                            ? " screen and microphone"
                            : mode === "camera"
                            ? " camera and microphone"
                            : " screen, camera and microphone"}
                        .
                    </Text>
                </Stack>
            )}

            <Box
                position="relative"
                display={showStage ? "block" : "none"}
                bg="black"
                borderRadius="lg"
                overflow="hidden"
            >
                <canvas
                    ref={canvasRef}
                    width={1280}
                    height={720}
                    aria-label="Recording preview"
                    role="img"
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={onPointerUp}
                    style={{
                        display: "block",
                        width: "100%",
                        maxHeight: "60vh",
                        objectFit: "contain",
                        touchAction: hasPip ? "none" : "auto",
                    }}
                />
                {phase === "countdown" && (
                    <Flex
                        position="absolute"
                        inset={0}
                        align="center"
                        justify="center"
                        bg="blackAlpha.500"
                        aria-live="assertive"
                    >
                        <Text
                            key={countdown}
                            fontSize="8xl"
                            fontWeight="bold"
                            color="white"
                        >
                            {countdown}
                        </Text>
                    </Flex>
                )}
                {(isRecording || phase === "finalizing") && (
                    <HStack
                        position="absolute"
                        top={3}
                        left={3}
                        bg="blackAlpha.700"
                        color="white"
                        px={3}
                        py={1}
                        borderRadius="full"
                        spacing={2}
                    >
                        <Box
                            w="10px"
                            h="10px"
                            borderRadius="full"
                            bg={
                                session.state === "paused"
                                    ? "yellow.400"
                                    : "red.500"
                            }
                        />
                        <Text
                            fontSize="sm"
                            fontFamily="mono"
                            role="timer"
                            aria-label="Elapsed time"
                        >
                            {formatDuration(session.elapsed)} /{" "}
                            {formatDuration(maxDurationMs)}
                        </Text>
                        {session.state === "paused" && (
                            <Text fontSize="sm">Paused</Text>
                        )}
                    </HStack>
                )}
                {effect !== "none" && showCamera && sources.camera && (
                    <Badge
                        position="absolute"
                        top={3}
                        right={3}
                        colorScheme={
                            effectActive
                                ? "green"
                                : segmenter.status === "error"
                                ? "orange"
                                : "gray"
                        }
                        data-testid="effect-badge"
                    >
                        {effectActive
                            ? `${
                                  effect === "blur" ? "Blur" : "Background"
                              } on (${segmenter.delegate})`
                            : segmenter.status === "loading"
                            ? "Loading effect…"
                            : segmenter.status === "error"
                            ? "Effect off"
                            : "Starting effect…"}
                    </Badge>
                )}
            </Box>

            {/* Hidden sources; kept in the DOM so all browsers decode them. */}
            <Box
                position="absolute"
                w="1px"
                h="1px"
                overflow="hidden"
                opacity={0}
                pointerEvents="none"
                aria-hidden
            >
                <video ref={cameraVideoRef} muted playsInline autoPlay />
                <video ref={screenVideoRef} muted playsInline autoPlay />
            </Box>

            {showStage && (
                <Stack spacing={4}>
                    <Flex
                        gap={3}
                        wrap="wrap"
                        align="center"
                        justify="space-between"
                    >
                        <HStack spacing={2}>
                            {phase === "live" && (
                                <>
                                    <Button
                                        colorScheme="red"
                                        leftIcon={<FiCircle />}
                                        onClick={beginCountdown}
                                        data-testid="start-recording"
                                    >
                                        Start recording
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        onClick={backToSetup}
                                    >
                                        Change source
                                    </Button>
                                </>
                            )}
                            {phase === "countdown" && (
                                <Button
                                    variant="outline"
                                    onClick={() => setPhase("live")}
                                >
                                    Cancel
                                </Button>
                            )}
                            {isRecording && (
                                <>
                                    {session.state === "paused" ? (
                                        <Button
                                            leftIcon={<FiPlay />}
                                            onClick={session.resume}
                                            aria-label="Resume recording"
                                        >
                                            Resume
                                        </Button>
                                    ) : (
                                        <Button
                                            leftIcon={<FiPause />}
                                            onClick={session.pause}
                                            aria-label="Pause recording"
                                        >
                                            Pause
                                        </Button>
                                    )}
                                    <Button
                                        colorScheme="red"
                                        leftIcon={<FiSquare />}
                                        onClick={stopRecording}
                                        data-testid="stop-recording"
                                        aria-label="Stop recording"
                                    >
                                        Stop
                                    </Button>
                                </>
                            )}
                            {phase === "finalizing" && (
                                <Spinner
                                    size="sm"
                                    label="Finishing recording"
                                />
                            )}
                        </HStack>
                        {isRecording && remaining <= 30_000 && (
                            <Text fontSize="sm" color="orange.500">
                                Stops automatically in{" "}
                                {formatDuration(remaining)}
                            </Text>
                        )}
                    </Flex>

                    <Wrap spacing={4}>
                        {showCamera && (
                            <WrapItem flexDirection="column" minW="220px">
                                <Text
                                    as="label"
                                    htmlFor="recorder-camera"
                                    fontSize="sm"
                                    fontWeight="medium"
                                    mb={1}
                                >
                                    Camera
                                </Text>
                                <Select
                                    id="recorder-camera"
                                    size="sm"
                                    value={cameraId}
                                    onChange={(e) =>
                                        changeCamera(e.target.value)
                                    }
                                    isDisabled={
                                        !devices.cameras.length ||
                                        phase === "finalizing"
                                    }
                                    placeholder={
                                        devices.cameras.length
                                            ? undefined
                                            : "No camera found"
                                    }
                                >
                                    {devices.cameras.map((d) => (
                                        <option
                                            key={d.deviceId}
                                            value={d.deviceId}
                                        >
                                            {d.label}
                                        </option>
                                    ))}
                                </Select>
                            </WrapItem>
                        )}
                        <WrapItem flexDirection="column" minW="260px">
                            <Text
                                as="label"
                                htmlFor="recorder-mic"
                                fontSize="sm"
                                fontWeight="medium"
                                mb={1}
                            >
                                Microphone
                            </Text>
                            <HStack w="full">
                                <Select
                                    id="recorder-mic"
                                    size="sm"
                                    value={micId}
                                    onChange={(e) => changeMic(e.target.value)}
                                    isDisabled={
                                        !devices.microphones.length ||
                                        controlsLocked
                                    }
                                    placeholder={
                                        devices.microphones.length
                                            ? undefined
                                            : "No microphone found"
                                    }
                                >
                                    {devices.microphones.map((d) => (
                                        <option
                                            key={d.deviceId}
                                            value={d.deviceId}
                                        >
                                            {d.label}
                                        </option>
                                    ))}
                                </Select>
                                <Tooltip
                                    label={
                                        muted
                                            ? "Unmute microphone"
                                            : "Mute microphone"
                                    }
                                >
                                    <IconButton
                                        size="sm"
                                        aria-label={
                                            muted
                                                ? "Unmute microphone"
                                                : "Mute microphone"
                                        }
                                        aria-pressed={muted}
                                        icon={muted ? <FiMicOff /> : <FiMic />}
                                        colorScheme={muted ? "red" : "gray"}
                                        onClick={() => setMuted((m) => !m)}
                                        isDisabled={!micTrack}
                                    />
                                </Tooltip>
                            </HStack>
                            <Box w="full" mt={2}>
                                <LevelMeter level={mic.level} muted={muted} />
                            </Box>
                            {warning && (
                                <Text
                                    fontSize="xs"
                                    mt={1}
                                    color={
                                        warning === "no-audio"
                                            ? "orange.500"
                                            : "red.500"
                                    }
                                    role="status"
                                >
                                    {MIC_WARNING_TEXT[warning]}
                                </Text>
                            )}
                        </WrapItem>

                        {showCamera && sources.camera && (
                            <WrapItem flexDirection="column" minW="260px">
                                <Text
                                    fontSize="sm"
                                    fontWeight="medium"
                                    mb={1}
                                    id="recorder-bg-label"
                                >
                                    Background
                                </Text>
                                <ButtonGroup
                                    size="sm"
                                    isAttached
                                    variant="outline"
                                    role="radiogroup"
                                    aria-labelledby="recorder-bg-label"
                                >
                                    {EFFECTS.map((fx) => (
                                        <Button
                                            key={fx.id}
                                            role="radio"
                                            aria-checked={effect === fx.id}
                                            isActive={effect === fx.id}
                                            colorScheme={
                                                effect === fx.id
                                                    ? "purple"
                                                    : "gray"
                                            }
                                            onClick={() => setEffect(fx.id)}
                                            data-testid={`effect-${fx.id}`}
                                        >
                                            {fx.label}
                                        </Button>
                                    ))}
                                </ButtonGroup>
                                {effect === "replace" && (
                                    <HStack mt={2} spacing={2} wrap="wrap">
                                        {BACKGROUND_PRESETS.map((p) => (
                                            <Tooltip key={p.id} label={p.label}>
                                                <Box
                                                    as="button"
                                                    type="button"
                                                    aria-label={`Background: ${p.label}`}
                                                    aria-pressed={
                                                        presetId === p.id
                                                    }
                                                    onClick={() =>
                                                        setPresetId(p.id)
                                                    }
                                                    w="28px"
                                                    h="28px"
                                                    borderRadius="md"
                                                    borderWidth="2px"
                                                    borderColor={
                                                        presetId === p.id
                                                            ? "purple.500"
                                                            : "gray.200"
                                                    }
                                                    style={{
                                                        background:
                                                            presetCss(p),
                                                    }}
                                                />
                                            </Tooltip>
                                        ))}
                                        {uploaded && (
                                            <Box
                                                as="button"
                                                type="button"
                                                aria-label="Background: your image"
                                                aria-pressed={
                                                    presetId === "upload"
                                                }
                                                onClick={() =>
                                                    setPresetId("upload")
                                                }
                                                w="28px"
                                                h="28px"
                                                borderRadius="md"
                                                borderWidth="2px"
                                                borderColor={
                                                    presetId === "upload"
                                                        ? "purple.500"
                                                        : "gray.200"
                                                }
                                                bgImage={`url(${uploaded.url})`}
                                                bgSize="cover"
                                                bgPos="center"
                                            />
                                        )}
                                        <Tooltip label="Upload image">
                                            <IconButton
                                                size="sm"
                                                aria-label="Upload background image"
                                                icon={
                                                    uploaded ? (
                                                        <FiImage />
                                                    ) : (
                                                        <FiUpload />
                                                    )
                                                }
                                                onClick={() =>
                                                    fileInputRef.current?.click()
                                                }
                                            />
                                        </Tooltip>
                                        <input
                                            ref={fileInputRef}
                                            type="file"
                                            accept="image/*"
                                            hidden
                                            onChange={onPickImage}
                                        />
                                    </HStack>
                                )}
                            </WrapItem>
                        )}

                        {hasPip && sources.camera && (
                            <WrapItem flexDirection="column">
                                <Text fontSize="sm" fontWeight="medium" mb={1}>
                                    Camera position
                                </Text>
                                <ButtonGroup
                                    size="sm"
                                    variant="outline"
                                    spacing={1}
                                >
                                    {CORNERS.map((c) => (
                                        <IconButton
                                            key={c.id}
                                            aria-label={c.label}
                                            aria-pressed={corner === c.id}
                                            colorScheme={
                                                corner === c.id
                                                    ? "purple"
                                                    : "gray"
                                            }
                                            icon={
                                                <span aria-hidden>
                                                    {c.glyph}
                                                </span>
                                            }
                                            onClick={() => setCorner(c.id)}
                                        />
                                    ))}
                                </ButtonGroup>
                                <Text fontSize="xs" color="gray.500" mt={1}>
                                    or drag the bubble
                                </Text>
                            </WrapItem>
                        )}
                    </Wrap>
                </Stack>
            )}

            {phase === "review" && preview && (
                <Stack spacing={3}>
                    <Box bg="black" borderRadius="lg" overflow="hidden">
                        <video
                            src={preview.url}
                            controls
                            playsInline
                            aria-label="Recording preview"
                            data-testid="review-video"
                            onLoadedMetadata={fixUnknownDuration}
                            style={{
                                width: "100%",
                                maxHeight: "60vh",
                                display: "block",
                            }}
                        />
                    </Box>
                    <Text fontSize="sm" color="gray.500">
                        {formatDuration(preview.durationMs)} ·{" "}
                        {(preview.size / (1024 * 1024)).toFixed(1)} MB ·{" "}
                        {preview.mimeType.replace("video/", "").toUpperCase()}
                    </Text>
                    <HStack>
                        <Button
                            colorScheme="purple"
                            onClick={handleUseRecording}
                            data-testid="use-recording"
                            isDisabled={busy || handedOffUrl === preview.url}
                            isLoading={busy}
                            loadingText="Uploading…"
                        >
                            {handedOffUrl === preview.url
                                ? "Recording used"
                                : "Use this recording"}
                        </Button>
                        <Button
                            variant="outline"
                            leftIcon={<FiRefreshCw />}
                            onClick={recordAgain}
                            isDisabled={busy}
                        >
                            Record again
                        </Button>
                    </HStack>
                </Stack>
            )}
        </Stack>
    );
};

export default Recorder;
