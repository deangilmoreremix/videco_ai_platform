/**
 * URL sanitising for composition props (pure, no React / media imports so
 * it can be unit-tested and used by the worker before rendering).
 */
import type {
    EditedVideoOverlay,
    EditedVideoProps,
} from "./compositions/EditedVideo";
import type { PersonalizedVideoProps } from "./compositions/PersonalizedVideo";
import type { EditClip } from "./lib";
import { safeAssetUrl, safeHttpUrl } from "./safe-url";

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
            lottieUrl: safeAssetUrl(o.lottieUrl, props.assetOrigin),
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
