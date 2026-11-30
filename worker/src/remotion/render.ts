/**
 * Remotion: bundle src/remotion/index.ts once at startup, make sure
 * Remotion's own Chrome Headless Shell is present (ensureBrowser), then
 * render compositions with @remotion/renderer.
 *
 * The compositions import "remotion", "@remotion/media", ... with bare
 * specifiers. webpack resolves them from the worker's node_modules first,
 * so the render uses the worker's pinned 4.0.547 packages whether the entry
 * lives in the repo (../src/remotion) or in the image (./remotion).
 */
import { bundle, type WebpackConfiguration as WebpackConfig } from "@remotion/bundler";
import {
    ensureBrowser,
    makeCancelSignal,
    renderMedia,
    selectComposition,
} from "@remotion/renderer";
import fs from "node:fs";
import type { WorkerConfig } from "../config";
import { PermanentJobError } from "../jobs";
import type { Logger } from "../logger";

export type RemotionRuntime = {
    serveUrl: string;
    browserExecutable: string | null;
};


/**
 * Security: resolve "lottie-web" to its light build, which has no expression
 * engine (the full build evals expressions found in animation JSON). Same
 * alias as the app's next.config.js.
 */
export function lottieLightOverride(c: WebpackConfig, nodeModulesDir: string): WebpackConfig {
    let light: string;
    try {
        light = require.resolve("lottie-web/build/player/lottie_light", { paths: [nodeModulesDir] });
    } catch {
        // Fail closed: bundling the full build would let animation JSON run code.
        throw new Error(
            "lottie-web light build not found; refusing to bundle the compositions (security: the full build evals Lottie expressions)",
        );
    }
    const alias = c.resolve?.alias;
    return {
        ...c,
        resolve: {
            ...c.resolve,
            alias: Array.isArray(alias)
                ? [...alias, { name: "lottie-web", alias: light, onlyModule: true }]
                : { ...(alias ?? {}), "lottie-web$": light },
        },
    };
}

export async function initRemotion(
    config: WorkerConfig["remotion"],
    log: Logger,
    opts: { outDir?: string } = {},
): Promise<RemotionRuntime> {
    if (opts.outDir) {
        // Readable by the sandbox uid (shared group), which serves it to Chrome.
        await fs.promises.mkdir(opts.outDir, { recursive: true, mode: 0o2750 });
    }
    const t0 = Date.now();
    const status = await ensureBrowser({ browserExecutable: config.browserExecutable });
    log.info("remotion browser ready", { type: status.type });
    // Remotion locates its downloaded browser relative to process.cwd(); pin
    // the resolved path so renders keep working after index.ts chdirs.
    const browserExecutable =
        config.browserExecutable ??
        (status.type === "local-puppeteer-browser" || status.type === "user-defined-path" ? status.path : null);
    const serveUrl = await bundle({
        entryPoint: config.entryPoint,
        outDir: opts.outDir,
        enableCaching: false,
        webpackOverride: (c) => lottieLightOverride({
            ...c,
            resolve: {
                ...c.resolve,
                modules: [config.nodeModulesDir, ...(c.resolve?.modules ?? ["node_modules"])],
            },
        }, config.nodeModulesDir),
    });
    log.info("remotion bundle ready", { entry: config.entryPoint, duration_ms: Date.now() - t0 });
    return { serveUrl, browserExecutable };
}

export async function renderComposition(opts: {
    runtime: RemotionRuntime;
    compositionId: string;
    inputProps: Record<string, unknown>;
    outFile: string;
    concurrency: number | null;
    /** Upper bound on output frames (render cost); exceeded = permanent failure. */
    maxFrames: number;
    maxSide?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
    onProgress?: (progress: number) => void;
}): Promise<{ durationInFrames: number; fps: number; width: number; height: number }> {
    const { cancelSignal, cancel } = makeCancelSignal();
    const onAbort = () => cancel();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
        const composition = await selectComposition({
            serveUrl: opts.runtime.serveUrl,
            id: opts.compositionId,
            inputProps: opts.inputProps,
            browserExecutable: opts.runtime.browserExecutable,
            timeoutInMilliseconds: 60000,
            logLevel: "warn",
        });
        const maxSide = opts.maxSide ?? 1920;
        if (composition.durationInFrames > opts.maxFrames) {
            throw new PermanentJobError(
                `Render too long: ${composition.durationInFrames} frames (max ${opts.maxFrames})`,
            );
        }
        if (composition.width > maxSide || composition.height > maxSide || composition.fps > 60 || composition.fps < 1) {
            throw new PermanentJobError("Render size or fps out of bounds");
        }
        let last = -1;
        await renderMedia({
            composition,
            serveUrl: opts.runtime.serveUrl,
            codec: "h264",
            outputLocation: opts.outFile,
            inputProps: opts.inputProps,
            concurrency: opts.concurrency,
            browserExecutable: opts.runtime.browserExecutable,
            cancelSignal,
            timeoutInMilliseconds: opts.timeoutMs ?? 120000,
            logLevel: "warn",
            chromiumOptions: { gl: "swangle" },
            onProgress: ({ progress }) => {
                const pct = Math.floor(progress * 10);
                if (pct !== last) {
                    last = pct;
                    opts.onProgress?.(progress);
                }
            },
        });
        return {
            durationInFrames: composition.durationInFrames,
            fps: composition.fps,
            width: composition.width,
            height: composition.height,
        };
    } finally {
        opts.signal?.removeEventListener("abort", onAbort);
    }
}
