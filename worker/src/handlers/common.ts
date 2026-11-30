import fs from "node:fs";
import { PermanentJobError } from "../jobs";
import { probeAllowed, transcodeToMp4, type ProbeResult } from "../media/ffmpeg";
import { fetchInput, throwIfAborted, type Deps } from "../services";
import type { TempDir } from "../tempdir";

/** Largest side for renders; H.264 needs even dimensions. */
export function evenDimensions(width: number, height: number, maxSide = 1920) {
    const w0 = Math.max(2, width || 1280);
    const h0 = Math.max(2, height || 720);
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
    return { width: even(w0), height: even(h0) };
}

/**
 * Download a video and return a local MP4 with a known duration. Anything
 * that is not already MP4/MOV with a duration (e.g. MediaRecorder WebM) is
 * transcoded first.
 */
export function assertMaxDuration(durationSec: number | null, maxSec: number, what: string): void {
    if (durationSec !== null && durationSec > maxSec) {
        throw new PermanentJobError(`${what} is ${Math.round(durationSec)} s long (max ${maxSec} s)`);
    }
}

export async function fetchVideoAsMp4(
    deps: Deps,
    url: string,
    tmp: TempDir,
    name: string,
    opts: { userId: string; signal: AbortSignal; maxSec: number; maxBytes?: number },
): Promise<{ file: string; probe: ProbeResult }> {
    const { signal } = opts;
    const raw = tmp.file(`${name}.src`);
    await fetchInput(deps, url, raw, { userId: opts.userId, signal, maxBytes: opts.maxBytes });
    const p = await probeAllowed(raw, { signal });
    if (!p.hasVideo) throw new PermanentJobError("The file has no video stream");
    // Header durations are checked before any transcode (cost); files without
    // one (MediaRecorder WebM) are checked again after it.
    assertMaxDuration(p.durationSec, opts.maxSec, "The video");
    const mp4 = tmp.file(`${name}.mp4`);
    if (p.demuxer === "mov" && p.durationSec) {
        await fs.promises.rename(raw, mp4);
        return { file: mp4, probe: p };
    }
    // -t bounds the work even when the header has no duration.
    await transcodeToMp4(raw, mp4, { demuxer: p.demuxer, hasAudio: p.hasAudio, signal, maxSec: opts.maxSec + 1 });
    await fs.promises.rm(raw, { force: true });
    const out = await probeAllowed(mp4, { signal });
    if (!out.durationSec) throw new PermanentJobError("Could not determine the video duration");
    assertMaxDuration(out.durationSec, opts.maxSec, "The video");
    return { file: mp4, probe: out };
}

/** jobs.payload of a failed job, without trusting it (onFinalFailure). */
export function rawPayload(payload: unknown): Record<string, unknown> {
    return payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
}

export const isBigintId = (v: unknown): v is string | number =>
    (typeof v === "number" && Number.isInteger(v) && v > 0) ||
    (typeof v === "string" && /^[1-9][0-9]{0,18}$/.test(v));

export const isUuid = (v: unknown): v is string =>
    typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Merge keys into a jsonb column of an owned row (read-modify-write). */
export async function mergeJsonColumn(
    deps: Deps,
    table: "leads" | "ai_videos",
    column: "data" | "contact",
    id: string,
    userId: string,
    patch: Record<string, unknown>,
    signal?: AbortSignal,
): Promise<void> {
    throwIfAborted(signal);
    const { data, error } = await deps.db.from(table).select(column).eq("id", id).eq("user_id", userId).maybeSingle();
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    if (!data) return;
    throwIfAborted(signal);
    const current = ((data as Record<string, unknown>)[column] ?? {}) as Record<string, unknown>;
    const { error: upErr } = await deps.db
        .from(table)
        .update({ [column]: { ...current, ...patch } })
        .eq("id", id)
        .eq("user_id", userId);
    if (upErr) throw new Error(`${table} update failed: ${upErr.message}`);
}
