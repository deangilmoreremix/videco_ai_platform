/**
 * Tasks the worker runs in a sandboxed Node child (sandbox/child.ts). Input
 * and output travel as JSON files in the job's temp dir. Output is written
 * by the sandboxed process, so the parent treats it as untrusted and
 * re-validates it (tasks.ts).
 */
export type SerializedPolicy = { allowedPorts: number[]; allowAddresses?: string[] };

export type CaptureTaskInput = {
    url: string;
    outFile: string;
    policy: SerializedPolicy;
    timeoutMs: number;
    maxBytes: number;
    width: number;
    height: number;
    fullPage?: boolean;
    executablePath?: string | null;
    chromiumSandbox?: boolean;
};

export type RenderTaskInput = {
    serveUrl: string;
    browserExecutable: string | null;
    compositionId: string;
    inputProps: Record<string, unknown>;
    outFile: string;
    concurrency: number | null;
    maxFrames: number;
    timeoutMs?: number;
};

export type TranscribeTaskInput = {
    inputPath: string;
    whisperPath: string;
    whisperCppVersion: string;
    model: string;
    modelFolder: string;
    language: string | null;
};

export type TaskMap = {
    capture: { input: CaptureTaskInput; output: { finalUrl: string; bytes: number; transferredBytes: number; blockedRequests: number; title: string } };
    render: { input: RenderTaskInput; output: { durationInFrames: number; fps: number; width: number; height: number } };
    transcribe: { input: TranscribeTaskInput; output: { transcription: unknown } };
};

export type TaskName = keyof TaskMap;

export type TaskFile<K extends TaskName = TaskName> = { task: K; input: TaskMap[K]["input"] };

export type TaskResultFile =
    | { ok: true; result: unknown }
    | { ok: false; error: { name: string; message: string; permanent: boolean } };
