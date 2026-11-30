/**
 * Job kinds and their payload contracts. Pure: no I/O, so the same rules
 * can be unit-tested and mirrored by the api Edge Function's enqueue route
 * (supabase/functions/api/index.ts, validateWorkerPayload). The worker
 * re-validates every payload it claims: rows can reach the queue without
 * going through the api.
 */

export const JOB_KINDS = [
    "personalized_intro",
    "website_capture",
    "transcribe",
    "media_convert",
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** Row shape of public.jobs as the worker uses it (see migration 20261202). */
export type JobRow = {
    id: string;
    tenant_id: string | null;
    user_id: string | null;
    type: string;
    provider: string | null;
    kind: string | null;
    status: string;
    payload: unknown;
    attempts: number;
    max_attempts: number | null;
    locked_at: string | null;
    locked_by: string | null;
    run_after: string | null;
    error: string | null;
    output: unknown;
    created_at: string;
};

/** Thrown for problems retrying cannot fix (bad payload, blocked URL, missing row). */
export class PermanentJobError extends Error {
    readonly permanent = true;
    constructor(message: string) {
        super(message);
        this.name = "PermanentJobError";
    }
}

export class PayloadError extends PermanentJobError {
    constructor(message: string) {
        super(message);
        this.name = "PayloadError";
    }
}

export const isPermanentError = (e: unknown): boolean =>
    !!e && typeof e === "object" && (e as { permanent?: boolean }).permanent === true;

// ---------------------------------------------------------------------------
// Payload types
// ---------------------------------------------------------------------------

export type CaptionStyle = "line" | "tiktok";

export type PersonalizedIntroPayload = {
    /** Template video (videos.id): its url is the talking head. Required. */
    video_id: string;
    /** Campaign lead row (ai_videos.id): gets status + url on completion. */
    ai_video_id?: string;
    /** Viewer lead (leads.id): gets data.personalized_video_url. */
    lead_id?: string;
    first_name: string;
    greeting: string;
    /** Lead website: captured with Chromium as the intro background. */
    website?: string;
    background_image_url?: string;
    background_video_url?: string;
    logo_url?: string;
    intro_sec: number;
    /** Burn in the template video's captions (videos.captions). */
    use_captions: boolean;
    caption_style: CaptionStyle;
    brand?: { primary_color: string; text_color: string };
    width?: number;
    height?: number;
    fps: number;
};

export type WebsiteCapturePayload = {
    url: string;
    ai_video_id?: string;
    lead_id?: string;
    full_page: boolean;
    width?: number;
    height?: number;
};

export const WHISPER_MODELS = ["tiny", "tiny.en", "base", "base.en", "small", "small.en"] as const;
export type WhisperModelName = (typeof WHISPER_MODELS)[number];

export type TranscribePayload = {
    video_id: string;
    /** App language name ("english") or a 2-letter code. */
    language?: string;
    model?: WhisperModelName;
    /** Write the result to videos.captions (default true). */
    save: boolean;
};

export type MediaConvertPayload =
    | {
          operation: "webm_to_mp4";
          /** Source video row; result replaces its url/final_url when replace=true. */
          video_id?: string;
          source_url?: string;
          replace: boolean;
      }
    | {
          operation: "image_convert";
          source_url: string;
          format: "png" | "jpeg" | "webp";
          max_width?: number;
          max_height?: number;
          quality: number;
      };

export type PayloadByKind = {
    personalized_intro: PersonalizedIntroPayload;
    website_capture: WebsiteCapturePayload;
    transcribe: TranscribePayload;
    media_convert: MediaConvertPayload;
};

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_RE = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;
const MAX_URL = 2048;
const MAX_PAYLOAD_JSON = 64 * 1024;

type Obj = Record<string, unknown>;

function asObject(v: unknown, what: string): Obj {
    if (!v || typeof v !== "object" || Array.isArray(v)) {
        throw new PayloadError(`${what} must be an object`);
    }
    return v as Obj;
}

function uuid(o: Obj, key: string, req: true): string;
function uuid(o: Obj, key: string, req?: false): string | undefined;
function uuid(o: Obj, key: string, req = false): string | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === "") {
        if (req) throw new PayloadError(`${key} is required`);
        return undefined;
    }
    if (typeof v !== "string" || !UUID_RE.test(v)) {
        throw new PayloadError(`${key} must be a uuid`);
    }
    return v.toLowerCase();
}

