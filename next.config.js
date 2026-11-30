/** @type {import('next').NextConfig} */
const path = require("path");
const tsconfig = require("./tsconfig.json");

function resolveAlias(tsPaths) {
    const alias = {};
    for (const [key, values] of Object.entries(tsPaths)) {
        if (Array.isArray(values)) {
            alias[key] = path.resolve(process.cwd(), values[0]);
        }
    }
    return alias;
}

module.exports = {
    images: {
        unoptimized: true,
    },
    eslint: {
        ignoreDuringBuilds: false,
    },
    typescript: {
        ignoreBuildErrors: false,
    },
    webpack: (config, { webpack }) => {
        config.resolve.extensions = [".ts", ".tsx", ".js", ".jsx"];
        config.resolve.alias = {
            ...(config.resolve.alias || {}),
            ...resolveAlias(tsconfig.compilerOptions.paths),
            // In-browser AI (captions, background removal) uses
            // @huggingface/transformers, which only needs these on Node. They are
            // never used in the app, so resolve them to empty modules.
            "onnxruntime-node$": false,
            sharp$: false,
            // Security: the full lottie-web build evals expressions found in
            // animation JSON. Stickers only need the light SVG player, which has
            // no expression engine (@remotion/lottie imports "lottie-web").
            "lottie-web$": require.resolve(
                "lottie-web/build/player/lottie_light",
            ),
        };
        // onnxruntime-web ships a prebuilt ES module (ort.*.mjs) that webpack emits
        // as an asset via `new URL(..., import.meta.url)`. It is already minified;
        // re-minifying it as a classic script fails on `import.meta`, so mark these
        // assets as minimized before Next's minifier runs.
        config.plugins.push({
            apply(compiler) {
                compiler.hooks.thisCompilation.tap(
                    "SkipPrebuiltOrtMinify",
                    (compilation) => {
                        compilation.hooks.processAssets.tap(
                            {
                                name: "SkipPrebuiltOrtMinify",
                                stage: webpack.Compilation
                                    .PROCESS_ASSETS_STAGE_ADDITIONS,
                            },
                            (assets) => {
                                for (const name of Object.keys(assets)) {
                                    if (
                                        /static\/media\/ort[^/]*\.mjs$/.test(
                                            name,
                                        )
                                    ) {
                                        compilation.updateAsset(
                                            name,
                                            (source) => source,
                                            {
                                                minimized: true,
                                            },
                                        );
                                    }
                                }
                            },
                        );
                    },
                );
            },
        });
        return config;
    },
    productionBrowserSourceMaps: false,
};
