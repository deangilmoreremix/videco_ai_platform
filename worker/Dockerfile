# syntax=docker/dockerfile:1.7
# Videco worker image. Build from the REPOSITORY ROOT (the image needs
# src/remotion, the compositions it renders):
#   docker build -f worker/Dockerfile -t videco-worker .
# worker/Dockerfile.dockerignore limits the context to worker/ + src/remotion.
#
# whisper.cpp is compiled and its models downloaded at IMAGE BUILD time
# (builder stage), so the container starts ready and never needs git or a
# compiler. Change WHISPER_MODELS to bake other models (comma-separated).

ARG NODE_IMAGE=node:20-bookworm-slim

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends git make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY worker/package.json worker/package-lock.json ./
RUN npm ci --no-audit --no-fund && test -x node_modules/.bin/tsc
COPY worker/tsconfig.json worker/tsconfig.build.json ./
COPY worker/src ./src
COPY worker/scripts ./scripts
RUN npm run build

ARG WHISPER_VERSION=1.5.5
ARG WHISPER_MODELS=base.en
RUN WHISPER_DIR=/opt/whisper.cpp WHISPER_VERSION=${WHISPER_VERSION} WHISPER_MODELS=${WHISPER_MODELS} \
      node dist/scripts/install-whisper.js \
 && rm -rf /opt/whisper.cpp/.git /opt/whisper.cpp/samples /opt/whisper.cpp/models/for-tests-*

RUN npm prune --omit=dev

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    WHISPER_DIR=/opt/whisper.cpp \
    WORKER_TMP_DIR=/tmp/videco-worker \
    WORKER_UID=1000 \
    SANDBOX_UID=10001 \
    VIDECO_GID=10002

# ffmpeg + ImageMagick for media_convert, fonts for renders/captures,
# tini as PID 1 (forwards SIGTERM, reaps Chrome child processes).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg imagemagick ca-certificates tini \
      fonts-liberation fonts-noto-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /opt/whisper.cpp /opt/whisper.cpp

# Playwright Chromium (website_capture) and the system libraries it needs;
# the same libraries cover Remotion's Chrome Headless Shell.
RUN npx playwright-core install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*

# Remotion's own Chrome Headless Shell, downloaded now instead of at startup.
RUN node -e "require('@remotion/renderer').ensureBrowser().then((s) => console.log(JSON.stringify(s)))"

# Restrictive ImageMagick policy: only PNG/JPEG/WEBP/GIF, no delegates.
COPY worker/imagemagick-policy.xml /etc/ImageMagick-6/policy.xml

# The compositions, bundled once when the worker starts (REMOTION_ENTRY
# defaults to /app/remotion/index.ts). Read-only copy of the app's src/remotion.
COPY src/remotion ./remotion
# Two pure modules the compositions import by relative path (../lib/...).
COPY src/lib/personalization.ts src/lib/playbackTypes.ts ./lib/

# Privilege separation (see src/supervisor.ts and the README):
#   root    - supervisor only: holds the service key, spawns the two below
#   node    - the worker (DB/storage I/O); gets the key over IPC, not env
#   sandbox - Chromium, whisper.cpp, ffmpeg, ImageMagick; minimal env, no key
# node and sandbox share the primary group "videco" for the job temp dirs.
RUN groupadd --gid ${VIDECO_GID} videco \
 && useradd --uid ${SANDBOX_UID} --gid videco --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin sandbox \
 && usermod -a -G videco node \
 && mkdir -p /tmp/videco-worker \
 && chown node:videco /tmp/videco-worker && chmod 2770 /tmp/videco-worker \
 && chown -R node:videco /opt/whisper.cpp/models && chmod -R g+rX /opt/whisper.cpp

# Optional health endpoint (set HEALTH_PORT=8080 to enable).
EXPOSE 8080
# The supervisor runs as root (it needs to start processes as two other
# uids) and does no job work itself. Docker's default stop grace is 10 s;
# WORKER_SHUTDOWN_TIMEOUT_MS defaults to 8 s to fit. Raise both together
# (docker run --stop-timeout / compose stop_grace_period / fly kill_timeout).
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/src/supervisor.js"]
