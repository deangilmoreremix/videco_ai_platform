import { supabase } from "src/services";

/** Job kinds handled by the self-hosted server worker (worker/). */
export type WorkerJobKind =
    | "personalized_intro"
    | "website_capture"
    | "transcribe"
    | "media_convert";

/** ok=false carries the HTTP status (0 = network error) and the message. */
export type EnqueueWorkerJobResult = {
    ok: boolean;
    jobId?: string;
    status: number;
    error?: string;
};

const API_BASE = `${
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co"
}/functions/v1/api`;

/**
 * Queue a server worker job (POST /api/worker/enqueue). Unlike callMuapi this
 * keeps the HTTP status, so callers can tell a quota stop (429) from a bad
 * lead (400/404). The worker writes results to the job and to the row
 * (e.g. ai_videos), so no client polling is needed to drive it.
 */
export async function enqueueWorkerJob(
    kind: WorkerJobKind,
    payload: Record<string, unknown>,
): Promise<EnqueueWorkerJobResult> {
    const {
        data: { session },
    } = await supabase.auth.getSession();
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
    try {
        const res = await fetch(`${API_BASE}/worker/enqueue`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(anonKey ? { apikey: anonKey } : {}),
                ...(session?.access_token
                    ? { Authorization: `Bearer ${session.access_token}` }
                    : {}),
            },
            body: JSON.stringify({ kind, payload }),
        });
        const body = (await res.json().catch(() => ({}))) as {
            error?: string;
            data?: { job_id?: string };
        };
        if (res.ok && body.data?.job_id) {
            return { ok: true, jobId: body.data.job_id, status: res.status };
        }
        return {
            ok: false,
            status: res.status,
            error: body.error || res.statusText || "Request failed",
        };
    } catch (e) {
        return {
            ok: false,
            status: 0,
            error: (e as Error)?.message || "Network error",
        };
    }
}

/**
 * Run `task` over `items` with at most `limit` in flight. `task` returns
 * false to stop starting new items (e.g. on a quota error).
 */
export async function runLimited<T>(
    items: T[],
    limit: number,
    task: (item: T) => Promise<boolean>,
): Promise<{ started: number; stopped: boolean }> {
    let next = 0;
    let stopped = false;
    const workers = Array.from(
        { length: Math.min(limit, items.length) },
        async () => {
            while (!stopped && next < items.length) {
                const item = items[next++];
                if (!(await task(item))) stopped = true;
            }
        },
    );
    await Promise.all(workers);
    return { started: next, stopped };
}
