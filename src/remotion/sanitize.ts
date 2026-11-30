/**
 * URL sanitising for composition props (pure, no React / media imports so
 * it can be unit-tested and used by the worker before rendering).
 */
import type {
    EditedVideoOverlay,
    EditedVideoProps,
} from "./compositions/EditedVideo";
import type { PersonalizedVideoProps } from "./compositions/PersonalizedVideo";
import type { ViewerOverlayProps } from "./compositions/ViewerOverlay";
import type { EditClip } from "./lib";
import {
    isBundledAssetPath,
    safeBundledAssetUrl,
    safeHttpUrl,
} from "./safe-url";
// Pure helpers outside src/remotion, imported relatively so the worker's
// bundle (webpack from ./index.ts) still resolves them.
import { cleanName, cleanPersonalization } from "../lib/personalization";
import type {
    OverlayCorner,
    OverlayPosition,
    ViewerOverlayConfig,
} from "../lib/playbackTypes";

/**
 * Drop every URL that isn't absolute http(s) (bundled stickers are resolved
 * against assetOrigin first). Clips with a bad src are removed; captionsSrc
 * is normalised the same way so it still matches its clips.
 */
export function sanitizeEditedVideoProps(
    props: EditedVideoProps,
): EditedVideoProps {
    const clips = (props.clips || [])
        .map((c) => ({ ...c, src: safeHttpUrl(c.src) }))
        .filter((c): c is EditClip => !!c.src);
    const firstSrc = safeHttpUrl(props.clips?.[0]?.src);
    const logoUrl = safeHttpUrl(props.logo?.url);
    const overlays = (props.overlays || [])
        .map((o) => ({
            ...o,
            // Bundled stickers only (lottie-web can run code in a JSON).
            lottieUrl: safeBundledAssetUrl(o.lottieUrl, props.assetOrigin),
        }))
        .filter((o): o is EditedVideoOverlay => !!o.lottieUrl);
    return {
        ...props,
        clips,
        // Default stays "the original first clip", even if it was dropped.
        captionsSrc: props.captionsSrc
            ? safeHttpUrl(props.captionsSrc)
            : firstSrc,
        logo:
            props.logo && logoUrl ? { ...props.logo, url: logoUrl } : undefined,
        overlays,
    };
}

/** Drop every URL prop that isn't absolute http(s). */
export function sanitizePersonalizedVideoProps(
    props: PersonalizedVideoProps,
): PersonalizedVideoProps {
    return {
        ...props,
        backgroundImageUrl: safeHttpUrl(props.backgroundImageUrl),
        backgroundVideoUrl: safeHttpUrl(props.backgroundVideoUrl),
        talkingHeadUrl: safeHttpUrl(props.talkingHeadUrl) ?? "",
        logoUrl: safeHttpUrl(props.logoUrl),
    };
}

// ---------------------------------------------------------------------------
// ViewerOverlay (live overlay drawn over the viewer player)
// ---------------------------------------------------------------------------

export const OVERLAY_LIMITS = {
    sizePctMin: 3,
    sizePctMax: 50,
    durationMin: 0.5,
    durationMax: 600,
    /** Start times are capped at 24 h (no real video is longer). */
    startMax: 86400,
    maxStickers: 10,
    templateMax: 80,
} as const;

export const DEFAULT_OVERLAY_BRAND = {
    primaryColor: "#05405A",
    textColor: "#ffffff",
};

const CORNERS: OverlayCorner[] = [
    "top-left",
    "top-right",
    "bottom-left",
    "bottom-right",
];
const POSITIONS: OverlayPosition[] = [...CORNERS, "center", "top", "bottom"];

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

function num(v: unknown, min: number, max: number, fallback: number): number {
    const n = typeof v === "number" ? v : Number(v);
    if (typeof v === "boolean" || v === null || v === "" || !Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, n));
}

function pick<T extends string>(v: unknown, allowed: T[], fallback: T): T {
    return allowed.includes(v as T) ? (v as T) : fallback;
}

/** A #hex colour, or the fallback. */
export function safeHexColor(v: unknown, fallback: string): string {
    return typeof v === "string" && HEX_COLOR.test(v.trim())
        ? v.trim()
        : fallback;
}

function cleanTemplate(v: unknown): string {
    if (typeof v !== "string") return "";
    return v
        .replace(CONTROL_CHARS, " ")
        .replace(/ {2,}/g, " ")
        .trim()
        .slice(0, OVERLAY_LIMITS.templateMax)
        .trim();
}

/**
 * A sticker URL as stored: only a bundled "/lottie/<name>.json" path. Remote
 * Lottie files are refused: lottie-web evaluates expressions in the JSON, so
 * one would run script on the viewer's page.
 */
function storedStickerUrl(v: unknown): string | undefined {
    return typeof v === "string" && isBundledAssetPath(v)
        ? v.trim()
        : undefined;
}

/**
 * Validate an owner-authored overlay (videos.overlay, or the editor's state).
 * Clamps every number, whitelists positions, drops bad URLs (logo: http(s)
 * only; stickers: bundled /lottie paths only), caps stickers at 10 and the greeting
 * template at 80 characters, and checks colours are #hex. Returns null for
 * anything that isn't an object.
 */
