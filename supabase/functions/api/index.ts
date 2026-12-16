// ============================================================================
// Comprehensive Muapi + OpenAI router (Supabase Edge Function)
// Stack: Supabase + Muapi + OpenAI only
// ============================================================================
//
// Implements every Muapi capability the app needs:
//   - Text-to-image (Flux, Midjourney, HiDream, Seedream, GPT-4o, Reve, Qwen)
//   - Image-to-image / Edit (Flux Kontext, SeedEdit, Nano-Banana, Qwen-Edit)
//   - Text-to-video (Veo, Kling, Wan, Seedance, Runway, Hailuo, Hunyuan, Pixverse, Vidu)
//   - Image-to-video (Kling, Veo, Wan, Seedance, Runway, Pixverse, Vidu, Midjourney)
//   - Lip-sync (Sync, LatentSync, Creatify, Veed)
//   - Music generation (Suno create / remix / extend)
//   - Audio (MMAudio text-to-audio, video-to-audio)
//   - AI Video Effects (Wan AI Effects: stylization, restoration, animation)
//   - Image enhancement (upscale, background-remover, face-swap, colorize)
//   - (Muapi account / key management is deliberately not exposed)
//   - File upload (pass-through to Muapi for hosted URLs)
//   - OpenAI: script generation, content ideas, captions
//   - Storyboarding (project + character + scene + shot CRUD + asset generation)
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    // apikey / x-client-info: sent by the app's Supabase-style requests.
    "Content-Type, Authorization, apikey, x-client-info, x-tenant-id, x-muapi-webhook-secret",
  "Content-Type": "application/json",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MUAPI_API_KEY = Deno.env.get("MUAPI_API_KEY")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const WEBHOOK_SHARED_SECRET = Deno.env.get("WEBHOOK_SHARED_SECRET") || "";

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const MUAPI_BASE = "https://api.muapi.ai/api/v1";

// Optional: a public URL Muapi should call when a prediction finishes
// (e.g. https://<site>/functions/v1/webhooks/muapi behind an endpoint that
// does not require a Supabase JWT). Unset by default: jobs are completed by
// the client polling GET /api/jobs?id=..&action=poll (pollUntilDone).
// Muapi cannot send custom headers, so the shared secret rides as ?secret=.
const MUAPI_WEBHOOK_URL = Deno.env.get("MUAPI_WEBHOOK_URL") || "";
const WEBHOOK_URL = MUAPI_WEBHOOK_URL
  ? `${MUAPI_WEBHOOK_URL}${MUAPI_WEBHOOK_URL.includes("?") ? "&" : "?"}${
      WEBHOOK_SHARED_SECRET ? `secret=${encodeURIComponent(WEBHOOK_SHARED_SECRET)}` : ""
    }`.replace(/[?&]$/, "")
  : "";

const LIPSYNC_MODEL = Deno.env.get("MUAPI_LIPSYNC_MODEL") || "sync-lipsync";

// Videco runs on Muapi + OpenAI + Supabase only. Muapi has no voice cloning,
// TTS or compositing, so voices come from OpenAI TTS and personalised videos
// are Muapi lip-syncs of the user's recording.
const MEDIA_BUCKET = Deno.env.get("VIDECO_MEDIA_BUCKET") || "videco-videos";
const T2V_MODEL = "veo3-fast-text-to-video";

const requestIdOf = (submit: any): string | undefined =>
  submit?.request_id || submit?.data?.request_id || submit?.id;

const uploadedUrlOf = (upload: any): string | undefined =>
  upload?.url || upload?.public_url || upload?.data?.url ||
  (typeof upload === "string" ? upload : undefined);

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: corsHeaders });

/** Error with an HTTP status, turned into a JSON response by the router. */
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Constant-time string comparison (webhook secrets). */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const MAX_TEXT = 4000;
const capText = (v: unknown, max = MAX_TEXT): string =>
  typeof v === "string" ? v.slice(0, max) : "";
const OPENAI_TEXT_MODELS = ["gpt-4o-mini", "gpt-4o"];
const pickTextModel = (m: unknown) =>
  typeof m === "string" && OPENAI_TEXT_MODELS.includes(m) ? m : "gpt-4o-mini";
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const DAILY_JOB_LIMIT = Number(Deno.env.get("VIDECO_DAILY_JOB_LIMIT") || "200");

// ============================================================================
// Muapi helpers
// ============================================================================
async function muapiSubmit(
  endpoint: string,
  payload: Record<string, unknown>,
  queryParams: Record<string, string> = {}
): Promise<any> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(endpoint) || !Object.hasOwn(MODELS, endpoint)) {
    throw new HttpError(400, `Unsupported model: ${String(endpoint).slice(0, 60)}`);
  }
  const url = new URL(`${MUAPI_BASE}/${endpoint}`);
  const params = { ...queryParams };
  if (!params.webhook && WEBHOOK_URL) params.webhook = WEBHOOK_URL;
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: { "x-api-key": MUAPI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

async function muapiPoll(requestId: string): Promise<any> {
  const res = await fetch(`${MUAPI_BASE}/predictions/${requestId}/result`, {
    headers: { "x-api-key": MUAPI_API_KEY },
  });
  return res.json();
}

async function muapiGet(path: string): Promise<any> {
  const res = await fetch(`${MUAPI_BASE}/${path}`, {
    headers: { "x-api-key": MUAPI_API_KEY },
  });
  return res.json();
}

async function muapiDelete(path: string): Promise<any> {
  const res = await fetch(`${MUAPI_BASE}/${path}`, {
    method: "DELETE",
    headers: { "x-api-key": MUAPI_API_KEY },
  });
  return res.json();
}

async function muapiUpload(file: File): Promise<any> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  const res = await fetch(`${MUAPI_BASE}/upload_file`, {
    method: "POST",
    headers: { "x-api-key": MUAPI_API_KEY },
    body: fd,
  });
  return res.json();
}

// ============================================================================
// OpenAI helpers
// ============================================================================
async function openaiResponses(
  input: string | Array<any>,
  opts: Record<string, unknown> = {}
): Promise<any> {
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ input, ...opts }),
  });
  return res.json();
}

/** OpenAI TTS voices (stored per user in profiles.ai_voice_id). */
const OPENAI_VOICES = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"];

/** OpenAI TTS -> upload to Muapi -> hosted audio URL usable by lipsync. */
async function synthesizeVoiceToMuapi(text: string, voice = "alloy"): Promise<string> {
  const allowed = OPENAI_VOICES;
  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "tts-1",
      input: text,
      voice: allowed.includes(voice) ? voice : "alloy",
    }),
  });
  if (!res.ok) throw new Error(`OpenAI TTS failed: ${res.status} ${await res.text()}`);
  const fd = new FormData();
  fd.append("file", new Blob([await res.arrayBuffer()], { type: "audio/mpeg" }), "voice.mp3");
  const upload = await fetch(`${MUAPI_BASE}/upload_file`, {
    method: "POST",
    headers: { "x-api-key": MUAPI_API_KEY },
    body: fd,
  }).then((r) => r.json());
  const url = uploadedUrlOf(upload);
  if (!url) throw new Error(`Muapi audio upload failed: ${JSON.stringify(upload)}`);
  return url;
}

/** The user's chosen OpenAI voice (set at the voice-preview step). */
async function getUserVoice(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data } = await supabase.from("profiles").select("ai_voice_id").eq("id", userId).maybeSingle();
  const v = (data as any)?.ai_voice_id;
  return OPENAI_VOICES.includes(v) ? v : null;
}

/** Speak `text` in the requested or saved voice; returns a hosted mp3 URL. */
async function speakAsUser(text: string, opts: { userId: string | null; voice?: string | null }): Promise<string> {
  const voice = (opts.voice && OPENAI_VOICES.includes(opts.voice) ? opts.voice : null) ||
    (await getUserVoice(opts.userId)) || "alloy";
  return synthesizeVoiceToMuapi(text, voice);
}

