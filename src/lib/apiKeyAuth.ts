/**
 * API-key authentication for the public integration API (/api/v1/*).
 * Server-only: uses the service-role key, never import from the browser.
 *
 * A key is accepted from (in order) `Authorization: Bearer <key>`,
 * `x-api-key: <key>`, or `api_key` in the JSON body (the upstream format).
 * Only its SHA-256 hash is stored (see migration 20261205_videco_api_keys).
 */
import { createHash } from "crypto";
import type { NextApiRequest } from "next";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// New keys are `api_<64 hex>_videco.io`; older generated keys used other
// characters, so the check stays loose (the hash lookup is what matters).
export const API_KEY_PATTERN = /^api_[A-Za-z0-9-]{16,128}_videco\.io$/;

export type ApiKeyOwner = { userId: string; tenantId: string | null };

export class ApiAuthError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = "ApiAuthError";
        this.status = status;
        // Keep `instanceof` working when compiled to ES5.
        Object.setPrototypeOf(this, ApiAuthError.prototype);
    }
}

let client: SupabaseClient | null = null;

/** Service-role client, created on first use (server env only). */
export function serverSupabase(): SupabaseClient {
    if (client) return client;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) {
        throw new ApiAuthError(500, "Server is not configured");
    }
    client = createClient(url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
    });
    return client;
}

export const hashApiKey = (key: string) =>
    createHash("sha256").update(key).digest("hex");

/** The key sent with a request, or null. */
export function readApiKey(req: NextApiRequest): string | null {
    const auth = req.headers.authorization;
    if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) {
        return auth.replace(/^Bearer\s+/i, "").trim() || null;
    }
    const header = req.headers["x-api-key"];
    if (typeof header === "string" && header.trim()) return header.trim();
    const body = req.body as { api_key?: unknown } | undefined;
    if (body && typeof body.api_key === "string" && body.api_key.trim()) {
        return body.api_key.trim();
    }
    return null;
}

/** Resolves the key's owner, or throws ApiAuthError(401). */
export async function authenticateApiKey(
    req: NextApiRequest,
    supabase: SupabaseClient = serverSupabase(),
): Promise<ApiKeyOwner> {
    const key = readApiKey(req);
    if (!key) throw new ApiAuthError(401, "API key is missing");
    // One message for every bad key, so callers learn nothing about which
    // keys exist.
    if (!API_KEY_PATTERN.test(key)) {
        throw new ApiAuthError(401, "Invalid API key");
    }
    const { data, error } = await supabase
        .from("apikey")
        .select("id, user_id, tenant_id")
        .eq("key_hash", hashApiKey(key))
        .is("revoked_at", null)
        .maybeSingle();
    if (error) throw new ApiAuthError(500, "Could not check the API key");
    if (!data) throw new ApiAuthError(401, "Invalid API key");

    // Best effort: a failed timestamp update never blocks the request.
    await supabase
        .from("apikey")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", data.id)
        .then(
            () => undefined,
            () => undefined,
        );

    return { userId: data.user_id, tenantId: data.tenant_id ?? null };
}
