<!-- generated-by: gsd-doc-writer -->
# Getting Started

This guide walks you through installing Simmetric Chat from source, configuring the environment, initializing the database, building the Rust WASM core and native addon, and starting all four services for local development. Simmetric Chat is a local-first AI chat workspace with RAG, RBAC, web search (SearXNG/Tavily), and an embeddable widget — defaulting to fully local components (Ollama LLM, LanceDB vector store, local embeddings).

---

## Prerequisites

| Tool | Version | Required | Notes |
|------|---------|----------|-------|
| Node.js | `>= 26.0.0` | Yes | Enforced via the `engines` field in the root `package.json` |
| pnpm | `12.30.1` | Yes | Pinned via the `packageManager` field in the root `package.json` |
| PostgreSQL | `19` | Yes | Primary database for host-native dev, Compose and the all-in-one image; the `pgvector/pgvector:0.8.7-pg19` image bundles pgvector 0.8.7 |
| Git | any | Yes | To clone the repository |
| Rust toolchain | stable via `rustup` | Yes | The server imports the native RRF addon `packages/wasm-core-node/native/rrf.node` at module load (no TypeScript fallback), so server `build`/`test`/`dev` compile it. CI installs the toolchain with `dtolnay/rust-toolchain` (pinned commit, stable channel) and no root `rust-toolchain.toml`; `docker/Dockerfile` (single-container image), `docker/Dockerfile.frontend` and `docker/Dockerfile.server` all pin `rust:1.99-alpine` |
| `wasm32-unknown-unknown` target | matching toolchain | Yes for `pnpm wasm:build` | Installed with `rustup target add wasm32-unknown-unknown`; needed to compile the browser WASM core |
| wasm-pack | `0.15.1` | Yes for `pnpm wasm:build` | Pinned in CI and Docker; emits `packages/wasm-core/pkg/` |
| Ollama | latest | Recommended | Local LLM inference (the `LLM_PROVIDER=ollama` default; air-gap compatible) |
| Docker + Docker Compose | latest | Optional | Easiest way to run PostgreSQL locally; also enables the all-in-one container path |

Verify your environment:

```bash
node --version        # must print v26.x.x or higher
pnpm --version        # must print 12.30.1 (the pinned version)
rustc --version       # Rust must be on PATH (stable via rustup)
cargo --version
wasm-pack --version   # must print 0.15.1
```

If `pnpm` is missing, activate it with Corepack (bundled with Node.js):

```bash
corepack enable
corepack prepare pnpm@12.30.1 --activate
```

If Rust or the WASM prerequisites are missing, install them with `rustup`:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.1 --locked
```

---

## Installation steps

### 1. Clone and install

```bash
git clone git@github.com:studio-simos/simmetric.git simmetric-chat
cd simmetric-chat
pnpm install
```

`pnpm install` installs dependencies for all seven workspace packages (`packages/server`, `packages/frontend`, `packages/collector`, `packages/shared`, `packages/widget`, plus the two Rust crates `packages/wasm-core` and `packages/wasm-core-node`) and sets up workspace links. It does not compile Rust — the two build steps are covered in [step 5](#5-build-the-rust-artifacts). `pnpm install` also pulls in **pg-boss** (the Postgres-backed job queue used by the server's background schedulers) — it needs no separate daemon and no manual schema setup: the server auto-creates its `pgboss` schema on boot.

### 2. Configure the environment

The repo-root `.env` is the **single runtime config** — every package (server, collector, widget) reads it; there are no per-package runtime `.env` files and none are read. (The one per-package env file left is `packages/server/.env.test`, tracked and used only by the test suites. A stray, gitignored `packages/server/.env` is never read by the service runtime, but the Prisma CLI paths — `packages/server/prisma/seed.ts` and `packages/server/prisma.config.ts` both import `dotenv/config` — load the working-directory `.env`, so `pnpm --filter server db:seed` can pick one up; delete it if present.) Resolution order: `process.env` > root `.env` > code default.

```bash
cp .env.example .env
```

Then set the required secrets in `.env`:

```bash
# Required — the server refuses to boot without these (Zod-validated in
# packages/server/src/config/env.ts; missing keys fail boot with
# "[env] Missing required key(s): ..."). The appended lines win over the
# template placeholders copied above — the loader keeps the last value.
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env
echo "COLLECTOR_SECRET=$(openssl rand -hex 32)" >> .env