async function openaiExtractText(resp: any): Promise<string> {
  return (
    resp.output_text ||
    resp.output?.[0]?.content?.[0]?.text ||
    resp.choices?.[0]?.message?.content ||
    ""
  );
}

// ============================================================================
// Job persistence helpers
// ============================================================================
type JobType =
  | "text-to-video"
  | "image-to-video"
  | "text-to-image"
  | "image-edit"
  | "video-effects"
  | "lip-sync"
  | "upscale"
  | "background-remover"
  | "face-swap"
  | "music-create"
  | "music-remix"
  | "music-extend"
  | "audio-t2a"
  | "audio-v2v"
  | "storyboard-asset"
  | "ai-preview"
  | "ai-clone"
  | "ai-process"
  | "ai-onboarding";

type ResourceType = "video" | "image" | "audio" | "music" | "storyboard";

async function recordJob(opts: {
  tenantId: string;
  userId: string | null;
  type: JobType;
  model: string;
  requestId: string;
  input: Record<string, unknown>;
  resourceType?: ResourceType;
}): Promise<any> {
  const { data, error } = await supabase
    .from("jobs")
    .insert({
      tenant_id: opts.tenantId,
      user_id: opts.userId,
      type: opts.type,
      model: opts.model,
      provider: "muapi",
      request_id: opts.requestId,
      status: "processing",
      input: opts.input,
      resource_type: opts.resourceType,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

/** Normalise Muapi result shapes into a list of URLs. */
function extractOutputUrls(result: any): string[] {
  const raw = result?.outputs ?? result?.data?.outputs;
  if (Array.isArray(raw) && raw.length) {
    return raw
      .map((o: any) => (typeof o === "string" ? o : o?.url))
      .filter(Boolean);
  }
  const single =
    result?.video?.url || result?.image?.url || result?.url || result?.public_url;
  return single ? [single] : [];
}

/**
 * When a job was started for an existing row (clone -> videos.id,
 * campaign -> ai_videos.id), write the result back to that row so the
 * UI's realtime subscriptions pick it up.
 */
async function updateSourceRows(job: any, status: "completed" | "failed", url?: string) {
  const videoId = job?.input?.video_id;
  const aiVideoId = job?.input?.ai_video_id;
  // Only ever write into rows owned by the job's user.
  if (!job?.user_id) return;
  if (videoId) {
    await supabase
      .from("videos")
      .update(
        status === "completed"
          ? { final_url: url, url, preview: url, media_status: "completed" }
          : { media_status: "failed" },
      )
      .eq("id", videoId)
      .eq("user_id", job.user_id);
  }
  if (aiVideoId) {
    await supabase
      .from("ai_videos")
      .update(status === "completed" ? { status: "completed", url } : { status: "failed" })
      .eq("id", aiVideoId)
      .eq("user_id", job.user_id);
  }
}

async function persistOutputs(
  job: any,
  result: any,
  resourceType: ResourceType
): Promise<{ outputs: string[]; resource?: any }> {
  const outputs = extractOutputUrls(result);

  if (job?.input?.video_id || job?.input?.ai_video_id) {
    // Result belongs to an existing row; don't create a duplicate video.
    if (outputs.length) await updateSourceRows(job, "completed", outputs[0]);
    return { outputs };
  }

  if (!outputs.length || !job) return { outputs };

  if (resourceType === "video") {
    const { data } = await supabase
      .from("videos")
      .insert({
        tenant_id: job.tenant_id,
        user_id: job.user_id,
        url: outputs[0],
        type: job.type,
        source: "muapi",
        model: job.model,
        job_id: job.id,
        metadata: { muapi_request_id: job.request_id },
      })
      .select()
      .single();
    return { outputs, resource: data };
  }

  if (resourceType === "image") {
    const { data } = await supabase
      .from("images")
      .insert({
        tenant_id: job.tenant_id,
        user_id: job.user_id,
        url: outputs[0],
        source: "muapi",
        model: job.model,
        job_id: job.id,
        metadata: { muapi_request_id: job.request_id },
      })
      .select()
      .single();
    return { outputs, resource: data };
  }

  if (resourceType === "audio" || resourceType === "music") {
    const { data } = await supabase
      .from("audios")
      .insert({
        tenant_id: job.tenant_id,
        user_id: job.user_id,
        url: outputs[0],
        kind: resourceType,
        model: job.model,
        job_id: job.id,
        metadata: { muapi_request_id: job.request_id },
      })
      .select()
      .single();
    return { outputs, resource: data };
  }

  return { outputs };
}

async function finalizeJob(
  jobId: string,
  status: "completed" | "failed",
  result: any,
  error?: string
): Promise<void> {
  await supabase
    .from("jobs")
    .update({
      status,
      output: result,
      error: error || null,
      completed_at: new Date().toISOString(),
    })
    .eq("id", jobId);
}

// ============================================================================
// Auth helpers
// ============================================================================
async function getTenantFromRequest(req: Request): Promise<string | null> {
  // Derive the tenant from server-controlled data only. user_metadata and
  // profiles.tenant_id are writable by the user themselves (auth.updateUser
  // / profiles RLS), so trusting them would let anyone join any tenant.
  const auth = req.headers.get("authorization");
  if (!auth) return null;
  const token = auth.replace("Bearer ", "");
  const { data } = await supabase.auth.getUser(token);
  const user = data.user;
  if (!user) return null;

  const existing = (user.app_metadata as any)?.tenant_id;
  if (existing) return existing;

  // First Videco request from this user: give them their own tenant.
  const { data: tenant, error } = await supabase
    .from("tenants")
    .insert({ name: user.email ?? "Default Tenant" })
    .select("id")
    .single();
  if (error) {
    console.error("[api] tenant provisioning failed", error);
    return null;
  }
  // Re-read before writing so other apps' app_metadata keys are preserved.
  const { data: fresh } = await supabase.auth.admin.getUserById(user.id);
  const current = (fresh?.user?.app_metadata as any) || user.app_metadata || {};
  if (current.tenant_id) return current.tenant_id; // lost a race; keep theirs
  await supabase.auth.admin.updateUserById(user.id, {
    app_metadata: { ...current, tenant_id: tenant.id },
  });
  await supabase.from("profiles").update({ tenant_id: tenant.id }).eq("id", user.id).is("tenant_id", null);
  return tenant.id;
}

/** Caller must own the row (rows are owned by user_id, as in RLS). */
async function ownsRow(table: "videos" | "ai_videos" | "leads", id: unknown, userId: string | null): Promise<boolean> {
  if (!userId || id == null || id === "") return false;
  const { data } = await supabase.from(table).select("id").eq("id", id).eq("user_id", userId).maybeSingle();
  return !!data;
}

async function ownsStoryboardProject(projectId: unknown, tenantId: string): Promise<boolean> {
  if (!projectId) return false;
  const { data } = await supabase
    .from("storyboard_projects").select("id").eq("id", projectId).eq("tenant_id", tenantId).maybeSingle();
  return !!data;
}

/** Simple per-user daily cap on paid generations. */
async function enforceDailyQuota(userId: string): Promise<void> {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [{ count: jobs }, { count: scripts }] = await Promise.all([
    supabase.from("jobs").select("id", { count: "exact", head: true })
      .eq("user_id", userId).gte("created_at", since),
    supabase.from("scripts").select("id", { count: "exact", head: true })
      .eq("user_id", userId).gte("created_at", since),
  ]);
  if ((jobs ?? 0) + (scripts ?? 0) >= DAILY_JOB_LIMIT) {
    throw new HttpError(429, "Daily generation limit reached");
  }
}

/** Owner of a video, for attributing anonymous viewer submissions. */
async function videoOwner(videoId: unknown): Promise<{ id: string; user_id: string; tenant_id: string | null } | null> {
  if (typeof videoId !== "string" || !/^[0-9a-f-]{36}$/i.test(videoId)) return null;
  const { data } = await supabase.from("videos").select("id, user_id, tenant_id").eq("id", videoId).maybeSingle();
  return (data as any) || null;
}

const str = (v: unknown, max: number): string | null =>
  typeof v === "string" ? v.slice(0, max) : v == null ? null : String(v).slice(0, max);

/** Keep anonymous JSON payloads small. */
function limitJson(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object") return {};
  const text = JSON.stringify(v);
  return text.length > 20000 ? { truncated: true } : (v as Record<string, unknown>);
}

// ============================================================================
// Server worker jobs (worker/ service; queue in migration 20261202)
// ============================================================================
// Mirrors worker/src/jobs.ts validatePayload. The worker re-validates every
// payload and does the DNS-level SSRF checks; this rejects bad input early.
const WORKER_KINDS = ["personalized_intro", "website_capture", "transcribe", "media_convert"] as const;
type WorkerKind = (typeof WORKER_KINDS)[number];
const WORKER_RESOURCE: Record<WorkerKind, ResourceType | undefined> = {
  personalized_intro: "video",
  website_capture: "image",
  transcribe: undefined,
  media_convert: undefined,
};
// Per-kind daily caps (inside the overall VIDECO_DAILY_JOB_LIMIT), e.g.
// VIDECO_WORKER_KIND_LIMITS={"website_capture":50}. Enforced atomically by
// the videco_enqueue_worker_job RPC together with the daily limit.
const WORKER_KIND_LIMITS: Record<WorkerKind, number> = (() => {
  const defaults: Record<WorkerKind, number> = {
    personalized_intro: DAILY_JOB_LIMIT,
    website_capture: 100,
    transcribe: 50,
    media_convert: 50,
  };
  try {
    const raw = JSON.parse(Deno.env.get("VIDECO_WORKER_KIND_LIMITS") || "{}");
    for (const k of Object.keys(defaults) as WorkerKind[]) {
      const n = Number(raw?.[k]);
      if (Number.isInteger(n) && n >= 0) defaults[k] = n;
    }
  } catch {
    console.error("[api] VIDECO_WORKER_KIND_LIMITS is not valid JSON; using defaults");
  }
  return defaults;
})();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WHISPER_MODELS = ["tiny", "tiny.en", "base", "base.en", "small", "small.en"];

function validateWorkerPayload(kind: WorkerKind, raw: unknown): Record<string, unknown> {
  const bad = (m: string): never => {
    throw new HttpError(400, m);
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("payload must be an object");
  if (JSON.stringify(raw).length > 64 * 1024) bad("payload too large");
  const o = raw as Record<string, unknown>;
  const has = (k: string) => o[k] !== undefined && o[k] !== null && o[k] !== "";
  const uuid = (k: string, req = false) => {
    if (!has(k)) return req ? bad(`${k} is required`) : undefined;
    return typeof o[k] === "string" && UUID_RE.test(o[k] as string) ? (o[k] as string).toLowerCase() : bad(`${k} must be a uuid`);
  };
  const bigId = (k: string) => {
    if (!has(k)) return undefined;
    const s = typeof o[k] === "number" ? String(o[k]) : o[k];
    return typeof s === "string" && /^[1-9][0-9]{0,18}$/.test(s) ? s : bad(`${k} must be a positive integer id`);
  };
  const text = (k: string, max: number, req = false) => {
    if (!has(k)) return req ? bad(`${k} is required`) : undefined;
    if (typeof o[k] !== "string") bad(`${k} must be a string`);
    const t = (o[k] as string).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!t && req) bad(`${k} is required`);
    if (t.length > max) bad(`${k} is longer than ${max} characters`);
    return t || undefined;
  };
  const httpUrl = (k: string, req = false, value: unknown = o[k]) => {
    if (value === undefined || value === null || value === "") return req ? bad(`${k} is required`) : undefined;
    if (typeof value !== "string" || value.length > 2048) bad(`${k} must be a URL of at most 2048 characters`);
    let s = (value as string).trim();
    if (k === "website" || k === "url") {
      if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
    }
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return bad(`${k} is not a valid URL`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") bad(`${k} must use http or https`);
    if (u.username || u.password) bad(`${k} must not contain credentials`);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata)$/i.test(host) ||
        /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host.includes(":")) {
      bad(`${k} is not allowed`);
    }
    return u.toString();
  };
  const num = (k: string, min: number, max: number, int = false) => {
    if (!has(k)) return undefined;
    const n = typeof o[k] === "string" ? Number(o[k]) : o[k];
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) {
      bad(`${k} must be a number in [${min}, ${max}]`);
    }
    return n as number;
  };
  const bool = (k: string) => {
    if (o[k] === undefined || o[k] === null) return undefined;
    return typeof o[k] === "boolean" ? (o[k] as boolean) : bad(`${k} must be a boolean`);
  };
  const oneOf = (k: string, allowed: readonly string[]) => {
    if (!has(k)) return undefined;
    return allowed.includes(o[k] as string) ? (o[k] as string) : bad(`${k} must be one of ${allowed.join(", ")}`);
  };
  const clean = (v: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));

  if (kind === "personalized_intro") {
    let brand: Record<string, string> | undefined;
    if (o.brand !== undefined && o.brand !== null) {
      const b = o.brand as Record<string, unknown>;
      const hex = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v);
      if (typeof b !== "object" || !hex(b.primary_color) || !hex(b.text_color)) bad("brand colors must be hex (#rrggbb)");
      brand = { primary_color: b.primary_color as string, text_color: b.text_color as string };
    }
    return clean({
      video_id: uuid("video_id", true),
      ai_video_id: bigId("ai_video_id"),
      lead_id: uuid("lead_id"),
      first_name: text("first_name", 80, true),
      greeting: text("greeting", 80),
      website: httpUrl("website"),
      background_image_url: httpUrl("background_image_url"),
      background_video_url: httpUrl("background_video_url"),
      logo_url: httpUrl("logo_url"),
      intro_sec: num("intro_sec", 1, 15),
      use_captions: bool("use_captions"),
      caption_style: oneOf("caption_style", ["line", "tiktok"]),
      brand,
      // Render cost bounds (the worker enforces them again).
      width: num("width", 64, 1920, true),
      height: num("height", 64, 1920, true),
      fps: num("fps", 10, 60, true),
    });
  }
  if (kind === "website_capture") {
    return clean({
      url: httpUrl("url", true),
      ai_video_id: bigId("ai_video_id"),
      lead_id: uuid("lead_id"),
      full_page: bool("full_page"),
      width: num("width", 320, 3840, true),
      height: num("height", 240, 2160, true),
    });
  }
  if (kind === "transcribe") {
    return clean({
      video_id: uuid("video_id", true),
      language: text("language", 32),
      model: oneOf("model", WHISPER_MODELS),
      save: bool("save"),
    });
  }
  const operation = oneOf("operation", ["webm_to_mp4", "image_convert"]);
  if (operation === "webm_to_mp4") {
    const out = clean({
      operation,
      video_id: uuid("video_id"),
      source_url: httpUrl("source_url"),
      replace: bool("replace"),
    });
    if (!out.video_id && !out.source_url) bad("video_id or source_url is required");
    if (out.replace && !out.video_id) bad("replace needs video_id");
    return out;
  }
  if (operation === "image_convert") {
    return clean({
      operation,
      source_url: httpUrl("source_url", true),
      format: oneOf("format", ["png", "jpeg", "webp"]),
      max_width: num("max_width", 16, 8192, true),
      max_height: num("max_height", 16, 8192, true),
      quality: num("quality", 1, 100, true),
    });
  }
  return bad("operation is required (webm_to_mp4 | image_convert)");
}

