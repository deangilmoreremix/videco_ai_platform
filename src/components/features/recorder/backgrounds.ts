import { BackgroundPreset, gradientLine } from "src/lib/recording";

export interface BackgroundImage {
    source: CanvasImageSource;
    width: number;
    height: number;
}

/** Renders a colour / gradient preset to a canvas usable as a background. */
export function renderPreset(
    preset: BackgroundPreset,
    width = 1280,
    height = 720,
): BackgroundImage {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (preset.colors.length === 1) {
        ctx.fillStyle = preset.colors[0];
    } else {
        const [x0, y0, x1, y1] = gradientLine(preset.angle ?? 0, width, height);
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        preset.colors.forEach((c, i) =>
            g.addColorStop(i / (preset.colors.length - 1), c),
        );
        ctx.fillStyle = g;
    }
    ctx.fillRect(0, 0, width, height);
    return { source: canvas, width, height };
}

/** CSS background for a preset swatch. */
export function presetCss(preset: BackgroundPreset): string {
    if (preset.colors.length === 1) return preset.colors[0];
    return `linear-gradient(${
        (preset.angle ?? 0) + 90
    }deg, ${preset.colors.join(", ")})`;
}

/** Loads a user-picked image file. Caller must revoke `url` when done. */
export function loadImageFile(
    file: File,
): Promise<BackgroundImage & { url: string }> {
    return new Promise((resolve, reject) => {
        if (!file.type.startsWith("image/")) {
            reject(new Error("Please choose an image file."));
            return;
        }
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () =>
            resolve({
                source: img,
                width: img.naturalWidth,
                height: img.naturalHeight,
                url,
            });
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("That image could not be loaded."));
        };
        img.src = url;
    });
}
