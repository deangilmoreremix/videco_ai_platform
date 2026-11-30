# Videco worker

A self-hosted Node 20 service that runs Videco's server-side jobs. It polls
the `public.jobs` queue in Supabase with the service role key. It uses only
Supabase: no Muapi or OpenAI calls, and no other paid API.

| Kind | What it does |
| --- | --- |
| `personalized_intro` | Renders the `PersonalizedVideo` Remotion composition for one lead: an intro over the lead's website (or an image or video), a "{greeting} {first name}" title and a talking-head bubble, then the user's video. Uploads the MP4 and updates the lead's row. |
| `website_capture` | Takes a Playwright Chromium screenshot of a website, with an SSRF guard. Use it as `backgroundImageUrl`. |
| `transcribe` | Runs whisper.cpp (via `@remotion/install-whisper-cpp`) to make word-level captions in the app's `StoredCaptions` shape and writes them to `videos.captions`. |
| `media_convert` | `webm_to_mp4`: H.264/AAC MP4 with the duration header first (faststart); can replace the video's URL. `image_convert`: resize or convert to png, jpeg or webp with ImageMagick. |

## Order of steps

1. **Apply the migration** `supabase/migrations/20261202_videco_worker_jobs.sql`
   in the Supabase SQL editor. Do not run `supabase db push`, because the
   project is shared. The file is idempotent. It adds:
   - queue columns on `jobs`;
   - the `videco_enqueue_worker_job` RPC (atomic quota check and insert) and
     its `videco_worker_usage` ledger;
   - the `videco_claim_job` RPC (lease tokens, stale reclaim, per-user
     fairness);
   - a trigger that stops app users from creating, editing or deleting
     worker jobs.

   The RPCs are service_role only.
   (`20261201_videco_video_versions.sql` is optional: with it,
   `media_convert` with `replace` keeps the old URL in `previous_urls`.)
2. **Deploy the api Edge Function** (`supabase functions deploy api`). It adds
   `POST /api/worker/enqueue`.
