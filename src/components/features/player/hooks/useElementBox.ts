import React, { useEffect, useState } from "react";

export type ElementBox = {
    left: number;
    top: number;
    width: number;
    height: number;
};

/**
 * The element's box relative to `containerRef`, kept current on resize and
 * fullscreen changes. Used to lay the live overlay exactly over the
 * <video>, whose box can differ from the player wrapper's.
 */
export function useElementBox(
    el: HTMLElement | null,
    containerRef: React.RefObject<HTMLElement>,
): ElementBox | null {
    const [box, setBox] = useState<ElementBox | null>(null);
    useEffect(() => {
        const container = containerRef.current;
        if (!el || !container) {
            setBox(null);
            return;
        }
        const measure = () => {
            const a = el.getBoundingClientRect();
            const c = container.getBoundingClientRect();
            const next = {
                left: Math.round(a.left - c.left),
                top: Math.round(a.top - c.top),
                width: Math.round(a.width),
                height: Math.round(a.height),
            };
            setBox((prev) =>
                prev &&
                prev.left === next.left &&
                prev.top === next.top &&
                prev.width === next.width &&
                prev.height === next.height
                    ? prev
                    : next,
            );
        };
        measure();
        const ro =
            typeof ResizeObserver !== "undefined"
                ? new ResizeObserver(measure)
                : null;
        ro?.observe(el);
        ro?.observe(container);
        window.addEventListener("resize", measure);
        document.addEventListener("fullscreenchange", measure);
        return () => {
            ro?.disconnect();
            window.removeEventListener("resize", measure);
            document.removeEventListener("fullscreenchange", measure);
        };
    }, [el, containerRef]);
    return box;
}
