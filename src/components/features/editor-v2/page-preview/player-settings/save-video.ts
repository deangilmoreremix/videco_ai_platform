import { supabase } from "src/services";

/**
 * Update the owner's video row. Throws on a database error, and when no row
 * was updated (RLS hides rows the user doesn't own, which Supabase reports
 * as success with 0 rows).
 */
export async function updateVideoRow(
    videoId: string | undefined,
    patch: Record<string, unknown>,
): Promise<void> {
    if (!videoId) throw new Error("No video is open.");
    const { data, error } = await supabase
        .from("videos")
        .update(patch)
        .eq("id", videoId)
        .select("id");
    if (error) throw error;
    if (!data || data.length === 0) {
        throw new Error("The video wasn't saved (not found or not yours).");
    }
}
