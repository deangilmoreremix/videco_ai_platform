/**
 * Links in a video (CTA buttons, end screen, interactive elements) are set by
 * the video's creator and opened by anonymous viewers on the app's origin.
 * Only allow http(s) URLs so a `javascript:` link can't run script there.
 */
export function safeHttpUrl(
    value: unknown,
    fallback?: string,
): string | undefined {
    if (typeof value !== "string" || !value.trim()) return fallback;
    try {
        const url = new URL(value.trim(), "https://placeholder.invalid");
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return fallback;
        }
        // Relative values resolve against the placeholder: not a real link.
        if (url.hostname === "placeholder.invalid") return fallback;
        return url.toString();
    } catch {
        return fallback;
    }
}

/** window.open for creator-supplied links, http(s) only. */
export function openSafe(value: unknown, fallback?: string): void {
    const url = safeHttpUrl(value, fallback);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
}
