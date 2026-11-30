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

/** True when an overlay config would draw anything. */
export function overlayHasContent(
    o: ViewerOverlayConfig | null | undefined,
): boolean {
    return (
        !!o &&
        (!!o.greeting?.template?.trim() ||
            !!o.logo?.url ||
            !!o.stickers?.length)
    );
}
