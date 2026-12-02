import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

// react-player stand-in: records props and reports a 100 s duration.
const mockSeekTo = jest.fn();
let mockLastProps: Record<string, unknown> = {};
jest.mock("react-player", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const React = require("react");
    const Mock = React.forwardRef(
        (props: Record<string, unknown>, ref: React.Ref<unknown>) => {
            mockLastProps = props;
            const pos = React.useRef(0);
            React.useImperativeHandle(ref, () => ({
                getCurrentTime: () => pos.current,
                getDuration: () => 100,
                seekTo: (t: number, type?: string) => {
                    pos.current = t;
                    mockSeekTo(t, type);
                },
                getInternalPlayer: () => null,
            }));
            React.useEffect(() => {
                (props.onDuration as (d: number) => void)?.(100);
                (props.onReady as () => void)?.();
            }, []);
            return React.createElement("div", { "data-testid": "rp" });
        },
    );
    return { __esModule: true, default: Mock };
});
jest.mock("next/dynamic", () => () => {
    const Stub = () => null;
    return Stub;
});

import { Player } from "..";
import { useEditorStore } from "src/store/editor";

const captions = {
    version: 1,
    model: "tiny.en",
    language: "en",
    generatedAt: "",
    items: [
        {
            text: " Hello",
            startMs: 0,
            endMs: 400,
            timestampMs: 200,
            confidence: 1,
        },
        {
            text: " world",
            startMs: 400,
            endMs: 900,
            timestampMs: 650,
            confidence: 1,
        },
    ],
};

function renderPlayer(
    extra: Partial<React.ComponentProps<typeof Player>> = {},
) {
    const playerRef = React.createRef<never>();
    const utils = render(
        <ChakraProvider>
            <Player
                videoUrl="https://example.com/v.mp4"
                platform="videco"
                preview=""
                playerRef={playerRef}
                playing={false}
                setDuration={jest.fn()}
                setPlaying={jest.fn()}
                setVideo={jest.fn()}
                {...extra}
            />
        </ChakraProvider>,
    );
    return { ...utils, playerRef };
}

const progress = (sec: number) =>
    act(() => {
        (mockLastProps.onProgress as (e: { playedSeconds: number }) => void)({
            playedSeconds: sec,
        });
    });

beforeAll(() => {
    // jsdom has no Fullscreen API; the button only shows where it exists.
    Object.defineProperty(document, "fullscreenEnabled", {
        configurable: true,
        value: true,
    });
});

beforeEach(() => {
    mockSeekTo.mockClear();
    window.localStorage.clear();
});

