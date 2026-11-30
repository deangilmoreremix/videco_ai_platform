import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { downloadToFile, TooLargeError } from "../src/download";
import {
    assertPublicUrl,
    checkUrlSyntax,
    DEFAULT_PORTS,
    isBlockedIp,
    resolvePublic,
    SsrfError,
    type SsrfPolicy,
} from "../src/ssrf";

const fakeDns = (map: Record<string, string[]>): SsrfPolicy => ({
    allowedPorts: DEFAULT_PORTS,
    resolve: async (h) => {
        if (!map[h]) throw new Error("ENOTFOUND");
        return map[h];
    },
});

describe("isBlockedIp", () => {
    it.each([
        "127.0.0.1", "127.255.0.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
        "169.254.169.254", "169.254.0.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
        "198.18.0.1", "192.0.2.5",
        "::1", "::", "fe80::1", "fc00::1", "fd00:ec2::254", "ff02::1",
        "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "::ffff:10.0.0.1",
        "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::1", "2001:db8::1", "fe80::1%eth0",
        "not-an-ip",
    ])("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

    it.each(["8.8.8.8", "1.1.1.1", "104.16.0.1", "172.32.0.1", "2606:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8"])(
        "allows %s",
        (ip) => expect(isBlockedIp(ip)).toBe(false),
    );
});

describe("URL checks", () => {
    it("allows only http(s) on standard ports, without credentials", () => {
        expect(() => checkUrlSyntax("file:///etc/passwd")).toThrow(SsrfError);
        expect(() => checkUrlSyntax("gopher://example.com/")).toThrow(SsrfError);
        expect(() => checkUrlSyntax("ftp://example.com/")).toThrow(SsrfError);
        expect(() => checkUrlSyntax("http://user:pw@example.com/")).toThrow(/Credentials/);
        expect(() => checkUrlSyntax("http://example.com:22/")).toThrow(/Port 22/);
        expect(() => checkUrlSyntax("https://example.com:8443/x")).not.toThrow();
    });

    it("blocks internal names and literal addresses without DNS", () => {
        for (const u of [
            "http://localhost/",
            "http://foo.localhost/",
            "http://metadata.google.internal/",
            "http://printer.local/",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://2130706433/", // 127.0.0.1 as a decimal integer (URL normalises it)
            "http://0x7f.1/",
        ]) {
            expect(() => checkUrlSyntax(u), u).toThrow(SsrfError);
        }
    });

    it("requires every resolved address to be public", async () => {
        const policy = fakeDns({
            "good.example": ["93.184.216.34"],
            "rebind.example": ["93.184.216.34", "127.0.0.1"],
            "meta.example": ["169.254.169.254"],
            "v6.example": ["::ffff:10.0.0.5"],
        });
        await expect(assertPublicUrl("https://good.example/x", policy)).resolves.toBeInstanceOf(URL);
        await expect(assertPublicUrl("https://rebind.example/", policy)).rejects.toThrow(/blocked address/);
        await expect(assertPublicUrl("https://meta.example/", policy)).rejects.toThrow(SsrfError);
        await expect(assertPublicUrl("https://v6.example/", policy)).rejects.toThrow(SsrfError);
        await expect(resolvePublic("nx.example", policy)).rejects.toThrow(/resolve/);
    });
});

describe("downloadToFile (guarded, real sockets)", () => {
    let server: http.Server;
    let port: number;
    let dir: string;
    beforeAll(async () => {
        dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "videco-dl-test-"));
        server = http.createServer((req, res) => {
            if (req.url === "/ok") return res.end("hello");
            if (req.url === "/big") return res.end(Buffer.alloc(5000));
            if (req.url === "/redirect-internal") {
                res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
                return res.end();
            }
            if (req.url === "/redirect-loopback-name") {
                res.writeHead(302, { location: `http://localhost:${port}/ok` });
                return res.end();
            }
            if (req.url === "/404") {
                res.writeHead(404);
                return res.end();
            }
            res.end();
        });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
        port = (server.address() as { port: number }).port;
    });
    afterAll(async () => {
        server.close();
        await fs.promises.rm(dir, { recursive: true, force: true });
    });

    const testPolicy = (): SsrfPolicy => ({
        allowedPorts: new Set([port]),
        // Only the test server's exact address is let through.
        allowAddresses: new Set(["127.0.0.1"]),
    });

    it("refuses loopback with the production policy (at connect time too)", async () => {
        await expect(
            downloadToFile(`http://127.0.0.1:${port}/ok`, path.join(dir, "a"), {
                maxBytes: 1000,
                timeoutMs: 2000,
                policy: { allowedPorts: new Set([port]) },
            }),
        ).rejects.toThrow(SsrfError);
    });

    it("downloads when allowed, caps size, re-checks redirects", async () => {
        const res = await downloadToFile(`http://127.0.0.1:${port}/ok`, path.join(dir, "b"), {
            maxBytes: 1000,
            timeoutMs: 2000,
            policy: testPolicy(),
        });
        expect(res.bytes).toBe(5);
        expect(await fs.promises.readFile(path.join(dir, "b"), "utf8")).toBe("hello");

        await expect(
            downloadToFile(`http://127.0.0.1:${port}/big`, path.join(dir, "c"), { maxBytes: 1000, timeoutMs: 2000, policy: testPolicy() }),
        ).rejects.toBeInstanceOf(TooLargeError);
        expect(fs.existsSync(path.join(dir, "c"))).toBe(false);

        await expect(
            downloadToFile(`http://127.0.0.1:${port}/redirect-internal`, path.join(dir, "d"), {
                maxBytes: 1000,
                timeoutMs: 2000,
                policy: { ...testPolicy(), allowedPorts: new Set([port, 80]) },
            }),
        ).rejects.toThrow(SsrfError);
        await expect(
            downloadToFile(`http://127.0.0.1:${port}/redirect-loopback-name`, path.join(dir, "e"), {
                maxBytes: 1000,
                timeoutMs: 2000,
                policy: testPolicy(),
            }),
        ).rejects.toThrow(SsrfError);
        await expect(
            downloadToFile(`http://127.0.0.1:${port}/404`, path.join(dir, "f"), { maxBytes: 1000, timeoutMs: 2000, policy: testPolicy() }),
        ).rejects.toMatchObject({ permanent: true });
    });

    it("checks DNS inside the connect lookup (rebinding)", async () => {
        let calls = 0;
        // First answer public, later answers loopback: a pre-check alone would pass.
        const policy: SsrfPolicy = {
            allowedPorts: new Set([port]),
            resolve: async () => (calls++ === 0 ? ["93.184.216.34"] : ["127.0.0.1"]),
        };
        await expect(assertPublicUrl(`http://rebind.test:${port}/ok`, policy)).resolves.toBeTruthy();
        await expect(
            downloadToFile(`http://rebind.test:${port}/ok`, path.join(dir, "g"), { maxBytes: 1000, timeoutMs: 2000, policy }),
        ).rejects.toThrow(SsrfError);
    });
});
