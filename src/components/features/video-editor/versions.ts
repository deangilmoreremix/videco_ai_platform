/**
 * Saving an exported edit onto the videos row, and reverting it.
 *
 * An export only changes videos.final_url (videos.url stays the raw source
 * recording), plus captions / show_captions. The version it replaces is
 * pushed onto previous_urls (migration 20261201_videco_video_versions.sql),
 * newest last, with a snapshot of its captions.
 *
 * Entries have a kind:
 * - "edit":   a version replaced by an export. Revert restores the newest one.
 * - "undone": a version replaced by a revert. Kept so nothing is lost (a
 *             later redo can use it); revert skips it.
 *
 * Every write re-reads the row first and is guarded on final_url (optimistic
 * concurrency), so a change made in another tab is never overwritten.
 */
import { supabase } from "src/services";

export type VideoVersion = {
    url: string | null;
    final_url: string | null;
    show_captions: boolean | null;
    /** Raw videos.captions of that version; absent on old entries. */
    captions?: unknown;
    replaced_at: string;
    kind?: "edit" | "undone";
};

export type VideoRowForEditor = {
    videoId: string;
    url: string | null;
    final_url: string | null;
    captions: unknown;
    show_captions: boolean | null;
    previous_urls: VideoVersion[] | null;
    /** False when the previous_urls column is missing (migration not applied). */
    versionsAvailable: boolean;
};

export class VideoChangedElsewhereError extends Error {
    constructor() {
        super(
            "This video was changed elsewhere (another tab or editor). Close and reopen the editor to load the latest version.",
        );
    }
}

/** The file the player shows. */
export const currentFile = (
    row: Pick<VideoRowForEditor, "url" | "final_url">,
) => row.final_url || row.url || null;

const isMissingColumn = (err: { message?: string; code?: string } | null) =>
    !!err &&
    (err.code === "42703" ||
        err.code === "PGRST204" ||
        /previous_urls/.test(err.message || ""));

export async function loadVideoRow(
    videoId: string,
): Promise<VideoRowForEditor | null> {
    const full = await supabase
        .from("videos")
        .select("url, final_url, captions, show_captions, previous_urls")
        .eq("id", videoId)
        .maybeSingle();
    if (!full.error) {
        if (!full.data) return null;
        return {
            videoId,
            url: full.data.url ?? null,
            final_url: full.data.final_url ?? null,
            captions: full.data.captions ?? null,
            show_captions: full.data.show_captions ?? null,
            previous_urls: Array.isArray(full.data.previous_urls)
                ? full.data.previous_urls
                : [],
            versionsAvailable: true,
        };
    }
    if (!isMissingColumn(full.error)) throw full.error;
    const basic = await supabase
        .from("videos")
        .select("url, final_url, captions, show_captions")
        .eq("id", videoId)
        .maybeSingle();
    if (basic.error) throw basic.error;
    if (!basic.data) return null;
    return {
        videoId,
        url: basic.data.url ?? null,
        final_url: basic.data.final_url ?? null,
        captions: basic.data.captions ?? null,
        show_captions: basic.data.show_captions ?? null,
        previous_urls: null,
        versionsAvailable: false,
    };
}

/** Re-read the row and make sure it is still the version the editor loaded. */
async function reloadUnchanged(
    row: VideoRowForEditor,
): Promise<VideoRowForEditor> {
    const fresh = await loadVideoRow(row.videoId);
    if (
        !fresh ||
        currentFile(fresh) !== currentFile(row) ||
        JSON.stringify(fresh.captions ?? null) !==
            JSON.stringify(row.captions ?? null)
    ) {
        throw new VideoChangedElsewhereError();
    }
    return fresh;
}

/** Update exactly one row, only if final_url is still `expectedFinalUrl`. */
async function guardedUpdate(
    videoId: string,
    expectedFinalUrl: string | null,
    update: Record<string, unknown>,
): Promise<void> {
    const base = supabase.from("videos").update(update).eq("id", videoId);
    const guarded =
        expectedFinalUrl === null
            ? base.is("final_url", null)
            : base.eq("final_url", expectedFinalUrl);
    const { data, error } = await guarded.select("id");
    if (error) throw error;
    if (!data || data.length !== 1) throw new VideoChangedElsewhereError();
}

const snapshot = (
    row: VideoRowForEditor,
    kind: VideoVersion["kind"],
): VideoVersion => ({
    url: row.url,
    final_url: row.final_url,
    show_captions: row.show_captions,
    captions: row.captions ?? null,
    replaced_at: new Date().toISOString(),
    kind,
});

/**
 * Point final_url at the exported file. `captions` are the captions re-timed
 * to the new file (null to clear, e.g. when they were burned in);
 * `showCaptions` undefined keeps the current value.
 */
export async function saveEditedVersion(
    row: VideoRowForEditor,
    newFinalUrl: string,
    next: { captions: unknown; showCaptions?: boolean },
): Promise<VideoRowForEditor> {
    const fresh = await reloadUnchanged(row);
    const update: Record<string, unknown> = {
        final_url: newFinalUrl,
        captions: next.captions ?? null,
    };
    if (next.showCaptions !== undefined) {
        update.show_captions = next.showCaptions;
    }
    let previous = fresh.previous_urls;
    if (fresh.versionsAvailable) {
        previous = [...(fresh.previous_urls || []), snapshot(fresh, "edit")];
        update.previous_urls = previous;
    }
    await guardedUpdate(fresh.videoId, fresh.final_url, update);
    return {
        ...fresh,
        final_url: newFinalUrl,
        captions: next.captions ?? null,
        show_captions:
            next.showCaptions !== undefined
                ? next.showCaptions
                : fresh.show_captions,
        previous_urls: previous,
    };
}

/** Index of the version a revert would restore, or -1. */
export function revertTargetIndex(stack: VideoVersion[] | null): number {
    const list = stack || [];
    for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]?.kind !== "undone") return i;
    }
    return -1;
}

/**
 * Restore the newest replaced version. The version being replaced is kept
 * in previous_urls as an "undone" entry.
 */
export async function revertToPreviousVersion(
    row: VideoRowForEditor,
): Promise<VideoRowForEditor> {
    const fresh = await reloadUnchanged(row);
    if (!fresh.versionsAvailable) {
        throw new Error("Version history isn't enabled on this project.");
    }
    const stack = fresh.previous_urls || [];
    const idx = revertTargetIndex(stack);
    if (idx < 0) throw new Error("There is no previous version to restore.");
    const target = stack[idx];
    const rest = [
        ...stack.slice(0, idx),
        ...stack.slice(idx + 1),
        snapshot(fresh, "undone"),
    ];
    const update: Record<string, unknown> = {
        final_url: target.final_url ?? null,
        // Restore exactly what was there (null stays null).
        show_captions: target.show_captions ?? null,
        previous_urls: rest,
    };
    // Old entries have no captions snapshot: leave captions alone then.
    if ("captions" in target) update.captions = target.captions ?? null;
    await guardedUpdate(fresh.videoId, fresh.final_url, update);
    return {
        ...fresh,
        final_url: (update.final_url as string | null) ?? null,
        show_captions: (update.show_captions as boolean | null) ?? null,
        captions:
            "captions" in update ? update.captions ?? null : fresh.captions,
        previous_urls: rest,
    };
}