describe("Player controls", () => {
    it("keeps the controls mounted and visible while focus is inside them", () => {
        jest.useFakeTimers();
        try {
            renderPlayer();
            const controls = screen.getByTestId("player-controls");
            const play = screen.getByLabelText("Play");
            act(() => play.focus());
            fireEvent.click(play);
            expect(mockLastProps.playing).toBe(true);
            act(() => {
                jest.advanceTimersByTime(5000);
            });
            // Playing, idle for 5 s, but focus is on Play: still shown.
            expect(controls.getAttribute("data-visible")).toBe("true");
            expect(document.activeElement).toBe(screen.getByLabelText("Pause"));
            // Focus leaves the controls (to the wrapper): idle hide applies,
            // but the controls stay in the DOM.
            fireEvent.blur(screen.getByLabelText("Pause"), {
                relatedTarget: screen.getByRole("region"),
            });
            act(() => {
                jest.advanceTimersByTime(3500);
            });
            expect(screen.getByTestId("player-controls")).toBe(controls);
            expect(controls.getAttribute("data-visible")).toBe("false");
            // Any key on the wrapper shows them again.
            fireEvent.keyDown(screen.getByRole("region"), { key: "Tab" });
            expect(controls.getAttribute("data-visible")).toBe("true");
        } finally {
            act(() => {
                jest.runOnlyPendingTimers();
            });
            jest.useRealTimers();
        }
    });

    it("keeps controls shown while one menu is open after the other closes", () => {
        jest.useFakeTimers();
        try {
            renderPlayer({
                chapters: [{ startSec: 10, title: "A" }],
            });
            fireEvent.click(screen.getByLabelText("Play"));
            fireEvent.click(screen.getByTestId("settings-button"));
            // Opening the speed menu closes settings (outside click) and
            // opens speed; the speed menu must still hold the controls.
            fireEvent.click(screen.getByTestId("speed-button"));
            fireEvent.blur(document.activeElement as Element, {
                relatedTarget: null,
            });
            act(() => {
                jest.advanceTimersByTime(5000);
            });
            expect(
                screen
                    .getByTestId("player-controls")
                    .getAttribute("data-visible"),
            ).toBe("true");
        } finally {
            act(() => {
                jest.runOnlyPendingTimers();
            });
            jest.useRealTimers();
        }
    });

    it("labels every control", () => {
        renderPlayer({ captions });
        for (const label of [
            "Play",
            "Mute",
            "Turn captions off",
            "Fullscreen",
        ]) {
            expect(screen.getByLabelText(label)).toBeTruthy();
        }
        expect(
            screen.getByTestId("speed-button").getAttribute("aria-label"),
        ).toBe("Playback speed: Normal");
        const seek = screen.getByRole("slider", { name: "Seek" });
        expect(seek.getAttribute("aria-valuetext")).toBe(
            "0 seconds of 1 minute 40 seconds",
        );
        expect(
            screen.getByRole("region", { name: "Video player" }),
        ).toBeTruthy();
        for (const button of screen.getAllByRole("button")) {
            expect(
                button.getAttribute("aria-label") || button.textContent,
            ).toBeTruthy();
        }
    });

    it("shows elapsed and total time", () => {
        renderPlayer();
        progress(65);
        expect(screen.getByTestId("player-time").textContent).toBe("1:05/1:40");
    });

    it("toggles the captions overlay with the CC button and remembers it", () => {
        renderPlayer({ captions });
        progress(0.1);
        expect(screen.getByTestId("player-caption").textContent).toContain(
            "Hello",
        );
        fireEvent.click(screen.getByLabelText("Turn captions off"));
        expect(screen.queryByTestId("player-caption")).toBeNull();
        expect(window.localStorage.getItem("videco.player.captions")).toBe(
            "off",
        );
        fireEvent.click(screen.getByLabelText("Turn captions on"));
        expect(screen.getByTestId("player-caption")).toBeTruthy();
        expect(window.localStorage.getItem("videco.player.captions")).toBe(
            "on",
        );
    });

    it("starts with captions off when the viewer turned them off", () => {
        window.localStorage.setItem("videco.player.captions", "off");
        renderPlayer({ captions });
        progress(0.1);
        expect(screen.queryByTestId("player-caption")).toBeNull();
        expect(screen.getByLabelText("Turn captions on")).toBeTruthy();
    });

    it("the C key toggles captions while the player has focus", () => {
        renderPlayer({ captions });
        progress(0.1);
        const region = screen.getByRole("region");
        fireEvent.keyDown(region, { key: "c" });
        expect(screen.queryByTestId("player-caption")).toBeNull();
    });

    it("highlights the current word in tiktok style", () => {
        renderPlayer({ captions, captionStyle: "tiktok" });
        progress(0.5);
        const box = screen.getByTestId("player-caption");
        expect(box.getAttribute("data-caption-style")).toBe("tiktok");
        const active = box.querySelector('[data-active="true"]');
        expect(active?.textContent).toBe("world");
        expect((active as HTMLElement).style.color).toBe("rgb(255, 225, 77)");
    });

    it("hides the CC button without captions", () => {
        renderPlayer();
        expect(screen.queryByTestId("captions-button")).toBeNull();
    });

    it("renders chapter markers that seek", () => {
        // Wide layout, where the current chapter title shows.
        (window.matchMedia as jest.Mock).mockImplementation((query) => ({
            matches: true,
            media: query,
            addListener: jest.fn(),
            removeListener: jest.fn(),
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        }));
        renderPlayer({
            chapters: [
                { startSec: 0, title: "Intro" },
                { startSec: 25, title: "Demo" },
                { startSec: 75, title: "Pricing" },
            ],
        });
        const markers = screen.getAllByTestId("chapter-marker");
        // The 0 s chapter has no tick (it is the start of the bar).
        expect(markers).toHaveLength(2);
        expect(markers[0].style.left).toBe("25%");
        expect(markers[1].style.left).toBe("75%");
        expect(markers[0].getAttribute("aria-label")).toBe(
            "Chapter: Demo, 0:25",
        );
        fireEvent.click(markers[1]);
        expect(mockSeekTo).toHaveBeenCalledWith(75, "seconds");
        expect(screen.getByTestId("current-chapter").textContent).toContain(
            "Pricing",
        );
    });

    it("keys seek, mute and change speed", () => {
        renderPlayer();
        const region = screen.getByRole("region");
        fireEvent.keyDown(region, { key: "l" });
        expect(mockSeekTo).toHaveBeenLastCalledWith(10, "seconds");
        fireEvent.keyDown(region, { key: "ArrowLeft" });
        expect(mockSeekTo).toHaveBeenLastCalledWith(5, "seconds");
        fireEvent.keyDown(region, { key: "m" });
        expect(mockLastProps.muted).toBe(true);
        expect(screen.getByLabelText("Unmute")).toBeTruthy();
        fireEvent.keyDown(region, { key: "m" });
        expect(mockLastProps.muted).toBe(false);
        fireEvent.keyDown(region, { key: "ArrowDown" });
        expect(mockLastProps.volume).toBe(0.9);
        fireEvent.keyDown(region, { key: ">", shiftKey: true });
        expect(mockLastProps.playbackRate).toBe(1.25);
        fireEvent.keyDown(region, { key: " " });
        expect(mockLastProps.playing).toBe(true);
    });

    it("ignores keys typed into an input inside the player", () => {
        const setPlaying = jest.fn();
        renderPlayer({ setPlaying });
        const input = document.createElement("input");
        screen.getByRole("region").appendChild(input);
        fireEvent.keyDown(input, { key: " " });
        fireEvent.keyDown(input, { key: "k" });
        expect(mockLastProps.playing).toBe(false);
        expect(setPlaying).not.toHaveBeenCalled();
    });

    it("reports play changes to the parent and follows its later changes", () => {
        const setPlaying = jest.fn();
        const { rerender, playerRef } = renderPlayer({ setPlaying });
        fireEvent.click(screen.getByLabelText("Play"));
        expect(setPlaying).toHaveBeenCalledWith(true);
        expect(mockLastProps.playing).toBe(true);
        const props = {
            videoUrl: "https://example.com/v.mp4",
            platform: "videco",
            preview: "",
            playerRef,
            setDuration: jest.fn(),
            setPlaying,
            setVideo: jest.fn(),
        };
        rerender(
            <ChakraProvider>
                <Player {...props} playing={true} />
            </ChakraProvider>,
        );
        rerender(
            <ChakraProvider>
                <Player {...props} playing={false} />
            </ChakraProvider>,
        );
        expect(mockLastProps.playing).toBe(false);
    });

    it("sets crossOrigin only for Supabase storage URLs", () => {
        renderPlayer();
        const cfg = mockLastProps.config as {
            file: { attributes: Record<string, string> };
        };
        expect(cfg.file.attributes.crossOrigin).toBeUndefined();
    });

    it("sets crossOrigin and shows the even volume setting on Supabase URLs", () => {
        const supa = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL as string)
            .origin;
        renderPlayer({ videoUrl: `${supa}/storage/v1/object/public/v.mp4` });
        const cfg = mockLastProps.config as {
            file: { attributes: Record<string, string> };
        };
        expect(cfg.file.attributes.crossOrigin).toBe("anonymous");
        expect(screen.getByLabelText("Settings")).toBeTruthy();
    });
});