3. **Start the worker** (below). Jobs enqueued before a worker is running wait
   in `queued` status.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `SUPABASE_URL` | required | `https://<project>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | required | Secret. Never logged; the logger also redacts JWTs and URL query strings. Child processes (ffmpeg, ImageMagick) get a minimal environment without it. |
| `VIDECO_MEDIA_BUCKET` | `videco-videos` | Same value as the api function. Results go to `<user id>/worker/<kind>/<job id>.<ext>`. |
| `WORKER_ID` | `hostname-pid` | Written to `jobs.locked_by`. |
| `WORKER_KINDS` | all four | Comma-separated. Lets you split kinds across pools. |
| `WORKER_CONCURRENCY` | `1` | Jobs at once per process. |
| `WORKER_POLL_INTERVAL_MS` | `3000` | Idle poll interval. Backs off on database errors. |
| `WORKER_MAX_ATTEMPTS` | `3` | Fallback when a row has no `max_attempts` (the api sets 3). |
| `WORKER_BACKOFF_BASE_MS` / `WORKER_BACKOFF_MAX_MS` | `30000` / `600000` | Retry delay is base x 2^(attempt-1), ±20 % jitter, capped. |
| `WORKER_HEARTBEAT_MS` | `30000` | Refreshes `locked_at` while a job runs. |
| `WORKER_STALE_LOCK_MINUTES` | `15` | Locks older than this are reclaimed (the worker died). Keep it well above the heartbeat. |
| `WORKER_JOB_TIMEOUT_MS` | `1800000` | Per job. A timeout counts as a retryable failure. |
| `WORKER_SHUTDOWN_TIMEOUT_MS` | `8000` | SIGTERM drain time before in-flight jobs are aborted and released to the queue. The default fits Docker's 10 s stop grace. Raise it together with the platform's grace period (`docker run --stop-timeout`, compose `stop_grace_period`, Fly `kill_timeout`). |
| `WORKER_MAX_RUNNING_PER_USER` | `2` | Fairness: live running jobs per user across all workers. The claim also prefers the user with the fewest running jobs. |
| `RENDER_MAX_SOURCE_SEC` | `300` | Longest talking-head or background video. Longer ones fail permanently. |
| `RENDER_MAX_FRAMES` | `10000` | Upper bound on output frames for one render. |
| `RENDER_MAX_SIDE` | `1920` | Upper bound on width and height (the api also rejects anything above 1920). |
| `TRANSCRIBE_MAX_SOURCE_SEC` | `900` | |
| `CONVERT_MAX_SOURCE_SEC` | `1800` | `webm_to_mp4` |
| `MEDIA_CONVERT_MAX_BYTES` | `209715200` | Cap for `media_convert` `source_url` inputs. Images are capped at 50 MB as well. |
| `CAPTURE_CHROMIUM_SANDBOX` | `false` | Turns on Chromium's own sandbox for website captures. Needs user namespaces (see Security notes). |
| `WORKER_UID` / `SANDBOX_UID` / `VIDECO_GID` | `1000` / `10001` / `10002` (set in the image) | uids for the privilege separation. |
| `WORKER_TMP_DIR` | OS tmp (`/tmp/videco-worker` in the image) | Each job gets its own dir there, removed at the end. Dirs older than 6 h are removed at startup. |
| `DOWNLOAD_MAX_BYTES` | `524288000` | Cap for downloaded inputs (the bucket's limit). |
| `HEALTH_PORT` | unset | Set it (e.g. `8080`) to serve `GET /` → `{ok, active, kinds}`. Returns 503 while draining. |
| `LOG_LEVEL` | `info` | `debug` adds render progress. |
| `REMOTION_ENTRY` | `/app/remotion/index.ts` in the image, `../src/remotion/index.ts` in the repo | |
| `REMOTION_CONCURRENCY` | Remotion default | Browser tabs per render. |
| `REMOTION_BROWSER_EXECUTABLE` | unset | Overrides Remotion's own Chrome Headless Shell. |
| `CAPTURE_TIMEOUT_MS` / `CAPTURE_MAX_BYTES` | `20000` / `26214400` | Navigation timeout and total bytes per website capture. |
| `CAPTURE_WIDTH` / `CAPTURE_HEIGHT` | `1280` / `720` | |
| `CAPTURE_CHROMIUM_EXECUTABLE` | unset | Normally Playwright's Chromium from `PLAYWRIGHT_BROWSERS_PATH`. |
| `WHISPER_DIR` | `/opt/whisper.cpp` | |
| `WHISPER_VERSION` | `1.5.5` | Must match the version that was built. |
| `WHISPER_MODEL_DIR` | `$WHISPER_DIR/models` | |
| `WHISPER_DEFAULT_MODEL` | `base.en` | Non-English videos use the multilingual variant (`base`). |
| `WHISPER_ALLOW_DOWNLOAD` | `false` | With `true`, a missing model is downloaded on first use. Otherwise the job fails with a clear error. |

If whisper.cpp is missing, the worker logs a warning and does not claim
`transcribe` jobs. Another worker that has it can pick them up.

## Build and run

whisper.cpp is **compiled at image build time** in the builder stage, together
with the models in the `WHISPER_MODELS` build argument (default `base.en`).
The runtime image needs no git or compiler. To transcribe non-English
videos, bake the multilingual model as well:

```sh
# from the repository root (the image needs src/remotion)
docker build -f worker/Dockerfile -t videco-worker .
docker build -f worker/Dockerfile --build-arg WHISPER_MODELS=base.en,base -t videco-worker .

docker run --rm \
  -e SUPABASE_URL=https://bzxohkrxcwodllketcpz.supabase.co \
  -e SUPABASE_SERVICE_ROLE_KEY=... \
  -e WORKER_CONCURRENCY=1 -e HEALTH_PORT=8080 -p 8080:8080 \
  --shm-size=1g videco-worker
