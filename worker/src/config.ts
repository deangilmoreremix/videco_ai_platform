/**
 * Worker configuration, read once from the environment. Secrets (the
 * service role key) live only here and in the Supabase client; they are
 * never logged (see logger.ts redaction).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JOB_KINDS, type JobKind } from "./jobs";

export type WorkerConfig = {
    supabaseUrl: string;
    serviceRoleKey: string;
    mediaBucket: string;
    workerId: string;
    kinds: JobKind[];
    concurrency: number;
    pollIntervalMs: number;
    maxAttempts: number;
    backoffBaseMs: number;
    backoffMaxMs: number;
    staleLockMinutes: number;
    /** Fairness: live running jobs per user across all workers. */
    maxRunningPerUser: number;
    heartbeatMs: number;
    jobTimeoutMs: number;
    shutdownTimeoutMs: number;
    tmpDir: string;
    healthPort: number | null;
    downloadMaxBytes: number;
    /** Lower cap for media_convert inputs (user-supplied source URLs). */
    mediaConvertMaxBytes: number;
    limits: {
        /** Longest talking-head / background video accepted for a render. */
        renderMaxSourceSec: number;
        renderMaxFrames: number;
        renderMaxSide: number;
        transcribeMaxSourceSec: number;
        convertMaxSourceSec: number;
    };
    remotion: {
        entryPoint: string;
        concurrency: number | null;
        browserExecutable: string | null;
        /** Extra node_modules folder webpack resolves the compositions' imports from. */
        nodeModulesDir: string;
    };
    capture: {
        timeoutMs: number;
        maxBytes: number;
        width: number;
        height: number;
        chromiumExecutable: string | null;
        chromiumSandbox: boolean;
    };
    whisper: {
        dir: string;
        version: string;
        modelDir: string;
        defaultModel: string;
        allowDownload: boolean;
    };
};

/** The worker package root (src/ when run with tsx/vitest, dist/src/ when compiled). */
function findWorkerRoot(start: string): string {
    let dir = start;
    for (let i = 0; i < 5; i++) {
        const pkg = path.join(dir, "package.json");
        if (fs.existsSync(pkg)) {
            try {
                if (JSON.parse(fs.readFileSync(pkg, "utf8")).name === "videco-worker") return dir;
            } catch {
                /* keep walking */
            }
        }
        dir = path.dirname(dir);
    }
    return path.resolve(start, "..");
}

export const WORKER_ROOT = findWorkerRoot(__dirname);

function int(
    env: NodeJS.ProcessEnv,
    name: string,
    fallback: number,
    min: number,
    max: number,
): number {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
        throw new Error(`${name} must be an integer in [${min}, ${max}]`);
    }
    return n;
}

function bool(env: NodeJS.ProcessEnv, name: string, fallback: boolean) {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    return /^(1|true|yes|on)$/i.test(raw);
}

function required(env: NodeJS.ProcessEnv, name: string): string {
    const v = env[name];
    if (!v) throw new Error(`Missing required env var ${name}`);
    return v;
}

/** Default entry: Docker copies src/remotion to <worker>/remotion; locally it is ../src/remotion. */
function defaultEntry(): string {
    const inImage = path.join(WORKER_ROOT, "remotion", "index.ts");
    const inRepo = path.join(WORKER_ROOT, "..", "src", "remotion", "index.ts");
    return fs.existsSync(inImage) ? inImage : inRepo;
}

