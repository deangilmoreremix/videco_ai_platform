/**
 * Shared plumbing for the public integration API (/api/v1/*): method check,
 * API-key auth, list paging, and uniform JSON errors. Server-only.
 */
import type { NextApiRequest, NextApiResponse } from "next";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
    ApiAuthError,
    authenticateApiKey,
    serverSupabase,
    type ApiKeyOwner,
} from "src/lib/apiKeyAuth";

export type PublicApiContext = ApiKeyOwner & { supabase: SupabaseClient };

export const MAX_LIMIT = 100;

/** Reads a query or body value (Zapier sends GET query or POST JSON). */
export function param(req: NextApiRequest, name: string): string | undefined {
    const q = req.query?.[name];
    if (typeof q === "string" && q !== "") return q;
    const b = (req.body as Record<string, unknown> | undefined)?.[name];
    if (typeof b === "string" && b !== "") return b;
    if (typeof b === "number") return String(b);
    return undefined;
}

/** `limit` clamped to 1..MAX_LIMIT (default 50). */
export function pageLimit(req: NextApiRequest): number {
    const n = Number(param(req, "limit"));
    if (!Number.isFinite(n) || n < 1) return 50;
    return Math.min(Math.floor(n), MAX_LIMIT);
}

/** `page` (0-based) as a `.range()` window of `limit` rows. */
export function pageRange(
    req: NextApiRequest,
    limit: number,
): { from: number; to: number } {
    const n = Number(param(req, "page"));
    const page = Number.isInteger(n) && n > 0 ? n : 0;
    return { from: page * limit, to: page * limit + limit - 1 };
}

/** Sends a list page, flagging that a full page may have more after it. */
export function sendPage(
    res: NextApiResponse,
    rows: unknown[] | null,
    limit: number,
) {
    const list = rows ?? [];
    res.setHeader("X-Has-More", list.length >= limit ? "true" : "false");
    res.status(200).json(list);
}

/** `since` as an ISO timestamp, or throws 400 when it isn't a date. */
export function sinceParam(req: NextApiRequest): string | undefined {
    const raw = param(req, "since");
    if (!raw) return undefined;
    const t = Date.parse(raw);
    if (Number.isNaN(t)) {
        throw new ApiAuthError(400, "`since` must be an ISO date/time");
    }
    return new Date(t).toISOString();
}

export function withApiKey(
    handler: (
        req: NextApiRequest,
        res: NextApiResponse,
        ctx: PublicApiContext,
    ) => Promise<void>,
    methods: string[] = ["GET", "POST"],
) {
    return async (req: NextApiRequest, res: NextApiResponse) => {
        if (!methods.includes(req.method || "")) {
            res.setHeader("Allow", methods.join(", "));
            return res.status(405).json({ error: "Method not allowed" });
        }
        try {
            const supabase = serverSupabase();
            const owner = await authenticateApiKey(req, supabase);
            await handler(req, res, { ...owner, supabase });
        } catch (error) {
            if (error instanceof ApiAuthError) {
                return res.status(error.status).json({ error: error.message });
            }
            console.error("[api/v1]", error);
            return res.status(500).json({ error: "Something went wrong" });
        }
    };
}