# Required by the widget service — any random value works; the server
# registers the env-provided key as an API key at boot (idempotent)
echo "WIDGET_API_KEY=$(openssl rand -hex 32)" >> .env

# Required as soon as WIDGET_API_KEY is set: the boot-time widget-key
# seeding hashes that key with this secret (base64, exactly 32 bytes)
echo "API_KEY_HMAC_SECRET=$(openssl rand -base64 32)" >> .env
```

Key facts about the root `.env`:

- **`JWT_SECRET`** and **`COLLECTOR_SECRET`** are the only strictly required keys for the server schema (both Zod `.min(1)`). `COLLECTOR_SECRET` is the shared secret for the server↔collector HTTP boundary: requests carry `X-Collector-Secret` in both directions — the collector authenticates the server's ingest, chunk-read and re-embed calls, and the server authenticates the collector's document-status and archive-import callbacks. The two packages never import each other.
- **`WIDGET_API_KEY`** is required by the widget service's own Zod schema — the widget process exits without it. Any random string works: at server boot the value is registered as an API key owned by the `widget-service` account (idempotent). If you do not need the widget, the other three services run fine while the widget one is down.
- **`DATABASE_URL`** has a code default of `postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat`. When running the Node services host-native against Dockerized Postgres (the common local setup), use `localhost:5432` instead — pick whichever host matches where Postgres is running.
- **`ENCRYPTION_KEY`** is optional in development (dev falls back to a `scryptSync(JWT_SECRET)` derivation) and required in production — the Docker entrypoint provisions and persists one in the `server-storage` volume when not supplied.
- **`API_KEY_HMAC_SECRET`** is optional in the env schema, but the standard setup above makes it mandatory: startup `seedWidgetApiKey()` hashes `WIDGET_API_KEY` with `getHmacSecret()`, which throws when the secret is absent or does not decode to exactly 32 bytes. That call runs in the awaited pre-bind boot chain (`packages/server/src/services/bootServer.ts`), so the server exits with `[server] boot_failed` before the port opens (the boot handler logs it as `[server] Database connection failed` first). Generate it with `openssl rand -base64 32`. In the production container the entrypoint auto-provisions it (see [Docker alternative](#docker-alternative)); the manual value is what host-native development needs.
- **`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`** are required whenever `NODE_ENV=production` — including the Docker paths (the stock Compose stack, the all-in-one image, Coolify), which run the server with `NODE_ENV=production` (the pure-Docker dev override switches it to `development`). The server's push router resolves the pair at module load and refuses to boot when either key is missing (`[push] VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set in production`). Development and test keep the ephemeral auto-generated pair with a warning, so host-native `pnpm dev` boots without them. Generate a persistent pair once with `npx web-push generate-vapid-keys` and paste both values into the root `.env`; the desktop app generates and stores its own pair.
- **Web search keys are optional.** `ALLOW_WEB_SEARCH` defaults to `false` (the chat-side `web_search` skill stays off until an admin enables it in Settings → Runtime parameters or sets the env var). `SEARXNG_URL` defaults to `http://localhost:8888` for host-native dev; both compose files set the literal internal `http://searxng:8080` on the server. `SEARXNG_SECRET` overrides the SearXNG container's `server.secret_key` (generate with `openssl rand -hex 32`; never define it empty); `TAVILY_API_KEY` is the optional fallback. The Settings → Web search panel offers a `SearXNG (internal)` preset and a connectivity test that runs even while chat web search is off. See [SEARXNG.md](SEARXNG.md).
- **Scaffolding placeholders are refused at boot.** `.env.example` ships `JWT_SECRET` and `COLLECTOR_SECRET` as `<sostituire-con-valore-generato>`, and the stock compose defaults them to `change-me-in-production`. Both the server and the collector reject either string (`PLACEHOLDER_SECRETS` in `packages/shared/src/constants/secrets.ts`): unconditionally when `NODE_ENV=production`, and in development unless `ALLOW_PLACEHOLDER_SECRETS=1` is set **and** `NODE_ENV` is explicitly `development` or `test`. Generating real values as shown above is what keeps boot green. See [CONFIGURATION.md](CONFIGURATION.md).
- **`LICENSE_KEY`** is optional — absent means Community build.
- The root `.env.example` documents every schema key of every package. It is split into five major sections — Shared/bootstrap (cross-service), `[server]`, `[collector]`, `[widget]`, and a raw-read pointer section — and within them into ~25 topical subsections (Runtime, Service URLs & ports, Database, Shared secrets, LLM provider, Embedding/vector store, Storage provider, SMTP, …). Individual key lines also carry a `[server]` / `[collector]` / `[widget]` (or combination) applicability tag. For the full variable reference, see [CONFIGURATION.md](CONFIGURATION.md).

