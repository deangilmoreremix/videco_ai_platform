import React, { useCallback } from "react";

export type PlayerAction =
    | { type: "togglePlay" }
    | { type: "seekBy"; sec: number }
    | { type: "volumeBy"; delta: number }
    | { type: "toggleMute" }
    | { type: "toggleFullscreen" }
    | { type: "toggleCaptions" }
    | { type: "speed"; dir: 1 | -1 };

/** The parts of a KeyboardEvent the mapping looks at. */
export type ShortcutKeyEvent = {
    key: string;
    code?: string;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: EventTarget | null;
};

/** True for elements the viewer types into (interactive forms, questions). */
export function isTypingTarget(
    target: EventTarget | null | undefined,
): boolean {
    if (!target || typeof (target as Element).tagName !== "string")
        return false;
    const el = target as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    if (el.isContentEditable) return true;
    const ce = el.getAttribute?.("contenteditable");
    return ce !== null && ce !== undefined && ce !== "false";
}

/** Buttons and links activate on Space / Enter themselves. */
function isActivatable(target: EventTarget | null | undefined): boolean {
    if (!target || typeof (target as Element).tagName !== "string")
        return false;
    const el = target as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "button" || tag === "a") return true;
    const role = el.getAttribute?.("role");
    return (
        role === "button" ||
        role === "menuitem" ||
        role === "menuitemradio" ||
        role === "menuitemcheckbox" ||
        role === "checkbox"
    );
}

/** Sliders and menus use the arrow keys themselves. */
function ownsArrowKeys(target: EventTarget | null | undefined): boolean {
    if (!target || typeof (target as Element).tagName !== "string")
        return false;
    const role = (target as HTMLElement).getAttribute?.("role");
    return (
        role === "slider" ||
        role === "menu" ||
        role === "menuitem" ||
        role === "menuitemradio" ||
        role === "menuitemcheckbox"
    );
}

/**
 * Map a key press inside the player to an action, or null when the player
 * should leave the key alone (typing in a form, modifier shortcuts, keys
 * a focused control handles itself).
 */
export function keyToAction(e: ShortcutKeyEvent): PlayerAction | null {
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    if (isTypingTarget(e.target)) return null;
    const key = e.key;

    if (key === "<" || (e.shiftKey && (key === "," || e.code === "Comma")))
        return { type: "speed", dir: -1 };
    if (key === ">" || (e.shiftKey && (key === "." || e.code === "Period")))
        return { type: "speed", dir: 1 };

    if (key === " " || key === "Spacebar") {
        return isActivatable(e.target) ? null : { type: "togglePlay" };
    }
    if (key.startsWith("Arrow") && ownsArrowKeys(e.target)) return null;

    switch (key) {
        case "k":
        case "K":
            return { type: "togglePlay" };
        case "j":
        case "J":
            return { type: "seekBy", sec: -10 };
        case "l":
        case "L":
            return { type: "seekBy", sec: 10 };
        case "ArrowLeft":
            return { type: "seekBy", sec: -5 };
        case "ArrowRight":
            return { type: "seekBy", sec: 5 };
        case "ArrowUp":
            return { type: "volumeBy", delta: 0.1 };
        case "ArrowDown":
            return { type: "volumeBy", delta: -0.1 };
        case "m":
        case "M":
            return { type: "toggleMute" };
        case "f":
        case "F":
            return { type: "toggleFullscreen" };
        case "c":
        case "C":
            return { type: "toggleCaptions" };
        default:
            return null;
    }
}

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** The next playback rate up or down the list (stays at the ends). */
export function stepRate(current: number, dir: 1 | -1): number {
    const rates: readonly number[] = PLAYBACK_RATES;
    const idx = rates.indexOf(current);
    if (idx >= 0) {
        return rates[Math.max(0, Math.min(rates.length - 1, idx + dir))];
    }
    // Not one of ours: the nearest step in that direction.
    const next =
        dir > 0
            ? rates.find((r) => r > current)
            : [...rates].reverse().find((r) => r < current);
    return next ?? current;
}

/**
 * onKeyDown for the player wrapper (tabIndex=0). Keys only count while focus
 * is inside the player; preventDefault is called only for handled keys.
 */
export function usePlayerShortcuts(
    onAction: (action: PlayerAction) => void,
    enabled = true,
): (e: React.KeyboardEvent) => void {
    return useCallback(
        (e: React.KeyboardEvent) => {
            if (!enabled || e.defaultPrevented) return;
            const action = keyToAction(e);
            if (!action) return;
            e.preventDefault();
            e.stopPropagation();
            onAction(action);
        },
        [onAction, enabled],
    );
}