```

The image is `node:20-bookworm-slim` with ffmpeg, ImageMagick, fonts,
Playwright Chromium and its system libraries, and Remotion's Chrome Headless
Shell (downloaded at build time by `ensureBrowser`). The compositions are
copied from `src/remotion` and bundled once when the worker starts, which
takes a few seconds.

The entrypoint is `tini` → `supervisor.js`, which runs as root and does no
job work. It starts the worker as `node` (uid 1000) and every Chromium,
whisper, ffmpeg and ImageMagick process as `sandbox` (uid 10001). See
Security notes.

Local development, from `worker/`:

```sh
npm install
npm run typecheck
npm test                 # builds first (sandboxed tasks run dist/src/sandbox/child.js); unit tests, plus capture tests if Playwright Chromium is installed
npm run test:render      # real PersonalizedVideo render (downloads Remotion's Chrome once)
WHISPER_TEST_DIR=/path/to/whisper.cpp npm run test:whisper
npm run build && SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm start
```

Test files are named `*.vitest.ts` so the app's root Jest run does not pick
them up. Outside the image, or when not run as root, there is no uid
separation: sandboxed processes still get the minimal, secret-free
environment, but they run as your user.

## Deploy

The worker needs no inbound traffic. Give it 2 or more vCPUs and at least
2 GB RAM per render slot. Chrome and the encoder use the most.

**Fly.io** (save this as `worker/fly.toml` and deploy from the repo root, so the
build context includes `src/remotion`):

```toml
app = "videco-worker"
primary_region = "fra"
kill_signal = "SIGTERM"
kill_timeout = 120            # must be > WORKER_SHUTDOWN_TIMEOUT_MS

[env]
  WORKER_CONCURRENCY = "1"
  WORKER_SHUTDOWN_TIMEOUT_MS = "90000"
  HEALTH_PORT = "8080"

[[vm]]
  size = "performance-2x"     # 2 dedicated vCPU, 4 GB

[checks.health]
  type = "http"
  port = 8080
  path = "/"
  interval = "30s"
  timeout = "5s"
