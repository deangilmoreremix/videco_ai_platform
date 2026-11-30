/**
 * Website screenshot with Playwright Chromium, SSRF-guarded:
 * - the URL is checked (scheme, port, DNS -> public addresses only) first;
 * - all browser traffic goes through the guard proxy (guard-proxy.ts),
 *   which re-resolves and connects to checked addresses only, so redirects,
 *   subresources and DNS rebinding cannot reach internal addresses;
 * - non-http(s) requests are aborted, service workers and downloads off,
 *   WebRTC limited to proxied connections (no UDP to internal hosts);
 * - total transfer, screenshot size and time are capped.
 */
import fs from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { PermanentJobError } from "../jobs";
import { assertPublicUrl, checkUrlSyntax, type SsrfPolicy } from "../ssrf";
import { startGuardProxy } from "./guard-proxy";

export type CaptureOptions = {
    url: string;
    outFile: string;
    policy: SsrfPolicy;
    timeoutMs: number;
    maxBytes: number;
    width: number;
    height: number;
    fullPage?: boolean;
    executablePath?: string | null;
    /** Chromium's own sandbox (needs user namespaces; see README). */
    chromiumSandbox?: boolean;
    signal?: AbortSignal;
};

export type CaptureResult = {
    finalUrl: string;
    bytes: number;
    transferredBytes: number;
    blockedRequests: number;
    title: string;
};

const MAX_FULL_PAGE_HEIGHT = 6000;

export async function captureWebsite(opts: CaptureOptions): Promise<CaptureResult> {
    await assertPublicUrl(opts.url, opts.policy);
    const proxy = await startGuardProxy(opts.policy, opts.maxBytes);
    let browser: Browser | null = null;
    const onAbort = () => {
        browser?.close().catch(() => {});
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
        browser = await chromium.launch({
            headless: true,
            executablePath: opts.executablePath || undefined,
            chromiumSandbox: opts.chromiumSandbox === true,
            // Explicit, secret-free environment (this already runs in the
            // sandboxed child; never let the browser inherit anything else).
            env: {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                HOME: process.env.HOME ?? process.cwd(),
                TMPDIR: process.env.TMPDIR ?? process.cwd(),
                LANG: "C.UTF-8",
            },
            proxy: { server: proxy.url },
            timeout: 30000,
            args: [
                "--disable-dev-shm-usage",
                "--disable-quic",
                "--no-pings",
                "--disable-background-networking",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                "--webrtc-ip-handling-policy=disable_non_proxied_udp",
            ],
        });
        if (opts.signal?.aborted) throw opts.signal.reason;
        const context = await browser.newContext({
            viewport: { width: opts.width, height: opts.height },
            serviceWorkers: "block",
            acceptDownloads: false,
            ignoreHTTPSErrors: false,
            locale: "en-US",
        });
        let blockedByRoute = 0;
        await context.route("**/*", (route) => {
            const u = route.request().url();
            if (u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
            try {
                checkUrlSyntax(u, opts.policy);
                return route.continue();
            } catch {
                blockedByRoute++;
                return route.abort("blockedbyclient");
            }
        });
        const page = await context.newPage();
        page.setDefaultTimeout(opts.timeoutMs);
        try {
            await page.goto(opts.url, { waitUntil: "domcontentloaded", timeout: opts.timeoutMs });
        } catch (e) {
            if (proxy.blocked().length || blockedByRoute) {
                throw new PermanentJobError("Website redirected to a blocked address");
            }
            throw e;
        }
        // Redirects through the proxy to a blocked host end on the proxy's
        // 403 page, not an error: check where the browser actually landed.
        await assertPublicUrl(page.url(), opts.policy);
        // Let images/fonts settle, but never wait forever on chatty pages.
        await page.waitForLoadState("networkidle", { timeout: Math.min(8000, opts.timeoutMs) }).catch(() => {});
        if (proxy.exceeded()) throw new PermanentJobError(`Website is larger than ${opts.maxBytes} bytes`);

        if (opts.fullPage) {
            const h = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => opts.height);
            await page.setViewportSize({
                width: opts.width,
                height: Math.max(opts.height, Math.min(MAX_FULL_PAGE_HEIGHT, Number(h) || opts.height)),
            });
        }
        const png = await page.screenshot({ type: "png", fullPage: false, timeout: opts.timeoutMs });
        if (png.length > opts.maxBytes) throw new PermanentJobError("Screenshot is too large");
        await fs.promises.writeFile(opts.outFile, png);
        return {
            finalUrl: page.url(),
            bytes: png.length,
            transferredBytes: proxy.bytes(),
            blockedRequests: proxy.blocked().length + blockedByRoute,
            title: (await page.title().catch(() => "")).slice(0, 200),
        };
    } finally {
        opts.signal?.removeEventListener("abort", onAbort);
        await browser?.close().catch(() => {});
        await proxy.close();
    }
}
