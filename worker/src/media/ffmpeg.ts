/**
 * FFmpeg / ffprobe / ImageMagick helpers. Every call uses an argument
 * array. Inputs are user-supplied files, so:
 * - ffprobe/ffmpeg get `-protocol_whitelist file` (a playlist cannot make
 *   them fetch URLs) and only an allowlist of containers is accepted;
 * - ImageMagick only sees sniffed raster formats with an explicit coder
 *   prefix (no SVG/MVG/PS delegates).
 */
import fs from "node:fs";
import { PermanentJobError } from "../jobs";
import { run } from "./exec";

export type ProbeResult = {
    formatName: string;
    durationSec: number | null;
    width: number;
    height: number;
    hasVideo: boolean;
    hasAudio: boolean;
};

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

/** ffprobe format_name -> demuxer to force when decoding. */
const ALLOWED_CONTAINERS: Array<[RegExp, string]> = [
    [/^mov,mp4,m4a,3gp,3g2,mj2$/, "mov"],
    [/^matroska,webm$/, "matroska"],
    [/^ogg$/, "ogg"],
    [/^wav$/, "wav"],
    [/^mp3$/, "mp3"],
    [/^aac$/, "aac"],
    [/^flac$/, "flac"],
    [/^avi$/, "avi"],
];

/** Demuxers ffprobe/ffmpeg may open at all (-format_whitelist). */
export const FORMAT_WHITELIST = "mov,matroska,ogg,wav,mp3,aac,flac,avi";
const INPUT_GUARDS = ["-protocol_whitelist", "file", "-format_whitelist", FORMAT_WHITELIST] as const;

export function demuxerFor(formatName: string): string | null {
    const hit = ALLOWED_CONTAINERS.find(([re]) => re.test(formatName));
    return hit ? hit[1] : null;
}

export async function probe(file: string, opts: { signal?: AbortSignal } = {}): Promise<ProbeResult> {
    const { stdout } = await run(
        FFPROBE,
        ["-v", "error", ...INPUT_GUARDS, "-print_format", "json", "-show_format", "-show_streams", file],
        { timeoutMs: 60000, signal: opts.signal },
    ).catch((e: Error) => {
        throw new PermanentJobError(`Not a readable media file (${e.message.slice(0, 200)})`);
    });
    const info = JSON.parse(stdout) as {
        format?: { format_name?: string; duration?: string };
        streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>;
    };
    const streams = info.streams ?? [];
    const video = streams.find((s) => s.codec_type === "video");
    const audio = streams.find((s) => s.codec_type === "audio");
    const durations = [info.format?.duration, video?.duration, audio?.duration]
        .map((d) => Number(d))
        .filter((d) => Number.isFinite(d) && d > 0);
    return {
        formatName: info.format?.format_name ?? "",
        durationSec: durations.length ? durations[0] : null,
        width: video?.width ?? 0,
        height: video?.height ?? 0,
        hasVideo: !!video,
        hasAudio: !!audio,
    };
}

/** Probe and require an allowlisted container; returns the probe + demuxer. */
export async function probeAllowed(file: string, opts: { signal?: AbortSignal } = {}) {
    const p = await probe(file, opts);
    const demuxer = demuxerFor(p.formatName);
    if (!demuxer) throw new PermanentJobError(`Unsupported media container: ${p.formatName || "unknown"}`);
    return { ...p, demuxer };
}

/**
 * Transcode to a web-friendly MP4 (H.264 + AAC, even dimensions, moov atom
 * first so the duration header is available before the data). Fixes
 * MediaRecorder WebM files that have no duration in their header.
 */
export async function transcodeToMp4(
    input: string,
    output: string,
    opts: { demuxer: string; hasAudio: boolean; signal?: AbortSignal; timeoutMs?: number; maxSec?: number },
): Promise<void> {
    const args = [
        "-hide_banner", "-nostdin", "-y",
        ...INPUT_GUARDS,
        "-f", opts.demuxer,
        "-i", input,
        // Bounds the work for inputs whose header has no duration.
        ...(opts.maxSec ? ["-t", String(opts.maxSec)] : []),
        "-map", "0:v:0",
        ...(opts.hasAudio ? ["-map", "0:a:0"] : []),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
        "-pix_fmt", "yuv420p",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        ...(opts.hasAudio ? ["-c:a", "aac", "-b:a", "128k"] : ["-an"]),
        "-movflags", "+faststart",
        output,
    ];
    await run(FFMPEG, args, { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 30 * 60000 });
}

/** 16 kHz mono 16-bit WAV, the input whisper.cpp expects. */
export async function extractWav16k(
    input: string,
    output: string,
    opts: { demuxer: string; signal?: AbortSignal; maxSec?: number },
): Promise<void> {
    await run(
        FFMPEG,
        [
            "-hide_banner", "-nostdin", "-y",
            ...INPUT_GUARDS,
            "-f", opts.demuxer,
            "-i", input,
            ...(opts.maxSec ? ["-t", String(opts.maxSec)] : []),
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
            output,
        ],
        { signal: opts.signal, timeoutMs: 30 * 60000 },
    );
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export type RasterFormat = "png" | "jpeg" | "webp" | "gif";

export async function sniffImage(file: string): Promise<RasterFormat | null> {
    const fh = await fs.promises.open(file, "r");
    try {
        const buf = Buffer.alloc(12);
        await fh.read(buf, 0, 12, 0);
        if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
        if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
        if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
        if (buf.toString("ascii", 0, 4) === "GIF8") return "gif";
        return null;
    } finally {
        await fh.close();
    }
}

let magickBin: string | null = null;
async function imageMagick(): Promise<string> {
    if (magickBin) return magickBin;
    if (process.env.MAGICK_PATH) return (magickBin = process.env.MAGICK_PATH);
    try {
        await run("magick", ["-version"], { timeoutMs: 5000 });
        magickBin = "magick";
    } catch {
        magickBin = "convert"; // ImageMagick 6 (Debian bookworm)
    }
    return magickBin;
}

export function imageConvertArgs(
    input: string,
    inputFormat: RasterFormat,
    output: string,
    opts: { format: "png" | "jpeg" | "webp"; maxWidth?: number; maxHeight?: number; quality: number },
): string[] {
    const args = [
        // Decompression-bomb guards.
        "-limit", "memory", "256MiB",
        "-limit", "disk", "1GiB",
        "-limit", "area", "128MP",
        `${inputFormat}:${input}[0]`,
        "-auto-orient",
    ];
    if (opts.maxWidth || opts.maxHeight) {
        // ">" = only shrink, keep aspect ratio.
        args.push("-resize", `${opts.maxWidth ?? ""}x${opts.maxHeight ?? ""}>`);
    }
    args.push("-strip", "-quality", String(opts.quality));
    if (opts.format === "jpeg") args.push("-background", "white", "-flatten");
    args.push(`${opts.format}:${output}`);
    return args;
}

export async function convertImage(
    input: string,
    output: string,
    opts: { format: "png" | "jpeg" | "webp"; maxWidth?: number; maxHeight?: number; quality: number; signal?: AbortSignal },
): Promise<void> {
    const fmt = await sniffImage(input);
    if (!fmt) throw new PermanentJobError("Unsupported image format (png, jpeg, webp or gif only)");
    const bin = await imageMagick();
    await run(bin, imageConvertArgs(input, fmt, output, opts), {
        signal: opts.signal,
        timeoutMs: 120000,
    });
}