```

```sh
fly secrets set SUPABASE_SERVICE_ROLE_KEY=... SUPABASE_URL=https://bzxohkrxcwodllketcpz.supabase.co
fly deploy --config worker/fly.toml --dockerfile worker/Dockerfile .
fly scale count 2
```

**Render**: create a **Background Worker** with runtime Docker, Dockerfile
path `worker/Dockerfile` and Docker build context `.` (the repo root). Add the
two Supabase variables as secret env vars. Use a Standard plan or larger.
Render sends SIGTERM and waits 30 s by default, so
`WORKER_SHUTDOWN_TIMEOUT_MS=25000` is safe there (the 8 s default also
works).

**VPS**: `docker run -d --restart unless-stopped --shm-size=1g --env-file worker.env videco-worker`
With `--stop-timeout 120`, also set `WORKER_SHUTDOWN_TIMEOUT_MS=110000` so
long renders can finish instead of being released. Without these flags,
Docker allows 10 s, which fits the 8 s default.

## Scaling

- Workers are stateless. Run as many replicas as you like.
  `videco_claim_job` uses `FOR UPDATE SKIP LOCKED` and gives every claim
  its own lease token, so each job goes to exactly one worker, even if two
  replicas share a `WORKER_ID`.
- **Fairness**: a user never has more than `WORKER_MAX_RUNNING_PER_USER`
  live jobs. Among the waiting jobs, the next claim picks the user with the
  fewest running jobs (then the oldest job). One large campaign therefore
  cannot block other users. Claims are serialized by a short transaction
  advisory lock, which is cheap and keeps the cap exact.
- Renders need the most CPU. Scale out with more replicas at
  `WORKER_CONCURRENCY=1` before you raise concurrency.
- Split pools with `WORKER_KINDS`. For example, give `personalized_intro` a
  large VM, and run `website_capture,media_convert,transcribe` on smaller
  ones.
- **Quota**: each enqueue counts one unit against `VIDECO_DAILY_JOB_LIMIT`,
  shared with Muapi jobs and scripts, and against a per-kind daily cap
  (`VIDECO_WORKER_KIND_LIMITS`, a JSON env var on the api function).
  Defaults: `personalized_intro` = the daily limit, `website_capture` 100,
  `transcribe` 50, `media_convert` 50. A campaign with N leads uses N units.
  The campaign UI enqueues 3 at a time and stops at the first 429.

## Queue semantics

- `queued` → (claim: `attempts + 1`, `locked_by`, `locked_at`) → `running` →
  `completed` (`output.outputs[0]` is the result URL) or `failed` (`error`).
- **Retries**: transient errors such as network problems, 5xx responses and
  crashes go back to `queued` with a backoff `run_after`, up to
  `max_attempts` (3). Permanent errors fail at once. These are:
  - an invalid payload, a blocked URL or a missing/unowned row;
  - an unsupported format, or a file over a size or duration limit;
  - a render over the frame cap;
  - a job or tool hitting its time limit (re-running would cost the same
    again).
- **Crashed workers**: a running job whose `locked_at` heartbeat is older than
  `WORKER_STALE_LOCK_MINUTES`, or missing, is reclaimed by the next claim. If it is out of
  attempts, it is failed and its `ai_videos` row is marked `failed`.
- **Fencing**: the claim sets `locked_by = '<WORKER_ID>:<uuid>'`, a lease for
  that one claim. Every heartbeat and write after the claim is filtered on
  that lease and `status = running`. A worker that lost its lock cannot
  overwrite the newer attempt, and it does not run the failure hooks. Side
  effects (uploads, row updates) check the abort signal first.
- **SIGTERM**: the worker stops claiming and lets in-flight jobs finish within
  `WORKER_SHUTDOWN_TIMEOUT_MS`. It then aborts them and releases them to
  `queued` without counting the attempt.

## Enqueue API

`POST /functions/v1/api/worker/enqueue` with the user's JWT:

```json
{ "kind": "personalized_intro", "payload": { "video_id": "…", "ai_video_id": 123, "first_name": "Ada", "greeting": "Hi", "website": "acme.com" } }
```

The call resolves the tenant, then checks that the user owns `video_id`
(videos), `ai_video_id` (ai_videos) and `lead_id` (leads). It validates the
payload, then calls `videco_enqueue_worker_job`. That RPC takes a per-user
advisory lock, counts usage and inserts the job atomically, so parallel
requests cannot exceed the limit. Usage is counted in a ledger that users
cannot delete. The call returns
`201 { data: { job_id, kind, status: "queued" } }`, or
`429 { error: "Daily generation limit reached" | "Daily limit for <kind> reached" }`.
Row ids stay in `payload`. `input` holds only `{worker_kind}`, so the
editor's Muapi polling (which looks jobs up by `input->>video_id`) never
picks up a worker job. Poll the job with the
existing `GET /api/jobs?id=<job_id>&action=poll` (in the app:
`pollUntilDone(job_id)`). Worker jobs have no `request_id`, so the poll
never calls Muapi.

### Payload contracts

`personalized_intro`

| Field | Type | |
| --- | --- | --- |
| `video_id` | uuid, required | Template video. Its `url` (or `final_url`) is the talking head. WebM and missing durations are transcoded and probed with ffprobe, so `mainDurationSec` is always passed. |
| `ai_video_id` | positive int | Campaign lead row. Set to `in_progress` on enqueue, then `completed` + `url` (or `failed`). |
| `lead_id` | uuid | Viewer lead. The result is merged into `leads.data.personalized_video_url`. |
| `first_name` | string ≤ 80, required | |
| `greeting` | string ≤ 80 | default `Hey` |
| `website` | http(s) URL | Captured as the background when no background URL is given. If the capture fails, the video is rendered without a background. |
| `background_image_url` / `background_video_url` / `logo_url` | http(s) URL | |
| `intro_sec` | 1–15 | default 3 |
| `use_captions` / `caption_style` | bool / `line`\|`tiktok` | Burns in `videos.captions` of the template video. |
| `brand` | `{primary_color, text_color}` hex | default: the user's `brand_kit`, then `#05405A` / `#ffffff` |
| `width`, `height`, `fps` | ints | default: source size (max side 1920, even), 30 fps |

Output: `{ outputs: [url], url, path, background_url, duration_sec, width, height, fps }`.

`website_capture`: `{ url (required), ai_video_id?, lead_id?, full_page?, width?, height? }`.
Output: `{ outputs: [png url], url, final_url, title, bytes }`. It also merges
`website_screenshot_url` into `ai_videos.contact` or `leads.data` when those
ids are given.

`transcribe`: `{ video_id (required), language? ("english" or "en"), model? (tiny|tiny.en|base|base.en|small|small.en), save? (default true) }`.
Output: `{ captions: StoredCaptions, words, saved }`. `videos.captions` gets
`{version: 1, model, language, generatedAt, items: Caption[]}`.

