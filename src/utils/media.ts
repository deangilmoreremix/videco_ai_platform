const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const DEFAULT_BUCKET = "user-uploads";

export function normalizeMediaUrl(urlOrPath: string | undefined | null) {
    if (!urlOrPath) return "";

    if (/^https?:\/\//.test(urlOrPath)) return urlOrPath;

    const parts = urlOrPath.split("/").filter(Boolean);
    let bucket = DEFAULT_BUCKET;
    let path = urlOrPath;

    if (parts.length > 1 && parts[0].includes("-")) {
        bucket = parts[0];
        path = parts.slice(1).join("/");
    }

    return `${SUPABASE_URL.replace(
        /\/$/,
        "",
    )}/storage/v1/object/public/${bucket}/${encodeURI(path)}`;
}

type MediaRow =
    | {
          final_url?: string;
          finalUrl?: string;
          preview?: string;
          url?: string;
          public_url?: string;
          path?: string;
      }
    | null
    | undefined;

export function getPublicMediaUrl(videoRow: MediaRow) {
    const candidates = [
        videoRow?.final_url,
        videoRow?.finalUrl,
        videoRow?.preview,
        videoRow?.url,
        videoRow?.public_url,
        videoRow?.path,
    ];

    for (const c of candidates) {
        if (!c) continue;
        if (/^https?:\/\//.test(c)) return c;
        return normalizeMediaUrl(c);
    }

    return "";
}

export function buildPreviewUrl(original: string | undefined | null) {
    if (!original) return "";
    if (/^https?:\/\//.test(original)) {
        return original;
    }
    return normalizeMediaUrl(original);
}

const DEFAULT_THUMB = "/default_thumb.png";
const IMAGE_EXT = /\.(gif|png|jpe?g|webp)$/i;

/**
 * Thumbnail for a video's `preview` (not its video URL). Returns the image
 * only for an http(s) URL or a storage path that points at an image;
 * anything else (empty, a video file, a local path) gets the default.
 */
export function getGifPreviewUrl(preview: string | undefined | null) {
    try {
        const value = preview?.trim();
        if (!value) return DEFAULT_THUMB;
        if (/^https?:\/\//i.test(value)) {
            return IMAGE_EXT.test(new URL(value).pathname)
                ? value
                : DEFAULT_THUMB;
        }
        // Local app paths ("/default_thumb.png") and other schemes are not
        // storage paths.
        if (value.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
            return DEFAULT_THUMB;
        }
        if (!IMAGE_EXT.test(value.split(/[?#]/)[0])) return DEFAULT_THUMB;
        return normalizeMediaUrl(value) || DEFAULT_THUMB;
    } catch (e) {
        return DEFAULT_THUMB;
    }
}
