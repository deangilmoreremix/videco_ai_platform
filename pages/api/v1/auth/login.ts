/**
 * POST /api/v1/auth/login: checks an API key (Zapier's "test connection").
 * Returns the key owner's id; 401 for a missing, unknown or revoked key.
 */
import { withApiKey } from "src/lib/publicApi";

export default withApiKey(
    async (_req, res, { userId }) => {
        res.status(200).json({ ok: true, user_id: userId });
    },
    ["GET", "POST"],
);