/**
 * `serviceRoleKey` is passed explicitly when it arrived over the supervisor's
 * IPC channel (the worker's environment then has no key at all).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, serviceRoleKey?: string): WorkerConfig {
    const supabaseUrl = required(env, "SUPABASE_URL").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(supabaseUrl)) {
        throw new Error("SUPABASE_URL must be an http(s) URL");
    }
    const kindsRaw = (env.WORKER_KINDS || "").trim();
    const kinds = kindsRaw
        ? kindsRaw.split(",").map((k) => k.trim()).filter(Boolean)
        : [...JOB_KINDS];
    for (const k of kinds) {
        if (!(JOB_KINDS as readonly string[]).includes(k)) {
            throw new Error(`WORKER_KINDS: unknown kind ${k}`);
        }
    }
    const whisperDir = env.WHISPER_DIR || "/opt/whisper.cpp";
    const remotionConcurrency = env.REMOTION_CONCURRENCY
        ? int(env, "REMOTION_CONCURRENCY", 1, 1, 64)
        : null;

    return {
        supabaseUrl,
        serviceRoleKey: serviceRoleKey || required(env, "SUPABASE_SERVICE_ROLE_KEY"),
        mediaBucket: env.VIDECO_MEDIA_BUCKET || "videco-videos",
        workerId: (env.WORKER_ID || `${os.hostname()}-${process.pid}`).slice(0, 200),
        kinds: kinds as JobKind[],
        concurrency: int(env, "WORKER_CONCURRENCY", 1, 1, 32),
        pollIntervalMs: int(env, "WORKER_POLL_INTERVAL_MS", 3000, 200, 600000),
        maxAttempts: int(env, "WORKER_MAX_ATTEMPTS", 3, 1, 10),
        backoffBaseMs: int(env, "WORKER_BACKOFF_BASE_MS", 30000, 0, 3600000),
        backoffMaxMs: int(env, "WORKER_BACKOFF_MAX_MS", 600000, 0, 86400000),
        staleLockMinutes: int(env, "WORKER_STALE_LOCK_MINUTES", 15, 1, 1440),
        maxRunningPerUser: int(env, "WORKER_MAX_RUNNING_PER_USER", 2, 1, 100),
        heartbeatMs: int(env, "WORKER_HEARTBEAT_MS", 30000, 1000, 600000),
        jobTimeoutMs: int(env, "WORKER_JOB_TIMEOUT_MS", 30 * 60000, 1000, 6 * 3600000),
        // Fits Docker's default 10 s stop grace period; raise both together.
        shutdownTimeoutMs: int(env, "WORKER_SHUTDOWN_TIMEOUT_MS", 8000, 0, 3600000),
        tmpDir: env.WORKER_TMP_DIR || os.tmpdir(),
        healthPort: env.HEALTH_PORT ? int(env, "HEALTH_PORT", 8080, 1, 65535) : null,
        downloadMaxBytes: int(env, "DOWNLOAD_MAX_BYTES", 500 * 1024 * 1024, 1024, 2 ** 31),
        mediaConvertMaxBytes: int(env, "MEDIA_CONVERT_MAX_BYTES", 200 * 1024 * 1024, 1024, 2 ** 31),
        limits: {
            renderMaxSourceSec: int(env, "RENDER_MAX_SOURCE_SEC", 300, 1, 7200),
            renderMaxFrames: int(env, "RENDER_MAX_FRAMES", 10000, 1, 1000000),
            renderMaxSide: int(env, "RENDER_MAX_SIDE", 1920, 64, 1920),
            transcribeMaxSourceSec: int(env, "TRANSCRIBE_MAX_SOURCE_SEC", 900, 1, 14400),
            convertMaxSourceSec: int(env, "CONVERT_MAX_SOURCE_SEC", 1800, 1, 14400),
        },
        remotion: {
            entryPoint: env.REMOTION_ENTRY || defaultEntry(),
            concurrency: remotionConcurrency,
            browserExecutable: env.REMOTION_BROWSER_EXECUTABLE || null,
            nodeModulesDir: path.join(WORKER_ROOT, "node_modules"),
        },
        capture: {
            timeoutMs: int(env, "CAPTURE_TIMEOUT_MS", 20000, 1000, 120000),
            maxBytes: int(env, "CAPTURE_MAX_BYTES", 25 * 1024 * 1024, 1024, 2 ** 30),
            width: int(env, "CAPTURE_WIDTH", 1280, 320, 3840),
            height: int(env, "CAPTURE_HEIGHT", 720, 240, 2160),
            chromiumExecutable: env.CAPTURE_CHROMIUM_EXECUTABLE || null,
            chromiumSandbox: bool(env, "CAPTURE_CHROMIUM_SANDBOX", false),
        },
        whisper: {
            dir: whisperDir,
            version: env.WHISPER_VERSION || "1.5.5",
            modelDir: env.WHISPER_MODEL_DIR || path.join(whisperDir, "models"),
            defaultModel: env.WHISPER_DEFAULT_MODEL || "base.en",
            allowDownload: bool(env, "WHISPER_ALLOW_DOWNLOAD", false),
        },
    };
}
