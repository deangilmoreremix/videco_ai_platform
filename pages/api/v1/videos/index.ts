/**
 * GET|POST /api/v1/videos: the key owner's videos, newest first.
 * Optional `since` (ISO date), `limit` (1-100, default 50) and `page`
 * (0-based). `X-Has-More: true` means request the next page.
 */
import {
    pageLimit,
    pageRange,
    sendPage,
    sinceParam,
    withApiKey,
} from "src/lib/publicApi";

export default withApiKey(async (req, res, { userId, supabase }) => {
    const since = sinceParam(req);
    const limit = pageLimit(req);
    const { from, to } = pageRange(req, limit);
    let query = supabase
        .from("videos")
        .select(
            "id, name, campaign_name, url, status, media_status, type, created_at",
        )
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
    if (since) query = query.gt("created_at", since);
    const { data, error } = await query;
    if (error) throw error;
    sendPage(res, data, limit);
});
