# ============================================================
# Single-container mode (all-in-one for standalone / air-gapped
# deployment). Runs PostgreSQL + server + collector + widget +
# entrypoint in one container via supervisord.
#
# For production multi-container deployments, use:
#   docker compose -f docker/docker-compose.yml up -d
# with the individual Dockerfile.* images.
# ============================================================

# Stage 0: Native RRF addon (musl)
# ─────────────────────────────────────────────────────────────
# Parity with docker/Dockerfile.server: the server imports
# packages/wasm-core-node/native/rrf.node at load time and has NO TypeScript
# fallback (Q6=b). The artifact is gitignored (and excluded by .dockerignore),
# so this stage must build it for the image's libc — node:26-alpine is musl.
# Toolchain pinned BY DIGEST (same digest as the split images): no remote
# install script executes at build time.
FROM rust:1.99-alpine@sha256:44819b27be4c97b0e4d7203bd2e02c4820f97700211b6a37fb4c246a2de59383 AS rrf-builder

# hadolint ignore=DL3018
RUN apk add --no-cache nodejs

WORKDIR /app
COPY packages/wasm-core/ packages/wasm-core/
COPY packages/wasm-core-node/ packages/wasm-core-node/
RUN cd packages/wasm-core-node && node build.mjs && test -s native/rrf.node

# Stage 1: Build
# ============================================================
# Builder-DAG a fork (quick 261007-fsa — build caching per-pack):
# uno stage `base` (install con store cache-mount) e UNO STAGE PER PACK, ognuno
# `FROM base` con `COPY --from=shared-build` per la parte condivisa. I figli di
# base sono SIBLING nel DAG: il cache-key di un pack include SOLO base + il SUO
# source — un edit al pack X NON re-keys e NON ricompila i pack Y/Z (nel linear
# file il chain faceva re-eseguire tutti i pack a valle, il probe l'ha smascherato).
# ============================================================
# 2026-12-05 (release v0.36.5 fix): the floating `node:26-alpine` tag moved to
# Alpine 3.25, which no longer ships postgresql16 / clang16-dev / llvm16-dev.
# Pin the minor Alpine tag so the all-in-one runtime keeps the PG16 toolchain
# its existing data volumes depend on (see the runtime-stage comment below).
FROM node:26-alpine3.24 AS base

RUN npm install -g corepack@0.36.0 && corepack enable

WORKDIR /app

# Copy workspace config
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json turbo.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/frontend/package.json packages/frontend/
COPY packages/collector/package.json packages/collector/
COPY packages/widget/package.json packages/widget/

# Install dependencies (BuildKit cache mount — quick 261007-fsa: the pnpm
# store survives across docker builds; installs after the first re-link only)
RUN --mount=type=cache,id=pnpm-store-allinone,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# ─── Sibling stage: shared (il workspace dep di ogni pack) ────
FROM base AS shared-build
COPY packages/shared/ packages/shared/
RUN pnpm --filter shared build

# ─── Sibling stage: server — prisma codegen PRIMA del codice app ────
FROM base AS server-build
COPY --from=shared-build /app/packages/shared/ /app/packages/shared/
COPY packages/server/prisma/ packages/server/prisma/
COPY packages/server/prisma.config.ts packages/server/prisma.config.ts
COPY packages/server/scripts/ packages/server/scripts/
RUN pnpm --filter server db:generate
COPY packages/server/ packages/server/
RUN pnpm --filter server build

# ─── Sibling stage: collector (source + seeded reranker .cache opzionale) ────
FROM base AS collector-build
COPY --from=shared-build /app/packages/shared/ /app/packages/shared/
COPY packages/collector/ packages/collector/
# Phase 93 / DEP-06: la cache seeded del reranker cavalca la pack COPY
# (Option A); unseeded → dir assente nel context → RUN mkdir + runtime COPY
# riusa il mkdir (fail-loud air-gap resta il comportamento per unseeded).
RUN mkdir -p packages/collector/.cache/huggingface
RUN pnpm --filter collector build

# ─── Sibling stage: widget (Express server tsc + Preact IIFE client) ────
FROM base AS widget-build
COPY --from=shared-build /app/packages/shared/ /app/packages/shared/
COPY packages/widget/ packages/widget/
RUN pnpm --filter widget build
# (Vite IIFE — non coperto dal tsc; layer dedicato nello stesso stage)
RUN pnpm --filter widget build:widget

# ============================================================
# Stage 2: Runtime
# ============================================================
FROM node:26-alpine3.24 AS runtime

RUN npm install -g corepack@0.36.0 && corepack enable

WORKDIR /app

# Install PostgreSQL 16, supervisord, git, poppler-utils (PDF rendering), and
# the pgvector extension (D-08 Phase 91-01: air-gap bundle — the extension .so
# + .control + .sql are installed offline; no internet at boot).
# node:26-alpine3.24 is Alpine 3.24 (pinned above): the apk postgresql-pgvector
# package is built against postgresql18 (the distro default) — it would force a
# PG16→PG18 upgrade and break existing all-in-one data volumes. We therefore
# keep PG16 and build pgvector 0.8.1 from source against postgresql16-dev
# (Phase 181).
# hadolint ignore=DL3018
RUN apk add --no-cache \
  postgresql16 \
  postgresql16-client \
  postgresql16-contrib \
  postgresql16-dev \
  build-base \
  clang16-dev \
  llvm16-dev \
  supervisor \
  git \
  poppler-utils \
  chromium \
  nss \
  freetype \
  harfbuzz \
  ca-certificates \
  ttf-freefont \
  curl \
  wget

