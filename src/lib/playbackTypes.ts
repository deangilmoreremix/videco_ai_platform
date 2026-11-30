/**
 * Shared types for the viewer player's playback features.
 * Used by the player (src/components/features/player), the editor panels,
 * the ViewerOverlay composition and the public video data.
 */

export type CaptionStyle = "line" | "tiktok";

/** A chapter on the timeline. Sorted by startSec; the first usually starts at 0. */
export type Chapter = {
    startSec: number;
    title: string;
};

export type OverlayCorner =
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right";
export type OverlayPosition = OverlayCorner | "center" | "top" | "bottom";

/** Viewer fields that may personalize an overlay (from the share link). */
export type Personalization = {
    fname?: string;
    lname?: string;
    company?: string;
};

/**
 * Owner-authored live overlay, stored in videos.overlay and drawn over the
 * playing video by the ViewerOverlay composition. All URLs must be absolute
 * http(s), or bundled /lottie/<name>.json sticker paths.
 */
export type ViewerOverlayConfig = {
    version: 1;
    greeting?: {
        /** e.g. "Hi |FNAME|!" Supported tags: |FNAME| |LNAME| |COMPANY| */
        template: string;
        /** Used for |FNAME| when the viewer's name is missing or rejected. */
        fallbackName?: string;
        startSec: number;
        durationSec: number;
        position: OverlayPosition;
    } | null;
    logo?: {
        url: string;
        position: OverlayCorner;
        /** Side of the logo's box as % of the frame width. */
        sizePct: number;
    } | null;
    stickers?: Array<{
        id: string;
        lottieUrl: string;
        startSec: number;
        durationSec: number;
        position: OverlayPosition;
        sizePct: number;
    }>;
    brand?: {
        primaryColor: string;
        textColor: string;
    };
};

/**
 * True when an overlay config would draw anything. Safe on any value (the
 * config may come straight from the database): it never throws.
 */
export function overlayHasContent(
    o: ViewerOverlayConfig | null | undefined,
): boolean {
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;
    const g = (o as { greeting?: unknown }).greeting as
        | { template?: unknown }
        | null
        | undefined;
    const logo = (o as { logo?: unknown }).logo as
        | { url?: unknown }
        | null
        | undefined;
    const stickers = (o as { stickers?: unknown }).stickers;
    const hasGreeting =
        !!g &&
        typeof g === "object" &&
        typeof g.template === "string" &&
        g.template.trim() !== "";
    const hasLogo =
        !!logo &&
        typeof logo === "object" &&
        typeof logo.url === "string" &&
        logo.url.trim() !== "";
    return (
        hasGreeting ||
        hasLogo ||
        (Array.isArray(stickers) && stickers.length > 0)
    );
}
