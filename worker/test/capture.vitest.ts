/**
 * Website capture with the real Playwright Chromium (PLAYWRIGHT_BROWSERS_PATH)
 * against a local server. The page embeds a "secret" from a second loopback
 * address that the policy does not allow: the guard proxy must stop it.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureWebsite } from "../src/capture/capture";
import { splitHostPort, startGuardProxy } from "../src/capture/guard-proxy";
import { sniffImage } from "../src/media/ffmpeg";
import { SsrfError, type SsrfPolicy } from "../src/ssrf";

const hasChromium = !!process.env.PLAYWRIGHT_BROWSERS_PATH || !!process.env.CAPTURE_CHROMIUM_EXECUTABLE;

describe("guard proxy helpers", () => {
    it("splits CONNECT authorities", () => {
        expect(splitHostPort("example.com:443")).toEqual(["example.com", "443"]);
        expect(splitHostPort("[2606:4700::1]:443")).toEqual(["2606:4700::1", "443"]);
        expect(splitHostPort("nonsense")).toEqual(["", ""]);
    });

    it("refuses CONNECT to blocked addresses", async () => {
        const proxy = await startGuardProxy({ allowedPorts: new Set([443]) }, 1e6);
        try {
            const status = await new Promise<number>((resolve, reject) => {
                const req = http.request({ host: "127.0.0.1", port: new URL(proxy.url).port, method: "CONNECT", path: "169.254.169.254:443" });
                req.on("connect", (res) => resolve(res.statusCode ?? 0));
                req.on("error", reject);
                req.end();
            });
            expect(status).toBe(403);
            expect(proxy.blocked()).toContain("169.254.169.254:443");
        } finally {
            await proxy.close();
        }
    });
});

describe.runIf(hasChromium)("captureWebsite (real Chromium)", () => {
    let server: http.Server;
    let port: number;
    let dir: string;
    let secretHits = 0;

    beforeAll(async () => {
        dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "videco-capture-test-"));
        server = http.createServer((req, res) => {
            if (req.url?.startsWith("/secret")) {
                secretHits++;
                res.end("secret");
                return;
            }
            if (req.url === "/redirect") {
                res.writeHead(302, { location: `http://127.0.0.2:${port}/` });
                res.end();
                return;
            }
            res.setHeader("content-type", "text/html");
            res.end(`<!doctype html><html><head><title>Acme</title></head>
                <body style="background:#c33;margin:0"><h1 style="color:white">Acme Corp</h1>
                <img src="http://127.0.0.2:${port}/secret.png">
                <img src="http://localhost:${port}/secret2.png">
                <script>fetch("http://169.254.169.254/latest/meta-data/").catch(()=>{});</script>
                </body></html>`);
        });
        await new Promise<void>((r) => server.listen(0, "0.0.0.0", () => r()));
        port = (server.address() as { port: number }).port;
    });
    afterAll(async () => {
        server.close();
        await fs.promises.rm(dir, { recursive: true, force: true });
    });

    const policy = (): SsrfPolicy => ({
        allowedPorts: new Set([port, 80]),
        allowAddresses: new Set(["127.0.0.1"]), // only the "public" test site
    });

    it("screenshots the page and blocks internal subresources", async () => {
        const out = path.join(dir, "shot.png");
        const res = await captureWebsite({
            url: `http://127.0.0.1:${port}/`,
            outFile: out,
            policy: policy(),
            timeoutMs: 20000,
            maxBytes: 5 * 1024 * 1024,
            width: 800,
            height: 600,
        });
        expect(await sniffImage(out)).toBe("png");
        expect(res.title).toBe("Acme");
        expect(res.blockedRequests).toBeGreaterThanOrEqual(2);
        expect(secretHits).toBe(0);
    }, 60000);

    it("rejects blocked start URLs and redirects to blocked addresses", async () => {
        await expect(
            captureWebsite({
                url: `http://127.0.0.1:${port}/`,
                outFile: path.join(dir, "x.png"),
                policy: { allowedPorts: new Set([port]) },
                timeoutMs: 5000,
                maxBytes: 1e6,
                width: 800,
                height: 600,
            }),
        ).rejects.toBeInstanceOf(SsrfError);
        await expect(
            captureWebsite({
                url: `http://127.0.0.1:${port}/redirect`,
                outFile: path.join(dir, "y.png"),
                policy: policy(),
                timeoutMs: 10000,
                maxBytes: 1e6,
                width: 800,
                height: 600,
            }),
        ).rejects.toMatchObject({ permanent: true });
        expect(secretHits).toBe(0);
    }, 60000);

    it("enforces the transfer cap", async () => {
        await expect(
            captureWebsite({
                url: `http://127.0.0.1:${port}/`,
                outFile: path.join(dir, "z.png"),
                policy: policy(),
                timeoutMs: 10000,
                maxBytes: 100,
                width: 800,
                height: 600,
            }),
        ).rejects.toThrow();
    }, 60000);
});
