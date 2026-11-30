import { useCallback, useEffect, useRef, useState } from "react";
import {
    MediaKind,
    RecorderSourceMode,
    mediaErrorMessage,
} from "src/lib/recording";

export interface SourceProblem {
    kind: MediaKind;
    message: string;
}

export interface StartResult {
    ok: boolean;
    problems: SourceProblem[];
}

const cameraConstraints = (deviceId?: string): MediaTrackConstraints => ({
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30 },
});

const micConstraints = (deviceId?: string): MediaTrackConstraints => ({
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
});

const stopStream = (s: MediaStream | null) =>
    s?.getTracks().forEach((t) => t.stop());

/**
 * Owns the camera, microphone and screen MediaStreams. Every stream obtained
 * is stopped on replacement, on stopAll() and on unmount.
 */
export function useCaptureSources(onScreenEnded: () => void) {
    const [camera, setCamera] = useState<MediaStream | null>(null);
    const [mic, setMic] = useState<MediaStream | null>(null);
    const [screen, setScreen] = useState<MediaStream | null>(null);
    const live = useRef({
        camera: null as MediaStream | null,
        mic: null as MediaStream | null,
        screen: null as MediaStream | null,
    });
    const endedRef = useRef(onScreenEnded);
    endedRef.current = onScreenEnded;
    const mounted = useRef(true);
    /**
     * Bumped by stopAll() and unmount. An async start/switch that resolves
     * under an older generation stops its stream instead of storing it, so a
     * late getUserMedia cannot turn the camera light back on.
     */
    const generation = useRef(0);
    /** Latest switch request per kind; older overlapping switches are dropped. */
    const switchSeq = useRef({ camera: 0, mic: 0 });

    const replace = useCallback(
        (kind: "camera" | "mic" | "screen", next: MediaStream | null) => {
            const prev = live.current[kind];
            if (prev && prev !== next) stopStream(prev);
            if (!mounted.current) {
                stopStream(next);
                return;
            }
            live.current[kind] = next;
            const set =
                kind === "camera"
                    ? setCamera
                    : kind === "mic"
                    ? setMic
                    : setScreen;
            set(next);
        },
        [],
    );

    const stopAll = useCallback(() => {
        generation.current += 1;
        replace("camera", null);
        replace("mic", null);
        replace("screen", null);
    }, [replace]);

    const startAll = useCallback(
        async (
            mode: RecorderSourceMode,
            ids: { cameraId?: string; micId?: string },
        ): Promise<StartResult> => {
            const md = navigator.mediaDevices;
            const gen = generation.current;
            const problems: SourceProblem[] = [];
            let screenStream: MediaStream | null = null;

            // getDisplayMedia must be the first await so it keeps the click's
            // user activation (Safari is strict about this).
            if (mode !== "camera") {
                try {
                    screenStream = await md.getDisplayMedia({
                        video: { frameRate: { ideal: 30 } },
                        audio: false,
                    });
                } catch (err) {
                    return {
                        ok: false,
                        problems: [
                            {
                                kind: "screen",
                                message: mediaErrorMessage(err, "screen"),
                            },
                        ],
                    };
                }
            }

            const wantCamera = mode !== "screen";
            let camStream: MediaStream | null = null;
            let micStream: MediaStream | null = null;
            try {
                const both = await md.getUserMedia({
                    video: wantCamera ? cameraConstraints(ids.cameraId) : false,
                    audio: micConstraints(ids.micId),
                });
                const v = both.getVideoTracks();
                const a = both.getAudioTracks();
                camStream = v.length ? new MediaStream(v) : null;
                micStream = a.length ? new MediaStream(a) : null;
            } catch {
                // Retry separately to learn which device failed.
                if (wantCamera) {
                    try {
                        camStream = await md.getUserMedia({
                            video: cameraConstraints(ids.cameraId),
                        });
                    } catch (err) {
                        problems.push({
                            kind: "camera",
                            message: mediaErrorMessage(err, "camera"),
                        });
                    }
                }
                try {
                    micStream = await md.getUserMedia({
                        audio: micConstraints(ids.micId),
                    });
                } catch (err) {
                    problems.push({
                        kind: "microphone",
                        message: mediaErrorMessage(err, "microphone"),
                    });
                }
            }

            const hasVideo = !!screenStream || !!camStream;
            if (!hasVideo) {
                stopStream(micStream);
                return { ok: false, problems };
            }
            if (screenStream) {
                const track = screenStream.getVideoTracks()[0];
                track?.addEventListener("ended", () => {
                    if (live.current.screen === screenStream)
                        endedRef.current();
                });
            }
            if (gen !== generation.current) {
                stopStream(screenStream);
                stopStream(camStream);
                stopStream(micStream);
                return { ok: false, problems: [] };
            }
            replace("screen", screenStream);
            replace("camera", camStream);
            replace("mic", micStream);
            return { ok: true, problems };
        },
        [replace],
    );

    const switchCamera = useCallback(
        async (deviceId: string): Promise<string | null> => {
            const gen = generation.current;
            const seq = ++switchSeq.current.camera;
            try {
                const s = await navigator.mediaDevices.getUserMedia({
                    video: cameraConstraints(deviceId),
                });
                if (
                    gen !== generation.current ||
                    seq !== switchSeq.current.camera
                ) {
                    stopStream(s);
                    return null;
                }
                replace("camera", s);
                return null;
            } catch (err) {
                return mediaErrorMessage(err, "camera");
            }
        },
        [replace],
    );

    const switchMic = useCallback(
        async (deviceId: string): Promise<string | null> => {
            const gen = generation.current;
            const seq = ++switchSeq.current.mic;
            try {
                const s = await navigator.mediaDevices.getUserMedia({
                    audio: micConstraints(deviceId),
                });
                if (
                    gen !== generation.current ||
                    seq !== switchSeq.current.mic
                ) {
                    stopStream(s);
                    return null;
                }
                replace("mic", s);
                return null;
            } catch (err) {
                return mediaErrorMessage(err, "microphone");
            }
        },
        [replace],
    );

    useEffect(() => {
        mounted.current = true;
        const ref = live.current;
        return () => {
            mounted.current = false;
            generation.current += 1;
            stopStream(ref.camera);
            stopStream(ref.mic);
            stopStream(ref.screen);
            ref.camera = ref.mic = ref.screen = null;
        };
    }, []);

    return { camera, mic, screen, startAll, switchCamera, switchMic, stopAll };
}