/** ai_videos.id is a bigint identity: accept a positive integer or its string. */
function bigintId(o: Obj, key: string): string | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === "") return undefined;
    const s = typeof v === "number" ? String(v) : v;
    if (typeof s !== "string" || !/^[1-9][0-9]{0,18}$/.test(s)) {
        throw new PayloadError(`${key} must be a positive integer id`);
    }
    return s;
}

function text(o: Obj, key: string, max: number, req: true): string;
function text(o: Obj, key: string, max: number, req?: false): string | undefined;
function text(o: Obj, key: string, max: number, req = false): string | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === "") {
        if (req) throw new PayloadError(`${key} is required`);
        return undefined;
    }
    if (typeof v !== "string") throw new PayloadError(`${key} must be a string`);
    const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!t && req) throw new PayloadError(`${key} is required`);
    if (t.length > max) throw new PayloadError(`${key} is longer than ${max} characters`);
    return t || undefined;
}

/** Syntactic URL check only (http/https, no credentials). DNS checks are in ssrf.ts. */
export function httpUrl(o: Obj, key: string, req = false): string | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === "") {
        if (req) throw new PayloadError(`${key} is required`);
        return undefined;
    }
    if (typeof v !== "string" || v.length > MAX_URL) {
        throw new PayloadError(`${key} must be a URL of at most ${MAX_URL} characters`);
    }
    let u: URL;
    try {
        u = new URL(v);
    } catch {
        throw new PayloadError(`${key} is not a valid URL`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
        throw new PayloadError(`${key} must use http or https`);
    }
    if (u.username || u.password) {
        throw new PayloadError(`${key} must not contain credentials`);
    }
    return u.toString();
}

/** Lead websites are often typed without a scheme ("acme.com"). */
export function normalizeWebsite(v: unknown): unknown {
    if (typeof v !== "string") return v;
    const t = v.trim();
    if (t && !/^[a-z][a-z0-9+.-]*:/i.test(t)) return `https://${t}`;
    return t;
}

function num(
    o: Obj,
    key: string,
    min: number,
    max: number,
    fallback?: number,
    integer = false,
): number | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === "") return fallback;
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) {
        throw new PayloadError(`${key} must be a number in [${min}, ${max}]`);
    }
    if (integer && !Number.isInteger(n)) throw new PayloadError(`${key} must be an integer`);
    return n;
}

function boolean(o: Obj, key: string, fallback: boolean): boolean {
    const v = o[key];
    if (v === undefined || v === null) return fallback;
    if (typeof v !== "boolean") throw new PayloadError(`${key} must be a boolean`);
    return v;
}

function oneOf<T extends string>(o: Obj, key: string, allowed: readonly T[], fallback?: T): T | undefined {
    const v = o[key];
    if (v === undefined || v === null || v === "") return fallback;
    if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
        throw new PayloadError(`${key} must be one of ${allowed.join(", ")}`);
    }
    return v as T;
}

/** Render size bound (cost); RENDER_MAX_SIDE can only lower it further. */
export const MAX_RENDER_SIDE = 1920;

function evenDim(o: Obj, key: string): number | undefined {
    const n = num(o, key, 64, MAX_RENDER_SIDE, undefined, true);
    return n === undefined ? undefined : Math.round(n / 2) * 2;
}