/** A new integration key: `api_<64 hex chars>_videco.io` (256 random bits). */
function newApiKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `api_${hex}_videco.io`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function getUserIdFromRequest(req: Request): Promise<string | null> {
  const auth = req.headers.get("authorization");
  if (!auth) return null;
  const { data } = await supabase.auth.getUser(auth.replace("Bearer ", ""));
  return data.user?.id || null;
}

// ============================================================================
// Muapi capability map
// ============================================================================
const MODELS: Record<string, { type: string; resource: string }> = {
  // Image generation
  "flux-schnell": { type: "text-to-image", resource: "image" },
  "flux-dev": { type: "text-to-image", resource: "image" },
  "midjourney": { type: "text-to-image", resource: "image" },
  "gpt4o": { type: "text-to-image", resource: "image" },
  "hidream-fast": { type: "text-to-image", resource: "image" },
  "seedream": { type: "text-to-image", resource: "image" },
  "reve": { type: "text-to-image", resource: "image" },
  "qwen": { type: "text-to-image", resource: "image" },
  // Image edit
  "flux-kontext-dev": { type: "image-edit", resource: "image" },
  "flux-kontext-pro": { type: "image-edit", resource: "image" },
  "flux-kontext-max": { type: "image-edit", resource: "image" },
  "bytedance-seededit-v3": { type: "image-edit", resource: "image" },
  // Text-to-video
  "veo3-fast-text-to-video": { type: "text-to-video", resource: "video" },
  "veo3-text-to-video": { type: "text-to-video", resource: "video" },
  "kling-master-text-to-video": { type: "text-to-video", resource: "video" },
  "wan2.1-text-to-video": { type: "text-to-video", resource: "video" },
  "wan2.2-text-to-video": { type: "text-to-video", resource: "video" },
  "seedance-pro-t2v": { type: "text-to-video", resource: "video" },
  "seedance-lite-t2v": { type: "text-to-video", resource: "video" },
  "runway-text-to-video": { type: "text-to-video", resource: "video" },
  "hunyuan-text-to-video": { type: "text-to-video", resource: "video" },
  "pixverse-v5-t2v": { type: "text-to-video", resource: "video" },
  "vidu-v2.0-t2v": { type: "text-to-video", resource: "video" },
  "minimax-hailuo-02-std-t2v": { type: "text-to-video", resource: "video" },
  "minimax-hailuo-02-pro-t2v": { type: "text-to-video", resource: "video" },
  // Image-to-video (use same endpoint with image_url)
  "kling-o1-standard-image-to-video": { type: "image-to-video", resource: "video" },
  "kling-o1-pro-image-to-video": { type: "image-to-video", resource: "video" },
  "kling-o1-master-image-to-video": { type: "image-to-video", resource: "video" },
  "veo3.1-fast-image-to-video": { type: "image-to-video", resource: "video" },
  "wan2.5-image-to-video-fast": { type: "image-to-video", resource: "video" },
  "seedance-v1.5-pro-i2v-fast": { type: "image-to-video", resource: "video" },
  "grok-imagine-image-to-video": { type: "image-to-video", resource: "video" },
  // Lip-sync
  "sync-lipsync": { type: "lip-sync", resource: "video" },
  "latentsync-video": { type: "lip-sync", resource: "video" },
  "creatify-lipsync": { type: "lip-sync", resource: "video" },
  "veed-lipsync": { type: "lip-sync", resource: "video" },
  // Music
  "suno-create-music": { type: "music-create", resource: "music" },
  "suno-remix-music": { type: "music-remix", resource: "music" },
  "suno-extend-music": { type: "music-extend", resource: "music" },
  // Audio
  "mmaudio-v2-text-to-audio": { type: "audio-t2a", resource: "audio" },
  "mmaudio-v2-video-to-video": { type: "audio-v2v", resource: "audio" },
  // AI video effects (Wan)
  "generate_wan_ai_effects": { type: "video-effects", resource: "video" },
  // Defaults used by the image / face-swap routes
  "image-upscale": { type: "upscale", resource: "image" },
  "background-remover": { type: "background-remover", resource: "image" },
  "face-swap": { type: "face-swap", resource: "video" },
};

