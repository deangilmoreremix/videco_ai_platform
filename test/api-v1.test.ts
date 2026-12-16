/**
 * @jest-environment node
 */
import type { NextApiRequest, NextApiResponse } from "next";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
    API_KEY_PATTERN,
    authenticateApiKey,
    hashApiKey,
    readApiKey,
} from "src/lib/apiKeyAuth";

// A chainable stand-in for the Supabase query builder. Every call is
// recorded; awaiting the chain (or maybeSingle) resolves to the table's
// canned result.
type Call = { table: string; method: string; args: unknown[] };
function fakeSupabase(results: Record<string, unknown>) {
    const calls: Call[] = [];
    const from = (table: string) => {
        const chain: Record<string, unknown> = {};
        const result = () =>
            Promise.resolve(results[table] ?? { data: null, error: null });
        for (const method of [
            "select",
            "eq",
            "is",
            "gt",
            "order",
            "limit",
            "range",
            "update",
        ]) {
            chain[method] = (...args: unknown[]) => {
                calls.push({ table, method, args });
                return chain;
            };
        }
        chain.maybeSingle = () => {
            calls.push({ table, method: "maybeSingle", args: [] });
            return result();
        };
        chain.then = (
            ok: (v: unknown) => unknown,
            err?: (e: unknown) => unknown,
        ) => result().then(ok, err);
        return chain;
    };
    return { client: { from } as unknown as SupabaseClient, calls };
}

const KEY = `api_${"a1".repeat(32)}_videco.io`;
const req = (over: Partial<NextApiRequest> = {}) =>
    ({
        method: "GET",
        headers: {},
        query: {},
        body: undefined,
        ...over,
    } as NextApiRequest);

function fakeRes() {
    const res = {
        statusCode: 200,
        body: undefined as unknown,
        headers: {} as Record<string, string>,
        status(code: number) {
            res.statusCode = code;
            return res;
        },
        json(body: unknown) {
            res.body = body;
            return res;
        },
        setHeader(name: string, value: string) {
            res.headers[name] = value;
        },
    };
    return res;
}

describe("readApiKey", () => {
    it("reads a Bearer header, then x-api-key, then body.api_key", () => {
        expect(
            readApiKey(req({ headers: { authorization: `Bearer ${KEY}` } })),
        ).toBe(KEY);
        expect(readApiKey(req({ headers: { "x-api-key": KEY } }))).toBe(KEY);
        expect(readApiKey(req({ body: { api_key: KEY } }))).toBe(KEY);
        expect(readApiKey(req())).toBeNull();
    });
});

describe("API_KEY_PATTERN", () => {
    it("accepts the format the api function generates", () => {
        // supabase/functions/api/index.ts newApiKey(): api_<64 hex>_videco.io
        expect(API_KEY_PATTERN.test(KEY)).toBe(true);
        expect(API_KEY_PATTERN.test("api__videco.io")).toBe(false);
    });
});

describe("authenticateApiKey", () => {
    it("rejects a missing or malformed key without a lookup", async () => {
        const { client, calls } = fakeSupabase({});
        await expect(authenticateApiKey(req(), client)).rejects.toMatchObject({
            status: 401,
            message: "API key is missing",
        });
        await expect(
            authenticateApiKey(req({ body: { api_key: "nope" } }), client),
        ).rejects.toMatchObject({ status: 401, message: "Invalid API key" });
        expect(calls).toHaveLength(0);
    });

    it("looks up the hash of an active key, never the key itself", async () => {
        const { client, calls } = fakeSupabase({
            apikey: { data: null, error: null },
        });
        await expect(
            authenticateApiKey(req({ body: { api_key: KEY } }), client),
        ).rejects.toMatchObject({ status: 401, message: "Invalid API key" });
        expect(calls).toContainEqual({
            table: "apikey",
            method: "eq",
            args: ["key_hash", hashApiKey(KEY)],
        });
        expect(calls).toContainEqual({
            table: "apikey",
            method: "is",
            args: ["revoked_at", null],
        });
        expect(JSON.stringify(calls)).not.toContain(KEY);
    });

    it("returns the owner and records the use", async () => {
        const { client, calls } = fakeSupabase({
            apikey: {
                data: { id: "k1", user_id: "u1", tenant_id: "t1" },
                error: null,
            },
        });
        await expect(
            authenticateApiKey(
                req({ headers: { authorization: `Bearer ${KEY}` } }),
                client,
            ),
        ).resolves.toEqual({ userId: "u1", tenantId: "t1" });
        expect(calls.some((c) => c.method === "update")).toBe(true);
    });
});

