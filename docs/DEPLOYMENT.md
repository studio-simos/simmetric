<!-- generated-by: gsd-doc-writer -->
# Deployment

Simmetric Chat deploys as a Docker Compose stack (recommended for production), a single all-in-one container for air-gapped environments, or a Coolify-managed stack. Docker deployment artifacts live in the `docker/` directory (the Coolify Service template lives in `templates/compose/`). Simmetric Chat also ships as a standalone desktop application (Tauri v2): Linux x64 (`.deb` and AppImage for Ubuntu 22.04/Debian 12 and Fedora 45), Windows x64 (NSIS installer) and macOS arm64 (`.dmg` containing `.app`); see [TAURI_DESKTOP.md](TAURI_DESKTOP.md).

## AGPL §13 — source offer for network users

The community build is licensed under `AGPL-3.0-or-later`. If you run it as a
network service, §13 requires you to offer every user the **Corresponding
Source** of the exact version you run, including your modifications.

The app renders a source offer in two places: the textual link in the login
card footer (visible to every unauthenticated user) and the icon link in the
sidebar footer (authenticated users). By default both point at
`https://github.com/studio-simos/simmetric` and display the build version.

**If you deploy a modified build, point `VITE_SOURCE_CODE_URL` at the URL of
your Corresponding Source** (your fork plus the deployed tag or commit) when
you build the frontend. The value is read by `packages/frontend/vite.config.ts`
and injected as `__SOURCE_CODE_URL__` at build time, so a native build is:

```bash
VITE_SOURCE_CODE_URL="https://github.com/OWNER/FORK/tree/vX.Y.Z" \
  pnpm --filter @simmetric-chat/frontend build
```

The shipped `docker/Dockerfile.frontend` does not declare a
`VITE_SOURCE_CODE_URL` build arg and the compose files do not pass one, so an
image built from the unmodified Dockerfile always carries the default URL. To
change it in a container image, add `ARG VITE_SOURCE_CODE_URL` + `ENV
VITE_SOURCE_CODE_URL=$VITE_SOURCE_CODE_URL` to the builder stage, forward it
from your compose `build.args`, and rebuild — or build the frontend outside
Docker. A deployment that omits the source offer is not AGPL-compliant.

## Deployment targets

| Mode | Use case | File(s) |
|------|----------|---------|
| **Multi-container Compose** | Production with per-service isolation and healthchecks | `docker/docker-compose.yml` + `docker/Dockerfile.{server,collector,widget,frontend}` + `docker/nginx.main.conf` + `docker/templates/nginx.conf.template` |
| **Single-container all-in-one** | Air-gapped / offline / demo — one container runs the API, collector, widget, and PostgreSQL | `docker/Dockerfile` + `docker/supervisord.conf` + `docker/entrypoint.sh` |
| **Coolify** | Self-hosted PaaS deployment with Traefik TLS termination | `docker/docker-compose.coolify.yml` + `docker/nginx.coolify.conf` + `docker/templates/nginx.coolify.conf.template` (runbook: [docs/COOLIFY.md](COOLIFY.md)) |
| **Coolify Service template (Community)** | Paste-into-Coolify template with prebuilt GHCR images, no build step and no plugin mounts | `templates/compose/simmetric-chat.yaml` (runbook: [docs/COOLIFY_TEMPLATE.md](COOLIFY_TEMPLATE.md); catalog rules: [docs/COOLIFY_SUBMISSION.md](COOLIFY_SUBMISSION.md)) |
| **Dev overrides (pure Docker)** | Hot-reload with source mounts for `server` and `collector` on top of the production compose. Both are declared in the `full` + `default` profiles and `frontend` moves behind `frontend-prod`, so the override requires an active profile (`--profile default` or `--profile full`); without one, compose rejects the project because `widget` depends on the profiled `server` | `docker/docker-compose.dev.yml` |
| **Dev infra only** | Dev-container workflow: Postgres always, Qdrant (`--profile qdrant`) and Milvus (`--profile milvus`) opt-in, app runs on the host (Ollama intentionally host-native) | `docker/docker-compose.infra.yml` |
| **Tauri desktop** | Standalone desktop application with the full runtime bundled — Linux x64 (`.deb` + AppImage on Ubuntu 22.04/Debian 12 and Fedora 45), Windows x64 (NSIS installer) and macOS arm64 (`.dmg`/`.app`, macOS 14+; macOS x64 parked) ([guide](TAURI_DESKTOP.md)) | `src-tauri/` + `scripts/tauri/` |

### Services in the production compose