`media_convert`:
- `{ operation: "webm_to_mp4", video_id? | source_url?, replace? }`. Output: `{ outputs: [mp4 url], duration_sec, width, height, replaced }`.
- `{ operation: "image_convert", source_url, format? (png|jpeg|webp, default jpeg), max_width?, max_height?, quality? (85) }`.

## Security notes

- **Privilege separation (secrets)**: Remotion launches its Chrome with
  `--no-sandbox --single-process`, which cannot be changed, and with the
  parent's full environment. So no process that handles untrusted content
  may hold the service role key. In the image:
  - **supervisor**, root: has the key in its environment (root-owned
    `/proc`). It starts the other two and relays spawn requests.
  - **worker**, uid 1000: does all database and storage I/O. It receives the
    key over IPC, so its own environment has no key.
  - **sandbox**, uid 10001: runs every Chromium (capture and render),
    whisper.cpp, ffmpeg, ffprobe and ImageMagick process. The environment is
    only PATH, HOME, TMPDIR, LANG and NODE_ENV (plus
    PLAYWRIGHT_BROWSERS_PATH). It has no database or storage access, and
    exchanges files with the worker through the job's temp dir, which is
    group-shared (`videco`, mode 2770).

  Because the uid differs, a compromised renderer cannot read
  `/proc/<worker>/environ` or the worker's memory. This was verified live
  in the container.
- **Chromium sandbox**: for website captures, `CAPTURE_CHROMIUM_SANDBOX=true`
  turns on Chromium's own sandbox, which needs unprivileged user namespaces.
  Docker's default seccomp profile blocks them, so the launch fails there.
  It works with `--security-opt seccomp=<a profile that allows
  clone/unshare of user namespaces>` (tested with `seccomp=unconfined`), and
  on hosts that do not apply Docker's seccomp (e.g. Firecracker VMs). Leave it
  off otherwise. Remotion renders cannot use it.
- **Ownership**: every row read or written by a job is filtered on the job's
  `user_id`. The api checks ownership at enqueue and the worker checks it
  again. Uploads go only to the owner's folder in the Videco bucket. The
  service role reads storage objects only under `<job user id>/`. Any other
  URL, including another user's public object, is fetched through the SSRF
  guard like any external URL.
- **SSRF**: only http and https URLs, on ports 80, 443, 8080 and 8443, with no
  credentials in the URL. Names are resolved and every address must be public.
  Private, loopback, link-local, metadata (`169.254.169.254`,
  `fd00:ec2::254`), CGNAT, multicast and reserved addresses are blocked,
  including IPv4-mapped, NAT64 and 6to4 forms. The check runs inside the
  socket's DNS lookup, so DNS rebinding does not get past it. Redirects are
  checked again at every hop. Downloads have size and time limits.
- **Website captures**: Chromium is forced through a local guard proxy. The
  proxy resolves each request itself and connects only to the address it
  checked, which covers subresources, redirects and rebinding. It also
  enforces the byte budget. Non-http(s) requests, service workers and
  downloads are blocked, and WebRTC is limited to proxied connections.
- **Renders**: remote inputs are downloaded through the guard and served to
  Remotion's Chrome from a 127.0.0.1 asset server under a random token. The
  composition receives absolute http URLs, which `src/remotion/sanitize.ts`
  accepts, and the render browser never fetches user-supplied URLs itself.
- **Media tools**: ffmpeg, ffprobe and ImageMagick run sandboxed with
  argument arrays, never a shell.
  - ffmpeg and ffprobe get `-protocol_whitelist file` and
    `-format_whitelist mov,matroska,ogg,wav,mp3,aac,flac,avi`, so HLS
    playlists and image demuxers are refused.
  - Durations are checked from the header, and `-t` bounds files that have
    no duration header.
  - ImageMagick only receives sniffed png, jpeg, webp and gif files with an
    explicit coder prefix. The image also installs a deny-by-default
    `/etc/ImageMagick-6/policy.xml` (`worker/imagemagick-policy.xml`): only
    PNG, JPEG, WEBP and GIF coders, no delegates, no `@file` paths, and
    resource limits.
