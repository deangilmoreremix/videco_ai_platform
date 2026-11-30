/**
 * Build whisper.cpp and download models. Run at IMAGE BUILD time by the
 * Dockerfile (builder stage):
 *   WHISPER_DIR=/opt/whisper.cpp WHISPER_MODELS=base.en node dist/scripts/install-whisper.js
 * Needs git, make and a C++ compiler.
 */
import path from "node:path";
import { downloadWhisperModel, installWhisperCpp, type WhisperModel } from "@remotion/install-whisper-cpp";

async function main() {
    const dir = process.env.WHISPER_DIR || "/opt/whisper.cpp";
    const version = process.env.WHISPER_VERSION || "1.5.5";
    const modelDir = process.env.WHISPER_MODEL_DIR || path.join(dir, "models");
    const models = (process.env.WHISPER_MODELS || "base.en")
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean) as WhisperModel[];
    await installWhisperCpp({ to: dir, version, printOutput: true });
    for (const model of models) {
        await downloadWhisperModel({ model, folder: modelDir, printOutput: true });
    }
    console.log(JSON.stringify({ msg: "whisper.cpp installed", dir, version, models }));
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