`docker/docker-compose.yml` defines nine always-on services plus `minio-init` (one-shot bucket initializer). It contains **no active profile**: the `llmster` (`--profile lmstudio`) and **Milvus trio** (`--profile milvus` — dedicated `milvus` + `milvus-etcd` + `milvus-minio` services with pinned tags, official healthchecks and dedicated volumes; never the app MinIO) service blocks are shipped **commented out** (the trio's named volumes stay declared). For a working Milvus profile use `docker/docker-compose.infra.yml` (see [SCALING.md](SCALING.md) §8):

| Service | Image / Dockerfile | Ports | Purpose |
|---------|--------------------|-------|---------|
| `frontend` | `docker/Dockerfile.frontend` (`node:26-alpine` builder + `node:26-alpine` runtime with distro nginx and supervisor) | `${FRONTEND_PORT:-80}:8080` and `443:8443` | Nginx: reverse proxy for the Nitro SSR server on `127.0.0.1:3000`, plus `/api`, `/widget`, `/webstudio`, `/avatars`, `/branding` and the Web Studio preview vhost — no static serving. TLS uses a self-signed cert generated at image build — the stock compose has **no** certificate volume (only the gitignored `docker/docker-compose.override.yml` bind-mounts a host certificate directory over `/etc/nginx/certs` — see the local-development caveat below). The effective config is rendered at boot into `/etc/nginx/http.d/default.conf` from `/etc/nginx/templates/default.conf.template`. |
| `server` | `docker/Dockerfile.server` (node:26-alpine) | `${SERVER_PORT:-3000}:3000` | Express API — auth, RBAC, chat orchestration; also the Web Studio plugin host and preview listener (`41400`, **container-internal only**, reached by nginx as `server:41400` over the compose network) |
| `collector` | `docker/Dockerfile.collector` (node:24-**slim**, glibc needed by LanceDB/Xenova/canvas) | `3210` (expose only) | Document parse/chunk/embed pipeline |
| `widget` | `docker/Dockerfile.widget` (node:26-alpine) | `3211` (expose only) | Embeddable widget service |
| `postgres` | `pgvector/pgvector:0.8.7-pg19` | `${POSTGRES_PORT:-5432}:5432` | Relational DB with the pgvector extension bundled |
| `minio` | `milvusdb/minio:RELEASE.2024-12-18T13-15-44Z` (pinned tag) | `${MINIO_PORT:-9000}:9000`, `${MINIO_CONSOLE_PORT:-9001}:9001` | S3-compatible storage for the `STORAGE_PROVIDER=s3` arm of the StorageProvider strategy. CI runs its S3 conformance tests against it; the default storage provider stays `localfs`. The compose pins the same-registry copy also used by the Milvus trio because the upstream `minio/minio` community image is no longer pullable (S3 API is identical for conformance usage). <!-- VERIFY: MinIO purged its community images from Docker Hub in 2025; confirm the registry availability of milvusdb/minio:RELEASE.2024-12-18T13-15-44Z in your environment. --> |
| `minio-init` | same pinned MinIO image | — | One-shot: creates the `${S3_BUCKET:-simmetricchat}` bucket so dev/CI conformance runs find it ready |
| `ollama` | `ollama/ollama:latest` | `11434` (expose only) | Local LLM — **active since 2026-09-08**: the provider fetch and the Ollama Cloud `docker exec` login both require a real Ollama container on the compose network (the host daemon binds 127.0.0.1, unreachable from containers) |
| `llmster` | `lmstudio/llmster-preview:cpu` (pinned tag) | `1234` (expose only, **profile `lmstudio`**) — **the service block ships commented out** in the stock compose; uncomment it to make `--profile lmstudio` usable | Headless LM Studio daemon ("llmster") — OpenAI-compatible API at `http://llmster:1234/v1` (see the LM Studio / llmster section below) |
| `redis` | `redis:7-alpine` | `6379` (expose only) | Optional scaling cache (`--appendonly yes --maxmemory 256mb --maxmemory-policy allkeys-lru`); every consumer degrades gracefully in-memory |
| `milvus` + `milvus-etcd` + `milvus-minio` | `milvusdb/milvus:v2.6.22` + `quay.io/coreos/etcd:v3.5.25` + `milvusdb/minio:RELEASE.2024-12-18T13-15-44Z` (pinned tags) | milvus `19530` (expose only; the dev-infra file publishes `127.0.0.1:19530/9091`) | **Opt-in `--profile milvus`** — **the three service blocks are commented out** in the stock compose (their named volumes remain declared); the active profile is in `docker/docker-compose.infra.yml` — the Milvus vector-DB standalone trio (gRPC 19530 + healthz 9091; etcd metadata; a DEDICATED MinIO for Milvus internals — never the app MinIO). Healthchecks are the official ones (`curl healthz` / `etcdctl endpoint health` / `mc ready local`); 9091 also serves the Milvus WebUI. Nothing starts on the default path. |
| `searxng` | `searxng/searxng:2026.12.29-66aa12c6f` (pinned tag) | `8080` (expose only) | Optional self-hosted metasearch for the web-search backend — configuration is versioned in `docker/searxng/` (`settings.yml`, `limiter.toml`), bind-mounted read-only at `/etc/searxng` in the stock compose and baked into the Coolify derived image (`docker/Dockerfile.searxng`), with the JSON API enabled (`formats: [html, json]`). SearXNG stays optional infrastructure with no compose startup dependency (the server does not `depends_on` it) and is reached only over the internal compose network via the server's literal `SEARXNG_URL=http://searxng:8080` runtime reference when the SearXNG provider is selected |

**`SERVER_URL` is one public apex truth.** In a web deployment the `server` service reads it from the root `.env` (via `env_file`) — set it to the public **apex** origin you registered, with `https` in production (for example `https://simmetric.chat`). It feeds OAuth redirect URIs, password-reset links, Telegram webhooks and the embed's public origin, so it must never be an internal compose host. It is **apex-only: never a `www.` host** — production boot rejects a `www.` value, and `www.simmetric.chat` is only the Resend email link-tracking host, not the app origin. Trailing slashes are normalized. The `collector` and `widget` services override `SERVER_URL` with the internal `http://server:3000` because they call the API server-to-server; no blanket `https` requirement applies to the all-in-one image, which ships `http://localhost:3000`. The `scripts/compose-url-check.cjs` gate (run by `pnpm check:docs`) pins this posture.

**Optional Web Studio plugin (stock compose).** The `server` service mounts the sibling `../../simmetric-web-studio` tree read-only at `/simmetric-web-studio` (whole tree — dist **and** node_modules — resolvable through the `NODE_PATH` entry `/simmetric-web-studio/node_modules`), and keeps the project jail on the `webstudio-data` named volume at `/app/webstudio`. The compose pins `WEBSTUDIO_ROOT_DIR=/app/webstudio`, `WEBSTUDIO_PREVIEW_BIND=0.0.0.0` and `WEBSTUDIO_PREVIEW_PROXY_PORT=41400` as literal values (a `${VAR:-}` passthrough would resolve to `""` and override `env_file` — the same trap as `LICENSE_KEY` below), and deliberately omits `WEBSTUDIO_PREVIEW_HTTP_PORT` because nginx fronts the preview vhost on 443. The plugin is gated by the `web_studio_enabled` tier flag (Community `false`, Enterprise `true`), so a Community boot logs a tier-skip and never resolves the module; an absent mount is a clean community no-op. Port `41400` is **not published** on `server` — it is a container-internal listener that nginx proxies to as `http://server:41400` over the compose network. The stock compose supplies `WEBSTUDIO_PREVIEW_TOKEN_SECRET=${WEBSTUDIO_PREVIEW_TOKEN_SECRET:-dev-webstudio-preview-secret-change-me}` as a boot-friendly development default; override it in the root `.env` for any shared deployment (an empty value makes the plugin's `register()` throw and the fail-loud loader stops the boot).

Three parts of the stock compose are **local-development shaped** and must be changed before exposing a host to the internet:

- An optional local override `docker/docker-compose.override.yml` (gitignored, and only loaded for the default compose invocation in `docker/` — `-f docker/docker-compose.yml` does **not** merge it) is the usual place to bind-mount a host certificate directory over `/etc/nginx/certs` (for local development, an mkcert wildcard for `*.app.localhost`). Without it, the image's build-time self-signed certificate is used (which browsers reject); point it at real certificates for production — the Dockerfile comment states the intent: production fronts this container with a real reverse proxy and real certificates. Such a local override may also inject a dev-only `WEBSTUDIO_AGENT_CLAIM_SECRET` for the Web Studio MCP tool channel — never reuse that value outside the development machine.
- The stock `frontend` publishes host `80` → container `8080` (plain HTTP) and host `443` → container `8443` (TLS with the image's build-time self-signed certificate). The container does **not** redirect `80` → `443` and emits no HSTS, so a standalone deployment would serve login, JWTs and chat in cleartext on port 80. Front it with a TLS-terminating proxy (or use real certificates on `8443`) and do not publish `8080` to untrusted networks.
- The mounted template `docker/templates/nginx.conf.template` (and its static `docker/nginx.conf` twin) defines the Web Studio preview vhost only for `server_name ~^preview-[^.]+\.app\.localhost$`. Preview hosts under any other domain need that `server_name` changed before the vhost matches.

**Qdrant and Chroma remain commented out** in the production compose (their service blocks sit at the bottom of the file). To use them:

- Uncomment the `qdrant` block only if you run `VECTOR_DB_PROVIDER=qdrant`; the default provider is `lancedb` (file-based, stored under `/app/storage`).
- The Coolify compose (`docker-compose.coolify.yml`) keeps `ollama` **and** `qdrant` active — there the Qdrant container runs idle unless `VECTOR_DB_PROVIDER=qdrant`. It does NOT carry the `milvus` profile — start the trio from `docker/docker-compose.infra.yml` (or uncomment the three blocks in the stock compose first).
- **Milvus**: the stock compose's service blocks are commented out, so `--profile milvus` there starts nothing. Start the trio from the infra file — `docker compose -f docker/docker-compose.infra.yml --profile milvus up -d` — or uncomment the three blocks in the stock compose first. Then select it in Impostazioni → Vector DB — the Settings connection-test accepts the local/LAN endpoints (see [docs/SCALING.md](SCALING.md) §8). `compose down -v` destroys the trio's DATA volumes (milvus-data / milvus-etcd-data / milvus-minio-data).

Ollama notes: the container has its own model volume (`ollama-data`) — host-downloaded models do NOT appear in it; pull models via the app UI or `docker exec simmetric-chat-ollama ollama pull <model>`. `docker compose down` without `-v` keeps the volume; `down -v` deletes it along with every pulled model (same caveat as the milvus trio's data volumes).

### LM Studio / llmster (optional compose profile)

The `llmster` service block adds a headless **LM Studio** daemon ("llmster") to the compose as an **optional profile**, but it **ships commented out** in `docker/docker-compose.yml` (no `lmstudio` profile exists until you uncomment it). Once uncommented: `docker compose --env-file .env -f docker/docker-compose.yml --profile lmstudio up`.

1. **Quick start & models.** Start the profile, then download models with the `lms` CLI (the official model manager — it ships preinstalled in the image):

       # after uncommenting the llmster block in docker/docker-compose.yml:
       docker compose --env-file .env -f docker/docker-compose.yml --profile lmstudio up -d
       docker exec simmetric-chat-llmster lms get google/gemma-3-1b     # from the host: lms --host --port 1234 get <model>

   Downloaded models appear immediately in the OpenAI-compat listing (`/v1/models`) via **JIT loading**: every downloaded model is listed, inference loads it into memory on demand and unloads it after an idle TTL (see [LM Studio headless docs](https://lmstudio.ai/docs/developer/core/headless)). In Simmetric, install the **LM Studio** preset from Settings → Providers (baseUrl `http://llmster:1234/v1` — works keyless out of the box), then Refresh to JIT-discover the downloaded models. Note: `docker compose down -v` destroys the `llmster-data` volume — with it, every downloaded model.

2. **Limits — CPU-only preview; GPU via host-native llmster.** The `lmstudio/llmster-preview:cpu` image is a **CPU-only x86-64 technical preview**: it runs on commodity hardware, but inference is markedly slower than a GPU-accelerated server. The image has **NO GPU support** — for GPU-accelerated local inference, install llmster **host-native** (`curl -fsSL https://lmstudio.ai/install.sh | bash`, then `lms daemon up`, optionally a systemd unit per the [LM Studio Linux startup guide](https://lmstudio.ai/docs/developer/core/headless_llmster)) and point the LM Studio provider record's baseUrl at the host daemon (`http://localhost:1234/v1`, or `http://host.docker.internal:1234/v1` when the server itself runs in a container).

3. **Security — Bearer is optional, recommended for any network exposure.** The daemon accepts keyless traffic by default (that is why the preset installs with no API key). Inside the compose network the port stays internal (`expose`, never published to the host). If you expose the server beyond the compose network (host-native llmster on a shared host, remote access), enable API-token auth in LM Studio (see [LM Studio Authentication](https://lmstudio.ai/docs/developer/core/authentication)) and set the key on the provider record in Simmetric — record-bearing requests then transmit `Authorization: Bearer <key>`.

4. **Model management stays in `lms`.** Simmetric only consumes the OpenAI-compatible endpoint — it never manages, downloads or loads llmster models from its own UI. Use `lms get` / `lms load` / `lms ls` (or `docker exec simmetric-chat-llmster lms …`).

5. **Cost metering.** LM Studio is local-first hardware: models served by llmster are NOT cloud-billed. Preview daemons report zero token usage on `/v1/embeddings` (local consumption settles at $0 real). Under the default-0 policy, every provider model without a configured price defaults to an explicit **$0.00** in USD — at discovery, on reset and via migration — so local and cloud models alike meter at zero until real rates are set. Set explicit per-token rates for paid cloud models in the provider's models editor; the cost-quota fallback rate now applies only to models with no pricing row at all and to foreign-currency rows.

searXNG notes: the configuration ships in the repo as `docker/searxng/settings.yml` and `docker/searxng/limiter.toml`, bind-mounted read-only under `/etc/searxng/` in the stock compose (the Coolify compose bakes the same files into a derived image, `docker/Dockerfile.searxng`, with no bind mount — Coolify's file-copy of bind-mount sources auto-creates a directory at a missing source and crash-loops SearXNG) (JSON API enabled via `formats: [html, json]`; `ahmia`/`torch` inactive; `limiter: false` for the internal-only instance). `SEARXNG_SECRET` overrides the non-secret placeholder `server.secret_key` when the variable is present (generate with `openssl rand -hex 32`; required for any shared deployment; never commit a real value). The legacy `searxng-config` volume is no longer mounted and is preserved untouched — `docker compose down -v` still removes it. The service stays `expose`-only (no host port, no public domain). Full operational runbook — secret, admin test, error codes, troubleshooting, backup/rollback, exposure check and upgrade — in [SEARXNG.md](SEARXNG.md).

All healthchecks: frontend `GET /healthz` on 8080 (`wget --spider http://127.0.0.1:8080/healthz`, 30s interval, 30s start period), server `GET /api/health` (30s interval, 120s start period), collector `GET /api/health` on 3210, widget `GET /health` on 3211 (all `wget --spider`), Postgres `pg_isready`, Redis `redis-cli ping`, MinIO `mc ready local`, Ollama `ollama ls` (the ollama image ships no curl/wget — `ollama ls` talks to the daemon its own binary serves), searXNG `wget --spider http://localhost:8080/healthz`, and — only once the `llmster` block is uncommented and the `lmstudio` profile started — llmster `curl -f http://localhost:1234/v1/models` (the llmster image ships curl — daemon REST probe; `LMS_SERVER_HOST=0.0.0.0` keeps it reachable from sibling containers, same lesson as Ollama's host binding). The frontend and the widget both wait for the server healthcheck before starting.

### Single-container all-in-one

`docker/Dockerfile` builds one image supervised by `supervisord` running PostgreSQL 19 and the distro's prebuilt pgvector 0.8.7 (Alpine 3.25; no source build, no network at runtime), the server, the collector, and the widget. Existing PG16 data volumes need a one-time dump/restore before this image can boot on them — see [MIGRATION_SAFETY.md](MIGRATION_SAFETY.md#postgresql-major-upgrade-all-in-one-image); for Compose or Coolify volumes, use the [Compose and Coolify runbook](MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify). The entrypoint fails closed on a data directory whose `PG_VERSION` is not `19`. The build also compiles the native RRF addon in the same digest-pinned `rust:1.99-alpine` stage used by the server image and copies `packages/wasm-core-node/native/rrf.node` into the runtime tree — without it the server throws at import, since there is no fallback. The container runs as the unprivileged `node` user (uid 1000; PostgreSQL's `initdb` refuses root, so the entrypoint requires it). It exposes `3000 3210 3211`, uses `DATABASE_URL=postgresql://...@localhost:5432/...`, and healthchecks `http://localhost:3000/api/health`. Environment defaults are scaffolding placeholders (`JWT_SECRET=change-me-in-production`, etc.) — operators must override via `.env` or `-e`. With `NODE_ENV=production` the server and the collector refuse a placeholder secret at boot (the error names the key, never the value); `ALLOW_PLACEHOLDER_SECRETS=1` is honoured only when `NODE_ENV` is explicitly `development` or `test`.

The image carries no frontend artifact: this mode serves the API, collector, widget, and PostgreSQL only. Put the UI behind the multi-container `frontend` image or a reverse proxy if you need it.

Its `docker/entrypoint.sh` mirrors the split image's boot: in production it sources the same `provision-encryption-key.sh` helper (fail-loud when `ENCRYPTION_KEY`/`API_KEY_HMAC_SECRET` cannot be provisioned), refuses a data directory whose `PG_VERSION` is not `19` (the one-time PG16→19 dump/restore lives in [MIGRATION_SAFETY.md](MIGRATION_SAFETY.md#postgresql-major-upgrade-all-in-one-image)), initializes the Postgres data directory and password, runs `prisma generate` + `prisma migrate deploy` (when `DATABASE_URL` is set), then hands all four processes to `supervisord`.

### Enterprise plugin is never in images

No published image contains the enterprise plugin (IP isolation + air-gap contract). It is delivered as a tarball or bind-mounted at runtime — see [Air-gap enterprise install](#air-gap-enterprise-install). The optional SaaS plugin (`@simmetric-chat/saas`) follows the same contract: never in images, sibling-repo bind mount, community no-op when absent. The optional Web Studio plugin (`@simmetric-chat/web-studio`, the `simmetric-web-studio` sibling tree) follows it too, with an extra tier gate (`web_studio_enabled`).

## Build pipeline

### Dockerfiles

Four service Dockerfiles plus the all-in-one image, all multi-stage:

| Dockerfile | Native toolchain stage | Builder base | Runtime base | BuildKit cache mount |
|------------|------------------------|--------------|--------------|----------------------|
| `docker/Dockerfile.server` | `rrf-builder` — `rust:1.99-alpine` (digest-pinned) → `packages/wasm-core-node/native/rrf.node` | `node:26-alpine3.25` | `node:26-alpine3.25` (adds chromium, poppler-utils, docker-cli, git, and `postgresql-client` — PG19 on Alpine 3.25; newer clients can dump older servers — for the enterprise backup pipeline's `pg_dump`) | `id=pnpm-store-server` |
| `docker/Dockerfile.collector` | — | `node:24-slim` | `node:24-slim` (adds wget for the healthcheck) | `id=pnpm-store-collector` |
| `docker/Dockerfile.widget` | — | `node:26-alpine3.25` | `node:26-alpine3.25` | `id=pnpm-store-widget` |
| `docker/Dockerfile.frontend` | `wasm` — `rust:1.99-alpine` (digest-pinned, wasm-pack 0.15.1 + wasm-bindgen-cli 0.2.130 + `wasm32-unknown-unknown`) → `packages/wasm-core/pkg` | `node:26-alpine3.25` | `node:26-alpine3.25` (adds distro nginx, supervisor, gettext-envsubst and openssl via `apk`) | `id=pnpm-store-frontend` |
| `docker/Dockerfile` (all-in-one) | `rrf-builder` — the same digest-pinned `rust:1.99-alpine` stage as the server | `node:26-alpine3.25` | `node:26-alpine3.25` + PostgreSQL 19 + prebuilt pgvector + supervisord | `id=pnpm-store-allinone` (install + production-install layers) |

**Rust toolchain stages (server + frontend).** The server image needs the native napi RRF addon and the frontend image needs the WebAssembly core, so both start with a dedicated `rust:1.99-alpine@sha256:…` stage. The base is **pinned by digest**, not a floating tag: no remote install script (`curl https://sh.rustup.rs | sh`) executes at build time, and the multi-arch musl image lets BuildKit compile the target architecture natively — no `TARGETARCH` triple mapping. The artifacts are gitignored and `.dockerignore` drops `**/wasm-core/target`, `**/wasm-core/pkg`, `**/wasm-core-node/target` and `**/wasm-core-node/native`, so a developer's glibc build can never leak into the build context or an image. The frontend build hard-fails when `packages/wasm-core/pkg` holds no `.wasm` (`packages/frontend/scripts/copy-wasm.mjs`), and the server has **no TypeScript fallback** for the addon (`packages/server/src/services/rrfNative.ts` throws at import and names the build command). See [docs/WASM.md](WASM.md) and the toolchain section of [CONFIGURATION.md](CONFIGURATION.md).

The service Dockerfiles persist the pnpm store across builds with a BuildKit cache mount:

```dockerfile
RUN --mount=type=cache,id=pnpm-store-server,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
```

This avoids re-downloading the whole lockfile on every build and caps peak disk usage. Each image uses a distinct cache id so concurrent builds do not thrash each other's store. Each builder compiles `@simmetric-chat/shared` first, then its own package; the server builder also runs `pnpm --filter server db:generate` (Prisma client). The server builder copies the addon from `rrf-builder` before the Prisma layer and again into the runtime stage; the all-in-one builder applies the same `rrf-builder` stage and copies only `native/rrf.node` into its runtime tree. The server image copies `prisma/`, `prisma.config.ts`, `scripts/`, and `src/templates/` into `dist/templates/` (the template seeder resolves them `__dirname`-relative — a stale image silently seeds no templates; rebuild with `--no-cache` to fix).

**Nginx config selection (frontend).** `docker/Dockerfile.frontend` takes an `NGINX_CONF_FILE` build arg (default `nginx.conf`) that picks both the baked fragment (`docker/<name>`) and its template (`docker/templates/<name>.template`, copied to `/etc/nginx/templates/default.conf.template`). The distro nginx runs as uid 1000 (`USER node`) and there is no official-image entrypoint, so a boot step (`docker/nginx-boot.sh`) renders the template explicitly with `envsubst '$NGINX_MAX_UPLOAD_SIZE $APP_BASE_PATH'` into `/etc/nginx/http.d/default.conf`. The script derives `NGINX_MAX_UPLOAD_SIZE` from `MAX_UPLOAD_SIZE_MB` (the image `ENV` is the 100m fallback), so one root-`.env` key sizes every gate without an image rebuild. Only those keys plus the non-secret internal `SSR_API_ORIGIN` are exposed to the frontend — never the whole root `.env`, because this container is the published edge (nginx + Nitro) and must not see `JWT_SECRET`, `DATABASE_URL` or the other server secrets. `SSR_API_ORIGIN` (image default `http://127.0.0.1:3000`; both compose files set `http://server:3000`) is the internal origin the Nitro SSR process fetches once per document request (`GET /api/auth/auth-config`) to paint the first response in the effective language; absent/unreachable is fail-open to all 8 languages with `it`. Compose interpolation reads the root `.env` only when invoked with `--env-file .env`; the documented `docker compose` invocations do that (without it the frontend falls back to 100m while server/collector read the root `.env` through their own `env_file`). Only those variables are substituted; a bare `envsubst` would erase `$host`, `$request_uri` and `$scheme`. Fragments install to `/etc/nginx/http.d/` (the include directory inside the `http` block), not `conf.d`. The Coolify compose passes `NGINX_CONF_FILE=nginx.coolify.conf` (HTTP-only, baked in-image); both variants bake the fragment and its template into the image, so an nginx tweak needs an image rebuild. The static `docker/nginx.conf` baked into the image is the template minus the upload-size token and comments — the same locations, including `/webstudio` and the preview vhost.

**Sub-path deployments.** `docker/Dockerfile.frontend` also takes a `VITE_BASE_PATH` build arg (default `/`) that reaches the Vite builder (`base`) and the runtime stage as `APP_BASE_PATH`; `docker/nginx-boot.sh` normalizes the trailing slash before rendering the Service-Worker location. Both compose files forward it (`VITE_BASE_PATH=${VITE_BASE_PATH:-/}`), so serving under `/chat/` needs no source edit. It is build-time only: changing it needs an image rebuild, not a container restart.

The image also runs `nginx -t` at build time as an acceptance gate. Because `nginx -t` executed as root re-chowns nginx's registered temp directories to the compiled-in `nginx` user, the Dockerfile restores `node:node` ownership afterwards and asserts it; `docker/nginx-boot.sh` re-checks and repairs the same invariant at container start. A stale image would otherwise truncate every response that spools to disk (the WASM asset, uploads above the body buffer) with `EACCES`.

**Per-pack caching:** the AIO fork-DAG builder re-emits `dist` in-container and the root `.dockerignore` excludes the host `**/dist` plus the runtime-state dirs (`packages/*/storage`) that previously invalidated layers on every build — zero-change builds run in roughly 11s, touching one pack rebuilds ONLY that pack's stages, and the codegen layers are schema-first, so a Prisma schema edit invalidates the full codegen rather than the whole cache.

**Boot tools baked in (deploy incident 2026-10-07):** the server runtime stage globally installs `prisma@7.10.0` + `tsx@4.23.13` (`npm i -g` → `/usr/local/bin` in PATH) — with the `--prod` filtered install those devDependencies are otherwise ABSENT and `npx` would download them from the network on EVERY container boot (multi-minute boots on small hosts → compose dependency-wait marks the server `unhealthy`). Boot-time `prisma generate` runs local-only (~0.6s). If the server image's npm blocks prisma's install scripts (npm 12 `allow-scripts` policy), the entrypoint's generate falls back to an engine download at boot — keep the image build on node:26-alpine (same policy every deploy host).

The collector image bakes an air-gap reranker cache: run `pnpm --filter collector seed:reranker` on a networked host **before** `docker build` to populate `packages/collector/.cache/huggingface/` (~544MB `bge-reranker-v2-m3` int8 ONNX); the image sets `HF_ALLOW_REMOTE_MODELS=false`, so a cache miss throws fail-loud at load time (the compose service overrides it with `HF_ALLOW_REMOTE_MODELS=${HF_ALLOW_REMOTE_MODELS:-true}` for networked setups).

### CI/CD release pipeline

`.github/workflows/release.yml` triggers on a `v*` tag push. **The workflow owns the release: push an annotated tag and stop.** A manual `gh release create` for the same tag races the `github-release` job and fails it with `422 tag_name already exists` (incident 2026-10-25) — and a lightweight tag is not pushed by `git push --follow-tags`.

**Two-repo tag lockstep.** The dev repo (`simooooone/simmetric-chat`) and the public repo (`studio-simos/simmetric`) intentionally have divergent histories. The public history has two models with a hard cutoff at `v0.38.0`:

- **v0.37.0 and earlier — snapshot history.** Each release is one append-only tree commit produced by `scripts/sync-public-release.cjs` (gated by `scripts/prepare-public-release.cjs`); those commits stay exactly as they are.
- **v0.38.0 onward — filtered dev history.** `scripts/replay-public-history.cjs` replays `published_dev_sha..HEAD` as one gated public commit per dev commit, built from git objects with the same publication filters (EXCLUDE, `.env` keep, private `link:` stripping, published `.gitignore` filtering) and scanned for personal data and credentials before any ref moves. The first replayed commit (`v0.38.0`) is grafted onto the current public tip, later commits are linearised, commits whose filtered tree has no public content are skipped, and the push is always a fast-forward — there is no force-push path. The private marker `.planning/public-release-marker.json` records the last published dev sha; when it is absent the replay initialises at `v0.38.0^`, so no pre-`v0.38.0` commit is ever replayed.

Release tags are the exception to the divergence — the same annotated `vX.Y.Z` must exist on **both** repos, on their respective release commits, with the same tag name and the same `CHANGELOG.md` section; only the paths excluded by `scripts/prepare-public-release.cjs` may differ.

**Owner runbook (from v0.38.0).** (1) Bump the version, commit, and create the annotated dev tag with `git tag -a vX.Y.Z`. (2) Run `pnpm history:replay --check` — offline preflight: it builds the filtered commits in a temporary repo, scans every emitted tree and message, runs the full `prepare-public-release` gates, and prints the commit/skip/tag plan; it never touches the public clone or the marker. (3) Run `pnpm history:replay --dry-run` — local rehearsal against the existing `../simmetric-public` clone (read-only, `--shared`): the same scans and gates, gitleaks over the new range when installed, the fast-forward assertion and the exact push plan. (4) Only the owner then runs `pnpm history:replay --confirm-publish` from a clean public clone. It fetches `origin main`, requires the marker's `published_public_sha` to match the fetched tip (public drift aborts), reruns every scan and gate, **refuses to continue when gitleaks is not installed**, fast-forwards public `main`, creates the annotated `vX.Y.Z` tag on the mapped public commit (a public tag on a different commit aborts as drift) and pushes `main` first, then the tag. It advances the private marker as soon as public `main` is pushed, before the tag pushes, so a tag-push failure leaves a valid marker and prints the exact remaining push command; when the marker is absent, the public tip must still be a snapshot sync commit or the run fails closed as a possible interrupted replay.

The public tag push triggers the same `release.yml` described below. The public release remains the release of record; the dev tag keeps `version:check` green. The agent never runs `--confirm-publish`, `git push` or `sync-public-release.cjs` (HART).

1. **`audit-prod` job** — network-only production advisory gate (`node scripts/deps-check.cjs --audit`, the same command behind `pnpm deps:check:audit`), with the registry pinned to `registry.npmjs.org`. A tag push does not run CI, so this is the release's own audit. It runs **first**: a high or critical advisory stops both the GitHub Release and the images from being published.
2. **`github-release` job** — validates the tag format first: only `v<major>.<minor>` or `v<major>.<minor>.<patch>` is accepted (`^v[0-9]+\.[0-9]+(\.[0-9]+)?$`), and anything else fails the job. It then verifies `package.json` version matches the tag (major.minor comparison), extracts release notes from `CHANGELOG.md`, and creates the GitHub Release. It `needs` the audit, so no release page or source archive exists for a tree the audit rejected.
3. **`docker-images` job** — matrix of six entries: five service images (`simmetric-chat-server`, `-frontend`, `-frontend-coolify`, `-collector`, `-widget`) plus `-all-in-one`, built with Buildx and pushed to GHCR tagged `latest` + version. The `-frontend-coolify` variant is the proxy-aware frontend built with `NGINX_CONF_FILE=nginx.coolify.conf` for the Coolify Service template; the standalone `-frontend` keeps `nginx.conf`. All images are **amd64-only** (`platforms: linux/amd64`) — QEMU-emulated arm64 builds hung and exhausted runner disk; arm64 users self-build locally on native hardware (the Dockerfiles are cross-build-safe). Two builds run concurrently (`max-parallel: 2`). `cache-from`/`cache-to` use the GitHub Actions cache. The job frees ~30 GB of runner disk before building.

<!-- VERIFY: GHCR image paths are ghcr.io/<repository-owner>/simmetric-chat-*, with the owner lowercased from github.repository_owner of the repo the tag is pushed to (code-verified in release.yml). This repo has two remotes (public: studio-simos/simmetric, dev: simooooone/simmetric-chat) — confirm which one hosts the release before pulling. -->

4. **`verify-release` job** — pulls the server image at the released version and confirms the Release is live. It declares `packages: read` because the GHCR package is private (without it the manifest HEAD answers 403 even right after the push).
5. **Desktop bundle jobs (`tauri-bundles`, `tauri-bundles-windows`, `tauri-bundles-macos`) + `tauri-bundles-publish`** — rebuild every desktop artifact from the tagged tree, gate it with `node scripts/tauri/verify-bundle.cjs` for its platform, assert the artifact carries the release version, and upload a workflow artifact. Each build job needs `github-release` + `audit-prod`:
   - `tauri-bundles` (`ubuntu-22.04`): builds the Linux `.deb` + AppImage with `--bundles deb,appimage` (assembling the AppImage from the `.deb` payload when `linuxdeploy` aborts) and writes `SHA256SUMS`.
   - `tauri-bundles-windows` (`windows-latest`, `environment: windows-signing`): runs `cargo test` natively, builds the NSIS `*-setup.exe` with `--bundles nsis`, verifies the Authenticode signature when signing is configured, and otherwise writes `UNSIGNED.txt` so the release labels the build.
   - `tauri-bundles-macos` (`macos-latest`, arm64 matrix, `environment: macos-signing`, `MACOSX_DEPLOYMENT_TARGET=14.0`): runs `cargo test` natively and builds the `.app` + `.dmg` through `scripts/tauri/build-macos-dmg.sh` (pre-signing bundled Resources with `scripts/tauri/sign-macos-resources.cjs` when Apple signing/notarization credentials exist), or labels it `UNSIGNED-macos-arm64.txt`. The macOS x64 target is parked — only arm64 is built and published.
   - `tauri-bundles-publish` (write scope `contents: write`, needs `github-release` + all three bundle jobs): merges the platforms' artifacts (`.deb`, `.AppImage`, `.exe`, `.dmg`), combines one `UNSIGNED.txt` (Windows + macOS sections, only when present) and one `SHA256SUMS`, then attaches everything to the GitHub Release with `gh release upload --clobber`.

Local build (any host, including arm64):

```bash
docker build -f docker/Dockerfile.server -t simmetric-chat-server .
docker compose --env-file .env -f docker/docker-compose.yml up -d   # uses locally built or pulled images
```

### Server container entrypoint

`docker/entrypoint-server.sh` runs on every server boot (production only):

1. Sources `docker/provision-encryption-key.sh` — provisions `ENCRYPTION_KEY` and `API_KEY_HMAC_SECRET` with precedence: operator-supplied value (env / `env_file`) > persisted value in the `server-storage` volume (`/app/storage/.encryption-key`, `.api-key-hmac-secret`) > generated once and persisted. A placeholder from the `.env.example` template (`<sostituire-con-valore-generato>`) is treated as unset. Provisioning never regenerates over existing key material and fails loudly before any Prisma step.
- **Managed plugin storage**: installed plugin packages live under `storage/plugins/<slug>` inside the `server-storage` volume — include it in your persistence/backup strategy; uninstalling a plugin removes its directory there (see [docs/PLUGINS.md](PLUGINS.md)).
2. `npx prisma generate` + `node scripts/fix-prisma-pnpm.cjs` (pnpm/Prisma client resolution fix).
3. `npx prisma migrate deploy`, then `npx prisma db seed` (seed failure logs a warning and continues boot).
4. `exec node packages/server/dist/index.js`.

Dev mode (`docker-compose.dev.yml` sets `NODE_ENV=development`) skips provisioning entirely — dev keeps the scrypt fallback.

## Environment setup

Containers receive configuration **via compose `env_file`** — there are no per-package runtime `.env` files (the tracked `packages/server/.env.test` is test-only); the repo-root `.env` is the single runtime config (template: `.env.example`). The `server`, `collector`, and `widget` services all mount it:

```yaml
env_file:
  - path: ../.env
    required: false
```

`required: false` means the stack boots with only the compose-level `environment` defaults (fine for a first smoke test, not for production). Resolution inside the container: compose `environment` > root `.env` (via `env_file`) > image `ENV` defaults.

The server's env schema requires `JWT_SECRET` and `COLLECTOR_SECRET` and fails startup when either resolves empty. The stock compose supplies `change-me-in-production` defaults for both (plus `sk-default-widget-key` for `WIDGET_API_KEY`), so a production deployment must override them through the root `.env`: with `NODE_ENV=production` the service refuses the placeholder at boot, naming the key and never the value. `ALLOW_PLACEHOLDER_SECRETS=1` is a development-only override (honoured only when `NODE_ENV` is explicitly `development` or `test`) and is inert in production. `DATABASE_URL` has a code default; `LICENSE_KEY` is optional (missing falls back to Community tier).

### The `env_file` vs. `${VAR:-}` interpolation trap

`docker-compose.yml` documents the trap in the server `environment` block: do **not** add a passthrough like

```yaml
- LICENSE_KEY=${LICENSE_KEY:-}
- ENCRYPTION_KEY=${ENCRYPTION_KEY:-}
```

Shell interpolation resolves an unset variable to the empty string, and an explicit empty `environment` entry **overrides** the value coming from `env_file`. Two consequences:

- `LICENSE_KEY` — an interpolated empty value silently downgrades the deployment to Community tier even though the root `.env` carries a valid JWT.
- `ENCRYPTION_KEY` (and `API_KEY_HMAC_SECRET`) — an interpolated empty value overrides the entrypoint's auto-provisioning, and provisioning never regenerates over existing key material, so the server fails its validation gate.

Leave both to `env_file` (production compose) or explicit interpolation (Coolify compose, where `LICENSE_KEY=${LICENSE_KEY:-}` is intentional because there is no `env_file` there and absent means Community).

### DATABASE_URL variants

| Variant | When |
|---------|------|
| `postgresql://simmetricchat:simmetricchat@postgres:5432/simmetricchat` | Inside the compose network — hardcoded in the compose `environment` (compose wins over `env_file`) |
| `postgresql://...@host.docker.internal:5432/simmetricchat` | Root `.env` default — server on the host (or in a container), Postgres in Docker |
| `postgresql://...@localhost:5432/simmetricchat` | Everything running host-native (also the all-in-one image default, where Postgres runs in the same container) |

<!-- VERIFY: host.docker.internal resolves on Docker Desktop (macOS/Windows) and recent Linux Docker Engines; on older Linux hosts add extra_hosts: "host.docker.internal:host-gateway" to the compose service. -->

### Other environment notes

- `WIDGET_API_KEY` must be identical for `server` and `widget` — the server auto-seeds the `api_keys` row the widget service needs and pushes cache-busts to it.
- `OLLAMA_CONTAINER_NAME` (default `simmetric-chat-ollama`) is used by the server's Ollama Cloud login flow, which runs `docker exec` against the host daemon — that is why `/var/run/docker.sock` is mounted into the server container. This is root-equivalent access on the host; the compose comment cites a restricted Docker socket proxy as the hardening alternative. The Coolify variant does **not** mount the socket by default (uncomment only for the Ollama Cloud login flow).
- `MAX_UPLOAD_SIZE_MB` (default `100`) is a single wall for every upload gate: server multer and `express.json` limits, the collector ingest multer limit, and nginx `client_max_body_size` through `NGINX_MAX_UPLOAD_SIZE`. Keep the nginx value at or above the server/collector value.
- `VITE_BASE_PATH` (build arg, default `/`, not in `.env.example`) serves the whole app under a sub-path. Both compose files forward it to `docker/Dockerfile.frontend`, which uses it for the Vite `base` and, at runtime, exports it as `APP_BASE_PATH` so `docker/nginx-boot.sh` can render the Service-Worker location. It is build-time only: changing it needs an image rebuild, not a container restart.
- `SSR_API_ORIGIN` (image default `http://127.0.0.1:3000`; both compose files set `http://server:3000`) is a frontend-only internal URL, not a secret and never passed through the root `.env`. The Nitro SSR process uses it for the one fetch it makes per document request (`GET /api/auth/auth-config`) so the first paint is already in the effective language; an absent or unreachable origin fails open to all 8 languages with `it` (never a 5xx).
- `LLM_PROBE_ALLOW_PRIVATE` (default `false`) relaxes the setup-wizard Ollama probe's SSRF guard only for the host configured in `OLLAMA_BASE_URL` — needed when the Ollama sibling resolves to an RFC1918 bridge IP in the compose topology. It does not allow arbitrary private targets, and live provider calls never pass that guard. The Coolify compose wires it; see [CONFIGURATION.md](CONFIGURATION.md).
- `LOCAL_BACKUP_PATH` (compose interpolation only, default `/var/backups`, not in `.env.example`) is bind-mounted read-write into the server at the **same** path so local backup destinations inside the container survive restarts.
- The stock compose also bind-mounts the sibling `simmetric-saas` repo (`../../simmetric-saas:/simmetric-saas:ro`) for the optional SaaS plugin — same whole-tree + `NODE_PATH` pattern as enterprise (the Coolify compose mounts it from a hardcoded host path instead). Web Studio uses the same whole-tree rule but a different mount point: the `simmetric-web-studio` tree mounts at `/simmetric-web-studio` and resolves through the fourth `NODE_PATH` entry, `/simmetric-web-studio/node_modules`.
- The full variable list lives in `.env.example` (per-package sections with applicability markers) — see [CONFIGURATION.md](CONFIGURATION.md).
- Scaling caveat: secret auto-provisioning must complete once before scaling the server beyond one replica (concurrent first-boot replicas could generate divergent keys). Single-instance is the documented default — see [SCALING.md](SCALING.md).

## Coolify deployment

`docker/docker-compose.coolify.yml` automates the image builds (all four app services declare `build.context: ..`; Coolify runs compose with `--project-directory` set to the compose file's directory, `docker/`, so `..` resolves to the clone root), internal networking, volumes, healthchecks, the enterprise, SaaS and Web Studio plugin mounts (host paths hardcoded to `/opt/simmetric-enterprise`, `/opt/simmetric-saas` and `/opt/simmetric-web-studio` — `ENTERPRISE_PLUGIN_PATH` was removed because Coolify rejects `${...}` in volume sources; edit the file to change them), and enforces required secrets with `:?` syntax — Coolify refuses to deploy when they are missing: `JWT_SECRET`, `COLLECTOR_SECRET`, `WIDGET_API_KEY`, `POSTGRES_PASSWORD`, `APP_URL`, `ALLOWED_ORIGINS`. **URL-safety rule (deploy incident 2026-10-07): `POSTGRES_PASSWORD` must be a HEX string (`openssl rand -hex 32`)** — the compose interpolates it into the `DATABASE_URL` DSN and base64's `/ + =` characters break Prisma's URL parser (`P1013: invalid port number` crash-loop); alternatively pass a complete URL-encoded `DATABASE_URL` (used verbatim when set). The other secrets (JWT/COLLECTOR/WIDGET) are never interpolated into a URL — base64 is fine there. `MAX_UPLOAD_SIZE_MB` is wired exactly as in the stock compose (server, collector and `NGINX_MAX_UPLOAD_SIZE`).

**Web Studio in Coolify.** The compose mounts `/opt/simmetric-web-studio` read-only at `/simmetric-web-studio` (dist + node_modules) and appends its `node_modules` to `NODE_PATH`, making it a quadruple path. `WEBSTUDIO_ROOT_DIR` defaults to `/app/webstudio` on the `webstudio-data` named volume. `WEBSTUDIO_PREVIEW_TOKEN_SECRET` is deliberately **not** `:?` — community installs must deploy without it — but once the tree is mounted an empty secret makes the plugin's `register()` throw and the fail-loud loader stops the boot, so set it (at least 32 chars, `openssl rand -base64 32`). The remaining tuning keys (`WEBSTUDIO_PREVIEW_PORT_RANGE`, `WEBSTUDIO_MAX_CONCURRENT_PREVIEWS`, `WEBSTUDIO_PREVIEW_IDLE_TTL_MS`, `WEBSTUDIO_CHAT_LOCALE`, `WEBSTUDIO_LICENSE_KEY`) carry in-compose defaults. Preview state, per-project write locks and SSE fan-out live in process memory: do not scale the `server` service beyond one replica. All four fragments carry the `/webstudio` location (the parity gate includes it in the shared location set). The Coolify nginx fragments do **not** carry the stock template's `preview-*` server block; previews are routed instead by a Traefik router attached to the `server` service (`traefik.enable=true` plus a `HostRegexp` for `preview-<id>.<domain>` forwarding to container port `41400`). That regex hardcodes `simmetric.chat` on purpose — a variable would interpolate literal dots, which match any character. If your public domain differs, edit the label (or remove the router) or preview hosts will not resolve.

Differences from the stock compose:

- No `container_name`, no host ports on app services — Coolify owns naming and its Traefik proxy owns ingress (assign your domain to the `frontend` service, port 8080).
- `nginx.coolify.conf` replaces `nginx.conf`: HTTP-only, because Traefik terminates TLS and expects a plain upstream on port 8080. The stock variant serves the same application on both `8080` (plain) and `8443` (TLS with the image's build-time self-signed certificate). It is baked into the image via the `NGINX_CONF_FILE=nginx.coolify.conf` build arg (no bind mount — avoids Coolify's unreliable file-copy mounts across failed deploys).
- `docker.sock` is **not** mounted by default (root-equivalent); uncomment only for the Ollama Cloud login flow.
- `ENCRYPTION_KEY`/`API_KEY_HMAC_SECRET` are deliberately **not** interpolated — the entrypoint auto-provisions them into the `server-storage` volume.
- No MinIO and no Milvus profile. The SaaS plugin is mounted from `/opt/simmetric-saas` (same hardcoded-path pattern as enterprise) and Web Studio from `/opt/simmetric-web-studio`, with the jail on the `webstudio-data` named volume. The compose carries frontend, server, collector, widget, postgres, ollama, redis, qdrant and searxng (the searxng service builds `docker/Dockerfile.searxng` — the pinned upstream image with the same repo-versioned `docker/searxng/` config baked in, no bind mount; see [SEARXNG.md](SEARXNG.md)).

Manual steps (rsync the enterprise tree to `/opt/simmetric-enterprise`, the SaaS tree to `/opt/simmetric-saas` and the built Web Studio tree to `/opt/simmetric-web-studio`, fill secrets, paste `LICENSE_KEY`, assign the domain, optional `ollama pull`) are in the step-by-step runbook: [docs/COOLIFY.md](COOLIFY.md). The runbook's plugin-preparation step (its §A) covers enterprise and SaaS only — for Web Studio it documents the configuration keys in §C-4; the tree must additionally carry dist **and** node_modules, and setting `WEBSTUDIO_PREVIEW_TOKEN_SECRET` is mandatory once the tree is mounted (see above).

### Coolify Service template (Community)

The repository also ships a paste-into-Coolify Docker Compose template at `templates/compose/simmetric-chat.yaml` — the catalog-shaped path for installs that do **not** mount the private plugins. It is a different artifact from `docker/docker-compose.coolify.yml`: exactly six services (`frontend`, `server`, `collector`, `widget`, `postgres`, `redis`), prebuilt GHCR images pinned to the release version (`ghcr.io/studio-simos/simmetric-chat-<service>:<version>`, with `simmetric-chat-frontend-coolify` for the frontend; no `build:` context, no `:latest`, no `docker.sock`), and no Ollama, vector-database or plugin service. Coolify owns the domain/TLS, the Postgres and Redis passwords and the shared service secrets through its `SERVICE_*` variables; the operator pastes the file, assigns the domain to `frontend` port `8080`, deploys, then completes `/setup` and connects an LLM provider from the UI. `NODE_ENV=production` plus `SEED_BOOTSTRAP_ADMIN=false` keep the development admin credential off a fresh install, and `ENCRYPTION_KEY`/`API_KEY_HMAC_SECRET` are provisioned by the entrypoint — never interpolated into the template. The step-by-step runbook is [docs/COOLIFY_TEMPLATE.md](COOLIFY_TEMPLATE.md); the catalog-entry rules and dated evidence are in [docs/COOLIFY_SUBMISSION.md](COOLIFY_SUBMISSION.md). The template's project-image pins are bumped by `pnpm version:bump` and validated in CI by `scripts/coolify-template-check.cjs` together with the PG16-preflight smoke.

### Restarting the application

An admin restart button in **Settings → Maintenance** is backed by `POST /api/system/restart` (admin-gated). The route awaits a content-free `config.restart_requested` audit event, answers **`202 { restarting: true, bootId, startedAt, requestedAt }` first**, then calls the single `gracefulShutdown("restart")` path (the same 5-second teardown used by SIGTERM/SIGINT and `/api/plugins/restart`). A teardown failure logs and exits with `1`; there is no second shutdown variant and the route accepts no parameters. A module-level single-flight guard rejects a concurrent second POST with `409 { error: { code: "restart_in_progress" } }` before it can write a duplicate audit event or start a second teardown.

The route can only tear the API process down; bringing it back is the supervisor's job. The deployment mode is detected server-side (`GET /api/system/env` exposes it) and the Maintenance UI renders the matching honest warning:

| Deployment | Supervision and restart behavior |
|---|---|
| **host-native** | **Supervised** when the process carries a supervisor marker (`INVOCATION_ID` for systemd or `SUPERVISOR_ENABLED` for supervisord); otherwise the warning states that the process stops and must be restarted manually. |
| **Docker (multi-container compose)** | The API container terminates and its return depends on the orchestration restart policy (`restart: unless-stopped` in the stock compose). Other services are not restarted and keep their previous environment. |
| **Docker (single-container all-in-one)** | `supervisord` runs the server with `autorestart=true`, so only the API process restarts; the other services in the container keep the previous environment. |
| **Coolify** | `supervised: true` by the platform default, but only the API service restarts; the other services keep their previous environment. |
| **Tauri desktop** | The **restart button is disabled** with a close-and-reopen instruction because the shell does not respawn a dead sidecar. The server route remains the authority if invoked directly. The Tauri shell passes `SIM_DESKTOP=1` to the server sidecar (as well as Nitro), which is how the server detects `desktop` mode. |

After the `202`, the UI enters a persistent "restarting" state (`role="status"`) and polls the light public `GET /api/system/is-initialized` endpoint. The 202 carries the old process's `bootId`/`startedAt` and the server-side `requestedAt` timestamp; `/api/system/is-initialized` answers `{ initialized, setupWizardMode, bootId, startedAt }`. The UI accepts "back online" and invites a reload only when the responding process's `startedAt` is **later than `requestedAt`** (a legacy server that omits timestamps falls back to a changed `bootId`). This rejects both the old process still draining `gracefulShutdown` (same boot, earlier `startedAt`) and an untouched older replica behind a load balancer (different `bootId`, earlier `startedAt`); a transient poll failure never counts as proof, and without a provable new process the honest timeout expires and instructs a manual restart. Restart is a per-process API teardown: the POST restarts only the replica that accepted it, and in a load-balanced multi-replica deployment other replicas keep serving until the orchestration restarts or removes them.

## Tauri desktop shell

Simmetric Chat ships as a standalone desktop application (Tauri v2, `com.simmetric-chat.desktop`) on three platforms: Linux x64 (`.deb` + AppImage on Ubuntu 22.04/Debian 12 and Fedora 45), Windows x64 (NSIS installer with offline WebView2) and macOS arm64 (`.dmg` containing `.app`, macOS 14+; the macOS x64 target is parked and not built or published). `src-tauri/tauri.conf.json` declares the Linux bundle targets (`deb`, `appimage`); Windows and macOS bundles are built by passing `--bundles nsis` and `--bundles dmg,app` explicitly. Each installer bundles the whole runtime — Node, PostgreSQL 19 + pgvector, the Prisma CLI, the model cache, the server/collector/Nitro sidecars — so the target needs no Docker, external database or package repository. Install, data directory, backup, manual updates and the known limits are in [TAURI_DESKTOP.md](TAURI_DESKTOP.md); the TAURI-01 go/no-go evidence and the per-distro matrix are in [TAURI_SPIKE.md](TAURI_SPIKE.md).

- **Dev mode** (`pnpm tauri:dev`): `beforeDevCommand` boots the server and collector dev processes (`pnpm --filter server dev & pnpm --filter collector dev & sleep 3`), and the window loads `devUrl` `http://localhost:5173` (the Vite frontend).
- **Release build** (`pnpm tauri:build`): `beforeBuildCommand` runs `pnpm build` for all packages; the window loads the pre-boot splash (`frontendDist: splash-dist`) while `src-tauri/src/lib.rs` starts the bundled runtime (PostgreSQL, the Prisma migrations, the API server, the collector and the Nitro gateway) from the artifact's resource directory. Before bundling, `node scripts/tauri/prepare-desktop.cjs --target <target>` stages and prunes the runtime for `linux-x64`, `windows-x64` or `macos-arm64`; the Windows target must be staged on Windows and the macOS targets on macOS (the script asserts the host platform).
- **Release artifacts**: the tag-only `.github/workflows/release.yml` rebuilds every desktop bundle from the tagged tree and attaches it to the GitHub Release. `tauri-bundles` (`ubuntu-22.04`) builds the `.deb` + AppImage, `tauri-bundles-windows` (`windows-latest`) the NSIS `*-setup.exe`, and `tauri-bundles-macos` (`macos-latest`, arm64 matrix) the `.dmg`; each job runs `node scripts/tauri/verify-bundle.cjs` for its platform, asserts the artifact carries the release version and uploads a workflow artifact. `tauri-bundles-publish` merges the three platforms' artifacts, combines one `SHA256SUMS` and one `UNSIGNED.txt` (Windows + macOS sections when unsigned), and uploads everything with `gh release upload --clobber`. Builds are unsigned by default: Windows signing uses the protected `windows-signing` environment and macOS signing/notarization the protected `macos-signing` environment; when those secrets are not configured the jobs publish the artifact labelled unsigned instead of failing.
- **CI builds and smoke tests**: `tauri-build` (Linux), `tauri-build-windows` and `tauri-build-macos` build and gate the artifacts on matching path changes, and `tauri-smoke-ubuntu22`, `tauri-smoke-fedora45`, `tauri-smoke-windows` and `tauri-smoke-macos` install and smoke-test the produced bundles on each baseline. The desktop job set is path-filtered (`scripts/ci-changes.cjs`) and can be narrowed with the `workflow_dispatch` `ci_scope` input (`tauri-linux`, `tauri-windows`, `tauri-macos`, `tauri-all`) or the `CI_SCOPE` repository variable; the default `all`/empty value runs the full CI.

```bash
pnpm tauri:dev     # desktop app in dev mode
pnpm tauri:build   # production bundle for the current platform (Linux: .deb + AppImage)
```

<!-- VERIFY: Tauri installer output location and code-signing requirements depend on the target OS and your signing certificates; the protected windows-signing / macos-signing environments and their Apple/Windows signing secrets must be configured in the release repository. -->

## Air-gap enterprise install

The enterprise package (`@simmetric-chat/enterprise`) is a separate private repo, delivered as a tarball — no `npm install`, no phone-home, no telemetry. The license service validates the `LICENSE_KEY` RS256 JWT locally against an embedded public key; there is no outbound HTTP from the license subsystem (enforced by a CI grep gate).

### Bare-metal / node install (tarball into node_modules)

1. Build the enterprise package on the vendor side: `cd simmetric-enterprise && pnpm build` (produces `dist/`).
2. Tarball it: `tar czf enterprise.tgz -C dist .`
3. Transfer to the customer server (USB, scp, signed artifact).
4. Extract into the server's `node_modules`:

```bash
mkdir -p packages/server/node_modules/@simmetric-chat/enterprise/
tar xzf enterprise.tgz -C packages/server/node_modules/@simmetric-chat/enterprise/
```

The loader's `require.resolve("@simmetric-chat/enterprise")` walks `node_modules` and resolves the package's `main`/`exports` — no npm install needed. (In a dev checkout of this repo the link comes from the `link:../simmetric-enterprise` override in `pnpm-workspace.yaml`: pnpm materializes `node_modules/@simmetric-chat/enterprise` at the workspace root as a symlink to the sibling repo, and local builds resolve through it — `packages/server/node_modules/@simmetric-chat/` holds only the `shared` symlink; the `enterprise` and `saas` symlinks live at the workspace root `node_modules/@simmetric-chat/`, with no `enterprise` entry under `packages/server/node_modules`.)

5. Set `LICENSE_KEY` in the root `.env` (the RS256 JWT — shape documented in [docs/ENTERPRISE_PLUGIN.md](ENTERPRISE_PLUGIN.md)) — OR, without touching any `.env`, start the server in Community mode and paste the license JWT in the admin UI (`PUT /api/license/instance`); it persists in the encrypted `INSTANCE_LICENSE` SystemConfig key and re-applies at every boot.
6. Restart the server. Boot order: `prisma.$connect()` -> `initLicense()` (validates the JWT) -> `loadEnterprisePlugin(app)` (mounts routes, registers schedulers) -> `loadSaaSPlugin(app)` (if installed) -> `loadWebStudioPlugin(app)` (if installed and tier-enabled) -> routes live.
7. Verify:

```bash
curl -H "Authorization: Bearer <admin-jwt>" http://localhost:3000/api/enterprise/modules
```

Expected: `200` with the module manifest (SSO, audit log, branding, backup). `404` = plugin did not load (check the extracted path); `401` = bad/missing admin token (the route mounts via `mountProtected`, which applies only `authMiddleware` — 402 appears only on license-gated feature routes via `middleware/license.ts`, not on this check). <!-- VERIFY: /api/enterprise/modules is provided by the private enterprise package; confirm the route and its mount semantics against the plugin version you install. -->

Loader failure policy: plugin absent (`MODULE_NOT_FOUND`) is graceful — the server logs "Community build — no enterprise package found" at info level and continues. A broken install (the package resolves but `register(ctx)` throws) is fail-loud — `process.exit(1)`, never a silent downgrade for a paying customer. The SaaS loader copies these semantics with its own apiVersion acceptance (`[2]`); the Web Studio loader uses apiVersion `[3]` and is additionally gated by the `web_studio_enabled` tier flag, so a Community boot logs a tier-skip before any module resolution.

### Docker deployments (bind mount)

The production compose already mounts the **whole sibling repos** read-only into the server container:

```yaml
- ../../simmetric-enterprise:/simmetric-enterprise:ro
- ../../simmetric-saas:/simmetric-saas:ro
```

The paths are relative to the `docker/` directory, hence `../../` — the sibling repos sit next to `simmetric-chat`, not inside it. Mount the whole tree (not just `dist/`): the plugin's own dependencies (`passport`, `openid-client`, `node-saml`, ...) are not installed in the server image and resolve from `/simmetric-enterprise/node_modules`, while `express`/`shared` resolve from the server's `node_modules` via:

```yaml
- NODE_PATH=/app/packages/server/node_modules:/simmetric-enterprise/node_modules:/simmetric-saas/node_modules:/simmetric-web-studio/node_modules
```

The image also carries a symlink: the root `package.json` declares `@simmetric-chat/enterprise` as a `link:` dependency, so pnpm creates `node_modules/@simmetric-chat/enterprise -> ../../../simmetric-enterprise`, which resolves to `/simmetric-enterprise` inside the container — exactly where the bind mount lands. Restart the server container after updating the mounted tree. The Web Studio tree uses the same whole-tree rule but a different mount point — it mounts read-only at `/simmetric-web-studio`, and `require.resolve` finds it through the `/simmetric-web-studio/node_modules` entry in `NODE_PATH` (no image symlink is involved).

For Coolify the same pattern uses hardcoded absolute host paths (`/opt/simmetric-enterprise` and `/opt/simmetric-saas`, plus `/opt/simmetric-web-studio` for Web Studio) because the Coolify clone has no sibling repo — rsync the full trees there (see [docs/COOLIFY.md](COOLIFY.md), step A). The `ENTERPRISE_PLUGIN_PATH` env var was removed from the compose (Coolify rejects `${...}` in volume sources).

## Rollback procedure

No automated rollback exists in CI — roll back by redeploying a known-good artifact:

1. Compose/GHCR deployments: pin the previous image tag in your compose override or pull it explicitly, e.g. `docker pull ghcr.io/<owner>/simmetric-chat-server:<previous-version>`, then `docker compose up -d`.
2. Self-built deployments: rebuild from the previous git tag (`git checkout vX.Y.Z && docker compose --env-file .env -f docker/docker-compose.yml build && docker compose --env-file .env up -d`).
3. Coolify: redeploy the previous successful deployment from the Coolify UI (it keeps deployment history per resource).
4. Tauri desktop: reinstall the previous `.deb` / NSIS installer / `.dmg`, or start the previous AppImage; no auto-updater ships, and the data directory lives outside the package so it is preserved.
5. Database migrations are additive-only by policy (see [docs/MIGRATION_SAFETY.md](MIGRATION_SAFETY.md)); a rollback that reverts code does not revert applied migrations — verify schema compatibility of the older image before redeploying.

<!-- VERIFY: GHCR image owner path — substitute your actual registry owner in rollback commands. -->

## Monitoring

No external monitoring/telemetry service is integrated (`DISABLE_TELEMETRY=true` is the default in `.env.example`; there is no Sentry/Datadog/OpenTelemetry dependency). Health signals available out of the box:

- **Container healthchecks**: server `http://localhost:3000/api/health` (30s interval, 120s start period), collector `:3210/api/health`, widget `:3211/health`, Postgres `pg_isready`, Redis `redis-cli ping`, MinIO `mc ready local`, Ollama `ollama ls`, searXNG `wget --spider :8080/healthz`, and llmster `curl -f :1234/v1/models` when the `lmstudio` profile is enabled. Compose `depends_on: condition: service_healthy` gates startup order.
- **`/api/health` endpoint** returns `{"status":"ok"|"degraded","timestamp":"…","checks":{"database":true,"collector":true,"disk":{"ok":true,"total":…,"free":…,"percentFree":…},"queue":{"ok":true,"state":"…"}}}` (a top-level `details` array is added when any check fails) — DB (`SELECT 1`), collector reachability, disk free space, and the pg-boss job-queue state (a boot failure leaves scheduled jobs offline until restart) — suitable for external uptime probes and load-balancer checks (`/api/health/rag` exists as a backward-compatible RAG-only variant).
- **`/healthz` liveness endpoint** — a cheap server check with no DB, collector or disk work; it returns `{"status":"ok","service":"server"}` and echoes the per-instance `SIM_INSTANCE_NONCE` only to a loopback caller (the desktop shell's readiness handshake). Use `/api/health` for readiness probes and external uptime checks.
- **Structured logs**: the server logs via winston in a text format (`2026-01-01 12:00:00 [info]: message {"meta":"json"}` — only the metadata object is JSON) with `LOG_LEVEL` env; every service logs to stdout for `docker compose logs -f <service>`, and the server additionally writes rotating `storage/logs/error.log` and `storage/logs/combined.log` inside the `server-storage` volume.
- **Teardown signals**: graceful shutdown on SIGTERM/SIGINT drains pg-boss in-flight jobs, closes MCP connections, runs plugin teardown in the reverse of the load order (managed plugins, then Web Studio, then SaaS, then enterprise) and `onShutdown` callbacks before `prisma.$disconnect()`, raced against a 5s hard timeout.

No built-in metrics endpoint (Prometheus/OpenTelemetry) exists — if you front the stack with an external uptime checker, target the `/api/health` endpoint through your reverse proxy.