// Chakra styles live in emotion style sheets (inserted as CSS rules); collect
// the rules that target an element's own classes.
const cssOf = (el: Element) => {
    const classes = Array.from(el.classList).map((c) => `.${c}`);
    return Array.from(document.styleSheets)
        .flatMap((sheet) => Array.from(sheet.cssRules))
        .map((rule) => rule.cssText)
        .filter((text) => classes.some((c) => text.split("{")[0].includes(c)))
        .join("\n");
};

const seekFilledTrack = () =>
    screen
        .getByRole("slider", { name: "Seek" })
        .parentElement?.querySelector(".chakra-slider__filled-track");

describe("Player contrast and colours", () => {
    afterEach(() => {
        useEditorStore.setState({
            meta: { ...useEditorStore.getState().meta, player: undefined },
        });
    });

    it("draws the controls on a readable gradient scrim, not 5% black", () => {
        renderPlayer();
        const css = cssOf(screen.getByTestId("player-controls"));
        expect(css).toContain("linear-gradient");
        expect(css).toMatch(/rgba\(0,\s*0,\s*0,\s*\.75\)/);
        // The top of the scrim stays dark too, so white controls stay
        // readable where the bar sits over a white page (letterboxed video).
        expect(css).toMatch(/rgba\(0,\s*0,\s*0,\s*\.35\)/);
        expect(css).not.toMatch(/rgb\(0 0 0 \/ 5%\)/);
    });

    it("fills the tracks white when no colour is set", () => {
        renderPlayer();
        expect(cssOf(seekFilledTrack())).toMatch(
            /background:\s*var\(--chakra-colors-white\)/,
        );
    });

    it("playerColors wins over the editor store's meta.player", () => {
        useEditorStore.setState({
            meta: {
                ...useEditorStore.getState().meta,
                player: { bg: "#ff0000" },
            },
        });
        renderPlayer({ playerColors: { bg: "#00aa00" } });
        const css = cssOf(seekFilledTrack());
        expect(css).toContain("#00aa00");
        expect(css).not.toContain("#ff0000");
    });

    it("ignores the store when playerColors is null, and invalid hex", () => {
        useEditorStore.setState({
            meta: {
                ...useEditorStore.getState().meta,
                player: { bg: "#ff0000" },
            },
        });
        const { unmount } = renderPlayer({ playerColors: null });
        expect(cssOf(seekFilledTrack())).not.toContain("#ff0000");
        expect(cssOf(seekFilledTrack())).toMatch(
            /background:\s*var\(--chakra-colors-white\)/,
        );
        unmount();
        renderPlayer({ playerColors: { bg: "red;display:none" } });
        expect(cssOf(seekFilledTrack())).toMatch(
            /background:\s*var\(--chakra-colors-white\)/,
        );
    });

    it("still uses the editor store colour inside the editor", () => {
        useEditorStore.setState({
            meta: {
                ...useEditorStore.getState().meta,
                player: { bg: "#123456" },
            },
        });
        renderPlayer();
        expect(cssOf(seekFilledTrack())).toContain("#123456");
    });
});
