import { Lottie, type LottieAnimationData } from "@remotion/lottie";
import React, { useEffect, useRef, useState } from "react";
import { useDelayRender } from "remotion";

const cache = new Map<string, Promise<LottieAnimationData>>();

/** Fetch (once per URL) a Lottie animation JSON. */
export function loadLottie(url: string): Promise<LottieAnimationData> {
    let p = cache.get(url);
    if (!p) {
        p = fetch(url).then((res) => {
            if (!res.ok) throw new Error(`Lottie ${url}: HTTP ${res.status}`);
            return res.json() as Promise<LottieAnimationData>;
        });
        p.catch(() => cache.delete(url));
        cache.set(url, p);
    }
    return p;
}

type Props = { url: string; style?: React.CSSProperties };

/**
 * A looping Lottie animation loaded from a URL. The render waits (delayRender)
 * until the animation for the current url is loaded; a url change opens a
 * new handle. Errors after unmount are ignored.
 */
export const LottieSticker: React.FC<Props> = ({ url, style }) => {
    const { delayRender, continueRender, cancelRender } = useDelayRender();
    // Block from the very first render for the initial url.
    const [initial] = useState(() => ({
        url,
        handle: delayRender(`Loading Lottie ${url}`),
    }));
    const initialUsed = useRef(false);
    const [loaded, setLoaded] = useState<{
        url: string;
        data: LottieAnimationData;
    } | null>(null);

    useEffect(() => {
        const handle =
            !initialUsed.current && initial.url === url
                ? initial.handle
                : delayRender(`Loading Lottie ${url}`);
        initialUsed.current = true;
        let alive = true;
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            continueRender(handle);
        };
        loadLottie(url)
            .then((data) => {
                if (!alive) return;
                setLoaded({ url, data });
                release();
            })
            .catch((err) => {
                if (!alive) return;
                released = true;
                cancelRender(err);
            });
        return () => {
            alive = false;
            release();
        };
        // The delay-render functions are not stable; url is what matters.
    }, [url]);

    if (!loaded || loaded.url !== url) return null;
    return <Lottie animationData={loaded.data} loop style={style} />;
};
