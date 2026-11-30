/** FFmpeg / ImageMagick helpers and the loopback asset server, with real binaries. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../src/media/exec";
import { convertImage, demuxerFor, imageConvertArgs, probe, probeAllowed, sniffImage, transcodeToMp4 } from "../src/media/ffmpeg";
import { startAssetServer } from "../src/remotion/asset-server";
import { bucketPathOf } from "../src/services";
import { loadConfig } from "../src/config";

let dir: string;
beforeAll(async () => {
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "videco-media-test-"));
});
afterAll(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true });
});

describe("ffmpeg helpers", () => {
    it("transcodes a duration-less WebM to MP4 with a duration header", async () => {
        const webm = path.join(dir, "rec.webm");
        // Piped WebM output has no duration in its header, like MediaRecorder files.
        await run("sh", [
            "-c",
            `ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc=size=320x240:rate=25:duration=1.5 -f lavfi -i sine=duration=1.5 -c:v libvpx -deadline realtime -c:a libopus -f webm - > "${webm}"`,
        ]);
        const p = await probeAllowed(webm);
        expect(p.demuxer).toBe("matroska");
        const mp4 = path.join(dir, "rec.mp4");
        await transcodeToMp4(webm, mp4, { demuxer: p.demuxer, hasAudio: p.hasAudio });
        const out = await probe(mp4);
        expect(out.formatName).toMatch(/mp4/);
        expect(out.durationSec).toBeGreaterThan(1.3);
        expect(out.hasAudio).toBe(true);
        // moov before mdat = faststart
        const head = (await fs.promises.readFile(mp4)).subarray(0, 4096).toString("latin1");
        expect(head.indexOf("moov")).toBeGreaterThan(-1);
    }, 60000);

    it("rejects playlists and unknown containers", async () => {
        const m3u8 = path.join(dir, "evil.m3u8");
        await fs.promises.writeFile(m3u8, "#EXTM3U\n#EXTINF:1,\nhttp://169.254.169.254/latest\n");
        await expect(probeAllowed(m3u8)).rejects.toMatchObject({ permanent: true });
        expect(demuxerFor("hls")).toBeNull();
        expect(demuxerFor("mov,mp4,m4a,3gp,3g2,mj2")).toBe("mov");
    });
});

describe("image conversion", () => {
    it("resizes and converts with an explicit coder prefix", async () => {
        const png = path.join(dir, "in.png");
        await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:size=800x400", "-frames:v", "1", png]);
        const jpg = path.join(dir, "out.jpg");
        await convertImage(png, jpg, { format: "jpeg", maxWidth: 200, quality: 80 });
        expect(await sniffImage(jpg)).toBe("jpeg");
        // probe() refuses images (format whitelist), so ask ffprobe directly.
        const { execFileSync } = await import("node:child_process");
        const dims = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", jpg]).toString().trim();
        expect(dims).toBe("200,100");
        await expect(probe(jpg)).rejects.toMatchObject({ permanent: true });
        const args = imageConvertArgs("/t/a", "png", "/t/b", { format: "webp", maxWidth: 10, quality: 50 });
        expect(args).toContain("png:/t/a[0]");
        expect(args[args.length - 1]).toBe("webp:/t/b");
    });

    it("refuses non-raster input (e.g. SVG/MVG)", async () => {
        const svg = path.join(dir, "x.svg");
        await fs.promises.writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>');
        await expect(convertImage(svg, path.join(dir, "x.png"), { format: "png", quality: 90 })).rejects.toMatchObject({
            permanent: true,
        });
    });
});

describe("asset server", () => {
    it("serves files with ranges and CORS, nothing outside the token path", async () => {
        await fs.promises.writeFile(path.join(dir, "a.mp4"), "0123456789");
        const s = await startAssetServer(dir);
        try {
            const url = s.urlFor("a.mp4");
            const full = await fetch(url);
            expect(full.status).toBe(200);
            expect(full.headers.get("access-control-allow-origin")).toBe("*");
            expect(await full.text()).toBe("0123456789");
            const part = await fetch(url, { headers: { Range: "bytes=2-4" } });
            expect(part.status).toBe(206);
            expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
            expect(await part.text()).toBe("234");
            const base = url.replace(/\/[^/]+\/a\.mp4$/, "");
            expect((await fetch(`${base}/wrongtoken/a.mp4`)).status).toBe(404);
            expect((await fetch(url.replace("a.mp4", "..%2F..%2Fetc%2Fpasswd"))).status).toBe(404);
        } finally {
            await s.close();
        }
    });
});

describe("storage URL detection", () => {
    it("recognises public objects of the media bucket only", () => {
        const cfg = loadConfig({ SUPABASE_URL: "https://abc.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "x" });
        expect(bucketPathOf("https://abc.supabase.co/storage/v1/object/public/videco-videos/u1/a.mp4", cfg)).toBe("u1/a.mp4");
        expect(bucketPathOf("https://abc.supabase.co/storage/v1/object/public/other-bucket/u1/a.mp4", cfg)).toBeNull();
        expect(bucketPathOf("https://abc.supabase.co/storage/v1/object/public/videco-videos/../x", cfg)).toBeNull();
        expect(bucketPathOf("https://evil.com/storage/v1/object/public/videco-videos/a.mp4", cfg)).toBeNull();
    });
});

describe("config", () => {
    it("finds the worker root and the repo's compositions", () => {
        const cfg = loadConfig({ SUPABASE_URL: "https://abc.supabase.co/", SUPABASE_SERVICE_ROLE_KEY: "x" });
        expect(cfg.supabaseUrl).toBe("https://abc.supabase.co");
        expect(cfg.remotion.nodeModulesDir).toBe(path.resolve(__dirname, "..", "node_modules"));
        expect(fs.existsSync(cfg.remotion.entryPoint)).toBe(true);
        expect(() => loadConfig({ SUPABASE_URL: "https://a.co", SUPABASE_SERVICE_ROLE_KEY: "x", WORKER_KINDS: "evil" })).toThrow(/unknown kind/);
        expect(() => loadConfig({ SUPABASE_URL: "https://a.co" })).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
    });
});