### 3. Start PostgreSQL

The lightweight option for local development — infrastructure only, no app containers (Postgres 19 + pgvector exposed on `${POSTGRES_PORT:-5432}:5432`):

```bash
docker compose -f docker/docker-compose.infra.yml up -d postgres
```

Defaults: user `simmetricchat`, password `simmetricchat`, database `simmetricchat`. With this setup, point the root `.env` at the host-mapped port (the appended line wins over `.env.example`'s `host.docker.internal` value):

```bash
echo "DATABASE_URL=postgresql://simmetricchat:simmetricchat@localhost:5432/simmetricchat" >> .env
```

Alternatively, use any existing PostgreSQL 19 instance and point `DATABASE_URL` at it.

The same file carries opt-in vector-store profiles for the non-default providers: `--profile qdrant` (Qdrant on `127.0.0.1:6333/6334`) and `--profile milvus` (the Milvus standalone trio on `127.0.0.1:19530/9091`). Neither starts by default — the default `VECTOR_DB_PROVIDER` is the file-based LanceDB, which needs no service.

### 4. Initialize the database

```bash
pnpm db:generate          # prisma generate + the Prisma 7 / pnpm symlink fix (packages/server/scripts/fix-prisma-pnpm.cjs)
pnpm db:migrate           # applies all pending migrations (prisma migrate dev)
pnpm db:seed              # optional — seeds RBAC roles+permissions, menu sections, MCP catalog, provider presets, system config, widget-service account, built-in DLP patterns, admin + demo user (demo user is dev/test only; templates are seeded at server boot)
```

`pnpm db:migrate` and `pnpm db:seed` are the root wrappers over `pnpm --filter server db:migrate` / `pnpm --filter server db:seed` — use either form.

Notes:

- `db:migrate` runs `prisma migrate dev`, which applies all pending migrations on a fresh database. It only prompts for a name when you are creating a *new* migration. For production, always use `npx prisma migrate deploy`.
- `db:seed` and the server's startup auto-seed create **different** admin paths — you do not need both. If you skip `db:seed`, the setup wizard owns admin creation on first launch (see [First run](#first-run) below). Provider presets are independently (re-)seeded at server boot, so the Settings → Providers catalog is never empty even on non-Docker boots without a seed.

### 5. Build the Rust artifacts

Simmetric Chat ships one Rust crate compiled twice. Build both artifacts once after cloning:

```bash
pnpm wasm:build                                      # wasm-pack → packages/wasm-core/pkg/
pnpm check:wasm                                      # optional — asserts the pkg/ artifacts exist
pnpm --filter @simmetric-chat/wasm-core-node build   # → packages/wasm-core-node/native/rrf.node
```

- **Browser WASM core** (`pnpm wasm:build`, requires wasm-pack 0.15.1 + the `wasm32-unknown-unknown` target). The frontend resolves the `@wasm-core` Vite alias to `packages/wasm-core/pkg/simmetric_wasm_core.js`, and `vite dev` does **not** build it for you — with no `pkg/`, the dependency scan cannot resolve the module (see [Common setup issues](#common-setup-issues)). The `.wasm` binary is copied into `packages/frontend/public/wasm/` by the frontend `build` script and fetched same-origin at runtime.
- **Native RRF addon** (`packages/wasm-core-node/native/rrf.node`). The server imports it at module load with no TypeScript fallback. Turbo builds it automatically for server `build` / `test` / `dev`, so the root `pnpm dev`, `pnpm build` and `pnpm test` wrappers are covered. Any command that bypasses turbo — e.g. `pnpm --filter server test`, `pnpm --filter server test:integration`, or the Playwright E2E run, which boots the server with plain `tsx` — needs this build first.

Both crates are edition 2021. Cross-compilation is possible with `TARGET=<triple>` on the native addon; musl targets automatically receive `RUSTFLAGS=-C target-feature=-crt-static` (a cdylib cannot statically link the musl CRT).

---

## First run

Start all four services:

```bash
pnpm dev
```

This runs `turbo dev`, which starts the four services below in parallel plus `@simmetric-chat/shared` in `tsc --watch` mode. Turbo compiles `@simmetric-chat/wasm-core-node` first (the server's `dev` task depends on it); the browser WASM build is not part of `turbo dev`, which is why [step 5](#5-build-the-rust-artifacts) requires `pnpm wasm:build` beforehand.

| Service | Port | Purpose |
|---------|------|---------|
| Frontend | `:5173` | TanStack Start SSR dev server (`vite dev`; the Nitro plugin is registered only for build/preview). The proxy map (`packages/frontend/src/lib/dev-proxy.ts`) sends `/widget/` and the widget-service subtrees `/api/{sessions,config,chat,lead}` to `:3211`; the remaining `/api` paths (plus `/avatars`, `/branding`, `/webstudio`) go to `:3000`. In dev the map is Vite's `server.proxy`; for `vite preview` the same map is a middleware registered before the Nitro handler. The production artifact is `.output/` and `vite preview` serves it on the same port (`:5173`) for E2E |
| Server | `:3000` | Express 5 API (Swagger UI at `/api-docs`) |
| Collector | `:3210` | Document parse/chunk/embed pipeline |
| Widget | `:3211` | Embeddable widget service |

The server boots slowly the first time (Prisma connect, auto-seed, license init, pg-boss schedulers). The frontend's dev proxy (`packages/frontend/src/lib/dev-proxy.ts`, wired from `vite.config.ts`) retries connection failures for a few seconds — give the server a moment before assuming it is down.

> **Desktop (Tauri) — supported.** The desktop app bundles PostgreSQL 19 + pgvector, the Prisma migrations, the model cache and the Node sidecars, so it needs no Docker, external database or package repository. Artifacts: Linux x64 (`.deb` and AppImage for Ubuntu 22.04/Debian 12; AppImage for Fedora 45), Windows x64 (NSIS installer with offline WebView2), and macOS 14+ arm64 (`.dmg` containing `.app`; the macOS x64 target is parked). A desktop bundle is not a one-command build: after `pnpm build`, stage the pinned runtime payload with `pnpm tauri:prepare` (`node scripts/tauri/prepare-desktop.cjs`; pinned Node 26.13.1 / PostgreSQL 19.0 + pgvector 0.8.7 artifacts under `src-tauri/runtime` and `src-tauri/binaries`; pass `--target windows-x64` or `--target macos-arm64` for those platforms — staging must run natively on the target OS) and run `pnpm tauri:build`. The release workflow runs `pnpm build` → `node scripts/tauri/prepare-desktop.cjs` → `pnpm tauri build --config '{"build":{"beforeBuildCommand":"true"}}' --bundles deb,appimage` for Linux (with the Windows NSIS and macOS `.dmg` jobs on their own runners). The `beforeDevCommand` hook starts the server and collector dev watchers (`pnpm --filter server dev & pnpm --filter collector dev & sleep 3`), and the shell's `devUrl` is the frontend dev server on `:5173`, so `pnpm tauri:dev` expects the frontend dev server to be running. `pnpm tauri` forwards to the Tauri CLI. See [TAURI_DESKTOP.md](TAURI_DESKTOP.md).

Verify health:

```bash
curl http://localhost:3000/api/health    # server — {"status":"ok",...}; "degraded" when any health check (database, collector, disk, queue) fails
curl http://localhost:3210/api/health    # collector
curl http://localhost:3211/health        # widget
```

### First login

Open **http://localhost:5173**. Which login flow you get depends on how the database was initialized:

**Seeded path (you ran `pnpm db:seed`):** log in with the seeded admin account:

- Username: `admin`
- Password: `admin123`

The seeded account carries `mustChangePassword=true`, so the first login **forces a password rotation** before you can use the app. The seed also creates a demo `user` / `user123` account — also with `mustChangePassword=true`, so its first login forces a rotation too — and a `widget-service` account that authenticates only via API key. The demo account is **development/test only**: `packages/server/prisma/seed.ts` skips creating it when `NODE_ENV=production` and neutralizes an existing demo row that still authenticates with the published default (the Compose server entrypoint runs `prisma db seed` on every boot). The hardcoded `admin` row is likewise development-only: the seed skips it under `NODE_ENV=production`, and a production boot that finds an existing `admin` still on the published `admin123` rotates it to a random one-time password written to a `0600` file — read it, log in, change it, then delete the file.

**Setup wizard path (fresh database, no seed):** the frontend detects the wizard mode from `GET /api/system/is-initialized` and renders a 4-step setup wizard instead of the login page: create the admin account, pick an LLM provider (Ollama default), pick a vector DB (LanceDB default), and confirm. The wizard-created admin does **not** require a password rotation — the wizard password is the first password. The wizard also closes self-service registration.

**Bootstrap admin fallback:** if the server starts with no admin and the wizard is not active (e.g. a pre-wizard install), `SEED_BOOTSTRAP_ADMIN=true` (the default) auto-creates an admin from `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_EMAIL` (defaults `admin` / `admin123` / `admin@example.com`) with `mustChangePassword=true`. This seed is skipped while the setup wizard is active. Under `NODE_ENV=production` it refuses to create the account while `SEED_ADMIN_PASSWORD` is still the published `admin123` — set a real value or let the wizard own admin creation.

### Next steps after login

Self-service registration is closed by default (`ALLOW_REGISTRATION=false`): an authenticated admin creates additional users via the Settings UI or `POST /api/auth/admin-register`. If you use the Ollama default, pull the default model (`LLM_MODEL` defaults to `gemma4:latest`):

```bash
ollama pull gemma4:latest
ollama serve   # if the daemon is not already running
```

For host-native development, set `OLLAMA_BASE_URL=http://localhost:11434` in the root `.env` (the `.env.example` ships with the Docker-network value `http://ollama:11434`).

Optional: to enable web search, pick the engine in **Settings → Web search** (use the `SearXNG (internal)` preset in Docker) and turn on `ALLOW_WEB_SEARCH` in **Settings → Runtime parameters**; **Test web search** verifies the SearXNG instance before you enable it. See [SEARXNG.md](SEARXNG.md).

---

## Docker alternative

To run the entire stack containerized in one network (frontend, server, collector, widget, PostgreSQL 19 with pgvector, Redis 7, Ollama, and the always-on MinIO + internal searXNG sidecars):

```bash
docker compose --env-file .env -f docker/docker-compose.yml up --build -d
```

Open **http://localhost** once the `frontend` container is healthy — nginx publishes `${FRONTEND_PORT:-80}:8080` (plain HTTP) and `443:8443` (TLS), and proxies to the Nitro SSR server on loopback `3000`.

- The root `.env` is injected via `env_file` into the server, collector, and widget containers only; the frontend container has no `env_file` entry and receives only two compose-interpolated values — `MAX_UPLOAD_SIZE_MB` and `SSR_API_ORIGIN` (default `http://server:3000`, used by the Nitro SSR process solely for `GET /api/auth/auth-config` so the first response paints the right language; an internal URL, not a secret) — and the remaining services define no `env_file` either. Inside the compose network the server reaches Postgres as `postgres:5432`.
- **Compose interpolation needs `--env-file .env`.** The stock file sets `JWT_SECRET=${JWT_SECRET:-change-me-in-production}` and `COLLECTOR_SECRET=${COLLECTOR_SECRET:-change-me-in-production}` on the containers, and those `environment:` entries override the values coming from `env_file`. The placeholder guard then rejects the scaffolding strings — production unconditionally, development unless `ALLOW_PLACEHOLDER_SECRETS=1` is also set — so a compose run that does not read the root `.env` (or whose `.env` still holds the `.env.example` placeholders) crash-loops. Always pass `--env-file .env` with real secrets. The entrypoint auto-provisions only `ENCRYPTION_KEY` and `API_KEY_HMAC_SECRET`.
- **VAPID keys are required on this path.** The stock Compose stack runs the server with `NODE_ENV=production`, and its push router refuses to boot without `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`. Generate a persistent pair once (`npx web-push generate-vapid-keys`) and put both values in the root `.env` before the first start — the entrypoint does not provision them. The all-in-one image also runs with `NODE_ENV=production` and has the same requirement.
- Migrations and the seed run automatically on server-container startup via `docker/entrypoint-server.sh` (`prisma generate` → `prisma migrate deploy` → `prisma db seed`), so the manual `db:generate` / `db:migrate` / `db:seed` steps are not needed on this path. The same entrypoint sources `docker/provision-encryption-key.sh`, which auto-provisions and persists `ENCRYPTION_KEY` and `API_KEY_HMAC_SECRET` in the `server-storage` volume when either is unset, and refuses to continue if provisioning fails.
- Both Rust artifacts are compiled inside the images, so the Docker path needs no host Rust toolchain: `docker/Dockerfile.frontend` builds the browser WASM in a digest-pinned `rust:1.99-alpine` stage with wasm-pack 0.15.1, and `docker/Dockerfile.server` builds the musl native RRF addon in its own digest-pinned `rust:1.99-alpine` stage.
- Ollama **is** containerized in the default compose file (`simmetric-chat-ollama`, activated 2026-09-08 — the provider "fetch failed" recovery and the Ollama Cloud login both require a real Ollama container on the compose network; the host daemon binds 127.0.0.1 and is unreachable from containers). The container has its own model volume — host-downloaded models do not appear there; pull via the app UI or `docker exec simmetric-chat-ollama ollama pull <model>`.
- Redis starts automatically and is wired into the server and widget containers via `REDIS_URL=redis://redis:6379` (it enables the horizontal-scaling layer; host-native `pnpm dev` runs fine without Redis). **A plain `docker compose up` also starts MinIO and searXNG** — neither carries a `profiles:` key. MinIO publishes host ports `${MINIO_PORT:-9000}` / `${MINIO_CONSOLE_PORT:-9001}` and serves the `STORAGE_PROVIDER=s3` arm. The `searxng` container is pinned (`searxng/searxng:2026.12.29-66aa12c6f`), internal-only (`expose: 8080`, never published to the host), carries no compose startup dependency, and takes its configuration from the versioned read-only files in `docker/searxng/`; the server reaches it through the literal `SEARXNG_URL=http://searxng:8080`. Web search stays off until an admin enables `ALLOW_WEB_SEARCH` (Settings → Runtime parameters or env), and `SEARXNG_SECRET` overrides SearXNG's `server.secret_key` inside the container (generate a non-empty value with `openssl rand -hex 32` for shared deployments; never define `SEARXNG_SECRET=` empty — SearXNG applies the override on presence). The opt-in providers (`lmstudio` — a headless LM Studio daemon on the compose network; `milvus` — a dedicated Milvus+etcd+minio vector-store trio) are **commented out** in the stock `docker/docker-compose.yml`: their service blocks ship disabled, so `--profile lmstudio` / `--profile milvus` start nothing until you uncomment the `lmstudio` block and the `milvus`-trio block (each is preceded by a comment naming its profile). Milvus is the 5th selectable vector-DB provider (after LanceDB, Qdrant, pgvector, and Chroma).
- For pure-Docker development (source mounts + hot reload instead of host-native `pnpm dev`), layer the dev override on top of the base file:

  ```bash
  docker compose --env-file .env -f docker/docker-compose.yml -f docker/docker-compose.dev.yml --profile default up --build
  # or --profile full; add --profile frontend-prod as well to also start the nginx frontend container
  ```

  The override mounts `packages/server/src` and `packages/collector/src` into their containers, sets `NODE_ENV=development` for them, and runs each package's watch-mode `dev` script. Server and collector are declared in the `full` and `default` profiles, so an active profile is **required**: without `--profile default` (or `--profile full`) compose rejects the project because `widget` — which carries no profile — depends on the profiled `server`. With the profile activated, `up` runs API + collector + widget + infrastructure; the `frontend` service moves behind the `frontend-prod` profile.
- The **single-container all-in-one image** (`docker/Dockerfile`, the air-gapped path) and Compose both run **PostgreSQL 19** with pgvector 0.8.7; the all-in-one uses Alpine 3.25's `postgresql19` packages, while Compose uses `pgvector/pgvector:0.8.7-pg19`. The all-in-one entrypoint (`docker/entrypoint.sh`) fails closed when `/var/lib/postgresql/data/PG_VERSION` is not `19`, and the Compose/Coolify preflights likewise reject a non-19 data directory. An existing PG16 volume needs the one-time dump/restore in the [all-in-one runbook](MIGRATION_SAFETY.md#postgresql-major-upgrade-all-in-one-image) or the [Compose and Coolify runbook](MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify).

For the full deployment guide (including air-gap and single-container setups), see [DEPLOYMENT.md](DEPLOYMENT.md).

---

## Common setup issues

### Server fails to boot: `[env] Missing required key(s): JWT_SECRET ...`

`JWT_SECRET` or `COLLECTOR_SECRET` is absent from the root `.env`. Both are Zod-validated with `.min(1)` in `packages/server/src/config/env.ts` — the server exits rather than starting in an undefined state.

```bash
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env
echo "COLLECTOR_SECRET=$(openssl rand -hex 32)" >> .env
```

### Server or collector exits at boot: `... is set to a scaffolding placeholder`

`.env` still carries `.env.example`'s `<sostituire-con-valore-generato>` (or the compose default `change-me-in-production`). The shared guard (`PLACEHOLDER_SECRETS`) rejects both strings: production refuses unconditionally, and development refuses unless `ALLOW_PLACEHOLDER_SECRETS=1` is set **and** `NODE_ENV` is explicitly `development` or `test`. Append real values — a duplicated key keeps its last value in the root loader — then restart:

```bash
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env
echo "COLLECTOR_SECRET=$(openssl rand -hex 32)" >> .env
```

### `PrismaClientInitializationError: Can't reach database`

PostgreSQL is not running, not exposed to the host, or `DATABASE_URL` points at the wrong host. If the Node services run host-native against Dockerized Postgres, the host must be `localhost:5432` (not `host.docker.internal`, which is for the reverse case — containers reaching a host service):

```bash
docker compose -f docker/docker-compose.infra.yml ps   # is postgres up and port 5432 mapped?
grep DATABASE_URL .env
```

### Widget service exits at startup: `WIDGET_API_KEY is required`

The widget package validates `WIDGET_API_KEY` with `.min(1)` in its own `env.ts`. Set any random value in the root `.env` and restart — the server registers it as an API key at boot:

```bash
echo "WIDGET_API_KEY=$(openssl rand -hex 32)" >> .env
```

### Server exits at boot: `API_KEY_HMAC_SECRET is required when API keys are used`

You set `WIDGET_API_KEY` (the standard setup) but not `API_KEY_HMAC_SECRET` (or the value does not decode to exactly 32 bytes). Startup `seedWidgetApiKey()` computes the HMAC digest of the widget key via `getHmacSecret()`, which throws; the pre-bind boot chain logs `[server] Database connection failed` and then `[server] boot_failed` and exits 1 before the port opens. Generate a base64 32-byte key and restart:

```bash
echo "API_KEY_HMAC_SECRET=$(openssl rand -base64 32)" >> .env
```

### Docker server exits at boot: `[push] VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set in production`

The stock Compose stack and the all-in-one image run the server with `NODE_ENV=production`, and its push router resolves the VAPID pair at module load. Host-native `pnpm dev` does not need them (development/test falls back to an ephemeral pair with a warning). Generate a persistent pair once with `npx web-push generate-vapid-keys`, add both `VAPID_PUBLIC_KEY=...` and `VAPID_PRIVATE_KEY=...` lines to the root `.env`, then recreate the server container:

```bash
docker compose --env-file .env -f docker/docker-compose.yml up -d --force-recreate server
```

### Web search returns nothing, or the admin test reports `connection_refused` / `dns` / `json_disabled`

`web_search` is off by default (`ALLOW_WEB_SEARCH=false`): enable it in Settings → Runtime parameters (or set `ALLOW_WEB_SEARCH=true`). Configure the engine in Settings → Web search — pick `SearXNG (internal)` in Docker (it fills `http://searxng:8080`), or point at your own SearXNG in host-native dev (the env default is `http://localhost:8888`, where nothing listens unless you run one). **Test web search** calls `POST /api/system/settings/web-search-test` and returns a closed code with a remedy — it is not gated by `ALLOW_WEB_SEARCH`, so you can diagnose SearXNG before enabling the skill. Never set `SEARXNG_SECRET=` empty: SearXNG applies the override on presence and an empty value blanks `server.secret_key`. All result codes and remedies are in [SEARXNG.md](SEARXNG.md).

### Chat returns no response or `ollama: connection refused`

Ollama is not running, the model is not pulled, or `OLLAMA_BASE_URL` is wrong for your setup (use `http://localhost:11434` for host-native dev, `http://ollama:11434` only inside the Docker network):

```bash
ollama list                    # is gemma4:latest present?
ollama pull gemma4:latest      # if not
```

### Docker setup wizard: Ollama probe returns `Could not reach the configured endpoint`

In the Docker stack, `OLLAMA_BASE_URL` is the compose sibling `http://ollama:11434`, which resolves to an RFC1918 bridge IP. The setup wizard's `POST /api/system/probe-llm` applies an SSRF guard that rejects private targets by default — so the model list stays empty even though the Ollama container is healthy (from inside the server container, `localhost:11434` is the server itself). Opt in to the configured host in the root `.env` and recreate the server container:

```bash
echo "LLM_PROBE_ALLOW_PRIVATE=true" >> .env
docker compose --env-file .env -f docker/docker-compose.yml up -d --force-recreate server
```

The flag relaxes only the host configured in `OLLAMA_BASE_URL`; an arbitrary private target entered in the wizard is still rejected, and link-local/IPv6-ULA/cloud-metadata targets stay blocked. See [CONFIGURATION.md](CONFIGURATION.md).

### `pnpm wasm:build` fails: `wasm-pack: not found` or a missing `wasm32-unknown-unknown` target

The browser WASM core needs both `wasm-pack` 0.15.1 and the `wasm32-unknown-unknown` target. Install them and rebuild:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.1 --locked
pnpm wasm:build
```

`vite dev` resolves the `@wasm-core` alias to `packages/wasm-core/pkg/simmetric_wasm_core.js`; if that file is missing the dev server still boots (its `dev` script runs `copy-wasm.mjs --if-present`), but Vite logs an unresolved-import error for the `@wasm-core` alias and WASM-backed pages report the localized wasm-failure state (`{ ok: false, error: "wasm-load-failed" }`). (The frontend `lint`/`typecheck`/`test` tasks also need the build, but turbo produces it for them.) `pnpm check:wasm` reports which expected `pkg/` artifact is absent.

### Server fails on import: `Native RRF addon not found (packages/wasm-core-node/native/rrf.node)`

The server imports the native RRF addon at module load and has no TypeScript fallback. Turbo builds it for `server#build`/`server#test`/`server#dev`, but direct package commands and the E2E suite bypass turbo. Build it once:

```bash
pnpm --filter @simmetric-chat/wasm-core-node build
```

A missing Rust toolchain produces a cargo/build error at this step rather than a missing-file error at server boot.

### `pnpm db:generate` fails with a `.prisma` symlink error

Prisma 7 + pnpm needs a manual symlink inside `@prisma/client`. The `db:generate` script already applies the fix (`packages/server/scripts/fix-prisma-pnpm.cjs`) — if it still fails, re-run `pnpm install` and then `pnpm db:generate` from the repo root.

### Docker stack: the `frontend` container fails to start nginx

The gitignored `docker/docker-compose.override.yml` may bind-mount an absolute host certificate directory over `/etc/nginx/certs` (and inject a dev-only claim secret for the server). That path exists only on the original author's machine; elsewhere — if the override is picked up — the container starts without `/etc/nginx/certs/selfsigned.crt` and nginx fails its config load. The stock `docker/docker-compose.yml` has no such mount and falls back to the image's self-signed certificate. Remove the mount (or delete the override), or point it at your own certificate directory (the expected layout is an mkcert wildcard for `*.app.localhost`).

### Setup wizard does not appear (login page shows instead)

The wizard only renders on a fresh install with no admin user. If you ran `pnpm db:seed`, an admin already exists and the wizard mode is derived `completed` — log in with the seeded credentials (`admin` / `admin123`, rotation forced on first login) instead.

---

## Next steps

- [ARCHITECTURE.md](ARCHITECTURE.md) — system overview, component diagram, and data flow
- [CONFIGURATION.md](CONFIGURATION.md) — full environment variable reference for the root `.env`
- [DEVELOPMENT.md](DEVELOPMENT.md) — monorepo workflow, code style, database patterns
- [TESTING.md](TESTING.md) — test framework, integration harness, E2E, CI pipeline
- [USAGE.md](USAGE.md) — user guide: chat, documents, widgets, settings, analytics
- [PRIVACY_LEDGER.md](PRIVACY_LEDGER.md) — the online/local request ledger (what left the machine and when)
- [SEARXNG.md](SEARXNG.md) — self-hosted SearXNG deployment, secret, admin test, and error codes
- [MCP_MARKETPLACE.md](MCP_MARKETPLACE.md) — MCP marketplace catalog, availability states, and connection flow
- [DEPLOYMENT.md](DEPLOYMENT.md) — containerized and air-gap deployment
- [TAURI_DESKTOP.md](TAURI_DESKTOP.md) — desktop app install, data directory, and build
- [ADMIN.md](ADMIN.md) — RBAC setup, roles, and license management
- [WIDGET.md](WIDGET.md) — embeddable chat widget integration guide
- [Documentation index](INDEX.md) — hub for all docs