describe("public /api/v1 routes", () => {
    const owner = { data: { id: "k1", user_id: "u1", tenant_id: "t1" } };
    let fake: ReturnType<typeof fakeSupabase>;

    beforeEach(() => {
        jest.resetModules();
    });

    async function load(path: string, results: Record<string, unknown>) {
        fake = fakeSupabase(results);
        jest.doMock("src/lib/apiKeyAuth", () => ({
            ...jest.requireActual("src/lib/apiKeyAuth"),
            serverSupabase: () => fake.client,
        }));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(path).default as (
            req: NextApiRequest,
            res: NextApiResponse,
        ) => Promise<void>;
    }

    it("login answers 401 without a key and the owner id with one", async () => {
        const handler = await load("../pages/api/v1/auth/login", {
            apikey: owner,
        });
        const denied = fakeRes();
        await handler(req({ method: "POST" }), denied as never);
        expect(denied.statusCode).toBe(401);

        const ok = fakeRes();
        await handler(
            req({ method: "POST", body: { api_key: KEY } }),
            ok as never,
        );
        expect(ok.statusCode).toBe(200);
        expect(ok.body).toEqual({ ok: true, user_id: "u1" });
    });

    it("leads are scoped to the key's owner, with since and a capped limit", async () => {
        const handler = await load("../pages/api/v1/leads", {
            apikey: owner,
            leads: { data: [{ id: "l1" }], error: null },
        });
        const res = fakeRes();
        await handler(
            req({
                headers: { "x-api-key": KEY },
                query: { since: "2026-12-01T00:00:00Z", limit: "500" },
            }),
            res as never,
        );
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual([{ id: "l1" }]);
        const leadCalls = fake.calls.filter((c) => c.table === "leads");
        expect(leadCalls).toContainEqual({
            table: "leads",
            method: "eq",
            args: ["user_id", "u1"],
        });
        expect(leadCalls).toContainEqual({
            table: "leads",
            method: "gt",
            args: ["created_at", "2026-12-01T00:00:00.000Z"],
        });
        // limit 500 is capped to 100: the first page is rows 0-99.
        expect(leadCalls).toContainEqual({
            table: "leads",
            method: "range",
            args: [0, 99],
        });
        expect(res.headers["X-Has-More"]).toBe("false");
    });

    it("pages through leads and flags a full page", async () => {
        const handler = await load("../pages/api/v1/leads", {
            apikey: owner,
            leads: { data: [{ id: "l1" }, { id: "l2" }], error: null },
        });
        const res = fakeRes();
        await handler(
            req({
                headers: { "x-api-key": KEY },
                query: { limit: "2", page: "3" },
            }),
            res as never,
        );
        expect(fake.calls).toContainEqual({
            table: "leads",
            method: "range",
            args: [6, 7],
        });
        expect(res.headers["X-Has-More"]).toBe("true");
    });

    it("rejects a bad since, and methods other than GET/POST", async () => {
        const handler = await load("../pages/api/v1/videos", {
            apikey: owner,
            videos: { data: [], error: null },
        });
        const bad = fakeRes();
        await handler(
            req({ headers: { "x-api-key": KEY }, query: { since: "soon" } }),
            bad as never,
        );
        expect(bad.statusCode).toBe(400);

        const wrong = fakeRes();
        await handler(req({ method: "DELETE" }), wrong as never);
        expect(wrong.statusCode).toBe(405);
        expect(wrong.headers.Allow).toBe("GET, POST");
    });

    it("videos are scoped to the key's owner", async () => {
        const handler = await load("../pages/api/v1/videos", {
            apikey: owner,
            videos: { data: [{ id: 7 }], error: null },
        });
        const res = fakeRes();
        await handler(req({ body: { api_key: KEY } }), res as never);
        expect(res.statusCode).toBe(200);
        expect(fake.calls).toContainEqual({
            table: "videos",
            method: "eq",
            args: ["user_id", "u1"],
        });
    });
});
