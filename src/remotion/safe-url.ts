/**
 * URL checks at the composition boundary. Props can come from the database
 * (the server worker) or from the editor, so every media URL is re-checked
 * here: only absolute http(s) URLs pass. Same rules as src/utils/safeUrl.ts
 * (copied, because src/remotion must stay self-contained for the worker's
 * bundle).
 *
 * - data: / blob: / javascript: and anything else are dropped.
 * - Bundled stickers ("/lottie/<name>.json") are resolved against the app
 *   origin: window.location in the browser, or `appOrigin` (the worker passes
 *   it, e.g. its public site URL). Other relative paths are dropped.
 */

const BUNDLED_PATH = /^\/lottie\/[\w.-]+\.json$/;

/** A bundled sticker path ("/lottie/<name>.json"), stored relative to the app. */
export function isBundledAssetPath(value: unknown): boolean {
    return typeof value === "string" && BUNDLED_PATH.test(value.trim());
}

export function browserOrigin(): string | undefined {
    if (typeof window === "undefined" || !window.location) return undefined;
    const origin = window.location.origin;
    return origin && origin !== "null" ? origin : undefined;
}

/** An absolute http(s) URL, or undefined. */
export function safeHttpUrl(value: unknown): string | undefined {
    if (typeof value !== "string" || !value.trim()) return undefined;
    try {
        const url = new URL(value.trim(), "https://placeholder.invalid");
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return undefined;
        }
        // Relative values resolve against the placeholder: not a real URL.
        if (url.hostname === "placeholder.invalid") return undefined;
        return url.toString();
    } catch {
        return undefined;
    }
}

/**
 * Like safeHttpUrl, but also resolves a bundled "/lottie/..." sticker path
 * against `appOrigin` (default: the browser's origin).
 */
export function safeAssetUrl(
    value: unknown,
    appOrigin: string | undefined = browserOrigin(),
): string | undefined {
    if (typeof value === "string" && BUNDLED_PATH.test(value.trim())) {
        const origin = safeHttpUrl(appOrigin);
        if (!origin) return undefined;
        return safeHttpUrl(new URL(value.trim(), origin).toString());
    }
    return safeHttpUrl(value);
}

/**
 * Lottie sticker URLs: ONLY the app's bundled "/lottie/<name>.json" files.
 * The full lottie-web build evaluates expressions inside the JSON (eval),
 * so a remote animation would be script from an untrusted origin. Accepts
 * the relative path (resolved against `appOrigin`) or the same file as an
 * absolute URL on `appOrigin`; everything else is undefined.
 */
export function safeBundledAssetUrl(
    value: unknown,
    appOrigin: string | undefined = browserOrigin(),
): string | undefined {
    if (typeof value !== "string" || !value.trim()) return undefined;
    const raw = value.trim();
    const origin = safeHttpUrl(appOrigin);
    if (!origin) return undefined;
    const base = new URL(origin).origin;
    if (isBundledAssetPath(raw)) {
        return safeHttpUrl(new URL(raw, base).toString());
    }
    const abs = safeHttpUrl(raw);
    if (!abs) return undefined;
    const url = new URL(abs);
    if (url.origin !== base || url.search || url.hash) return undefined;
    // The raw path, not url.pathname (which would have resolved "..").
    if (!raw.startsWith(base + "/")) return undefined;
    const rawPath: string = raw.slice(base.length);
    if (!isBundledAssetPath(rawPath) || rawPath !== url.pathname) {
        return undefined;
    }
    return abs;
}
