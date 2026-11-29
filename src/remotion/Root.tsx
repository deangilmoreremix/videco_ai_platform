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
    </>
);
