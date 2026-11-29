/**
 * @jest-environment node
 */
import {
    OpenverseError,
    buildAttribution,
    formatLicense,
    formatWait,
    mapOpenverseImage,
    openverseErrorMessage,
    openverseSearchUrl,
    searchOpenverseImages,
} from "src/lib/openverse";

const raw = {
    id: "abc-123",
    title: "Mountain lake ",
    url: "https://live.staticflickr.com/1/full.jpg",
    thumbnail: "https://api.openverse.org/v1/images/abc-123/thumb/",
    creator: "Jane Doe",
    license: "by-sa",
    license_version: "2.0",
    license_url: "https://creativecommons.org/licenses/by-sa/2.0/",
    foreign_landing_url: "https://www.flickr.com/photos/x/1",
    attribution: null,
    width: 1024,
    height: 768,
};

const response = (status: number, body: unknown, headers = {}) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        headers: new Headers(headers),
        json: async () => body,
    } as unknown as Response);

describe("mapping", () => {
    it("formats licenses", () => {
        expect(formatLicense("by-sa", "2.0")).toBe("CC BY-SA 2.0");
        expect(formatLicense("cc0", "1.0")).toBe("CC0 1.0");
        expect(formatLicense("pdm")).toBe("Public Domain Mark");
        expect(formatLicense("")).toBe("an open license");
    });
    it("maps a result and builds attribution when the API omits it", () => {
        expect(mapOpenverseImage(raw)).toEqual({
            id: "abc-123",
            url: raw.url,
            thumbnail: raw.thumbnail,
            title: "Mountain lake",
            creator: "Jane Doe",
            license: "CC BY-SA 2.0",
            license_url: raw.license_url,
            foreign_landing_url: raw.foreign_landing_url,
            attribution:
                '"Mountain lake" by Jane Doe is licensed under CC BY-SA 2.0. https://www.flickr.com/photos/x/1 ; https://creativecommons.org/licenses/by-sa/2.0/',
            width: 1024,
            height: 768,
        });
    });
    it("prefers the API attribution and fills defaults", () => {
        const m = mapOpenverseImage({
            id: "z",
            url: "https://x/y.jpg",
            attribution: "API credit",
        });
        expect(m.attribution).toBe("API credit");
        expect(m.title).toBe("Untitled");
        expect(m.creator).toBe("Unknown");
        expect(m.thumbnail).toBe(
            "https://api.openverse.org/v1/images/z/thumb/",
        );
        expect(m.license_url).toBe("");
    });
    it("only keeps http(s) URLs", () => {
        expect(
            mapOpenverseImage({ ...raw, url: "javascript:alert(1)" }),
        ).toBeNull();
        expect(mapOpenverseImage({ ...raw, url: "/relative.jpg" })).toBeNull();
        const m = mapOpenverseImage({
            ...raw,
            thumbnail: "data:image/png;base64,AAAA",
            license_url: "javascript:alert(1)",
            foreign_landing_url: "vbscript:x",
        });
        expect(m.thumbnail).toBe(
            "https://api.openverse.org/v1/images/abc-123/thumb/",
        );
        expect(m.license_url).toBe("");
        expect(m.foreign_landing_url).toBe("");
        expect(m.attribution).toBe(
            '"Mountain lake" by Jane Doe is licensed under CC BY-SA 2.0.',
        );
    });
    it("drops results without id or url", () => {
        expect(mapOpenverseImage({ id: "a" })).toBeNull();
        expect(mapOpenverseImage({ url: "u" })).toBeNull();
    });
    it("uses 'marked with' for public domain", () => {
        expect(
            buildAttribution({ license: "cc0", license_version: "1.0" }),
        ).toBe("This image is marked with CC0 1.0.");
    });
});

