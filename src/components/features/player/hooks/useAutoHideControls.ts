import React, { useCallback, useEffect, useRef, useState } from "react";

export const CONTROLS_HIDE_MS = 3000;

/**
 * Controls visibility. Shown on pointer movement, a tap, focus or a key
 * press, and hidden again after CONTROLS_HIDE_MS while playing. Always shown
 * while paused, while `hold` is true (an open menu) and while keyboard focus
 * is inside the controls, so a keyboard user never loses them.
 *
 * Callers should hide the controls visually (opacity / visibility) and keep
 * them mounted, so focus inside them is never dropped to <body>.
 */
export function useAutoHideControls(playing: boolean, hold = false) {
    const [active, setActive] = useState(false);
    const [focusWithin, setFocusWithin] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clear = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
    };

    const show = useCallback(() => {
        setActive(true);
        clear();
        timer.current = setTimeout(() => setActive(false), CONTROLS_HIDE_MS);
    }, []);

    const hide = useCallback(() => {
        clear();
        setActive(false);
    }, []);

    useEffect(() => clear, []);

    /** Spread on the controls container. */
    const focusProps = {
        onFocus: () => setFocusWithin(true),
        onBlur: (e: React.FocusEvent<HTMLElement>) => {
            const next = e.relatedTarget as Node | null;
            if (!next || !e.currentTarget.contains(next)) {
                setFocusWithin(false);
            }
        },
    };

    return {
        visible: active || !playing || hold || focusWithin,
        show,
        hide,
        focusProps,
    };
}
