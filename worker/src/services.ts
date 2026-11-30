/**
 * Shared I/O for handlers: owned-row lookups (always filtered by the job's
 * user_id, like ownsRow() in the api function), input downloads and uploads
 * to the Videco media bucket under the owner's folder (<user id>/...), the
 * same convention as the api's storage/upload route and the bucket policy.
 */
import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerConfig } from "./config";
import { downloadToFile, TooLargeError, type DownloadResult } from "./download";
import { PermanentJobError } from "./jobs";
import { defaultPolicy, type SsrfPolicy } from "./ssrf";

export type Deps = {
    db: SupabaseClient;
    config: WorkerConfig;
    policy: SsrfPolicy;
};

export type OwnedVideo = {
    id: string;
    url: string | null;
    final_url: string | null;
    captions: unknown;
    language: string | null;
};

export async function getOwnedVideo(deps: Deps, id: string, userId: string): Promise<OwnedVideo> {
    const { data, error } = await deps.db
        .from("videos")
        .select("id, url, final_url, captions, language")
        .eq("id", id)
        .eq("user_id", userId)
        .maybeSingle();
    if (error) throw new Error(`videos lookup failed: ${error.message}`);
    if (!data) throw new PermanentJobError("Video not found");
    return data as OwnedVideo;
}

export async function getOwnedAiVideo(deps: Deps, id: string, userId: string) {
    const { data, error } = await deps.db
        .from("ai_videos")
        .select("id, contact, og_video_id")
        .eq("id", id)
        .eq("user_id", userId)
        .maybeSingle();
    if (error) throw new Error(`ai_videos lookup failed: ${error.message}`);
    if (!data) throw new PermanentJobError("Campaign video not found");
    return data as { id: number; contact: Record<string, unknown> | null; og_video_id: string | null };
}

export async function getOwnedLead(deps: Deps, id: string, userId: string) {
    const { data, error } = await deps.db
        .from("leads")
        .select("id, name, data")
        .eq("id", id)
        .eq("user_id", userId)
        .maybeSingle();
    if (error) throw new Error(`leads lookup failed: ${error.message}`);
    if (!data) throw new PermanentJobError("Lead not found");
    return data as { id: string; name: string | null; data: Record<string, unknown> | null };
}

export async function getBrand(deps: Deps, userId: string): Promise<{ primaryColor: string; textColor: string }> {
    const { data } = await deps.db
        .from("brand_kit")
        .select("primary_color, primary_text_color")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
    const hex = (v: unknown, d: string) => (typeof v === "string" && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) ? v : d);
    const row = (data ?? {}) as { primary_color?: string; primary_text_color?: string };
    return { primaryColor: hex(row.primary_color, "#05405A"), textColor: hex(row.primary_text_color, "#ffffff") };
}

/** Path inside MEDIA_BUCKET when `url` is a public object of this project's bucket. */
export function bucketPathOf(url: string, config: WorkerConfig): string | null {
    const prefix = `${config.supabaseUrl}/storage/v1/object/public/${config.mediaBucket}/`;
    if (!url.startsWith(prefix)) return null;
    let rest: string;
    try {
        rest = decodeURIComponent(url.slice(prefix.length).split(/[?#]/)[0]);
    } catch {
        return null;
    }
    if (!rest || rest.split("/").some((seg) => seg === ".." || seg === "")) return null;
    return rest;
}

/** Stop before any side effect once the job was aborted (timeout, shutdown, lost lock). */
export function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
}

/**
 * Fetch an input file. Objects in the owner's own folder of our bucket are
 * read with the storage API (service role); every other URL, including
 * other users' public objects, goes through the SSRF-guarded HTTP client,
 * so the service role is never used to read another user's files.
 */
export async function fetchInput(
    deps: Deps,
    url: string,
    dest: string,
    opts: { userId: string; signal?: AbortSignal; maxBytes?: number; timeoutMs?: number },
): Promise<DownloadResult> {
    throwIfAborted(opts.signal);
    const maxBytes = opts.maxBytes ?? deps.config.downloadMaxBytes;
    const objectPath = bucketPathOf(url, deps.config);
    if (objectPath && objectPath.startsWith(`${opts.userId}/`)) {
        const { data, error } = await deps.db.storage.from(deps.config.mediaBucket).download(objectPath);
        if (error || !data) {
            const msg = `Storage download failed: ${error?.message ?? "no data"}`;
            if (/not.?found|404/i.test(msg)) throw new PermanentJobError(msg);
            throw new Error(msg);
        }
        if (data.size > maxBytes) throw new TooLargeError(maxBytes);
        await fs.promises.writeFile(dest, Buffer.from(await data.arrayBuffer()));
        return { bytes: data.size, contentType: data.type || null, finalUrl: url };
    }
    return downloadToFile(url, dest, {
        maxBytes,
        timeoutMs: opts.timeoutMs ?? 10 * 60000,
        policy: deps.policy ?? defaultPolicy,
        signal: opts.signal,
    });
}

/** Upload under <user id>/worker/<kind>/<job id><ext>; upsert so retries overwrite. */
export async function uploadOwned(
    deps: Deps,
    userId: string,
    kind: string,
    jobId: string,
    file: string,
    contentType: string,
    suffix = "",
    signal?: AbortSignal,
): Promise<{ path: string; url: string }> {
    throwIfAborted(signal);
    const ext = path.extname(file);
    const objectPath = `${userId}/worker/${kind}/${jobId}${suffix}${ext}`;
    const body = await fs.promises.readFile(file);
    throwIfAborted(signal);
    const { error } = await deps.db.storage
        .from(deps.config.mediaBucket)
        .upload(objectPath, body, { contentType, upsert: true });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    const { data } = deps.db.storage.from(deps.config.mediaBucket).getPublicUrl(objectPath);
    return { path: objectPath, url: data.publicUrl };
}
