/**
 * WebGL 3x3 convolution (used for sharpening). Browser-only: every entry
 * point checks for `document` and returns null when WebGL is unavailable so
 * callers can fall back to a no-op.
 *
 * Results are read back with gl.readPixels (not drawImage of the WebGL
 * canvas): Chrome may defer a 2D drawImage from a WebGL canvas, which gave
 * resampled, semi-transparent edges once more drawing followed.
 */
import { sharpenKernel } from "src/lib/imageEditing";

const VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
    v_uv = (a_position + 1.0) * 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

export const CONVOLUTION_FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D u_image;
uniform vec2 u_texel;
uniform float u_kernel[9];
varying vec2 v_uv;
void main() {
    vec4 center = texture2D(u_image, v_uv);
    vec3 sum = vec3(0.0);
    for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
            vec2 offset = vec2(float(i), float(j)) * u_texel;
            sum += texture2D(u_image, v_uv + offset).rgb *
                u_kernel[(j + 1) * 3 + (i + 1)];
        }
    }
    gl_FragColor = vec4(clamp(sum, 0.0, 1.0), center.a);
}
`;

type Runner = {
    canvas: HTMLCanvasElement;
    gl: WebGLRenderingContext;
    program: WebGLProgram;
    texture: WebGLTexture;
    uTexel: WebGLUniformLocation | null;
    uKernel: WebGLUniformLocation | null;
};

let runner: Runner | null | undefined;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.warn("webgl shader:", gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

function createRunner(): Runner | null {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    let gl: WebGLRenderingContext | null = null;
    try {
        gl = canvas.getContext("webgl", {
            premultipliedAlpha: false,
            preserveDrawingBuffer: true,
            antialias: false,
        }) as WebGLRenderingContext | null;
    } catch {
        gl = null;
    }
    if (!gl) return null;
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compile(gl, gl.FRAGMENT_SHADER, CONVOLUTION_FRAGMENT_SHADER);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW,
    );
    const aPosition = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(aPosition);
    gl.vertexAttribPointer(aPosition, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    if (!texture) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // NPOT-safe parameters for WebGL 1.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // No Y flip: texture row 0 = image top row = framebuffer row 0, which is
    // also readPixels row 0, so the read-back ImageData is upright.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    canvas.addEventListener("webglcontextlost", () => {
        runner = undefined;
    });
    return {
        canvas,
        gl,
        program,
        texture,
        uTexel: gl.getUniformLocation(program, "u_texel"),
        uKernel: gl.getUniformLocation(program, "u_kernel"),
    };
}

function getRunner(): Runner | null {
    if (runner === undefined) runner = createRunner();
    return runner;
}

export function isWebGLAvailable(): boolean {
    return !!getRunner();
}

/**
 * Convolve `source` with a 3x3 kernel (row-major, first row = above).
 * Returns the result as ImageData, or null (callers fall back to no-op /
 * CPU) if WebGL is unavailable or lost, the image exceeds GPU limits, the
 * drawing buffer couldn't be allocated at full size, or GL reports an error.
 */
export function convolve3x3(
    source: HTMLCanvasElement | ImageBitmap | HTMLImageElement,
    kernel: number[],
): ImageData | null {
    const r = getRunner();
    if (!r || kernel.length !== 9) return null;
    const { gl, canvas } = r;
    if (gl.isContextLost()) {
        runner = undefined; // recreate on a later call
        return null;
    }
    const width = source.width;
    const height = source.height;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const maxView = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    if (
        !width ||
        !height ||
        width > maxTex ||
        height > maxTex ||
        width > maxView[0] ||
        height > maxView[1]
    ) {
        return null;
    }
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // Browsers may silently allocate a smaller buffer under memory pressure.
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) {
        return null;
    }
    try {
        // Clear stale errors so the check below is about this run only.
        for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++);
        gl.useProgram(r.program);
        gl.viewport(0, 0, width, height);
        gl.bindTexture(gl.TEXTURE_2D, r.texture);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            source,
        );
        gl.uniform2f(r.uTexel, 1 / width, 1 / height);
        gl.uniform1fv(r.uKernel, new Float32Array(kernel));
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) return null;
        return new ImageData(
            new Uint8ClampedArray(pixels.buffer),
            width,
            height,
        );
    } catch (error) {
        // e.g. a tainted cross-origin source
        console.warn("webgl convolution failed:", error);
        return null;
    }
}

/**
 * Sharpen a 2D canvas in place. Returns false (and leaves the canvas
 * untouched) when WebGL is unavailable.
 */
export function sharpenCanvasInPlace(
    target: HTMLCanvasElement,
    amount: number,
): boolean {
    if (!(amount > 0)) return false;
    const result = convolve3x3(target, sharpenKernel(amount));
    if (!result) return false;
    const ctx = target.getContext("2d");
    if (!ctx) return false;
    ctx.putImageData(result, 0, 0);
    return true;
}