describe("searchOpenverseImages", () => {
    it("builds the documented URL", () => {
        expect(openverseSearchUrl(" red car ", { page: 2 })).toBe(
            "https://api.openverse.org/v1/images/?q=red+car&license_type=commercial&page_size=20&page=2",
        );
    });
    it("calls fetch and maps results", async () => {
        const fetchImpl = jest.fn(async () =>
            response(200, {
                result_count: 41,
                page_count: 3,
                page: 1,
                results: [raw, { id: "bad" }],
            }),
        );
        const out = await searchOpenverseImages("lake", {
            fetchImpl: fetchImpl as unknown as typeof fetch,
        });
        expect(fetchImpl).toHaveBeenCalledWith(
            "https://api.openverse.org/v1/images/?q=lake&license_type=commercial&page_size=20&page=1",
            expect.objectContaining({
                headers: { Accept: "application/json" },
            }),
        );
        expect(out.results).toHaveLength(1);
        expect(out.results[0].license).toBe("CC BY-SA 2.0");
        expect(out).toMatchObject({ page: 1, pageCount: 3, resultCount: 41 });
    });
    it("uses global fetch by default and skips empty queries", async () => {
        const spy = jest
            .spyOn(global, "fetch")
            .mockResolvedValue(response(200, { results: [] }));
        expect((await searchOpenverseImages("  ")).results).toEqual([]);
        expect(spy).not.toHaveBeenCalled();
        await searchOpenverseImages("x");
        expect(spy).toHaveBeenCalledTimes(1);
        spy.mockRestore();
    });
    it("reports 429 with Retry-After", async () => {
        const fetchImpl = async () =>
            response(429, {}, { "Retry-After": "30" });
        const err = await searchOpenverseImages("x", {
            fetchImpl: fetchImpl as unknown as typeof fetch,
        }).catch((e) => e);
        expect(err).toBeInstanceOf(OpenverseError);
        expect(err.code).toBe("rate_limited");
        expect(err.retryAfter).toBe(30);
        expect(openverseErrorMessage(err)).toBe(
            "Openverse is limiting requests right now. Try again in 30 s.",
        );
    });
    it("times out slow responses", async () => {
        const hang = (_u: string, init: RequestInit) =>
            new Promise<Response>((_, reject) =>
                init.signal.addEventListener("abort", () =>
                    reject(new Error("aborted")),
                ),
            );
        const err = await searchOpenverseImages("x", {
            fetchImpl: hang as unknown as typeof fetch,
            timeoutMs: 20,
        }).catch((e) => e);
        expect(err.code).toBe("timeout");
        expect(openverseErrorMessage(err)).toMatch(/too long/);
    });
    it("reports caller aborts as aborted, not timeout", async () => {
        const ctrl = new AbortController();
        const hang = (_u: string, init: RequestInit) =>
            new Promise<Response>((_, reject) =>
                init.signal.addEventListener("abort", () =>
                    reject(new Error("aborted")),
                ),
            );
        const p = searchOpenverseImages("x", {
            fetchImpl: hang as unknown as typeof fetch,
            signal: ctrl.signal,
        });
        ctrl.abort();
        await expect(p).rejects.toMatchObject({ code: "aborted" });
    });
    it("formats long waits readably", () => {
        expect(formatWait(30)).toBe("30 s");
        expect(formatWait(600)).toBe("10 min");
        expect(formatWait(62377)).toBe("about 17 h");
    });
    it("reports network, HTTP and malformed responses", async () => {
        const fail = async () => {
            throw new TypeError("Failed to fetch");
        };
        await expect(
            searchOpenverseImages("x", {
                fetchImpl: fail as unknown as typeof fetch,
            }),
        ).rejects.toMatchObject({ code: "network" });
        await expect(
            searchOpenverseImages("x", {
                fetchImpl: (async () =>
                    response(500, {})) as unknown as typeof fetch,
            }),
        ).rejects.toMatchObject({ code: "http", status: 500 });
        await expect(
            searchOpenverseImages("x", {
                fetchImpl: (async () =>
                    response(200, { nope: 1 })) as unknown as typeof fetch,
            }),
        ).rejects.toMatchObject({ code: "invalid_response" });
    });
});
