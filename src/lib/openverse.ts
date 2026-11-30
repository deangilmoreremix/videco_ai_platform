/**
 * Openverse (https://openverse.org) openly licensed stock images. The public
 * API needs no key for anonymous, rate-limited use and allows browser CORS.
 */

import { safeHttpUrl } from "src/utils/safeUrl";

export const OPENVERSE_API = "https://api.openverse.org/v1/images/";
/** Search and remote image fetches give up after this long. */
export const OPENVERSE_TIMEOUT_MS = 20000;
export const OPENVERSE_PAGE_SIZE = 20;

export type OpenverseImage = {
    id: string;
    url: string;
    thumbnail: string;
    title: string;
    creator: string;
    license: string;
    license_url: string;
    foreign_landing_url: string;
    attribution: string;
    width?: number;
    height?: number;
};

export type OpenverseSearchResult = {
    results: OpenverseImage[];
    page: number;
    pageCount: number;
    resultCount: number;
};

export type OpenverseErrorCode =
    | "rate_limited"
    | "network"
    | "http"
    | "invalid_response"
    | "timeout"
    | "aborted";

export class OpenverseError extends Error {
    code: OpenverseErrorCode;
    status?: number;
    /** seconds, from Retry-After on 429 */
    retryAfter?: number;
    constructor(
        code: OpenverseErrorCode,
        message: string,
        extra: { status?: number; retryAfter?: number } = {},
    ) {
        super(message);
        // Keep `instanceof` working when compiled to ES5.
        Object.setPrototypeOf(this, OpenverseError.prototype);
        this.name = "OpenverseError";
        this.code = code;
        this.status = extra.status;
        this.retryAfter = extra.retryAfter;
    }
}

/** "by-sa" + "2.0" -> "CC BY-SA 2.0"; "cc0" -> "CC0 1.0"; "pdm" -> "Public Domain Mark 1.0" */
export function formatLicense(license?: string, version?: string): string {
    const l = (license || "").trim().toLowerCase();
    const v = version ? ` ${version}` : "";
    if (!l) return "an open license";
    if (l === "cc0") return `CC0${v}`;
    if (l === "pdm") return `Public Domain Mark${v}`;
    return `CC ${l.toUpperCase()}${v}`;
}

type RawImage = {
    id?: string;
    title?: string | null;
    url?: string | null;
    thumbnail?: string | null;
    creator?: string | null;
    license?: string | null;
    license_version?: string | null;
    license_url?: string | null;
    foreign_landing_url?: string | null;
    attribution?: string | null;
    width?: number | null;
    height?: number | null;
};

/** Plain-text TASL credit (Title, Author, Source, License). */
export function buildAttribution(img: {
    title?: string | null;
    creator?: string | null;
    license?: string | null;
    license_version?: string | null;
    license_url?: string | null;
    foreign_landing_url?: string | null;
}): string {
    const title = img.title?.trim() ? `"${img.title.trim()}"` : "This image";
    const by = img.creator?.trim() ? ` by ${img.creator.trim()}` : "";
    const lic = formatLicense(
        img.license || undefined,
        img.license_version || undefined,
    );
    const isPd = /^(cc0|pdm)$/i.test(img.license || "");
    const licText = isPd ? `is marked with ${lic}` : `is licensed under ${lic}`;
    const links = [img.foreign_landing_url, img.license_url]
        .filter(Boolean)
        .join(" ; ");
    return `${title}${by} ${licText}.${links ? ` ${links}` : ""}`;
}

export function mapOpenverseImage(raw: RawImage): OpenverseImage | null {
    if (!raw || !raw.id) return null;
    // Results come from third-party providers: only http(s) URLs survive,
    // so nothing like `javascript:` can reach an href or fetch.
    const url = safeHttpUrl(raw.url);
    if (!url) return null;
    const license_url = safeHttpUrl(raw.license_url, "");
    const foreign_landing_url = safeHttpUrl(raw.foreign_landing_url, "");
    return {
        id: raw.id,
        url,
        // Openverse serves a thumbnail for every image at this endpoint.
        thumbnail: safeHttpUrl(
            raw.thumbnail,
            `${OPENVERSE_API}${encodeURIComponent(raw.id)}/thumb/`,
        ),
        title: raw.title?.trim() || "Untitled",
        creator: raw.creator?.trim() || "Unknown",
        license: formatLicense(
            raw.license || undefined,
            raw.license_version || undefined,
        ),
        license_url,
        foreign_landing_url,
        attribution:
            raw.attribution?.trim() ||
            buildAttribution({ ...raw, license_url, foreign_landing_url }),
        width: raw.width ?? undefined,
        height: raw.height ?? undefined,
    };
}

