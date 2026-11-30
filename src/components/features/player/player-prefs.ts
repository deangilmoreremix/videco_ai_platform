/** Per-viewer player preferences in localStorage (best effort). */
const PREFIX = "videco.player.";

export function readPref(key: string): string | null {
    try {
        return window.localStorage.getItem(PREFIX + key);
    } catch {
        return null;
    }
}

export function writePref(key: string, value: string): void {
    try {
        window.localStorage.setItem(PREFIX + key, value);
    } catch {
        // Private mode / blocked storage: keep the in-memory choice only.
    }
}

export const CAPTIONS_PREF = "captions";
