/**
 * Download a remote file to disk with the SSRF guard applied on every hop:
 * scheme/port/host checks, DNS checked at connect time (guardedLookup),
 * manual redirects (each re-checked), a size cap and a timeout.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { PermanentJobError } from "./jobs";
import { checkUrlSyntax, defaultPolicy, guardedLookup, SsrfError, type SsrfPolicy } from "./ssrf";

export type DownloadOptions = {
    maxBytes: number;
    timeoutMs: number;
    maxRedirects?: number;
    policy?: SsrfPolicy;
    signal?: AbortSignal;
};

export type DownloadResult = { bytes: number; contentType: string | null; finalUrl: string };

export class TooLargeError extends PermanentJobError {
    constructor(max: number) {
        super(`File is larger than ${max} bytes`);
        this.name = "TooLargeError";
    }
}

function requestOnce(
    url: URL,
    opts: DownloadOptions,
): Promise<http.IncomingMessage> {
    const policy = opts.policy ?? defaultPolicy;
    const mod = url.protocol === "https:" ? https : http;
    return new Promise((resolve, reject) => {
        const req = mod.request(
            url,
            {
                method: "GET",
                agent: false,
                lookup: guardedLookup(policy) as unknown as typeof import("node:dns").lookup,
                headers: { "user-agent": "videco-worker/1.0", accept: "*/*" },
                timeout: opts.timeoutMs,
                signal: opts.signal,
            },
            resolve,
        );
        req.on("timeout", () => req.destroy(new Error(`Timed out fetching ${url.host}`)));
        req.on("error", (err: NodeJS.ErrnoException) => {
            if (err.code === "ESSRF") reject(new SsrfError(err.message));
            else reject(err);
        });
        req.end();
    });
}

export async function downloadToFile(
    rawUrl: string,
    dest: string,
    opts: DownloadOptions,
): Promise<DownloadResult> {
    const policy = opts.policy ?? defaultPolicy;
    const maxRedirects = opts.maxRedirects ?? 5;
    let url = checkUrlSyntax(rawUrl, policy);
    const deadline = Date.now() + opts.timeoutMs;

    for (let hop = 0; ; hop++) {
        const res = await requestOnce(url, { ...opts, timeoutMs: Math.max(1000, deadline - Date.now()) });
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (hop >= maxRedirects) throw new PermanentJobError("Too many redirects");
            url = checkUrlSyntax(new URL(res.headers.location, url).toString(), policy);
            continue;
        }
        if (status < 200 || status >= 300) {
            res.resume();
            const msg = `Download failed with HTTP ${status} (${url.host})`;
            // 4xx will not fix itself; 5xx / 429 may.
            if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
                throw new PermanentJobError(msg);
            }
            throw new Error(msg);
        }
        const declared = Number(res.headers["content-length"] || 0);
        if (declared > opts.maxBytes) {
            res.destroy();
            throw new TooLargeError(opts.maxBytes);
        }
        let bytes = 0;
        const counter = new Transform({
            transform(chunk: Buffer, _enc, cb) {
                bytes += chunk.length;
                if (bytes > opts.maxBytes) cb(new TooLargeError(opts.maxBytes));
                else cb(null, chunk);
            },
        });
        const timer = setTimeout(
            () => res.destroy(new Error(`Timed out downloading from ${url.host}`)),
            Math.max(1000, deadline - Date.now()),
        );
        try {
            await pipeline(res, counter, fs.createWriteStream(dest));
        } catch (e) {
            await fs.promises.rm(dest, { force: true });
            throw e;
        } finally {
            clearTimeout(timer);
        }
        return {
            bytes,
            contentType: (res.headers["content-type"] as string | undefined) ?? null,
            finalUrl: url.toString(),
        };
    }
}