# Build pgvector 0.8.1 from source against PostgreSQL 16 (see comment above).
# Compiled once at image build; installed into /usr/lib/postgresql16/ so the
# air-gap bundle ships the extension without any network access at boot.
RUN git clone --depth 1 --branch v0.8.1 https://github.com/pgvector/pgvector.git /tmp/pgvector \
  && make -C /tmp/pgvector -j"$(nproc)" PG_CONFIG=/usr/libexec/postgresql16/pg_config \
  && make -C /tmp/pgvector install PG_CONFIG=/usr/libexec/postgresql16/pg_config \
  && apk del --no-cache postgresql16-dev build-base clang16-dev llvm16-dev git \
  && rm -rf /tmp/pgvector /var/cache/apk/*

# Initialize PostgreSQL directories
RUN mkdir -p /run/postgresql && chown node:node /run/postgresql
# apk's postgresql16 creates /var/lib/postgresql as postgres:postgres 0750 —
# the node runtime user could not traverse it ("Permission denied" on initdb).
RUN mkdir -p /var/lib/postgresql/data \
  && chown -R node:node /var/lib/postgresql \
  && chmod 755 /var/lib/postgresql

# Copy workspace config
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./

# Copy package manifests for pnpm
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/frontend/package.json packages/frontend/
COPY packages/collector/package.json packages/collector/
COPY packages/widget/package.json packages/widget/

# Install production dependencies only (store cache-mount id — same lane)
RUN --mount=type=cache,id=pnpm-store-allinone,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod

# Copy built artifacts
COPY --from=shared-build /app/packages/shared/dist/ packages/shared/dist/
COPY --from=server-build /app/packages/server/dist/ packages/server/dist/
# Native RRF addon for the server's import-time loader (no TS fallback). Built
# in the digest-pinned rrf-builder stage; only the artifact crosses over.
COPY --from=rrf-builder /app/packages/wasm-core-node/native/rrf.node packages/wasm-core-node/native/rrf.node
COPY --from=collector-build /app/packages/collector/dist/ packages/collector/dist/
COPY --from=widget-build /app/packages/widget/dist/ packages/widget/dist/
COPY --from=widget-build /app/packages/widget/dist-widget/ packages/widget/dist-widget/

# Copy Prisma schema and config from builder
COPY --from=server-build /app/packages/server/prisma/ packages/server/prisma/
COPY --from=server-build /app/packages/server/prisma.config.ts packages/server/prisma.config.ts
# pnpm+prisma client resolution fix — invoked by the entrypoint right after
# `prisma generate` (Phase 181: missing in the standalone image → the server
# crashed with MODULE_NOT_FOUND on .prisma/client).
COPY --from=server-build /app/packages/server/scripts/fix-prisma-pnpm.cjs packages/server/scripts/fix-prisma-pnpm.cjs

# Copy entrypoint + shared production-secret provisioning helper (parity
# with the split image: entrypoint-server.sh sources the same helper).
COPY docker/entrypoint.sh /app/entrypoint.sh
COPY docker/provision-encryption-key.sh /app/provision-encryption-key.sh
RUN chmod +x /app/entrypoint.sh /app/provision-encryption-key.sh

# The container runs as user node; prisma generate (entrypoint) writes
# .prisma into node_modules → the whole app tree must be node-owned.
RUN chown -R node:node /app

# Create storage directories
RUN mkdir -p /app/storage/data /app/storage/backups /app/storage/documents /app/storage/vectors /app/storage/uploads \
  && chown -R node:node /app/storage

# Environment defaults
ENV NODE_ENV=production
ENV SERVER_PORT=3000
ENV COLLECTOR_PORT=3210
ENV WIDGET_PORT=3211
ENV SERVER_URL=http://localhost:3000
ENV COLLECTOR_URL=http://localhost:3210
ENV WIDGET_SERVICE_URL=http://localhost:3211
ENV DATABASE_URL=postgresql://simmetricchat:simmetricchat@localhost:5432/simmetricchat
# Documented scaffolding placeholders — operators override via .env / -e.
# hadolint ignore=DL3064
ENV JWT_SECRET=change-me-in-production
# hadolint ignore=DL3064
ENV COLLECTOR_SECRET=change-me-in-production
# hadolint ignore=DL3064
ENV WIDGET_API_KEY=change-widget-api-key-in-production
ENV LLM_PROVIDER=ollama
ENV OLLAMA_BASE_URL=http://ollama:11434
ENV OLLAMA_KEEP_ALIVE=10m
ENV EMBEDDING_PROVIDER=local
ENV VECTOR_DB_PROVIDER=lancedb
ENV STORAGE_PATH=/app/storage
ENV ALLOW_REGISTRATION=false
ENV DISABLE_TELEMETRY=true
ENV LOG_LEVEL=info

EXPOSE 3000 3210 3211

VOLUME ["/app/storage"]

# Copy supervisord configuration
COPY docker/supervisord.conf /etc/supervisord.conf

# Run as the unprivileged `node` user (uid 1000). The runtime directories are
# already node-owned (/app, /app/storage, /run/postgresql, /var/lib/postgresql)
# and PostgreSQL's initdb refuses to run as root, so the entrypoint's bootstrap
# fails unless the image defaults to this user. Mirrors the frontend image.
USER node

# hadolint ignore=DL3025
HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=30s \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/health || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
