/**
 * GET|POST /api/v1/videos: the key owner's videos, newest first.
 * Optional `since` (ISO date) and `limit` (1-100, default 50).
 */
import { pageLimit, sinceParam, withApiKey } from "src/lib/publicApi";

export default withApiKey(async (req, res, { userId, supabase }) => {
    const since = sinceParam(req);
    let query = supabase
        .from("videos")
        .select(
            "id, name, campaign_name, url, status, media_status, type, created_at",
        )
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(pageLimit(req));
    if (since) query = query.gt("created_at", since);
    const { data, error } = await query;
    if (error) throw error;
    res.status(200).json(data ?? []);
});
