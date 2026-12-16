/**
 * GET|POST /api/v1/leads: the key owner's leads, newest first.
 * Optional `since` (ISO date, only newer leads), `limit` (1-100, default 50)
 * and `page` (0-based). `X-Has-More: true` means request the next page.
 * Shaped for Zapier polling triggers: each lead has a stable `id`.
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
        .from("leads")
        .select("id, video_id, name, email, phone, message, data, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
    if (since) query = query.gt("created_at", since);
    const { data, error } = await query;
    if (error) throw error;
    sendPage(res, data, limit);
});
