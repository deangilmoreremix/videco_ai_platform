/**
 * GET|POST /api/v1/leads: the key owner's leads, newest first.
 * Optional `since` (ISO date, only newer leads) and `limit` (1-100, default
 * 50). Shaped for Zapier polling triggers: each lead has a stable `id`.
 */
import { pageLimit, sinceParam, withApiKey } from "src/lib/publicApi";

export default withApiKey(async (req, res, { userId, supabase }) => {
    const since = sinceParam(req);
    let query = supabase
        .from("leads")
        .select("id, video_id, name, email, phone, message, data, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(pageLimit(req));
    if (since) query = query.gt("created_at", since);
    const { data, error } = await query;
    if (error) throw error;
    res.status(200).json(data ?? []);
});