/**
 * Abort signal that fires when `parent` aborts or after `ms`. Call
 * `cleanup()` when done; `timedOut()` tells the two causes apart.
 */
export function timeoutSignal(parent: AbortSignal | undefined, ms: number) {
    const ctrl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctrl.abort();
    if (parent?.aborted) ctrl.abort();
    else parent?.addEventListener("abort", onAbort);
    const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
    }, ms);
    return {
        signal: ctrl.signal,
        timedOut: () => timedOut,
        cleanup: () => {
            clearTimeout(timer);
            parent?.removeEventListener("abort", onAbort);
        },
    };
}

export function openverseSearchUrl(
    query: string,
    opts: { page?: number; license_type?: string; page_size?: number } = {},
): string {
    const params = new URLSearchParams({
        q: query.trim(),
        license_type: opts.license_type ?? "commercial",
        page_size: String(opts.page_size ?? OPENVERSE_PAGE_SIZE),
        page: String(Math.max(1, opts.page ?? 1)),
    });
    return `${OPENVERSE_API}?${params.toString()}`;
}

/** 45 -> "45 s", 600 -> "10 min", 62377 -> "about 17 h" */
export function formatWait(seconds: number): string {
    if (seconds < 90) return `${Math.max(1, Math.ceil(seconds))} s`;
    if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
    return `about ${Math.round(seconds / 3600)} h`;
}

/** Friendly UI text for any search error. */
export function openverseErrorMessage(error: unknown): string {
    const e = error as OpenverseError;
    switch (e?.code) {
        case "rate_limited":
            return `Openverse is limiting requests right now. Try again ${
                e.retryAfter ? `in ${formatWait(e.retryAfter)}` : "shortly"
            }.`;
        case "network":
            return "Couldn't reach Openverse. Check your connection.";
        case "timeout":
            return "Openverse took too long to respond. Please try again.";
        case "aborted":
            return "";
        default:
            return "Image search failed. Please try again.";
    }
}

export async function searchOpenverseImages(
    query: string,
    opts: {
        page?: number;
        license_type?: "commercial" | "modification" | "all";
        page_size?: number;
        signal?: AbortSignal;
        fetchImpl?: typeof fetch;
        timeoutMs?: number;
    } = {},
): Promise<OpenverseSearchResult> {
    const page = Math.max(1, opts.page ?? 1);
    if (!query.trim()) {
        return { results: [], page, pageCount: 0, resultCount: 0 };
    }
    const doFetch = opts.fetchImpl ?? fetch;
    const t = timeoutSignal(
        opts.signal,
        opts.timeoutMs ?? OPENVERSE_TIMEOUT_MS,
    );
    const abortError = () =>
        t.timedOut()
            ? new OpenverseError("timeout", "Openverse timed out")
            : new OpenverseError("aborted", "Search cancelled");
    try {
        let res: Response;
        try {
            res = await doFetch(
                openverseSearchUrl(query, {
                    page,
                    license_type: opts.license_type ?? "commercial",
                    page_size: opts.page_size,
                }),
                {
                    headers: { Accept: "application/json" },
                    signal: t.signal,
                },
            );
        } catch {
            if (t.signal.aborted) throw abortError();
            throw new OpenverseError("network", "Network error");
        }
        if (res.status === 429) {
            const header = res.headers?.get?.("retry-after");
            const retryAfter = header ? Number(header) : undefined;
            throw new OpenverseError("rate_limited", "Rate limited", {
                status: 429,
                retryAfter:
                    retryAfter !== undefined && isFinite(retryAfter)
                        ? retryAfter
                        : undefined,
            });
        }
        if (!res.ok) {
            throw new OpenverseError("http", `Openverse HTTP ${res.status}`, {
                status: res.status,
            });
        }
        let body: {
            results?: RawImage[];
            page_count?: number;
            result_count?: number;
            page?: number;
        };
        try {
            body = await res.json();
        } catch {
            if (t.signal.aborted) throw abortError();
            throw new OpenverseError("invalid_response", "Invalid JSON");
        }
        if (!body || !Array.isArray(body.results)) {
            throw new OpenverseError("invalid_response", "Missing results");
        }
        return {
            results: body.results
                .map(mapOpenverseImage)
                .filter((r): r is OpenverseImage => !!r),
            page: body.page ?? page,
            pageCount: body.page_count ?? 0,
            resultCount: body.result_count ?? 0,
        };
    } finally {
        t.cleanup();
    }
}
