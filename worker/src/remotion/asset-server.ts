/**
 * Serves one job's temp directory to the Remotion render browser on
 * 127.0.0.1 under a random path token. Every remote input (talking head,
 * website screenshot, logo) is downloaded through the SSRF guard first and
 * the composition only ever sees these local URLs, so the render browser
 * never fetches user-controlled URLs itself.
 *
 * Supports GET/HEAD, byte ranges (@remotion/media seeks with Range) and
 * CORS (<Img crossOrigin="anonymous">).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const TYPES: Record<string, string> = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".json": "application/json",
};

export type AssetServer = {
    /** URL for a file inside the served directory. */
    urlFor(fileName: string): string;
    close(): Promise<void>;
};

export async function startAssetServer(dir: string): Promise<AssetServer> {
    const token = crypto.randomBytes(16).toString("hex");
    const root = path.resolve(dir);
    const server = http.createServer((req, res) => {
        const cors = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Range",
            "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
        };
        if (req.method === "OPTIONS") {
            res.writeHead(204, cors).end();
            return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405, cors).end();
            return;
        }
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const parts = url.pathname.split("/").filter(Boolean);
        if (parts.length !== 2 || parts[0] !== token) {
            res.writeHead(404, cors).end();
            return;
        }
        const name = decodeURIComponent(parts[1]);
        const file = path.resolve(root, name);
        if (path.dirname(file) !== root) {
            res.writeHead(404, cors).end();
            return;
        }
        fs.stat(file, (err, st) => {
            if (err || !st.isFile()) {
                res.writeHead(404, cors).end();
                return;
            }
            const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
            const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
            let start = 0;
            let end = st.size - 1;
            let status = 200;
            if (range && (range[1] || range[2])) {
                if (range[1]) {
                    start = Number(range[1]);
                    end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
                } else {
                    start = Math.max(0, st.size - Number(range[2]));
                }
                if (start > end || start >= st.size) {
                    res.writeHead(416, { ...cors, "Content-Range": `bytes */${st.size}` }).end();
                    return;
                }
                status = 206;
            }
            res.writeHead(status, {
                ...cors,
                "Content-Type": type,
                "Accept-Ranges": "bytes",
                "Content-Length": String(end - start + 1),
                "Cache-Control": "no-store",
                ...(status === 206 ? { "Content-Range": `bytes ${start}-${end}/${st.size}` } : {}),
            });
            if (req.method === "HEAD") {
                res.end();
                return;
            }
            fs.createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address() as { port: number };
    return {
        urlFor: (fileName) => `http://127.0.0.1:${port}/${token}/${encodeURIComponent(path.basename(fileName))}`,
        close: () =>
            new Promise<void>((resolve) => {
                server.closeAllConnections?.();
                server.close(() => resolve());
            }),
    };
}
