/** Lottie stickers bundled in public/lottie (small hand-made animations). */
export type BundledSticker = { id: string; label: string; url: string };

export const BUNDLED_STICKERS: BundledSticker[] = [
    { id: "arrow", label: "Pulsing arrow", url: "/lottie/arrow.json" },
    { id: "confetti", label: "Confetti burst", url: "/lottie/confetti.json" },
    { id: "wave", label: "Waving hand", url: "/lottie/wave.json" },
];

/**
 * Sticker URLs are stored relative to the site; the renderer (and a server
 * worker) needs an absolute URL.
 */
export function absoluteStickerUrl(url: string): string {
    if (/^(https?:|blob:|data:)/.test(url)) return url;
    if (typeof window === "undefined") return url;
    return new URL(url, window.location.origin).toString();
}
