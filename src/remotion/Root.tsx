/**
 * Registers the compositions for Remotion Studio and the server render
 * worker (bundled from ./index.ts with @remotion/bundler). The Next.js app
 * never imports this file or index.ts: it imports the composition
 * components from ./compositions directly.
 *
 * Server worker contract: pass `clips[].durationSec` (EditedVideo) and
 * `mainDurationSec` (PersonalizedVideo) in the input props. The fallback
 * that reads durations needs a DOM video element; in the headless render
 * browser it works for CORS-enabled URLs but costs an extra fetch.
 */
import React from "react";
import { Composition } from "remotion";
import {
    EditedVideo,
    calculateEditedVideoMetadata,
    type EditedVideoProps,
} from "./compositions/EditedVideo";
import {
    PersonalizedVideo,
    calculatePersonalizedVideoMetadata,
    type PersonalizedVideoProps,
} from "./compositions/PersonalizedVideo";
import {
    ViewerOverlay,
    calculateViewerOverlayMetadata,
    type ViewerOverlayProps,
} from "./compositions/ViewerOverlay";

const SAMPLE_VIDEO = "https://remotion.media/video.mp4";

const editedDefaults: EditedVideoProps = {
    clips: [{ src: SAMPLE_VIDEO, trimStartSec: 0, trimEndSec: 5 }],
    captions: [],
    captionStyle: "line",
    showCaptions: true,
    overlays: [],
    width: 1280,
    height: 720,
    fps: 30,
};

const personalizedDefaults: PersonalizedVideoProps = {
    firstName: "Alex",
    greeting: "Hey",
    talkingHeadUrl: SAMPLE_VIDEO,
    brand: { primaryColor: "#05405A", textColor: "#ffffff" },
    introSec: 3,
    captions: [],
    width: 1280,
    height: 720,
    fps: 30,
};

// Transparent live overlay; the viewer player draws it over the video. The
// worker would pass durationInFrames (and the video's size) in the props.
const viewerOverlayDefaults: ViewerOverlayProps = {
    version: 1,
    greeting: {
        template: "Hi |FNAME|!",
        startSec: 0.5,
        durationSec: 4,
        position: "top",
    },
    logo: null,
    stickers: [
        {
            id: "wave",
            lottieUrl: "/lottie/wave.json",
            startSec: 1,
            durationSec: 3,
            position: "bottom-right",
            sizePct: 18,
        },
    ],
    brand: { primaryColor: "#05405A", textColor: "#ffffff" },
    personalization: { fname: "Alex" },
    width: 1280,
    height: 720,
    fps: 30,
    durationInFrames: 300,
};

export const RemotionRoot: React.FC = () => (
    <>
        <Composition
            id="EditedVideo"
            component={EditedVideo}
            durationInFrames={150}
            fps={30}
            width={1280}
            height={720}
            defaultProps={editedDefaults}
            calculateMetadata={calculateEditedVideoMetadata}
        />
        <Composition
            id="PersonalizedVideo"
            component={PersonalizedVideo}
            durationInFrames={300}
            fps={30}
            width={1280}
            height={720}
            defaultProps={personalizedDefaults}
            calculateMetadata={calculatePersonalizedVideoMetadata}
        />
        <Composition
            id="ViewerOverlay"
            component={ViewerOverlay}
            durationInFrames={300}
            fps={30}
            width={1280}
            height={720}
            defaultProps={viewerOverlayDefaults}
            calculateMetadata={calculateViewerOverlayMetadata}
        />
    </>
);