export function sanitizeViewerOverlayConfig(
    raw: unknown,
): ViewerOverlayConfig | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const L = OVERLAY_LIMITS;

    let greeting: ViewerOverlayConfig["greeting"] = null;
    const g = r.greeting as Record<string, unknown> | null | undefined;
    if (g && typeof g === "object") {
        const template = cleanTemplate(g.template);
        if (template) {
            const fallbackName = cleanName(g.fallbackName);
            greeting = {
                template,
                ...(fallbackName ? { fallbackName } : {}),
                startSec: num(g.startSec, 0, L.startMax, 0),
                durationSec: num(
                    g.durationSec,
                    L.durationMin,
                    L.durationMax,
                    4,
                ),
                position: pick(g.position, POSITIONS, "top"),
            };
        }
    }

    let logo: ViewerOverlayConfig["logo"] = null;
    const lg = r.logo as Record<string, unknown> | null | undefined;
    if (lg && typeof lg === "object") {
        const url = safeHttpUrl(lg.url);
        if (url) {
            logo = {
                url,
                position: pick(lg.position, CORNERS, "top-right"),
                sizePct: num(lg.sizePct, L.sizePctMin, L.sizePctMax, 12),
            };
        }
    }

    const stickers: NonNullable<ViewerOverlayConfig["stickers"]> = [];
    const rawStickers = Array.isArray(r.stickers) ? r.stickers : [];
    for (const st of rawStickers) {
        if (stickers.length >= L.maxStickers) break;
        if (!st || typeof st !== "object") continue;
        const s = st as Record<string, unknown>;
        const lottieUrl = storedStickerUrl(s.lottieUrl);
        if (!lottieUrl) continue;
        const id =
            typeof s.id === "string" && /^[\w-]{1,40}$/.test(s.id)
                ? s.id
                : `sticker-${stickers.length + 1}`;
        stickers.push({
            id: stickers.some((x) => x.id === id)
                ? `${id.slice(0, 30)}-${stickers.length + 1}`
                : id,
            lottieUrl,
            startSec: num(s.startSec, 0, L.startMax, 0),
            durationSec: num(s.durationSec, L.durationMin, L.durationMax, 3),
            position: pick(s.position, POSITIONS, "bottom-right"),
            sizePct: num(s.sizePct, L.sizePctMin, L.sizePctMax, 18),
        });
    }

    const b = (r.brand || {}) as Record<string, unknown>;
    return {
        version: 1,
        greeting,
        logo,
        stickers,
        brand: {
            primaryColor: safeHexColor(
                b.primaryColor,
                DEFAULT_OVERLAY_BRAND.primaryColor,
            ),
            textColor: safeHexColor(
                b.textColor,
                DEFAULT_OVERLAY_BRAND.textColor,
            ),
        },
    };
}

/** A frame side in px: missing / zero / negative use the fallback. */
function dimension(v: unknown, fallback: number): number {
    const n = Number(v);
    return Number.isFinite(n) && n > 0
        ? Math.round(Math.min(7680, Math.max(16, n)))
        : fallback;
}

/**
 * Composition-boundary check for ViewerOverlay: the config rules above,
 * plus the viewer's personalization re-cleaned, bundled sticker paths
 * resolved against assetOrigin (unresolvable ones dropped) and sane
 * dimensions / timing.
 */
export function sanitizeViewerOverlayProps(
    props: ViewerOverlayProps,
): ViewerOverlayProps {
    const assetOriginRaw = props?.assetOrigin;
    // Props may already be resolved (calculateMetadata returns sanitized
    // props, which the component sanitizes again): turn the app's own
    // absolute sticker URLs back into "/lottie/..." paths first, so this is
    // idempotent. Anything else is left for the config rules to drop.
    const rawStickers = Array.isArray(props?.stickers)
        ? props.stickers.map((st) => {
              const abs = safeBundledAssetUrl(st?.lottieUrl, assetOriginRaw);
              return abs ? { ...st, lottieUrl: new URL(abs).pathname } : st;
          })
        : props?.stickers;
    const config = sanitizeViewerOverlayConfig({
        ...props,
        stickers: rawStickers,
    }) ?? {
        version: 1 as const,
        greeting: null,
        logo: null,
        stickers: [],
        brand: { ...DEFAULT_OVERLAY_BRAND },
    };
    const assetOrigin = safeHttpUrl(props?.assetOrigin);
    const stickers = (config.stickers || [])
        .map((s) => ({
            ...s,
            lottieUrl: safeBundledAssetUrl(s.lottieUrl, assetOrigin),
        }))
        .filter((s) => !!s.lottieUrl);
    const fps = Math.round(num(props?.fps, 1, 120, 30));
    return {
        ...config,
        stickers,
        personalization: cleanPersonalization(
            (props?.personalization || {}) as Record<string, unknown>,
        ),
        assetOrigin,
        width: dimension(props?.width, 1280),
        height: dimension(props?.height, 720),
        fps,
        durationInFrames: Math.max(
            1,
            Math.round(num(props?.durationInFrames, 1, 86400 * fps, 1)),
        ),
    };
}