function pickModel(model: string | undefined, fallback: string) {
  return MODELS[model || fallback]
    ? model || fallback
    : fallback;
}

// ============================================================================
// Router
// ============================================================================
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, "").replace(/^functions\/v1\/api\/?/, "");
  const segments = path.split("/").filter(Boolean);

  try {
    // JSON bodies are small; only multipart uploads may be large.
    const isMultipart = (req.headers.get("content-type") || "").includes("multipart/form-data");
    const contentLength = Number(req.headers.get("content-length") || "0");
    if (!isMultipart && contentLength > 1024 * 1024) return json({ error: "Request too large" }, 413);

    // Paid generations (Muapi / OpenAI): require a user and apply the daily cap.
    const COST_ROUTES = ["images", "videos", "music", "audio", "ai", "storyboard", "upload"];
    if (req.method === "POST" && COST_ROUTES.includes(segments[0]) &&
        !(segments[0] === "storyboard" && segments[1] !== "generate")) {
      const callerId = await getUserIdFromRequest(req);
      if (!callerId) return json({ error: "Auth required" }, 401);
      await enforceDailyQuota(callerId);
    }

    // ========================================================================
    // WEBHOOKS (no auth required, verified by shared secret)
    // ========================================================================
    if (segments[0] === "webhooks" && segments[1] === "muapi") {
      if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
      const provided =
        req.headers.get("x-muapi-webhook-secret") || url.searchParams.get("secret");
      // Without a configured secret anyone could mark jobs complete with
      // arbitrary URLs, so the webhook is disabled until one is set.
      if (!WEBHOOK_SHARED_SECRET || !provided || !safeEqual(provided, WEBHOOK_SHARED_SECRET)) {
        return json({ error: "Invalid webhook secret" }, 401);
      }
      const payload = await req.json();
      const requestId = payload.request_id || payload.id || payload.data?.request_id;
      const status = payload.status || payload.data?.status;

      if (requestId) {
        const { data: job } = await supabase
          .from("jobs")
          .select("*")
          .eq("request_id", requestId)
          .single();
        if (job) {
          if (status === "completed") {
            const result = { outputs: payload.outputs || [], raw: payload };
            const resourceType = (job.resource_type ||
              MODELS[job.model]?.resource ||
              "video") as ResourceType;
            await persistOutputs(job, result, resourceType);
            await finalizeJob(job.id, "completed", result);
          } else if (status === "failed") {
            await updateSourceRows(job, "failed");
            await finalizeJob(job.id, "failed", payload, payload.error);
          }
        }
      }
      return json({ received: true });
    }

    // Muapi account / key management is intentionally NOT proxied: the
    // gateway only requires the public anon JWT, so those routes let anyone
    // list, create or delete the Muapi API keys and top up the account.
    // Manage them at https://muapi.ai instead.

    // ========================================================================
    // MUAPI MODEL CATALOG (live fetch)
    // ========================================================================
    if (segments[0] === "models" && req.method === "GET") {
      try {
        const result = await muapiGet("models");
        return json(result);
      } catch (err) {
        // Fallback: return static catalog
        return json({
          source: "static-fallback",
          models: Object.keys(MODELS).map((id) => ({
            id,
            ...MODELS[id],
          })),
        });
      }
    }

    // ========================================================================
    // MUAPI FILE UPLOAD
    // ========================================================================
    if (segments[0] === "upload" && req.method === "POST") {
      if (!(await getUserIdFromRequest(req))) return json({ error: "Auth required" }, 401);
      const ct = req.headers.get("content-type") || "";
      if (ct.includes("multipart/form-data")) {
        const fd = await req.formData();
        const file = fd.get("file") as File;
        if (!file) return json({ error: "file required" }, 400);
        if (file.size > MAX_UPLOAD_BYTES) return json({ error: "File too large" }, 413);
        return json(await muapiUpload(file));
      }
      // Upload-by-URL was removed: fetching arbitrary URLs server-side let
      // callers read internal endpoints (SSRF).
      return json({ error: "Provide a multipart file" }, 400);
    }

    // ========================================================================
    // IMAGE GENERATION (text-to-image)
    // ========================================================================
    if (segments[0] === "images" && segments[1] === "text-to-image" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, model = "flux-schnell", ...rest } = await req.json();
      const submit = await muapiSubmit(model, { prompt, ...rest });
      if (!submit.request_id && !submit.data?.request_id) {
        return json({ error: "Muapi submit failed", detail: submit }, 502);
      }
      const requestId = submit.request_id || submit.data.request_id;
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "text-to-image",
        model,
        requestId,
        input: { prompt, ...rest },
        resourceType: "image",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // IMAGE EDIT (inpaint, upscale, etc.)
    // ========================================================================
    if (segments[0] === "images" && segments[1] === "edit" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, image_url, model = "flux-kontext-pro", ...rest } = await req.json();
      const submit = await muapiSubmit(model, { prompt, image_url, ...rest });
      if (!submit.request_id && !submit.data?.request_id) {
        return json({ error: "Muapi submit failed", detail: submit }, 502);
      }
      const requestId = submit.request_id || submit.data.request_id;
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "image-edit",
        model,
        requestId,
        input: { prompt, image_url, ...rest },
        resourceType: "image",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // TEXT-TO-VIDEO
    // ========================================================================
    if (segments[0] === "videos" && segments[1] === "text-to-video" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, model = "veo3-fast-text-to-video", ...rest } = await req.json();
      const submit = await muapiSubmit(model, { prompt, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "text-to-video",
        model,
        requestId,
        input: { prompt, ...rest },
        resourceType: "video",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // IMAGE-TO-VIDEO
    // ========================================================================
    if (segments[0] === "videos" && segments[1] === "image-to-video" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, image_url, model = "kling-o1-standard-image-to-video", ...rest } = await req.json();
      const submit = await muapiSubmit(model, { prompt, image_url, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "image-to-video",
        model,
        requestId,
        input: { prompt, image_url, ...rest },
        resourceType: "video",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // LIP-SYNC
    // ========================================================================
    if (segments[0] === "videos" && segments[1] === "lip-sync" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, video_url, audio_url, model = "sync-lipsync", ...rest } = await req.json();
      const endpoint = model; // sync-lipsync | latentsync-video | creatify-lipsync | veed-lipsync
      const submit = await muapiSubmit(endpoint, { video_url, audio_url, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "lip-sync",
        model,
        requestId,
        input: { video_url, audio_url, ...rest },
        resourceType: "video",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // VIDEO EFFECTS (Wan AI Effects: stylization, restoration, animation)
    // ========================================================================
    if (segments[0] === "videos" && segments[1] === "effects" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, image_url, name, aspect_ratio = "16:9", resolution = "480p", quality = "medium", duration = 5 } = await req.json();
      const submit = await muapiSubmit("generate_wan_ai_effects", {
        prompt,
        image_url,
        name,
        aspect_ratio,
        resolution,
        quality,
        duration,
      });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "video-effects",
        model: "generate_wan_ai_effects",
        requestId,
        input: { prompt, image_url, name, aspect_ratio, resolution, quality, duration },
        resourceType: "video",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // IMAGE UPSCALE
    // ========================================================================
    if (segments[0] === "images" && segments[1] === "upscale" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, image_url, model, ...rest } = await req.json();
      const submit = await muapiSubmit(model || "image-upscale", { image_url, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "upscale",
        model: model || "image-upscale",
        requestId,
        input: { image_url, ...rest },
        resourceType: "image",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // BACKGROUND REMOVER
    // ========================================================================
    if (segments[0] === "images" && segments[1] === "background-remover" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, image_url, model, ...rest } = await req.json();
      const submit = await muapiSubmit(model || "background-remover", { image_url, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "background-remover",
        model: model || "background-remover",
        requestId,
        input: { image_url, ...rest },
        resourceType: "image",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // FACE SWAP
    // ========================================================================
    if (segments[0] === "videos" && segments[1] === "face-swap" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, source_url, target_url, model, ...rest } = await req.json();
      const submit = await muapiSubmit(model || "face-swap", {
        source_url,
        target_url,
        ...rest,
      });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "face-swap",
        model: model || "face-swap",
        requestId,
        input: { source_url, target_url, ...rest },
        resourceType: "video",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // MUSIC (Suno create / remix / extend)
    // ========================================================================
    if (segments[0] === "music" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, model = "suno-create-music", ...rest } = await req.json();
      const jobType: JobType =
        model === "suno-remix-music" ? "music-remix" :
        model === "suno-extend-music" ? "music-extend" : "music-create";
      const submit = await muapiSubmit(model, { prompt, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: jobType,
        model,
        requestId,
        input: { prompt, ...rest },
        resourceType: "music",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // AUDIO (MMAudio text-to-audio / video-to-audio)
    // ========================================================================
    if (segments[0] === "audio" && segments[1] === "text-to-audio" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, prompt, model = "mmaudio-v2-text-to-audio", ...rest } = await req.json();
      const submit = await muapiSubmit(model, { prompt, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "audio-t2a",
        model,
        requestId,
        input: { prompt, ...rest },
        resourceType: "audio",
      });
      return json({ job, muapi: submit });
    }

    if (segments[0] === "audio" && segments[1] === "video-to-audio" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, video_url, prompt, model = "mmaudio-v2-video-to-video", ...rest } = await req.json();
      const submit = await muapiSubmit(model, { video_url, prompt, ...rest });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "audio-v2v",
        model,
        requestId,
        input: { video_url, prompt, ...rest },
        resourceType: "audio",
      });
      return json({ job, muapi: submit });
    }

    // ========================================================================
    // STORYBOARDING (Project + Character + Scene + Shot)
    // ========================================================================
    if (segments[0] === "storyboard" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { user_id, name, brief } = await req.json();
      const { data, error } = await supabase
        .from("storyboard_projects")
        .insert({
          tenant_id: tenantId,
          user_id: await getUserIdFromRequest(req),
          name: capText(name, 200),
          brief: capText(brief),
        })
        .select()
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    if (segments[0] === "storyboard" && req.method === "GET") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { data, error } = await supabase
        .from("storyboard_projects")
        .select("*, storyboard_characters(*), storyboard_episodes(*)")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return json(data);
    }

    if (segments[0] === "storyboard" && segments[1] === "character" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const body = await req.json();
      if (!(await ownsStoryboardProject(body.project_id, tenantId))) {
        return json({ error: "Project not found" }, 404);
      }
      const { data, error } = await supabase
        .from("storyboard_characters")
        .insert({
          tenant_id: tenantId,
          project_id: body.project_id,
          name: capText(body.name, 200),
          static_features: capText(body.static_features),
          dynamic_features: capText(body.dynamic_features),
          reference_image_url: capText(body.reference_image_url, 2000) || null,
        })
        .select()
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    if (segments[0] === "storyboard" && segments[1] === "episode" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const body = await req.json();
      if (!(await ownsStoryboardProject(body.project_id, tenantId))) {
        return json({ error: "Project not found" }, 404);
      }
      const { data, error } = await supabase
        .from("storyboard_episodes")
        .insert({
          tenant_id: tenantId,
          project_id: body.project_id,
          episode_number: Number(body.episode_number) || 1,
          title: capText(body.title, 300) || null,
          setting: capText(body.setting) || null,
          mood: capText(body.mood, 200) || null,
        })
        .select()
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    if (segments[0] === "storyboard" && segments[1] === "generate" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { episode_id, shot_index, character_ids, prompt, model = "veo3-fast-text-to-video" } = await req.json();

      const { data: ep } = await supabase
        .from("storyboard_episodes")
        .select("*")
        .eq("id", episode_id)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (!ep) return json({ error: "Episode not found" }, 404);

      let mergedPrompt = prompt;
      if (character_ids?.length) {
        const { data: chars } = await supabase
          .from("storyboard_characters")
          .select("*")
          .eq("tenant_id", tenantId)
          .in("id", character_ids);
        const desc = (chars || []).map((c: any) => `${c.name}: ${c.static_features || ""} ${c.dynamic_features || ""}`).join("; ");
        mergedPrompt = `${prompt}. Characters: ${desc}. Setting: ${ep?.setting || ""}.`;
      }

      const submit = await muapiSubmit(model, { prompt: mergedPrompt });
      const requestId = submit.request_id || submit.data?.request_id;
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);
      const job = await recordJob({
        tenantId,
        userId: await getUserIdFromRequest(req),
        type: "storyboard-asset",
        model,
        requestId,
        input: { episode_id, shot_index, character_ids, prompt: mergedPrompt },
        resourceType: "video",
      });

      await supabase.from("storyboard_shots").insert({
        episode_id,
        shot_index,
        prompt: mergedPrompt,
        model,
        job_id: job.id,
        tenant_id: tenantId,
      });

      return json({ job, muapi: submit });
    }

    // ========================================================================
    // JOBS (poll + list)
    // ========================================================================
    if (segments[0] === "jobs" && req.method === "GET") {
      const url = new URL(req.url);
      const id = url.searchParams.get("id");
      const action = url.searchParams.get("action");
      const tenantId = await getTenantFromRequest(req);

      if (id && action === "poll") {
        const { data: job } = await supabase
          .from("jobs")
          .select("*")
          .eq("id", id)
          .single();
        if (!job || !tenantId || job.tenant_id !== tenantId) {
          return json({ error: "Job not found" }, 404);
        }
        if (job.status === "completed" || job.status === "failed") {
          return json({ status: job.status, outputs: extractOutputUrls(job.output), error: job.error });
        }
        if (!job.request_id) return json({ status: job.status });
        const result = await muapiPoll(job.request_id);
        const status = result.status || result.data?.status;
        if (status === "completed") {
          const resourceType = (job.resource_type ||
            MODELS[job.model]?.resource ||
            "video") as ResourceType;
          const { outputs, resource } = await persistOutputs(job, result, resourceType);
          await finalizeJob(job.id, "completed", result);
          return json({ status: "completed", outputs, resource });
        }
        if (status === "failed") {
          await updateSourceRows(job, "failed");
          await finalizeJob(job.id, "failed", result, result.error || result.data?.error);
          return json({ status: "failed", error: result.error });
        }
        return json({ status, result });
      }

      if (!tenantId) return json({ error: "Auth required" }, 401);
      let query = supabase
        .from("jobs")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .limit(50);
      const type = url.searchParams.get("type");
      if (type) query = query.eq("type", type);
      const { data, error } = await query;
      if (error) throw error;
      return json(data);
    }

    // ========================================================================
    // VIDEOS / IMAGES / AUDIOS (CRUD with tenant isolation)
    // ========================================================================
    if (segments[0] === "videos" && req.method === "GET") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const url = new URL(req.url);
      let q = supabase.from("videos").select("*").eq("tenant_id", tenantId).order("created_at", { ascending: false });
      const userId = url.searchParams.get("user_id");
      if (userId) q = q.eq("user_id", userId);
      const { data, error } = await q;
      if (error) throw error;
      return json(data);
    }

    if (segments[0] === "videos" && req.method === "DELETE") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { error } = await supabase
        .from("videos")
        .delete()
        .eq("id", segments[1])
        .eq("tenant_id", tenantId);
      if (error) throw error;
      return json({ ok: true });
    }

    if (segments[0] === "images" && req.method === "GET") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { data, error } = await supabase
        .from("images")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return json(data);
    }

    if (segments[0] === "images" && req.method === "DELETE") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { error } = await supabase
        .from("images")
        .delete()
        .eq("id", segments[1])
        .eq("tenant_id", tenantId);
      if (error) throw error;
      return json({ ok: true });
    }

    if (segments[0] === "audios" && req.method === "GET") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { data, error } = await supabase
        .from("audios")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return json(data);
    }

    // ========================================================================
    // OPENAI: Script / Idea / Caption / Hashtag / Title generation
    // ========================================================================
    if (segments[0] === "ai" && segments[1] === "script" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const raw = await req.json();
      const prompt = capText(raw.prompt);
      const model = pickTextModel(raw.model);
      const tone = capText(raw.tone, 40) || "professional";
      const max_words = Math.min(Math.max(Number(raw.max_words) || 120, 10), 600);
      const sysPrompt = `You are a top-tier sales copywriter. Write a ${tone} video script under ${max_words} words. Output only the script.`;
      const resp = await openaiResponses(
        [
          { role: "system", content: sysPrompt },
          { role: "user", content: prompt },
        ],
        { model }
      );
      const text = await openaiExtractText(resp);
      const { data, error } = await supabase
        .from("scripts")
        .insert({ tenant_id: tenantId, user_id: await getUserIdFromRequest(req), prompt, output: text, model, kind: "script" })
        .select()
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    if (segments[0] === "ai" && segments[1] === "ideas" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const raw = await req.json();
      const prompt = capText(raw.prompt);
      const model = pickTextModel(raw.model);
      const count = Math.min(Math.max(Number(raw.count) || 5, 1), 10);
      const resp = await openaiResponses(
        `Generate ${count} short, punchy personalized video ideas based on: ${prompt}. Return as a JSON array of strings.`,
        { model }
      );
      const text = await openaiExtractText(resp);
      let ideas: string[] = [];
      try {
        const match = text.match(/\[[\s\S]*\]/);
        ideas = match ? JSON.parse(match[0]) : text.split("\n").filter(Boolean);
      } catch {
        ideas = text.split("\n").filter(Boolean);
      }
      const { data, error } = await supabase
        .from("scripts")
        .insert({ tenant_id: tenantId, user_id: await getUserIdFromRequest(req), prompt, output: text, model, kind: "ideas" })
        .select()
        .single();
      if (error) throw error;
      return json({ script: data, ideas });
    }

    if (segments[0] === "ai" && segments[1] === "caption" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const raw = await req.json();
      const prompt = capText(raw.prompt);
      const platform = capText(raw.platform, 40) || "linkedin";
      const model = pickTextModel(raw.model);
      const resp = await openaiResponses(
        `Write a short ${platform} caption with hashtags for this video concept: ${prompt}`,
        { model }
      );
      const text = await openaiExtractText(resp);
      return json({ caption: text });
    }

    if (segments[0] === "ai" && segments[1] === "improve" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const raw = await req.json();
      const text = capText(raw.text);
      const model = pickTextModel(raw.model);
      const resp = await openaiResponses(
        `Improve the following video script for clarity, tone, and conversion. Return only the improved script.\n\n${text}`,
        { model }
      );
      const improved = await openaiExtractText(resp);
      const { data, error } = await supabase
        .from("scripts")
        .insert({ tenant_id: tenantId, user_id: await getUserIdFromRequest(req), prompt: text, output: improved, model, kind: "improved" })
        .select()
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    // ========================================================================
    // SUPABASE STORAGE HELPERS
    // ========================================================================
    if (segments[0] === "storage" && segments[1] === "upload" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const uploaderId = await getUserIdFromRequest(req);
      const fd = await req.formData();
      const file = fd.get("file") as File;
      if (!file || !uploaderId) return json({ error: "file required" }, 400);
      if (file.size > MAX_UPLOAD_BYTES) return json({ error: "File too large" }, 413);
      // Shared project: only Videco's bucket, only the caller's folder.
      const bucket = MEDIA_BUCKET;
      const safeName = String(file.name || "upload").replace(/[^\w.-]+/g, "_").slice(0, 120);
      const path = `${uploaderId}/${crypto.randomUUID()}-${safeName}`;
      const { error } = await supabase.storage.from(bucket).upload(path, file, {
        contentType: file.type,
        upsert: false,
      });
      if (error) throw error;
      const { data: pub } = supabase.storage.from(bucket).getPublicUrl(path);
      return json({ path, url: pub.publicUrl });
    }

    if (segments[0] === "storage" && segments[1] === "signed-url" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { bucket = MEDIA_BUCKET, path, expiresIn = 3600 } = await req.json();
      // Shared project: never sign URLs for other apps' buckets.
      if (bucket !== MEDIA_BUCKET) return json({ error: "Bucket not allowed" }, 403);
      const { data, error } = await supabase.storage
        .from(bucket)
        .createSignedUrl(path, expiresIn);
      if (error) throw error;
      return json(data);
    }

    // ========================================================================
    // LEADS / SUBMISSIONS / FEEDBACK
    // ========================================================================
    // ========================================================================
    // API KEYS (for integrations; used by the Next.js /api/v1 routes)
    // Only a SHA-256 hash and a display prefix are stored; the full key is
    // returned once, when it is created.
    // ========================================================================
    if (segments[0] === "keys" && !segments[1]) {
      const userId = await getUserIdFromRequest(req);
      if (!userId) return json({ error: "Auth required" }, 401);

      if (req.method === "GET") {
        const { data, error } = await supabase
          .from("apikey")
          .select("key_prefix, created_at, last_used_at")
          .eq("user_id", userId)
          .is("revoked_at", null)
          .maybeSingle();
        if (error) throw error;
        return json({ key: data ?? null });
      }

      if (req.method === "DELETE") {
        // Revoke the key the user was looking at, not whatever is active now:
        // another tab may have replaced it in the meantime.
        const body = await req.json().catch(() => ({}));
        const prefix = typeof body?.key_prefix === "string" ? body.key_prefix : "";
        if (!prefix) return json({ error: "key_prefix is required" }, 400);
        const { data, error } = await supabase
          .from("apikey")
          .update({ revoked_at: new Date().toISOString() })
          .eq("user_id", userId)
          .eq("key_prefix", prefix)
          .is("revoked_at", null)
          .select("id");
        if (error) throw error;
        if (!data?.length) {
          return json({ error: "Your API key changed. Reload the page and try again." }, 409);
        }
        return json({ revoked: true });
      }

      if (req.method === "POST") {
        // Same rule as Settings: Lite plans can't create keys.
        const { data: plans, error: planError } = await supabase
          .from("plan")
          .select("plan_name")
          .eq("user_id", userId);
        if (planError) throw planError;
        // Refuse only when every plan row is Lite: a user who also has a
        // paid plan may create a key.
        const planNames = (plans ?? []).map((p: { plan_name?: string }) => (p.plan_name || "").toLowerCase());
        if (planNames.length > 0 && planNames.every((n: string) => n === "lite")) {
          return json({ error: "You need to be a Growth member to generate an API key." }, 403);
        }
        const tenantId = await getTenantFromRequest(req);
        if (!tenantId) return json({ error: "Auth required" }, 401);
        const key = newApiKey();
        // Revoke + insert in one transaction (migration 20261205): a failed
        // insert keeps the old key working.
        const { data, error } = await supabase.rpc("videco_replace_api_key", {
          p_user: userId,
          p_tenant: tenantId,
          p_hash: await sha256Hex(key),
          p_prefix: key.slice(0, 12),
        });
        if (error) throw error;
        const row = Array.isArray(data) ? data[0] : data;
        return json({ key, key_prefix: row?.key_prefix ?? key.slice(0, 12), created_at: row?.created_at }, 201);
      }

      return json({ error: "Method not allowed" }, 405);
    }

    if (segments[0] === "leads" && req.method === "POST") {
      // Public (video viewers are anonymous): attribute to the video owner.
      const body = await req.json();
      const owner = await videoOwner(body.video_id);
      if (!owner) return json({ error: "Unknown video" }, 404);
      const { data, error } = await supabase
        .from("leads")
        .insert({
          video_id: owner.id,
          user_id: owner.user_id,
          tenant_id: owner.tenant_id,
          name: str(body.name, 200),
          email: str(body.email, 320),
          phone: str(body.phone, 50),
          message: str(body.message, 5000),
          data: limitJson(body.data),
        })
        .select("id")
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    if (segments[0] === "leads" && req.method === "GET") {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const { data, error } = await supabase
        .from("leads")
        .select("*")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return json(data);
    }

    if (segments[0] === "submissions" && req.method === "POST") {
      // Public player form. The table stores the answers as `payload`
      // (the old code inserted the form fields as columns, which failed).
      const { video_id, ...fields } = await req.json();
      const owner = await videoOwner(video_id);
      if (!owner) return json({ error: "Unknown video" }, 404);
      delete (fields as Record<string, unknown>).user_id;
      delete (fields as Record<string, unknown>).tenant_id;
      const { data, error } = await supabase
        .from("submissions")
        .insert({ video_id: owner.id, tenant_id: owner.tenant_id, payload: limitJson(fields) })
        .select("id")
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    if (segments[0] === "feedback" && req.method === "POST") {
      // Public player question answers.
      const body = await req.json();
      const owner = await videoOwner(body.video_id);
      if (!owner) return json({ error: "Unknown video" }, 404);
      const { data, error } = await supabase
        .from("feedback")
        .insert({
          video_id: owner.id,
          user_id: owner.user_id,
          tenant_id: owner.tenant_id,
          question: str(body.question, 1000),
          answer: str(body.answer, 5000),
          session_id: str(body.session_id, 200),
        })
        .select("id")
        .single();
      if (error) throw error;
      return json(data, 201);
    }

    // ========================================================================
    // PERSONALIZED VIDEO FLOWS (Muapi + OpenAI)
    //   preview    : spoken greeting preview in the chosen OpenAI voice
    //                (videos.ai_preview); saves the voice on the profile
    //   process    : per-lead campaign video: OpenAI speaks the greeting +
    //                name, Muapi lip-syncs the user's recording to it
    //   clone      : lip-sync the recording to a script
    //   onboarding : text-to-video welcome clip
    // All return { data: { job_id, request_id?, mode, status } }.
    // ========================================================================
    if (
      segments[0] === "videos" &&
      ["preview", "clone", "process", "onboarding"].includes(segments[1]) &&
      req.method === "POST"
    ) {
      const tenantId = await getTenantFromRequest(req);
      if (!tenantId) return json({ error: "Auth required" }, 401);
      const userId = (await getUserIdFromRequest(req)) || null;
      const body = await req.json();
      const kind = segments[1];
      const aiVideoId = body.ai_video_id && body.ai_video_id !== "test_id" ? body.ai_video_id : null;
      // video_id / ai_video_id are public (share links, sequential ids):
      // only the owner may attach a job to them.
      if (body.video_id && !(await ownsRow("videos", body.video_id, userId))) {
        return json({ error: "Video not found" }, 404);
      }
      if (aiVideoId && !(await ownsRow("ai_videos", aiVideoId, userId))) {
        return json({ error: "Campaign video not found" }, 404);
      }

      // ---- preview: greeting in the chosen voice --------------------------
      if (kind === "preview") {
        const script = capText([body.greeting, body.text].filter(Boolean).join(" "));
        if (!script) return json({ error: "greeting or text required" }, 400);
        const voice = OPENAI_VOICES.includes(body.voice_id)
          ? body.voice_id
          : (await getUserVoice(userId)) || "alloy";
        const previewUrl = await synthesizeVoiceToMuapi(script, voice);
        // The UI moves on once profiles.ai_voice_id is set.
        await supabase.from("profiles").upsert({ id: userId, ai_voice_id: voice }, { onConflict: "id" });

        if (body.video_id) {
          await supabase
            .from("videos")
            .update({
              ai_preview: previewUrl,
              training_audio: capText(body.audio || body.audio_url, 2000) || null,
              language: capText(body.language, 40) || null,
            })
            .eq("id", body.video_id)
            .eq("user_id", userId);
        }
        const job = await recordJob({
          tenantId,
          userId,
          type: "ai-preview",
          model: "openai-tts",
          requestId: `preview:${crypto.randomUUID()}`,
          input: { video_id: body.video_id || null, voice },
          resourceType: "audio",
        });
        await finalizeJob(job.id, "completed", { outputs: [previewUrl], voice });
        return json({ data: { job_id: job.id, mode: "openai-tts", status: "completed", url: previewUrl } }, 201);
      }

      // ---- clone / onboarding: Muapi jobs --------------------------------
      let type: JobType;
      let model: string;
      let payload: Record<string, unknown>;

      if (kind === "onboarding") {
        type = "ai-onboarding";
        model = pickModel(body.model, T2V_MODEL);
        const prompt = body.prompt || body.text;
        if (!prompt) return json({ error: "prompt required" }, 400);
        payload = { prompt: capText(prompt) };
      } else {
        type = kind === "process" ? "ai-process" : "ai-clone";
        model = MODELS[body.model]?.type === "lip-sync" ? body.model : LIPSYNC_MODEL;

        let videoUrl: string | undefined = body.video_url || body.og_video_url;
        if (!videoUrl && body.video_id) {
          const { data: v } = await supabase
            .from("videos")
            .select("url, final_url")
            .eq("id", body.video_id)
            .eq("user_id", userId)
            .maybeSingle();
          videoUrl = (v as any)?.url || (v as any)?.final_url;
        }
        if (!videoUrl) return json({ error: "video_url (or video_id with a url) required" }, 400);

        let audioUrl: string | undefined = body.audio_url;
        if (!audioUrl) {
          // Campaign: "<greeting> <first name>"; clone: the full script.
          const script = capText(kind === "process"
            ? [body.greeting, body.text].filter(Boolean).join(" ")
            : body.text);
          if (!script) return json({ error: "text or audio_url required" }, 400);
          audioUrl = await speakAsUser(script, { userId, voice: body.voice_id });
        }
        payload = { video_url: videoUrl, audio_url: audioUrl };
      }

      const submit = await muapiSubmit(model, payload);
      const requestId = requestIdOf(submit);
      if (!requestId) return json({ error: "Muapi submit failed", detail: submit }, 502);

      const job = await recordJob({
        tenantId,
        userId,
        type,
        model,
        requestId,
        input: { ...payload, video_id: body.video_id || null, ai_video_id: aiVideoId },
        resourceType: "video",
      });

      if (body.video_id) {
        // ai_preview holds the voice preview URL; the job row carries the
        // Muapi request id.
        await supabase.from("videos").update({ media_status: "in_progress" }).eq("id", body.video_id).eq("user_id", userId);
      }
      if (aiVideoId) {
        await supabase.from("ai_videos").update({ status: "in_progress", ai_preview: requestId }).eq("id", aiVideoId).eq("user_id", userId);
      }

      return json({ data: { job_id: job.id, request_id: requestId, mode: "muapi", status: "processing" } }, 201);
    }

    // ========================================================================
    // SERVER WORKER JOBS
    //   POST /api/worker/enqueue  { kind, payload }
    //     -> { data: { job_id, kind, status: "queued" } }
    // Queued for the self-hosted worker (worker/), which claims it with
    // videco_claim_job. Status: GET /api/jobs?id=<job_id>&action=poll
    // (worker jobs have no request_id, so the poll never calls Muapi; on
    // completion it returns output.outputs as `outputs`).
    // ========================================================================
    if (segments[0] === "worker" && segments[1] === "enqueue" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      const userId = await getUserIdFromRequest(req);
      if (!tenantId || !userId) return json({ error: "Auth required" }, 401);
      const body = await req.json().catch(() => null);
      const kind = body?.kind;
      if (!WORKER_KINDS.includes(kind)) {
        return json({ error: `kind must be one of ${WORKER_KINDS.join(", ")}` }, 400);
      }
      const payload = validateWorkerPayload(kind as WorkerKind, body?.payload);

      // Every referenced row must belong to the caller.
      if (payload.video_id && !(await ownsRow("videos", payload.video_id, userId))) {
        return json({ error: "Video not found" }, 404);
      }
      if (payload.ai_video_id && !(await ownsRow("ai_videos", payload.ai_video_id, userId))) {
        return json({ error: "Campaign video not found" }, 404);
      }
      if (payload.lead_id && !(await ownsRow("leads", payload.lead_id, userId))) {
        return json({ error: "Lead not found" }, 404);
      }
      // Quota check + insert in one transaction (per-user advisory lock;
      // counted from a ledger users cannot delete). Row ids stay in
      // `payload` only: `input.video_id` is what the editor's Muapi polling
      // looks up, so worker jobs must not carry it there.
      const { data: jobId, error } = await supabase.rpc("videco_enqueue_worker_job", {
        p_user: userId,
        p_tenant: tenantId,
        p_kind: kind,
        p_payload: payload,
        p_input: { worker_kind: kind },
        p_resource_type: WORKER_RESOURCE[kind as WorkerKind] ?? null,
        p_daily_limit: DAILY_JOB_LIMIT,
        p_kind_limit: WORKER_KIND_LIMITS[kind as WorkerKind],
        p_units: 1,
      });
      if (error) {
        if (/videco_quota_exceeded/.test(error.message || "")) {
          return json({
            error: (error as { details?: string }).details === "kind"
              ? `Daily limit for ${kind} reached`
              : "Daily generation limit reached",
          }, 429);
        }
        throw error;
      }

      if (kind === "personalized_intro" && payload.ai_video_id) {
        await supabase.from("ai_videos").update({ status: "in_progress" })
          .eq("id", payload.ai_video_id).eq("user_id", userId);
      }
      return json({ data: { job_id: jobId, kind, status: "queued" } }, 201);
    }

    // ========================================================================
    // AUTH
    // ========================================================================
    // (auth/signup removed: it let anyone create confirmed users in the
    // shared auth project with any tenant id. Users sign up through
    // Supabase Auth on the client.)

    if (segments[0] === "auth" && segments[1] === "invite" && req.method === "POST") {
      const tenantId = await getTenantFromRequest(req);
      const inviterId = await getUserIdFromRequest(req);
      if (!tenantId || !inviterId) return json({ error: "Auth required" }, 401);
      const { email, full_name, workspace_id } = await req.json();
      if (!email || typeof email !== "string") return json({ error: "email required" }, 400);
      const siteUrl = Deno.env.get("SITE_URL") || "https://app.videco.io";
      const { data, error } = await supabase.auth.admin.inviteUserByEmail(email, {
        data: { full_name: str(full_name, 200), invited_by: inviterId, workspace_id: str(workspace_id, 64) },
        redirectTo: `${siteUrl}/auth/login`,
      });
      if (error) throw error;
      // Tenant membership is server-controlled (app_metadata), never user_metadata.
      if (data.user?.id) {
        await supabase.auth.admin.updateUserById(data.user.id, {
          app_metadata: { ...(data.user.app_metadata || {}), tenant_id: tenantId },
        });
      }
      return json({ user: { id: data.user?.id, email: data.user?.email } });
    }

    return json({ error: "Not found", path }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("Edge Function error:", err);
    return json({ error: "Internal error" }, 500);
  }
});