function validatePersonalizedIntro(o: Obj): PersonalizedIntroPayload {
    const brandRaw = o.brand;
    let brand: PersonalizedIntroPayload["brand"];
    if (brandRaw !== undefined && brandRaw !== null) {
        const b = asObject(brandRaw, "brand");
        const primary = text(b, "primary_color", 7, true);
        const textColor = text(b, "text_color", 7, true);
        if (!HEX_RE.test(primary) || !HEX_RE.test(textColor)) {
            throw new PayloadError("brand colors must be hex (#rrggbb)");
        }
        brand = { primary_color: primary, text_color: textColor };
    }
    const website = httpUrl({ website: normalizeWebsite(o.website) }, "website");
    return {
        video_id: uuid(o, "video_id", true),
        ai_video_id: bigintId(o, "ai_video_id"),
        lead_id: uuid(o, "lead_id"),
        first_name: text(o, "first_name", 80, true),
        greeting: text(o, "greeting", 80) ?? "Hey",
        website,
        background_image_url: httpUrl(o, "background_image_url"),
        background_video_url: httpUrl(o, "background_video_url"),
        logo_url: httpUrl(o, "logo_url"),
        intro_sec: num(o, "intro_sec", 1, 15, 3) as number,
        use_captions: boolean(o, "use_captions", false),
        caption_style: oneOf(o, "caption_style", ["line", "tiktok"] as const, "line") as CaptionStyle,
        brand,
        width: evenDim(o, "width"),
        height: evenDim(o, "height"),
        fps: num(o, "fps", 10, 60, 30, true) as number,
    };
}

function validateWebsiteCapture(o: Obj): WebsiteCapturePayload {
    return {
        url: httpUrl({ url: normalizeWebsite(o.url) }, "url", true) as string,
        ai_video_id: bigintId(o, "ai_video_id"),
        lead_id: uuid(o, "lead_id"),
        full_page: boolean(o, "full_page", false),
        width: num(o, "width", 320, 3840, undefined, true),
        height: num(o, "height", 240, 2160, undefined, true),
    };
}

function validateTranscribe(o: Obj): TranscribePayload {
    return {
        video_id: uuid(o, "video_id", true),
        language: text(o, "language", 32),
        model: oneOf(o, "model", WHISPER_MODELS),
        save: boolean(o, "save", true),
    };
}

function validateMediaConvert(o: Obj): MediaConvertPayload {
    const operation = oneOf(o, "operation", ["webm_to_mp4", "image_convert"] as const);
    if (operation === "webm_to_mp4") {
        const video_id = uuid(o, "video_id");
        const source_url = httpUrl(o, "source_url");
        if (!video_id && !source_url) {
            throw new PayloadError("video_id or source_url is required");
        }
        const replace = boolean(o, "replace", false);
        if (replace && !video_id) throw new PayloadError("replace needs video_id");
        return { operation, video_id, source_url, replace };
    }
    if (operation === "image_convert") {
        return {
            operation,
            source_url: httpUrl(o, "source_url", true) as string,
            format: oneOf(o, "format", ["png", "jpeg", "webp"] as const, "jpeg") as "png" | "jpeg" | "webp",
            max_width: num(o, "max_width", 16, 8192, undefined, true),
            max_height: num(o, "max_height", 16, 8192, undefined, true),
            quality: num(o, "quality", 1, 100, 85, true) as number,
        };
    }
    throw new PayloadError("operation is required (webm_to_mp4 | image_convert)");
}

export function isJobKind(v: unknown): v is JobKind {
    return typeof v === "string" && (JOB_KINDS as readonly string[]).includes(v);
}

export function validatePayload<K extends JobKind>(kind: K, raw: unknown): PayloadByKind[K];
export function validatePayload(kind: string, raw: unknown): PayloadByKind[JobKind];
export function validatePayload(kind: string, raw: unknown): PayloadByKind[JobKind] {
    if (!isJobKind(kind)) throw new PayloadError(`Unknown job kind: ${String(kind).slice(0, 40)}`);
    const o = asObject(raw, "payload");
    if (JSON.stringify(o).length > MAX_PAYLOAD_JSON) throw new PayloadError("payload too large");
    switch (kind) {
        case "personalized_intro":
            return validatePersonalizedIntro(o);
        case "website_capture":
            return validateWebsiteCapture(o);
        case "transcribe":
            return validateTranscribe(o);
        case "media_convert":
            return validateMediaConvert(o);
    }
}

/** Exponential backoff with +-20 % jitter: base * 2^(attempt-1), capped. */
export function backoffMs(
    attempt: number,
    baseMs: number,
    maxMs: number,
    random: () => number = Math.random,
): number {
    const exp = baseMs * 2 ** Math.max(0, attempt - 1);
    const capped = Math.min(maxMs, exp);
    const jitter = 1 + (random() * 0.4 - 0.2);
    return Math.max(0, Math.round(capped * jitter));
}
