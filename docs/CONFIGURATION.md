<!-- generated-by: gsd-doc-writer -->

# Configuration

Simmetric Chat uses a **single runtime configuration file**: the repository-root `.env` (gitignored). Every Node service — server, collector, and widget — reads the same file. There is no per-package runtime `.env` layer: no per-package env file is tracked or read by the loaders, and a stray local `packages/server/.env` (gitignored, if present) is ignored. The only tracked per-package env file is `packages/server/.env.test`, which exists solely for the test suites.

Template: [`/.env.example`](../.env.example) is the single exhaustive file. It documents every schema key of every package, organized in per-package sections with `[server]` / `[collector]` / `[widget]` applicability markers. Copy it to `.env` and fill in the secrets:

```bash
cp .env.example .env
```

Generate each secret with `openssl rand -base64 32`.

## How the root `.env` is loaded

All three services load the root file through the zero-dependency loader `loadRootEnv()` in `packages/shared/src/config/loadEnv.ts`:

- **Marker-walk discovery.** Starting from the package's compiled `__dirname` (not `process.cwd()`), the loader walks up parent directories until it finds `pnpm-workspace.yaml` — the repo-root marker. Resolution is therefore independent of where the operator starts the process.
- **Graceful fallback.** In packaged layouts without the marker (e.g., the Tauri desktop build), the load is a no-op: no values are merged, and the process relies on real environment variables. Containers receive env via docker compose `env_file` (see below).
- **Fill-only semantics.** Keys already present in `process.env` are never overwritten.
- **Presence, not truthiness.** `KEY=` (present but empty) counts as a *defined* key. This matters for keys such as `SEED_BOOTSTRAP_ADMIN` and `OIDC_ENABLED`, where a literal `false` must actually disable the feature.
- **No secrets in logs.** The loader and the validators log file paths and key names only — never values.
- **Parser limits.** Trimmed `KEY=VALUE` lines, `#` whole-line comments, optional `export ` prefix, single/double-quoted values stripped. No multiline values and no `${VAR}` expansion.

Each package then validates the merged environment with its own Zod schema (`packages/*/src/config/env.ts`) via a cached `getEnv()`. Invalid or missing required keys are **fail-loud**: the process prints an actionable diagnostic (`Expected .env at: <absolute path>` plus the missing key names and field errors) and exits with `process.exit(1)`.

### Resolution order

```
process.env  >  root .env  >  Zod default
```

This is locked precedence: `loadRootEnv()` only fills keys absent from `process.env`, and each Zod schema supplies defaults for keys absent from both.

### Runtime precedence for system settings (DB vs ENV)

On top of the env loading above, the server manages admin-editable settings in the database (`SystemConfig` table) via `packages/server/src/services/systemConfigService.ts`. The resolution rules below apply to every key, with one explicit exception for `ALLOW_REGISTRATION` (D-01):

| Key class | Resolution | UI-editable |
|---|---|---|
| `ALWAYS_READONLY` infra keys: `JWT_SECRET`, `DATABASE_URL`, `SERVER_PORT`, `COLLECTOR_PORT`, `SERVER_URL`, `COLLECTOR_URL` | **Settings reads and org-scoped `getSetting()`: ENV > default — no DB read.** The global (no-org) `getSetting()` retains a legacy fallback to the global DB row when ENV is absent; `getAllSettings()` does not. These keys are `readOnly: true` in the settings API, and `PUT /api/system/settings` rejects them. | No |
| Every other UI-editable key (except `ALLOW_REGISTRATION` — see the exception row below) | **DB > ENV > default.** A non-empty DB row (set from the Settings UI) wins over an env value. The settings GET marks every non-readonly key with a non-empty env var using `envOverridden: true` (presence-only hint, used by the env gates and "defined by environment too" notes), and additionally marks keys where that env var is currently ineffective because a non-empty DB row shadows it using `envShadowedByDb: true` (used by the runtime-parameters panel's "stored value takes precedence" note). The empty sentinel leaves ENV in effect, so it sets `envOverridden` but not `envShadowedByDb`. UI edits take effect immediately (Redis cache is invalidated on write). | Yes |
| `ALLOW_REGISTRATION` (explicit exception, Phase 288 / D-01) | **ENV presence > global DB row > default `false`.** Any present `ALLOW_REGISTRATION` value — including the empty string, which `envBoolean` parses as `false` — wins over the global `SystemConfig` row; when the env var is absent the global row decides, and with no row the shared default is `false`. The settings GET reports `envOverridden: true` on env presence including `""` and never sets `envShadowedByDb` for this key. The admin switch lives in **Settings → Mail e registrazione** and appears only when the env var is absent. Existing DB rows are not backfilled or migrated (D-02). | Yes (switch shown only when the env var is absent) |

A third class — the `STORAGE_PROVIDER` / `S3_*` storage keys (Phase 184) — is *not* in the server Zod schema but rides `getSetting`'s generic ENV tier (raw `process.env` bracket access, same doctrine as `upload_draft_reaper_*`). They resolve per-org through the Phase 183 cascade (`tenant > global > ENV > default`), so a tenant can use S3 while the community default stays LocalFS.

Practical consequence: for every UI-editable key except `ALLOW_REGISTRATION` (see the exception above), setting an env var only acts as a *fallback* — as soon as an admin saves that key in Settings, the DB value wins.

## Config file format

The only file-based runtime configuration is the root `.env`, using the minimal `KEY=VALUE` parser format described above — there is no YAML/TOML/JSON runtime-config layer. Tooling files (`package.json`, `turbo.json`, `.oxlintrc.json`, `pnpm-workspace.yaml`) are build-time only and are not read by the services. Admin-editable runtime settings live in the Postgres `SystemConfig` table (see below), not in a config file.

## Build-time toolchain configuration (Rust / WASM)

Two Rust toolchains are configured in files rather than environment variables. Neither is read by a running service — their output artifacts are, so a missing or wrong-artifact build fails the service at import time (see the native addon note below).

### `@simmetric-chat/wasm-core` — frontend WASM

- `packages/wasm-core/Cargo.toml` declares `crate-type = ["cdylib", "rlib"]`: the `cdylib` is emitted by `wasm-pack` for the frontend, and the `rlib` is what the native napi crate links against.
- The release profile uses `opt-level = "z"`.
- `[package.metadata.wasm-pack.profile.release] wasm-opt = false` deliberately disables wasm-pack's binaryen post-processing step. wasm-pack downloads the `wasm-opt` binary at build time and that fetch is not reliable on CI runners (it surfaces as `Optimizing wasm binaries with wasm-opt... Error: No such file or directory`); the unoptimized release artifact is already size-optimized by `opt-level = "z"`.
- Build: `pnpm wasm:build` (root) or `pnpm --filter @simmetric-chat/wasm-core build` runs `wasm-pack build --target web --out-dir pkg`. Output lands in `packages/wasm-core/pkg/` (gitignored). `pnpm check:wasm` (`scripts/check-wasm-build.cjs`) asserts the expected artifacts exist.
- Turbo wiring: the `frontend` `build` / `lint` / `typecheck` / `test` tasks depend on `@simmetric-chat/wasm-core#build`; the `widget` `build` task does too, while its `lint` / `typecheck` / `test` inherit the root tasks. A clean checkout therefore has no `pkg/` until that task runs.
- CI pins **wasm-pack 0.15.1** (`cargo install wasm-pack --version 0.15.1 --locked`) and installs the `wasm32-unknown-unknown` target via `dtolnay/rust-toolchain`. Every CI job whose turbo graph reaches a wasm build installs both — the pin is repeated in the `lint-and-typecheck`, `test-unit`, `test-airgap`, `test-e2e`, `build`, `tauri-build`, `tauri-build-windows`, and `tauri-build-macos` jobs. Two other jobs need Rust without the wasm toolchain: `test-integration-server` sets up the stable toolchain and runs `pnpm --filter @simmetric-chat/wasm-core-node build` explicitly (it invokes Jest directly and bypasses turbo), and `license-policy-check` sets up the stable toolchain for `node scripts/cargo-license-check.cjs`.

### `@simmetric-chat/wasm-core-node` — native server addon

- `packages/wasm-core-node/Cargo.toml` is a `cdylib`-only napi 2 crate (`napi` / `napi-derive`, with `napi-build` for the platform linker flags). Node loads the cargo artifact as a plain `.node` shared library.
- `packages/wasm-core-node/build.mjs` is deliberately **not** a bundler-driven build (no `@napi-rs/cli`): it runs `cargo build --release` and copies the artifact to `packages/wasm-core-node/native/rrf.node`. Failures are fatal — there is no TypeScript fallback.
- Cross-compilation: pass `TARGET=<rust-triple>` in the environment or `--target <triple>` / `--target=<triple>`. Omitted = host target. The host triple is read from `rustc -vV` (not `process.platform`, which reports `linux` for both glibc and musl).
- **musl targets require `-C target-feature=-crt-static`.** A musl target (cross target or musl host such as `rust:1.99-alpine`) defaults to `crt-static`, and cargo refuses to emit a `cdylib` under it. When the effective target contains `musl`, `build.mjs` appends that flag to `RUSTFLAGS` (appended to any caller-provided value, never clobbered).
- `build.mjs` prepends `$CARGO_HOME/bin` and `~/.cargo/bin` to `PATH`, because `cargo` is not on `PATH` in every CI/Docker shell that invokes pnpm.
- Turbo wiring: the server's `build`, `test`, and `dev` tasks depend on `@simmetric-chat/wasm-core-node#build`; the root `native:build` turbo task caches `native/**`.
- **The server requires the addon at import.** `packages/server/src/services/hybridSearchService.ts` imports `./rrfNative` at module load, and `rrfNative.ts` resolves `packages/wasm-core-node/native/rrf.node` from the repo root (with cwd-relative fallbacks) and throws a build-command-bearing error when it is absent — no fallback ranking path exists. Consequently a clean checkout must build the addon before running the server or its tests; turbo inserts the dependency automatically for the server's `build`, `test`, and `dev` tasks (the `lint`/`typecheck` tasks do not load the addon, so they do not require it).

### Docker server image

`docker/Dockerfile.server` builds the native addon in a dedicated stage, `rrf-builder`:

- The stage starts from a **digest-pinned** `rust:1.99-alpine@sha256:44819b27be4c97b0e4d7203bd2e02c4820f97700211b6a37fb4c246a2de59383` (no floating tag, and no `curl https://sh.rustup.rs | sh`). The image is multi-arch and its host triple is `<arch>-unknown-linux-musl`, so BuildKit builds the matching architecture natively — **no `TARGETARCH`→triple mapping and no `rustup target add`** are needed.
- It installs `nodejs` (the Rust image ships no Node runtime), copies only `packages/wasm-core/` and `packages/wasm-core-node/`, and runs `node build.mjs && test -s native/rrf.node`. The musl `-crt-static` flag is applied by `build.mjs` itself (detected from the host triple).
- The resulting `native/rrf.node` is copied into both the builder and runtime stages at `packages/wasm-core-node/native/rrf.node`. `.dockerignore` excludes `**/wasm-core/target`, `**/wasm-core/pkg`, `**/wasm-core-node/target`, and `**/wasm-core-node/native`, so a developer's glibc artifact can never leak into the build context or an image.
- The toolchain is build-time only; the runtime image stays air-gapped.

### Cargo license gate

CI job `license-policy-check` runs `node scripts/cargo-license-check.cjs`, which evaluates `cargo metadata` on `packages/wasm-core` against an SPDX-expression allowlist (with a documented `Unicode-3.0` exception for `unicode-ident`). Adding a crate with a new license expression fails the gate until the script's allowlist is updated.

## Environment variables reference

Everything below mirrors the root `.env.example` and the Zod schemas (`packages/server/src/config/env.ts` — 148 keys, `packages/collector/src/config/env.ts` — 18 keys, `packages/widget/src/config/env.ts` — 6 keys; all three counts are pinned by the parity-test sentinels). "Default" is the code default applied when the key is absent from both `process.env` and the root `.env`.

### Shared / bootstrap (cross-service)

| Variable | Applies to | Required | Default | Description |
|---|---|---|---|---|
| `NODE_ENV` | server, widget | No | `development` | `development` / `production` / `test`. |
| `LOG_LEVEL` | server, collector, widget | No | `info` | Server schema is a 4-value enum (`debug`/`info`/`warn`/`error`); the widget schema holds it as a plain string, and the collector has no schema key at all. All three loggers read `process.env.LOG_LEVEL` raw at module load, so the schema declaration only documents/validates the value for `getEnv()` callers. |
| `SERVER_URL` | server, collector, widget | No | `http://localhost:3000` | Canonical server URL. In a web deployment this is the **public apex origin** (for example `https://simmetric.chat`, `https` in production) — it feeds OAuth redirect URIs, password-reset links, Telegram webhooks and the embed's public origin. **Apex only, never a `www.` host**: production boot rejects a `www.` value; trailing slashes are normalized; no blanket `https` requirement (the all-in-one image ships `http://localhost:3000`). Per-tier posture: the `server` reads it from the environment (root `.env` via `env_file`), while the compose `collector` and `widget` services override it with the internal `http://server:3000` because they call the API server-to-server. `www.simmetric.chat` is only the Resend email link-tracking host, **not** the app origin. Infra key (`ALWAYS_READONLY` on the server). |
| `COLLECTOR_URL` | server, collector | No | `http://localhost:3210` | Collector ingest service URL. Infra key. |
| `WIDGET_SERVICE_URL` | server | No | `http://localhost:3211` | Widget service URL for push cache-busts. Has a Zod default, so it is never unset; the push cache-bust no-op gate is `WIDGET_API_KEY` (when that is unset the helper returns early and the 5-min TTL is the safety net). |
| `SERVER_PORT` | server | No | `3000` | Server HTTP port. Infra key. |
| `SERVER_HOST` | server | No | — (all interfaces) | Server HTTP listen host. Unset keeps Node's all-interfaces bind (`0.0.0.0`, the Docker default); the Tauri desktop sidecar passes `127.0.0.1` so the API is loopback-only. Optional with no Zod default. ENV-only infra key — read via `getEnv()` only, not in `ALWAYS_READONLY` and not registered in `systemConfigService`. |
| `COLLECTOR_PORT` | server, collector | No | `3210` | Collector HTTP port. Infra key. |
| `COLLECTOR_HOST` | collector | No | — (all interfaces) | Collector HTTP listen host. Unset keeps Node's all-interfaces bind (`0.0.0.0`, the Docker default); the desktop shell passes `127.0.0.1` so the collector is loopback-only. Optional with no Zod default. ENV-only infra key. |
| `WIDGET_PORT` | widget | No | `3211` | Widget service HTTP port. |
| `DATABASE_URL` | server | No | `postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat` | Postgres connection. Infra key — always env, never DB. Pick the host that matches your setup: `host.docker.internal:5432` (server on host, Postgres in Docker), `localhost:5432` (everything on host), or `postgres:5432` (server inside the compose network). The collector has **no** `DATABASE_URL` by design. |
| `JWT_SECRET` | server | **Yes** | — | Signs JWTs and cookies. Zod `.min(1)`, no default — the server refuses to boot without it. Infra key (never DB). The shipped scaffolding placeholder is refused unless `ALLOW_PLACEHOLDER_SECRETS=1` and `NODE_ENV` is explicitly `development`/`test`. |
| `COLLECTOR_SECRET` | server, collector | **Yes** | — | Shared secret sent by the server on the `X-Collector-Secret` header (HTTP-only server↔collector boundary). Zod `.min(1)` in both packages, with the same scaffold-placeholder refusal as `JWT_SECRET`. |
| `WIDGET_API_KEY` | widget (required), server (optional) | widget: **Yes** | — | Shared secret sent on `X-Api-Key` to the server's internal widget API. Required on the widget (Zod `.min(1)`). Set any high-entropy value: the server mints the matching row at boot (`seedWidgetApiKey()`), signing it with `API_KEY_HMAC_SECRET` — so that secret must also be set. That boot seeder is the widget runtime key path. `pnpm --filter server generate-apikey` is a separate, current CLI that mints general user-scoped API keys with the same HMAC-SHA256 digests; it requires an admin/superuser user and `API_KEY_HMAC_SECRET`, and it does not replace the boot seeder. When unset on the server, the push cache-bust is a no-op. |
| `API_KEY_HMAC_SECRET` | server | No | — | Base64 32-byte HMAC-SHA256 signing key for local API keys. Optional in the schema, but **fatal at boot when `WIDGET_API_KEY` is set**: `seedWidgetApiKey()` mints the widget service key by HMAC during startup, so a missing or wrongly sized secret aborts the process (the outer handler reports it as a startup failure). With no API key in play it is **fail-loud at use**: the middleware returns 500 rather than silently accepting. In a production container the Docker entrypoint auto-provisions and persists one at `/app/storage/.api-key-hmac-secret` when not supplied (and refuses to boot if provisioning fails). |
| `ENCRYPTION_KEY` | server | Prod: **Yes** | — | Base64 32-byte AES-256-GCM data-at-rest key (provider API keys, backup destination configs). When unset, falls back to legacy `scryptSync(JWT_SECRET)` derivation — **but is required in production** (`NODE_ENV=production` throws at boot). Docker entrypoint auto-generates and persists one at `/app/storage/.encryption-key` when not supplied. |
| `REDIS_URL` | server, widget | No | — | Enables horizontal scaling across the Redis consumers: auth/config caches, SSE pub/sub fan-out, rate-limit stores, the JWT `jti` revocation list, the chat-stop bus, connector leases, redlock, the `cache:invalidate` cache-invalidation bus (DLP-pattern and widget-origin caches), and instance-license convergence. Absent = graceful single-instance fallback (see [`docs/SCALING.md`](SCALING.md)). Env-only key. |
| `INSTANCE_ID` | server | No | (UUID generated on first use) | This replica's identity in distributed-lock logs and connector lease values. Absent = one UUID generated on first use and shared by every lock log and lease for the process lifetime. Changing it invalidates only in-flight connector leases (existing leases expire with their TTL). Env-only key — not UI-editable. |
| `LICENSE_KEY` | server | No | — | RS256 JWT granting Enterprise features. Absent = Community build (graceful degradation). Alternative without any `.env` (Phase 221 INSTLIC): paste a vendor-issued Enterprise license JWT in the admin UI (`PUT /api/license/instance`) — stored in the `INSTANCE_LICENSE` SystemConfig key and re-armed at boot. With `REDIS_URL`, that admin write also converges every replica within ~30 s (the `license:instance:version` key probed by `licenseConvergence.ts`); without Redis only the replica that served the request changes. |

### `[server]` — Express API :3000

| Variable | Required | Default | Description |
|---|---|---|---|
| `APP_BASE_PATH` | No | empty (root) | Deployment sub-path prefix for browser-facing redirects (for example `/next`). Normalized to empty string (root) or a leading-slash, no-trailing-slash prefix; the MCP OAuth callback builds its target as `<APP_BASE_PATH>/mcp-connections?oauth=<authorized\|error>`. Read via `getEnv()` only. |
| `SESSION_EXPIRY` | No | `86400000` | JWT/session expiry in ms (24h). |
| `LLM_PROVIDER` | No | `ollama` | `openai` / `anthropic` / `ollama` / `openrouter`. |
| `LLM_MODEL` | No | `gemma4:latest` | Default chat model. |
| `LLM_TEMPERATURE` | No | `0.7` | 0–2. |
| `LLM_MAX_TOKENS` | No | `4096` | Max output tokens. |
| `LLM_TIMEOUT` | No | `0` | 0 = no timeout (local LLMs on underpowered hardware need unlimited time). |
| `LLM_API_KEY`, `LLM_API_BASE_URL` | No | — | Generic provider credentials. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | No | — | OpenAI-specific overrides. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | No | — | Anthropic-specific overrides. |
| `OLLAMA_BASE_URL` | No | `http://ollama:11434` | Ollama endpoint. Host-native dev typically wants `http://localhost:11434`; docker compose uses `http://ollama:11434`. |
| `OLLAMA_MODEL`, `OLLAMA_API_KEY` | No | — | Ollama-specific overrides. |
| `OLLAMA_CONTAINER_NAME` | No | `simmetric-chat-ollama` | Container name for the `docker exec ... ollama login` cloud-auth flow (infra config only). |
| `OLLAMA_KEEP_ALIVE` | No | `10m` | Shared with the collector. ollama-js keep_alive for warm KV cache (5–30 min guidance; never `-1`/infinite). |
| `PRIVACY_LEDGER_RETENTION_DAYS` | No | `30` | Privacy-ledger (Phase 221) retention window in days — the hourly prune job deletes rows older than the window; `0` = never prune (explicit posture, the ledger keeps growing). |
| `DLP_UNMASK_RETENTION_DAYS` | No | `365` (effective) | DLP unmask-history retention in days (Phase 248, `SystemConfig` key). Global scope (one prune job, no per-organization iteration — organization-scoped writes are rejected); resolution is **DB > ENV > default** through `getSetting`, so the uppercase name doubles as a free env override for air-gapped deployments without a UI. The stored/seeded value is the empty-string sentinel (the `chat_message_retention_days` precedent) and resolves to the effective 365-day default; an explicitly saved empty value keeps the sentinel so the ENV tier stays reachable. **Floor 90, ceiling 3650, no off-switch:** empty or non-numeric → 365 with a warning; below 90 (including `0` and negatives) → clamped to 90 with a warning; above 3650 → clamped to 3650 with a warning — `0` does NOT mean "never prune". Parsing is canonical integers only (no exponents or trailing prose); the same parser is shared by the write seam and the prune job. |
| `DLP_MODEL` | No | `""` (automatic local Ollama) | Selectable DLP analysis model (Phase 280, DLP-01) — global `SystemConfig` key; resolution is **DB > ENV > default** through `getSetting`, and the uppercase name doubles as an optional env override for air-gapped deployments without a UI (a `configKeySchema` key, but not a Zod `env.ts` key). The stored/seeded value is the empty-string sentinel: empty resolves to the automatic local Ollama model; an explicit value is strict JSON `{ providerId, model, allowCloud }`. Global-only, written solely via `PUT /api/system/settings/dlp-model`; the generic bulk `PUT /api/system/settings` rejects the key. A cloud-classified target requires `allowCloud: true` at save time, and `NETWORK_EGRESS_BLOCKED` blocks cloud NER calls at runtime. See "Selectable DLP analysis model" below. |
| `AVATAR_MAX_SIZE_KB` | No | `512` (effective) | Profile-image upload size cap in KB (Phase 259, `SystemConfig` key). Global scope — one instance-wide wall, no per-organization override; resolution is **DB > ENV > default** through `getSetting`, so the uppercase name doubles as a raw env override for air-gapped deployments without a UI (a `configKeySchema` key, but **not** a Zod `env.ts` key). The stored/seeded value is the empty-string sentinel (the `chat_message_retention_days` precedent): an empty value falls back to the ENV tier and then the 512 KB default. **Floor 64 KB, ceiling 5 MiB (5120 KB), integer KB only:** empty or non-canonical → 512 KB; below 64 (including `0` and negatives) → clamped to 64; above 5120 → clamped to 5120. The sole admin write path is `PUT /api/system/settings/avatar-cap` (`{ maxSizeKb: number | null }`; `null` resets to the ENV/default tier by writing the empty sentinel, never deleting the row); the generic bulk `PUT /api/system/settings` rejects the key. The effective byte cap is served on `GET /api/auth/auth-config` as `maxAvatarBytes`, and the upload wall returns `413 file_too_large` with `details.maxBytes` past it. |
| `OPENROUTER_API_KEY` | No | — | OpenRouter credentials. |
| `OPENROUTER_BASE_URL` | No | `https://openrouter.ai/api` | OpenRouter API base URL. |
| `OPENROUTER_MODEL` | No | — | OpenRouter model override. |
| `AGENT_WALLCLOCK_TIMEOUT_MS` | No | `600000` | Absolute per-request wall-clock cap (10 min). |
| `AGENT_MAX_TOTAL_TOKENS` | No | `200000` | Prompt + completion token cap per request. |
| `AGENT_MAX_CONTEXT_BYTES` | No | `500000` | Context array size cap (500 KB). |
| `AGENT_MAX_TOOL_OUTPUT_LENGTH` | No | `5000` | Per-skill output truncation. |
| `AGENT_MAX_SKILL_EXECUTION_MS` | No | `60000` | Per-skill execution timeout (1 min). |
| `AGENT_LOOP_DETECTION_WINDOW` | No | `3` | Abort after N identical (tool, input) pairs in a row. |
| `CHAT_MAX_CONCURRENT_PER_USER` | No | `5` | Concurrent chat requests per user. |
| `AGENT_MEMORY_CHAR_LIMIT` | No | `2000` | Char cap for the rendered `<memory_context>` block. |
| `AGENT_MEMORY_REVIEW_INTERVAL` | No | `10` | Auto-extraction fires every N turns post-done; `0` disables. |
| `AGENT_MEMORY_DEDUP_THRESHOLD` | No | `0.92` | Cosine-similarity dedup threshold (tunable 0.85–0.99). |
| `OCR_MODEL` | No | `glm-ocr:latest` | Vision OCR model (supports `model:version`). |
| `OCR_TIMEOUT` | No | `600000` | OCR timeout (10 min — vision models are slow). |
| `COLLECTOR_INGEST_TIMEOUT_MS` | No | unset — no cap | Optional server→collector ingest POST wait cap. Default is UNLIMITED (quick 260918-p3h): large PDFs + local embedding legitimately exceed any fixed limit, and the per-document cancel endpoints are the relief valve. Set the key (ms) to restore a wait cap; `0` also disables it. Promoted runtime setting (Phase 282): resolves **DB > ENV > default** through `getSetting` and is editable in the Settings UI (`parametri-runtime` panel); the env key stays declared in the server schema for boot validation. |
| `WIKI_EMBED_TIMEOUT_MS` | No | `1800000` | Server→collector `POST /api/ingest/wiki-pages` wait cap (30 min). Used by the hourly wiki-consistency reindex; the old hardcoded 60s aborted large wiki pages mid-embedding (2026-09-21 incident). Raise for very large pages on slow hosts; `0` disables the cap. Promoted runtime setting (Phase 282): resolves **DB > ENV > default** through `getSetting` and is editable in the Settings UI (`parametri-runtime` panel); the env key stays declared in the server schema for boot validation. |
| `MAX_UPLOAD_SIZE_MB` | No | `100` | Upload size cap in MB (range 1–2048). Runtime-configurable evolution of the historical hardcoded 100 MB walls — ONE key drives every gate: server multer (documents + upload drafts + plugin .zip), collector multer (ingest), the `express.json` body limit, the shared `createUploadDraftSchema` fileSize cap, `CONNECTOR_INGEST_MAX_BYTES` (connector ingest pre-dispatch wall), the nginx `client_max_body_size` (compose derives `NGINX_MAX_UPLOAD_SIZE` from it for the envsubst template — set it ≥ this value when running nginx another way), and the frontend client wall (served live on `GET /api/auth/auth-config` as `maxUploadBytes`). Chat image uploads (PNG/JPEG/WEBP/TIFF) are accepted as OCR-to-text only — images are never embedded directly — and are gated by the `OCR_ENABLED` SystemConfig key (default `true`); this key remains the single upload cap for them. Restart re-seeds (ENV-only infra key, never DB/UI). Behind the 2048 ceiling: multer buffers multipart in RAM (plugins route memoryStorage) and nginx buffers the body — for bigger payloads use a streaming/presigned flow. |
| `OCR_NUM_PREDICT` | No | `8192` | Max output tokens for the OCR model (min 256). |
| `OCR_NUM_CTX` | No | `0` | Runtime num_ctx override for vision OCR; `0` = registry fallback (`contextWindow`: glm-ocr 4096, glm-ocr-optimized 16384); `> 0` wins. Trained GGUF cap audited at runtime via `client.show()` (silent-clamp warn — see [`docs/OCR_RELIABILITY.md`](OCR_RELIABILITY.md)). |
| `SYNTHESIS_LLM_MODEL` | No | `gemma4:latest` | Model for the auto-synthesis pipeline. |
| `EMBEDDING_PROVIDER` | No | `local` | Shared with the collector. `local` / `openai` / `ollama` / `hf-local` (shared schema). |
| `EMBEDDING_MODEL`, `EMBEDDING_API_KEY` | No | — | Shared with the collector. Embedding model override / credentials. |
| `VECTOR_DB_PROVIDER` | No | `lancedb` | Shared with the collector. `lancedb` / `qdrant` / `pgvector` / `chroma` / `milvus`. The pgvector URL is served from `DATABASE_URL` via `/api/system/settings/vector-db-config`. |
| `VECTOR_DB_URL`, `VECTOR_DB_API_KEY` | No | — | Shared with the collector. Qdrant/Chroma connection settings; for `milvus` these carry the gRPC endpoint and (optionally) the token (`user:password`). |
| `MILVUS_URL` | No | — | Shared with the collector. Milvus gRPC endpoint (Phase 223) — address form `http(s)://host:19530` (9091 = health/metrics/WebUI only). Resolution: the runtime-config `VECTOR_DB_URL` (Impostazioni, DB > ENV) wins, then this env/compose alias. **No compose file sets it** — the `milvus` profile exposes the port but wires no env; set `MILVUS_URL=http://milvus:19530` yourself when using `docker compose --profile milvus up` (`.env.example` carries it commented out). Test connection: `POST /api/system/settings/vector-db-test` or the Settings button — the admin-gated test accepts loopback/LAN endpoints (SSRF guard `allowPrivate` opt-in — UAT F6-A); the wizard probe stays remote-only. |
| `ALLOW_REGISTRATION` | No | `false` | Self-service registration gate. Resolved by the shared resolver as **ENV presence > global DB row > default `false`**: any present `ALLOW_REGISTRATION` value (including `""`, which `envBoolean` parses as `false`) wins over the DB row; when the env var is absent the global toggle in **Settings → Mail e registrazione** decides. The admin switch appears only when the env var is absent, so removing the deployment env var (in Compose/Coolify: the `ALLOW_REGISTRATION` interpolation line) enables it. Existing DB rows are not backfilled or migrated (D-02). |
| `ALLOW_WEB_SEARCH` | No | `false` | Web search hard gate. |
| `NETWORK_EGRESS_BLOCKED` | No | `false` | Air-gap egress switch for the remote image engines and cloud DLP NER calls. When `true`, a remote image engine (`openai` / `gemini`) fails closed with the typed `image.egress_blocked` error **before any DNS resolution or HTTP connect**; a local A1111 stays reachable (loopback/LAN is its definition) and an unreachable one fails with the distinct `image.engine_unreachable` code. The guard keys on the resolved destination, not on the engine label, so a provider labelled `a1111` pointed at a public host is still egress. A cloud-classified DLP NER target is skipped at runtime with no provider call and no privacy-ledger row, while local Ollama NER keeps running. CI's `test-airgap` job runs the server suite with it set to `1`. ENV-only (not a `configKeySchema` key). Disabled by `false` / `0` / `no` / `off` / empty. |
| `SEARXNG_URL` | No | `http://localhost:8888` | SearXNG endpoint for the server runtime. Host-native default `http://localhost:8888`; both docker compose files set the literal internal `http://searxng:8080` on the `server` service. Resolution: the runtime-config `SystemConfig` `searxng_url` override (DB > ENV via `getSetting`) wins over this env value, and the shared URL normalizer appends `/search` when the path is empty. Runbook: [SEARXNG.md](SEARXNG.md). |
| `SEARXNG_SECRET` | No | — | Native SearXNG override of `server.secret_key`, consumed **only** by the `searxng` container (the server never reads it). Generate a non-empty value with `openssl rand -hex 32`; required for every shared deployment; never commit a real value. The compose passes it as a bare `- SEARXNG_SECRET` entry: when unset the entry renders absent and the non-secret placeholder in `docker/searxng/settings.yml` stays in effect; any defined value — including an empty string (`SEARXNG_SECRET=`) — is passed through and overrides `server.secret_key` on presence, so never leave the key defined but empty. Runbook: [SEARXNG.md](SEARXNG.md). |
| `TAVILY_API_KEY` | No | — | Optional Tavily fallback key. |
| `SEED_BOOTSTRAP_ADMIN` | No | `true` | Auto-seed a bootstrap admin on first startup when no admin exists (idempotent). Disabled by `false` / `0` / `no` / `off` / empty. |
| `SEED_ADMIN_USERNAME` | No | `admin` | Bootstrap admin username. |
| `SEED_ADMIN_PASSWORD` | No | `admin123` | One-shot bootstrap credential (min 8 chars) — the seeded account carries `mustChangePassword=true` and must be rotated at first login. Override in production / air-gap deployments. With `NODE_ENV=production` the default literal is refused: the admin is created only from an explicit non-default value (or the setup wizard). Seeding is skipped entirely once any admin-role user exists — a pre-existing admin row is never reset or rotated (the seed-time weak-password rotation applies only to the widget-service account's legacy hardcoded passwords). |
| `SEED_ADMIN_EMAIL` | No | `admin@example.com` | Bootstrap admin email. |
| `DISABLE_TELEMETRY` | No | `true` | No phone-home by default. |
| `SCIM_BEARER_TOKEN` | No | — | SCIM 2.0 Bearer token. Unset = all SCIM endpoints return 404 (stealth mode). |
| `MCP_API_KEY` | No | — | MCP shared-secret Bearer token for `POST /api/mcp/mcp`. Unset = localhost-only fallback plus a boot-time warning. Empty string = unset. |
| `MCP_PROBE_ALLOW_PRIVATE` | No | `false` | Operator-only SSRF relaxation for the two MCP probe routes (`POST /api/mcp-connections/:connectionId/test` and `POST /api/mcp-marketplace/:entryId/test`): when `true`, those probes may reach loopback / RFC1918 targets (self-hosted MCP server on localhost or LAN). It does not widen install or live connections, and link-local, IPv6 ULA and cloud-metadata targets stay blocked unconditionally. ENV-only (not a `configKeySchema` key). Disabled by `false` / `0` / `no` / `off` / empty. |
| `LLM_PROBE_ALLOW_PRIVATE` | No | `false` | Operator-only SSRF relaxation for the setup-wizard Ollama probe (`POST /api/system/probe-llm`): when `true`, the probe may reach RFC1918 targets **only when the requested host matches `OLLAMA_BASE_URL`'s host** (the self-hosted compose sibling, `http://ollama:11434`). An arbitrary private target supplied by the unauthenticated wizard stays rejected. Live provider calls are unaffected (they never pass through the probe guard), loopback stays governed by the arm's `allowLoopback`, and link-local, IPv6 ULA and cloud-metadata targets stay blocked unconditionally. ENV-only (not a `configKeySchema` key). Disabled by `false` / `0` / `no` / `off` / empty. |
| `OIDC_ENABLED` | No | — | OIDC/SSO toggle (Enterprise). Env overrides the DB `SsoConfig` row; disabled by `false` / `0` / `no` / `off` / empty. |
| `OIDC_PROVIDER` | No | — | `google` / `github` / `microsoft` / `oidc` (`oidc` = custom IdP via discovery URL). |
| `OIDC_DISCOVERY_URL` | No | — | Valid URL; https-only is enforced at the consumption site by openid-client. |
| `OIDC_CLIENT_ID` | No | — | OIDC client ID. |
| `OIDC_CLIENT_SECRET` | No | — | Plaintext env secret (no at-rest encryption on the env path; the DB path encrypts). Empty string = unset. |
| `OIDC_REDIRECT_URI` | No | — | Valid URL. |
| `OIDC_SCOPE` | No | — | Space-delimited; consumption default `openid email profile`. |
| `LDAP_URL` | No | — | LDAP directory URL (Enterprise). `ldap://host:389` (with `LDAP_USE_TLS=true` for STARTTLS) or `ldaps://host:636`. Any `LDAP_*` key set marks the env layer active — env overrides the DB `SsoConfig` row per-field (the admin SSO panel is the DB path). |
| `LDAP_BIND_DN` | No | — | Service-account bind DN (read/service user, not an end user). |
| `LDAP_BIND_PASSWORD` | No | — | Plaintext env secret for the service bind (no at-rest encryption on the env path; the DB path encrypts via `ENCRYPTION_KEY`). Empty string = unset. Preferred carrier over DB ciphertext (env file secrecy is the operator's responsibility). |
| `LDAP_SEARCH_BASE` | No | — | User search base DN (e.g. `dc=example,dc=com`). |
| `LDAP_SEARCH_FILTER` | No | `(uid={{username}})` | User search filter; `{{username}}` substituted at login with the RFC-4515-escaped entered username. AD default `(sAMAccountName={{username}})`. |
| `LDAP_GROUP_SEARCH_BASE` | No | — | Group search base DN. |
| `LDAP_GROUP_SEARCH_FILTER` | No | `(member={{dn}})` | Group-side membership filter; `{{dn}}` = the user's DN. AD nested groups need `(member:1.2.840.113556.1.4.1941:={{dn}})`. |
| `LDAP_USE_TLS` | No | Scheme-dependent: `true` for `ldap://`, `false` for `ldaps://` | STARTTLS upgrade on `ldap://` URLs. Default resolved as `LDAP_USE_TLS ?? ldapUseTls ?? !ldapsScheme`. An explicit `true` alongside an `ldaps://` URL is rejected by the config validator (mutual exclusivity). Disabled by `false` / `0` / `no` / `off` / empty. |
| `LDAP_ACCEPT_CERT` | No | — | Custom CA PEM (concatenate blocks for chains) for certificate-validated TLS. Strict validation by default — there is no TLS-bypass switch. |
| `LDAP_FALLBACK_TO_LOCAL` | No | `true` | Break-glass: fall back to local auth when LDAP is unreachable/bind-fails. Disabled by `false` / `0` / `no` / `off` / empty. See [`docs/LDAP.md`](LDAP.md). |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | **Yes in production** | — | VAPID web-push keypair. Production **fails loud at boot** when either key is missing (D-03: an ephemeral pair would invalidate every stored subscription on restart). Generate once with `npx web-push generate-vapid-keys`. Development/test keeps the ephemeral generate-and-warn fallback. The desktop app needs no env vars: on first launch it generates a persistent pair with the bundled `simmetric-node` + `web-push` and stores it in the OS keyring, passing it only to the server sidecar. |
| `VAPID_SUBJECT` | No | — | Push subject; consumption default `mailto:admin@simmetric-chat.local`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | No | — | SMTP for password reset + backup notifications. Unset = the related features log-and-skip instead of failing. `SMTP_PORT` validated 1–65535. |
| `PUPPETEER_EXECUTABLE_PATH` | No | `/usr/bin/chromium-browser` | Chromium executable for archive PDF export (consumption-site default in `archiveExportService.ts`). |
| `ALLOWED_ORIGINS` | No | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000` | CORS allowlist (comma-separated). Trimmed, empties dropped; empty/absent falls back to the dev-friendly default list. |

#### Web Studio plugin keys (`@simmetric-chat/web-studio`)

Eight `WEBSTUDIO_*` keys are declared in the **server Zod schema** (pinned by `packages/server/src/__tests__/envSchema.webstudio.test.ts`). The security keys are **optional in the core schema** — a community install without the plugin must keep booting — but `WEBSTUDIO_ROOT_DIR` and `WEBSTUDIO_PREVIEW_TOKEN_SECRET` are **required inside the plugin's `register()`**, which fails loud naming the missing key. `WEBSTUDIO_AGENT_CLAIM_SECRET` is a third, independent optional key: its absence is a missing capability, not a boot failure. Empty/whitespace-only values parse to `undefined`, so an operator writing `WEBSTUDIO_ROOT_DIR=` does not take a community boot down.

| Variable | Required | Default | Description |
|---|---|---|---|
| `WEBSTUDIO_ROOT_DIR` | No (core) / **Yes** (plugin) | — | Filesystem jail root for Web Studio project directories. The plugin requires an **absolute** path; an empty value is treated as unset. |
| `WEBSTUDIO_PREVIEW_TOKEN_SECRET` | No (core) / **Yes** (plugin) | — | HMAC secret for preview tokens; the plugin requires at least 32 characters. Never derived from `JWT_SECRET` (a derived fallback would turn a JWT rotation into silent credential loss). |
| `WEBSTUDIO_AGENT_CLAIM_SECRET` | No | — | Optional HMAC secret for the per-call actor claim (`X-WS-Actor`) signed on MCP tool calls whose connection `source === "plugin"`. Signs `{ v, userId, workspaceId, chatId, runId, iat, exp }` (5-minute TTL) and is never derived from `JWT_SECRET` or `WEBSTUDIO_PREVIEW_TOKEN_SECRET`, so rotating one does not invalidate the other. Unset = the core exposes `agentActorSeam: false` and the plugin answers `ws_agent_unavailable` instead of authorizing on a weaker signal. Use >= 32 characters; empty string is treated as unset. |
| `WEBSTUDIO_PREVIEW_PORT_RANGE` | No | `41000-41999` | Preview port range in `"<start>-<end>"` form (4–5 digits each); the schema regex rejects malformed values at boot. |
| `WEBSTUDIO_MAX_CONCURRENT_PREVIEWS` | No | `4` | Maximum number of concurrently running previews (min 1). |
| `WEBSTUDIO_PREVIEW_IDLE_TTL_MS` | No | `1800000` | Preview idle TTL before teardown (30 min). |
| `WEBSTUDIO_CHAT_LOCALE` | No | `it` | IDE chat locale, `it` / `en` (the IDE ships only these two, outside the community locale set). |
| `WEBSTUDIO_LICENSE_KEY` | No | — | Web Studio licence (license mode `self` — verified by the plugin itself). |

`docker/docker-compose.yml` overrides `WEBSTUDIO_ROOT_DIR` with the container path `/app/webstudio` (a named volume) and additionally sets `WEBSTUDIO_PREVIEW_BIND=0.0.0.0` and `WEBSTUDIO_PREVIEW_PROXY_PORT=41400` for the plugin's preview listener. Those two are **not** core schema keys and do not appear in `.env.example`; `WEBSTUDIO_PREVIEW_HTTP_PORT` is deliberately absent in the compose topology (nginx fronts preview subdomains and proxies to `41400`). The compose service also interpolates `WEBSTUDIO_PREVIEW_TOKEN_SECRET=${WEBSTUDIO_PREVIEW_TOKEN_SECRET:-dev-webstudio-preview-secret-change-me}`: the dev fallback exists so a fresh clone boots, but because compose `environment:` wins over `env_file`, override it for anything shared.

**LM Studio embeddings via a provider record (Phase 218):** the embedding source can also be a configured provider record (Settings → Embedding): pick an **openai-typed provider** — e.g. the LM Studio preset (`http://llmster:1234/v1`, keyless) — plus an `isEmbedding` model from its JIT listing. No env change is involved: the collector uses the record's `baseUrl` (Bearer only when a key is set) and the model's REAL vector dimension after the first batch (a dimension change requires re-index). Legacy env-arm (`EMBEDDING_PROVIDER=openai`) stays bound to the official OpenAI endpoint with `EMBEDDING_API_KEY`.

**Ollama baseUrl precedence (quick 260930-l4q):** a UI-typed Ollama baseUrl (provider record / system settings) WINS over `OLLAMA_BASE_URL`; the env value is consulted only when the DB value is empty or equals the docker alias placeholder.

Provider `baseUrl` values are admin-trusted and are not filtered by the SSRF guard — an air-gapped deployment legitimately points a provider at a LAN model server — whereas the URL-ingestion fetch and the PDF export are the surfaces that pass through SSRF defences.

**Vision OCR runbook (Phase 205).** `glm-ocr-optimized` is recommended for
reliability (deterministic sampling + wide context): create it with
`OLLAMA_BASE_URL=... node scripts/build-glm-ocr-optimized.cjs`, or — inside
a containerized daemon without node — `docker exec <ollama-container> ollama
create glm-ocr-optimized -f - < docker/ollama/glm-ocr-optimized.Modelfile`.
Host-downloaded models do **not** appear in the container: the Ollama
daemon's model store is the only relevant runtime state (full runbook +
measured reliability tables in [`docs/OCR_RELIABILITY.md`](OCR_RELIABILITY.md)).
The standardized OCR prompt is admin-editable at runtime via the `OCR_PROMPT`
SystemConfig key (default `Text recognition:`; `PUT /api/system/settings`, or
plain `OCR_PROMPT=` in the env — **in practice only the DB/Settings path works**: the read is `getDbValue(key) || env`, and `CONFIG_DEFAULTS.OCR_PROMPT` is non-empty (`"Text recognition:"`), so the default shadows any env value; set it in the UI or in the DB).

#### Chat connectors (Telegram / Discord / Slack / WhatsApp)

All keys in this group are **env-only** air-gap levers — except `CONNECTOR_POLL_INTERVAL_MS`, which is a `configKeySchema` key promoted in Phase 282 (resolved **DB > ENV > default** through `getSetting` and editable in the Settings UI `parametri-runtime` panel; see the promoted runtime settings table below). The env-only keys are not `configKeySchema` keys, so the Settings UI cannot edit them. Each env-only key defaults to the public cloud endpoint and can be pointed at a self-hosted mirror/proxy. No phone-home occurs beyond the calls the connector feature itself requires.

| Variable | Required | Default | Description |
|---|---|---|---|
| `TELEGRAM_API_URL` | No | `https://api.telegram.org` | Telegram Bot API base URL (Phase 198). |
| `CONNECTOR_POLL_INTERVAL_MS` | No | `3000` | Shared ticker cadence (ms) for the ONE per-process interval scheduler that iterates all enabled polling-mode connectors (not a per-connector timer). |
| `DISCORD_API_URL` | No | `https://discord.com/api/v10` | Discord REST API base URL (Phase 199). |
| `DISCORD_GATEWAY_URL` | No | `wss://gateway.discord.gg` | Discord Gateway WSS host used by the raw-ws Gateway client. |
| `SLACK_API_URL` | No | `https://slack.com/api` | Slack Web API base URL (Phase 200). |
| `WHATSAPP_API_URL` | No | `https://graph.facebook.com/v18.0` | WhatsApp Cloud API base URL (Graph API version root). |

#### Outbound MCP OAuth and connector endpoint overrides (air-gap levers)

These keys configure the OAuth 2.0 authorization-code flow toward external providers (Google / Microsoft / Slack / Slack MCP / Dropbox / Canva / Zoom / Higgsfield / Lovable) used by MCP connections and the first-party connector tools. All are **env-only** and optional: unset means the provider is not env-configured (the OAuth start route answers a clear 400 unless a per-connection override is set) and the registry's built-in endpoint is used. Per-provider client credentials are optional env fallbacks — a per-connection OAuth client override wins when set (Phase 293); the `*_SECRET` values are plaintext env secrets (never logged, no at-rest encryption on the env path — the env file's secrecy is the operator's responsibility, never commit a real value).

| Variable | Required | Default | Description |
|---|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | — | Google OAuth client credentials for the MCP outbound flow. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | No | — | Microsoft OAuth client credentials. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | No | — | Slack OAuth client credentials (Phase 200). Unset = the Connect button hides and the static-token path is the only install surface. |
| `DROPBOX_CLIENT_ID`, `DROPBOX_CLIENT_SECRET` | No | — | Dropbox OAuth env fallback (Phase 293). Optional; a per-connection override wins. |
| `CANVA_CLIENT_ID`, `CANVA_CLIENT_SECRET` | No | — | Canva OAuth env fallback (Phase 293). Optional; a per-connection override wins. |
| `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` | No | — | Zoom OAuth env fallback (Phase 293). Optional; a per-connection override wins. |
| `HIGGSFIELD_CLIENT_ID`, `HIGGSFIELD_CLIENT_SECRET` | No | — | Higgsfield OAuth env fallback (Phase 293). Public client (`tokenAuthMethod: none`) — only a client id is required; the secret is unused. |
| `LOVABLE_CLIENT_ID`, `LOVABLE_CLIENT_SECRET` | No | — | Lovable OAuth env fallback (Phase 293). Public client (`tokenAuthMethod: none`) — only a client id is required; the secret is unused. |
| `SLACK_MCP_CLIENT_ID`, `SLACK_MCP_CLIENT_SECRET` | No | — | Slack MCP OAuth env fallback (Phase 293), distinct from the connector `SLACK_CLIENT_*` pair. Optional; a per-connection override wins. |
| `MCP_OAUTH_REDIRECT_URI` | No | unset (`${SERVER_URL}/api/mcp-connections/oauth/callback`) | Desktop fixed-loopback callback override passed by the Tauri shell (for example `http://127.0.0.1:17421/api/mcp-connections/oauth/callback`), so the redirect URI is stable across launches; unset keeps the `SERVER_URL`-derived web callback. Read via `getEnv()` only. |
| `OAUTH_GOOGLE_AUTH_URL`, `OAUTH_GOOGLE_TOKEN_URL` | No | registry defaults | Google authorization/token endpoint overrides (valid URL). |
| `OAUTH_MICROSOFT_AUTH_URL`, `OAUTH_MICROSOFT_TOKEN_URL` | No | registry defaults | Microsoft endpoint overrides (valid URL). |
| `OAUTH_MICROSOFT_TENANT` | No | `common` (consumption site) | Tenant path segment for the Microsoft v2.0 endpoints — `organizations` or a tenant-id for enterprise deployments. |
| `OAUTH_SLACK_AUTH_URL`, `OAUTH_SLACK_TOKEN_URL` | No | registry defaults | Slack endpoint overrides (valid URL). |
| `GDRIVE_API_BASE_URL` | No | `https://www.googleapis.com` (consumption site) | Google Drive API base URL for the `gdrive_*` connector tools. |
| `GRAPH_API_BASE_URL` | No | `https://graph.microsoft.com` (consumption site) | Microsoft Graph base URL for the `graph_*` connector tools. |
| `GMAIL_API_BASE_URL` | No | `https://gmail.googleapis.com` (consumption site) | Gmail API base URL for the `gmail_*` connector tools. |

#### Storage provider keys (SystemConfig ENV tier — not Zod schema keys)

Documented in the `[server]` section of `.env.example` but deliberately **outside** the server Zod schema: these keys are read through `getSetting`'s generic ENV tier and are admin-editable in the Settings UI (`STORAGE_PROVIDER`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` are all `configKeySchema` keys). Resolution per org: `tenant > global > ENV > default`.

| Variable | Default | Description |
|---|---|---|
| `STORAGE_PROVIDER` | `localfs` | `localfs` (default, byte-compatible with the pre-Phase-184 fs behavior) or `s3` (S3-compatible: AWS/MinIO/R2/Wasabi). |
| `S3_ENDPOINT` | empty | Empty = AWS-native signing; set for MinIO/R2/Wasabi (enables `forcePathStyle` + `WHEN_REQUIRED` checksums). |
| `S3_BUCKET` | empty | Required fail-loud when `STORAGE_PROVIDER=s3` (`storageProvider.ts` throws a named error at resolve time). |
| `S3_REGION` | `us-east-1` sentinel | Fine for MinIO. |
| `S3_ACCESS_KEY_ID` | empty | Required fail-loud when `STORAGE_PROVIDER=s3`. |
| `S3_SECRET_ACCESS_KEY` | empty | Required fail-loud when `STORAGE_PROVIDER=s3`. |

### `[collector]` — ingest pipeline :3210

The collector schema has 18 keys. It reads the shared keys above (`COLLECTOR_PORT`, `COLLECTOR_HOST`, `COLLECTOR_URL`, `SERVER_URL`, `EMBEDDING_*`, `VECTOR_DB_*`, `MILVUS_URL`, `OLLAMA_BASE_URL`, `OLLAMA_KEEP_ALIVE`, `COLLECTOR_SECRET`, `MAX_UPLOAD_SIZE_MB`) plus `LOG_LEVEL` (read raw by its logger at module load, not a schema key), and:

| Variable | Required | Default | Description |
|---|---|---|---|
| `STORAGE_PATH` | No | `./storage` | Document storage root for ingested sources. |
| `RERANKER_MODEL` | No | `Xenova/bge-reranker-base` | ONNX-quantized community reranker (loads via `@huggingface/transformers`). |
| `RERANKER_CACHE_DIR` | No | `RERANKER_CACHE_DIR` > `HF_CACHE_DIR` > HF default | Cache-dir override for the reranker model. |

### `[widget]` — embeddable service :3211

The widget reads exactly **6** schema keys: `NODE_ENV`, `WIDGET_PORT`, `SERVER_URL`, `WIDGET_API_KEY` (required), `LOG_LEVEL` (plain string, not the server enum), and `REDIS_URL`. All are defined in the shared section above; the `.env.example` lists them in the `[widget]` section for discoverability.

## Raw-read keys (outside the Zod schemas)

A small set of keys is deliberately read raw from `process.env` and is **not** part of any package schema. Most are documented as pointer comments at the bottom of `.env.example`; the frontend-only `SSR_API_ORIGIN` is declared in the frontend image and compose files instead. The raw-read sets are pinned by the per-package `rawEnvReads.test.ts` suites (the collector's `RAW_ENV_EXCEPTIONS` set covers `HF_ALLOW_REMOTE_MODELS`, `HF_CACHE_DIR`, `XENOVA_CACHE_DIR`, `OPENAI_API_KEY`; the server's covers its own raw-reader and test-mock gates) — each suite fails if one of its keys is absorbed into that package's Zod schema:

| Variable | Applies to | Purpose |
|---|---|---|
| `LEGACY_PREVIOUS_ENCRYPTION_KEYS` | server | Comma-separated base64 key-chain tail used to decrypt old ciphertexts during `ENCRYPTION_KEY` rotation. See `docs/ENCRYPTION_KEY_ROTATION.md`. |
| `E2E_RUN` | server | Set to `1` by Playwright (`playwright.config.ts`) to skip the auth, general-API and password-reset rate limiters during E2E runs. Honored only when `NODE_ENV !== "production"`; a production boot with `E2E_RUN=1` refuses to start (fail-loud — never a silent weakening). |
| `HF_CACHE_DIR` / `XENOVA_CACHE_DIR` | collector | Hugging Face / Xenova model cache directories. **Air-gap landmine:** never leave them inside `node_modules` — `pnpm install` wipes the `@huggingface/transformers` cache contents. Point them at a persistent path outside `node_modules`. |
| `HF_ALLOW_REMOTE_MODELS` | collector | Remote model-download gate for the local/reranker providers (`false` closes it for air-gapped deployments with a pre-seeded cache; anything other than the exact string `false` keeps it open). The compose collector interpolates it with a `true` fallback (`HF_ALLOW_REMOTE_MODELS=${HF_ALLOW_REMOTE_MODELS:-true}`), so a compose air-gap deployment must set `false` explicitly. |
| `OPENAI_API_KEY` | collector (raw only) | Dual-path channel: it *is* a server schema key (documented in the `[server]` LLM section), but on the collector it is raw-only (used by `embeddings.ts`). |
| `SSR_API_ORIGIN` | frontend (SSR, raw only) | Origin the Nitro SSR process uses for the one fetch it makes per document request: `GET /api/auth/auth-config` (Phase 256, LANG-04), so the first paint is already in the effective language. Fallback `http://127.0.0.1:3000` (used when the variable is unset); the frontend image declares `ENV SSR_API_ORIGIN=http://127.0.0.1:3000` (all-in-one image: server and SSR in the same container) and both compose files override it with `http://server:3000` (`SSR_API_ORIGIN=${SSR_API_ORIGIN:-http://server:3000}`) for the split stack — an internal URL, **not** a secret, so the frontend container never sees the root `.env`; in production a missing value produces a one-time warning. The fetch has a short TTL cache, a ~300 ms timeout, a last-good snapshot and, when the origin is absent or unreachable, a fail-open to all 8 languages with `it` — the language never turns into a 500/503. Not a Zod key and not a server setting: do not add it to the server's schema/`.env` surface. |

Note: `STORAGE_PROVIDER` / `S3_*` are a related-but-different class — they are not Zod schema keys either, but they *are* DB-backed `configKeySchema` keys with a generic ENV tier (see the storage-provider table above), so they do not belong to this raw-only set.

`ALLOW_PLACEHOLDER_SECRETS` is another raw read, but not a configuration value: the server and collector Zod schemas consult `process.env.ALLOW_PLACEHOLDER_SECRETS` inside the shared placeholder guard for `JWT_SECRET` / `COLLECTOR_SECRET`. It is not a schema key and is deliberately absent from both `rawEnvReads.test.ts` sentinel sets; it is a development-only escape hatch (`1` plus `NODE_ENV` explicitly `development` or `test`), documented at the top of `.env.example`.

`GSD_TEST_MOCK_PLUGIN` is also in the server's sentinel set but is **not a configuration key**: the production env-var seam was removed, and the constant exists only so the suite can assert the variable is a no-op (setting it changes nothing).

## DB-backed system settings (Settings UI)

Beyond env vars, admins configure **115** settings keys at runtime through the Settings UI (`PUT /api/system/settings` is admin-only; `GET` is open to any authenticated user but returns only the `NON_ADMIN_SETTINGS_READ_KEYS` whitelist with `readOnly` forced — the org-scoped branch is the one that 403s). The canonical key list is the `configKeySchema` enum in `packages/shared/src/schemas/config.schema.ts` (LLM, embedding, vector DB, storage provider + S3, agent watchdogs, branding, DLP, feature flags, OCR enable/engine/language/prompt, synthesis, upload drafts, retention, generated-image retention/quota, RAG reranker, auto title/tags, web search, quota/cost presets, SMTP, and more). Fallback values for the keys that define one live in `CONFIG_DEFAULTS` (`packages/shared/src/constants/permissions.ts`) and are seeded into the DB on first boot; a key without a default resolves to the empty string until an admin writes it.

### Admin privacy mode (Phase 277, RBAC-03)

`ADMIN_PRIVACY_MODE` controls how admins see content owned by other users. It is one instance-wide mode (no per-organization override) and resolves per request as **DB > ENV > default** through `readAdminPrivacyMode`; the stored/seeded value is the empty-string sentinel, which maps to `explicit`, and an unknown or unreadable value also fails closed to `explicit` with a warning. No restart is needed — changes take effect on the next request.

| Key | Default | Meaning |
|---|---|---|
| `ADMIN_PRIVACY_MODE` | `""` → `explicit` | `full` = legacy admin bypass over workspace/chat/document grants. `explicit` = admins see only owned or explicitly granted workspaces, and an audited, revocable `viewer` break-glass grant is available. `none` = same visibility as `explicit`, but break-glass is disabled (endpoints answer `403`, no self-grant is possible); existing grants remain valid. |

The **sole write path** is the admin-only global route `PUT /api/system/settings/admin-privacy` with the strict body `{ mode }` (`full` | `explicit` | `none`). The key is global-only: an `organizationId` in the query string or body is rejected with `400`. The generic bulk `PUT /api/system/settings` rejects `ADMIN_PRIVACY_MODE` at the schema boundary and again in the service. `GET /api/system/settings` exposes the key to admins only (non-admins do not see it). Each write invalidates the config cache and emits a `system_config` `config.updated` audit event carrying the key name only — never the value.

### Selectable DLP analysis model (Phase 280, DLP-01)

`DLP_MODEL` chooses the dedicated provider/model for the document DLP LLM NER pass. It is one global setting (no per-organization override), resolved independently of the chat model chain as **DB > ENV > default** through `getSetting`; the stored/seeded value is the empty-string sentinel, which selects the **automatic** local Ollama default. No restart is needed — resolution happens per document scan.

| Key | Default | Meaning |
|---|---|---|
| `DLP_MODEL` | `""` → automatic local Ollama | `""` = automatic: the first enabled local Ollama model (deterministic order: `isDefault` first, then name), never a cloud/remote-URL/non-Ollama target; when no local Ollama model exists, NER is skipped and the deterministic tiers continue. An explicit value is strict JSON `{ providerId, model, allowCloud }` resolved exactly against the enabled non-image provider and its enabled/available non-image/OCR/embedding model; an unresolvable explicit target skips NER (fail-closed). Local selections normalize `allowCloud` to `false`; a cloud target (non-Ollama provider, an Ollama `:cloud` model, or a non-local `baseUrl`) stores `allowCloud: true` only after explicit admin opt-in. |

The **sole write path** is the admin-only global route `PUT /api/system/settings/dlp-model` with the strict body `{ providerId, model, allowCloud }` (`providerId` and `model` both empty = automatic, both set = explicit) validated with `safeParse`; unknown keys, a body `organizationId` and an `organizationId` query param are rejected with `400`. An unresolvable target answers `400 dlp_model_unresolvable`; a cloud target without `allowCloud: true` answers `400 cloud_opt_in_required` — neither writes anything. `GET /api/system/settings/dlp-model` returns the normalized setting, the resolved target with its server-computed `cloud` flag, the runtime `egressBlocked` flag and the selectable options; both routes are `requireAdmin`-gated. The generic bulk `PUT /api/system/settings` rejects `DLP_MODEL` at the schema boundary (`bulkSetConfigSchema`) and again in the service (defence in depth). Each write invalidates the config cache and emits a `system_config` `config.updated` audit event carrying the key name only — never the value. `NETWORK_EGRESS_BLOCKED` is a runtime gate only: a cloud save is accepted (its echo reports `egressBlocked: true`) but every cloud NER call is skipped with no provider call and no privacy-ledger row, while local Ollama NER keeps running. Source: `packages/shared/src/schemas/dlpModel.schema.ts`, `packages/server/src/services/dlpModelService.ts`, `packages/server/src/routes/settings.ts`.

### Chat DLP — DLP_ENABLED (Phase 291, DLP-02)

`DLP_ENABLED` toggles chat and document DLP masking/scanning. It is one global setting (no per-organization override) with default `"true"`, seeded from `CONFIG_DEFAULTS`. The persisted/seeded global DB row is the source of truth: the non-empty default shadows any `process.env.DLP_ENABLED` value, so this is a DB-row setting rather than an ENV-overridable one (no ENV override is promised) — same as `SHOW_SERVER_ERRORS`. One caveat of the global `getSetting` resolution (`dbValue || (hasEnvOverride ? envValue : "")`): an explicitly stored **empty** row value falls through to a non-empty `process.env.DLP_ENABLED` when one is set, so in that exact case the ENV value applies; with no ENV override it resolves to the empty string (which the truth table maps to `false`).

The boolean truth table lives in one shared pure function, `resolveDlpEnabledValue` (`packages/shared/src/schemas/config.schema.ts`), mirroring `parseEnvBoolean` / `resolveShowServerErrors`: after trim and lowercase it is `false` only for `false`, `0`, `no`, `off` or the empty string (absent/null is also `false`); every other non-empty value — including `1`, `yes`, `on`, `TRUE` and arbitrary garbage — is `true`. It fails safe toward enabled/masking: an unknown spelling can never silently disable DLP.

The server reads the key through the single async wrapper `isDlpEnabled()` (`packages/server/src/services/dlpEnabledService.ts`), which reads `getSetting("DLP_ENABLED")` and applies the shared truth table. A turn may consult the key several times — the chat route, the DLP plugin inlet/outlet (`filters/plugins/dlp.ts`) and the message edit route (`routes/chatCrud.ts`) — always through the same resolver. Every consumer goes through it — chat stream and non-streaming turns, the DLP plugin inlet/outlet, the message edit route, chat secret access and reveal gating, chat import (`chatImportService.ts`) and connector chat (`connectorChatService.ts`) — with no inline `=== "true"` comparison left; the settings panel reads the same shared function. A config read failure fails safe to enabled and logs metadata-only (`code=dlp.enabled_read class=…`, never the value or error message). The chat-secret reveal gate (`chatSecretAccessService.isDlpEnabledForChatSecrets`) instead uses the strict variant `isDlpEnabledStrict()`, which lets a read failure propagate so reveal and revealability deny (`false` / `500`) rather than treating an unknown value as enabled. No new settings key is added: the DB-backed key count stays **115**. Source: `packages/shared/src/schemas/config.schema.ts`, `packages/server/src/services/dlpEnabledService.ts`.

| Key | Default | Meaning |
|---|---|---|
| `DLP_ENABLED` | `"true"` | Shared truth table: `false` only for `false`/`0`/`no`/`off`/empty after trim+lowercase; any other non-empty value is `true` (fail-safe toward masking). The DB row is the source of truth; an unreadable config fails safe to enabled (fail closed for chat-secret reveal). |

### Chat diagnostics — SHOW_SERVER_ERRORS (Phase 290, DIAG-01)

`SHOW_SERVER_ERRORS` is an instance-global, admin-only flag that opts the signed-in chat into showing a classified, sanitized server error (a stable `code` plus a fixed `detail`) instead of the generic failure message. It is **global-only** (no per-organization or per-workspace override) and **default off** (`CONFIG_DEFAULTS` seeds the non-empty string `"false"`). The persisted/seeded global row is the source of truth: the non-empty default shadows any `process.env.SHOW_SERVER_ERRORS` value, so this is a DB-row setting rather than an ENV-overridable one (no ENV override is promised). It is **not a client toggle**: the server reads the key once per chat request through the single resolver `isShowServerErrorsEnabled()` / `resolveShowServerErrors`, applying the shared boolean truth table mirrored from `parseEnvBoolean` — `false` only for `false`, `0`, `no`, `off` or the empty string after trim and lowercase (absent/null also `false`); any other value is `true`. `GET /api/system/settings` exposes the key to admins only (non-admins do not see it).

| Key | Default | Meaning |
|---|---|---|
| `SHOW_SERVER_ERRORS` | `"false"` | `true` = signed-in, non-widget chat responses add top-level `code` and `detail` to SSE `error` events and pre-SSE chat HTTP error bodies; `false` = the legacy generic payload stays byte-identical. The widget always receives the generic message, and chat error details are never persisted. |

The **sole write path** is the admin-only global route `PUT /api/system/settings/server-errors` with the strict body `{ enabled: boolean }` (`safeParse`); a body or query `organizationId` is rejected with `400`. The generic bulk `PUT /api/system/settings` rejects `SHOW_SERVER_ERRORS` at the schema boundary (`bulkSetConfigSchema`) and again in the service (defence in depth). Each write persists the global row as `"true"`/`"false"`, invalidates the config cache and emits a `system_config` `config.updated` audit event carrying the key name only — never the value.

Behavior matrix:

- **Setting on, signed-in non-widget chat**: a classified/sanitized error is returned — a closed-enum `code` plus a fixed, human-readable `detail` (never the provider message, raw exception text, URL, token, header or upstream body).
- **Setting off (default)**: the generic message; the payload is byte-identical to the pre-290 contract.
- **Widget requests** (`x-widget-id` / internal widget proxy): always the generic message, regardless of the setting; the setting is not even read for widget requests.
- **No persistence**: `code`/`detail` are live-only for the session — they are never written into chat message content or metadata, exports, full-text search or audit, and a reload of a failed turn shows the generic message again.

The closed chat error codes are `provider_unreachable`, `provider_auth_failed`, `model_not_found`, `quota`, `timeout`, `tool_loop`, `dlp_blocked`, `attachment_not_ready`, `skill_not_found`, `invalid_request` and `internal_error`. The structured `QuotaError` payload and the legacy `error` string remain unchanged in every case. Source: `packages/shared/src/schemas/config.schema.ts`, `packages/server/src/services/systemConfigService.ts`, `packages/server/src/services/chatErrorClassifier.ts`, `packages/server/src/routes/settings.ts`.

### Generated-image retention and quota (Phase 264)

Two instance-global (`D-11`) keys control generated-image retention and the per-workspace byte wall. They resolve through the global `getSetting` path, where a stored global row (or its seeded `CONFIG_DEFAULTS` value) wins and the ENV tier is consulted only when that resolves empty (`getDbValue` folds the defaults in). The ENV read uses the literal lowercase key — `process.env["image_retention_days"]` / `process.env["image_quota_mb"]`, not an uppercase name — so `image_retention_days` can be overridden from ENV (its default is the `""` empty sentinel), while `image_quota_mb`'s seeded `"1024"` default is truthy and short-circuits the ENV tier, making an ENV override of that key ineffective. Their **sole write path** is the dedicated `PUT /api/system/settings/images` route — the generic bulk `PUT /api/system/settings` rejects both keys at the schema boundary (`bulkSetConfigSchema`) and again in the service (defence in depth). The dedicated body is the whole pair `{ retentionDays: number | null, quotaMb: number | null }`; `null` writes the empty sentinel (a row is never deleted). Source: `packages/shared/src/schemas/config.schema.ts`, `packages/shared/src/constants/permissions.ts`, `packages/server/src/services/images/imageQuotaService.ts`.

| Key | Default | Meaning |
|---|---|---|
| `image_retention_days` | `""` → **OFF** (keep indefinitely) | Generated-image retention in days, the same empty-string sentinel as `chat_message_retention_days`. Empty means off; no image is swept. |
| `image_quota_mb` | `1024` (1 GiB per workspace) | Per-workspace generated-image byte cap in MB (`MB × 1024 × 1024`). Usage is the integer sum of `sizeBytes` over the workspace's non-deleted rows. An explicit `""`/`0` stored by the admin means **unlimited** and stays distinct from the unset default (an unset key resolves the seeded `1024`). Exceeding it emits `image.quota_exceeded` at submit or persist. |


Behavioral rules (verified in `systemConfigService.ts` and `routes/settings.ts`):

- `PUT /api/system/settings` returns `{ updated, rejected }` — partial success is normal; the frontend refetches after save. A request that lists the same config key twice is rejected with 400 before any write (`bulkSetConfigSchema` duplicates guard); its additive `message` field names the duplicated key.
- An `organizationId` that does not resolve to a live organization is rejected with 400 `Organization not found` on both the GET and PUT routes, so a uuid-shaped unknown tenant never surfaces as a driver-level 500.
- Rejected keys include: keys not in `configKeySchema`, `ALWAYS_READONLY` infra keys, `chat_message_retention_days` (it has a dedicated write route in `routes/chatRetention.ts` enforcing data-loss confirmation), `INSTANCE_LICENSE` (dedicated route `PUT /api/license/instance`, which verifies before persisting and encrypts the JWT), `UI_LANGUAGES_ENABLED` / `UI_DEFAULT_LANGUAGE` (dedicated route `PUT /api/system/settings/languages`, rejected at the bulk-schema boundary), `AVATAR_MAX_SIZE_KB` (dedicated route `PUT /api/system/settings/avatar-cap`, rejected at the bulk-schema boundary and again in the service), `image_retention_days` / `image_quota_mb` (dedicated route `PUT /api/system/settings/images`, rejected at the bulk-schema boundary and again in the service), `ADMIN_PRIVACY_MODE` (dedicated route `PUT /api/system/settings/admin-privacy`, rejected at the bulk-schema boundary and again in the service), `DLP_MODEL` (dedicated route `PUT /api/system/settings/dlp-model`, rejected at the bulk-schema boundary and again in the service), `SHOW_SERVER_ERRORS` (dedicated route `PUT /api/system/settings/server-errors`, rejected at the bulk-schema boundary and again in the service), and `BRANDING_*` keys when no Enterprise plugin is loaded (the config-key-validator hook rejects them when the plugin registers a validator; community builds reject unconditionally).
- When Redis is configured, changed keys invalidate the `config:{key}` cache so other instances see the new value immediately (5-minute TTL as secondary expiry). Per-service caches are separate: the DLP-pattern and widget-origin caches use the `cache:invalidate` pub/sub bus described under `REDIS_URL` (topic-only payloads; their 5-minute / 60-second TTLs remain the fallback).

### Promoted runtime settings (Phase 282, CFG-03)

Twelve runtime-normal keys previously read env-only are promoted to `SystemConfig` (`configKeySchema`) and the admin Settings UI (`parametri-runtime` section). They resolve as **DB > ENV > default** through `getSetting`: each key seeds `CONFIG_DEFAULTS` with the empty-string sentinel, so an empty stored value keeps the `process.env` tier reachable until an admin writes a concrete value. They are **global-only** — an `organizationId`-scoped write is rejected (key-name-only warning, no row written) — and the sole write path is the generic admin bulk `PUT /api/system/settings`, which validates with the shared per-key validators (`packages/shared/src/schemas/runtimeSettings.schema.ts`). All twelve remain declared in the server env schema for boot validation.

| Key | Shared default | Validator / semantics |
|---|---|---|
| `LLM_TIMEOUT` | `0` | Non-negative number, capped at `2147483647` (Node's 32-bit timer limit); `0` = no timeout. |
| `CHAT_MAX_CONCURRENT_PER_USER` | `5` | Integer `1..1000` (concurrent chat requests per user). |
| `OCR_TIMEOUT` | `600000` | Non-negative number (ms, 10 min), capped at `2147483647`. |
| `OCR_NUM_PREDICT` | `8192` | Integer `256..1048576` (max output tokens). |
| `OCR_NUM_CTX` | `0` | Integer `0..1048576`; `0` = registry `contextWindow` fallback. |
| `PRIVACY_LEDGER_RETENTION_DAYS` | `30` | Integer `0..36500`; `0` = never prune. |
| `COLLECTOR_INGEST_TIMEOUT_MS` | `""` (unset → no cap) | Integer `0..2147483647`; empty or `0` = no wait cap. |
| `WIKI_EMBED_TIMEOUT_MS` | `1800000` | Integer `0..2147483647`; `0` = no cap. |
| `CONNECTOR_POLL_INTERVAL_MS` | `3000` | Integer `100..3600000` (100 ms floor, 1 h cap). |
| `ALLOW_WEB_SEARCH` | `false` | `true`/`false`/`1`/`0`/`yes`/`no`/`on`/`off`; invalid values fall back to the default. |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api` | Valid URL; invalid values fall back to the default. |
| `OPENROUTER_MODEL` | `""` | Trimmed string; empty falls back to the model chain. |

Consumers read the keys through `packages/server/src/services/runtimeSettingsService.ts`, which awaits `getSetting(key)` and feeds the raw string through the matching shared resolver; an invalid non-empty stored or env value is logged by key name only and resolves to the documented default. Numeric upper bounds keep out values Node's timers silently clamp to 1 ms (`> 2147483647`) or that break `Date` arithmetic; the shared resolvers also clamp overflow values for direct callers.

## Environment editor (.env)

Phase 282 (CFG-01) adds a host-native `.env` editor behind the admin settings API (`GET`/`PUT /api/system/env`) and the `configurazione-env` admin section. The server is the authority on every request: deployment mode and editor availability are recomputed server-side from process env and filesystem probes, never from a request field.

### Deployment detection

Deterministic order **desktop > coolify > docker > host-native**:

1. **`desktop`** — `SIM_DESKTOP=1`. The Tauri shell passes this marker to both the server sidecar and the Nitro process (the collector stays free of it).
2. **`coolify`** — any environment variable prefixed `COOLIFY_` (for example `COOLIFY_FQDN`, `COOLIFY_URL`, `COOLIFY_RESOURCE_UUID`, `COOLIFY_CONTAINER_NAME`).
3. **`docker`** — `/.dockerenv` or `/.containerenv` present, or `/proc/self/cgroup` (fallback `/proc/1/cgroup`) contains `docker`, `containerd`, `kubepods` or `podman`.
4. **`host-native`** — otherwise (a checkout with the `pnpm-workspace.yaml` root marker).

Detection never throws: an unreadable or absent marker counts as not present.

### Editor availability matrix

| Deployment | Writable | Reason when unavailable |
|---|---|---|
| `host-native` | Only when the `pnpm-workspace.yaml` root marker resolves, the root `.env` exists as a regular readable/writable file (not a symlink), and access succeeds. The UI never creates a missing `.env`. | `no_root_marker`, `no_env_file`, `env_symlink`, `not_writable` |
| `docker` | No | `container_deployment` (env comes from compose; the container filesystem is not the source of truth) |
| `coolify` | No | `coolify_deployment` (env is managed in the Coolify UI) |
| `desktop` | No | `desktop_packaged` (packaged layout has no root `.env`; secrets live in the OS keyring) |

The masked read stays available in host-native even when the editor is not writable (`entries` show only what is configured); a write is refused with `403 env_editor_unavailable`. Outside host-native (or on a symlink) `GET` returns `entries: []` and never reads or creates the root `.env`.

### Key classification and editable allowlist

Every one of the **162** keys documented in root `.env.example` has exactly one class (`packages/shared/src/schemas/envEditor.schema.ts`). Classification precedence is: **editable allowlist → six always-readonly keys → `configKeySchema` membership → readonly**. Counts: **26 editable / 59 system-config / 77 readonly**.

- **`editable`** — non-secret, env-only keys writable from the host-native editor (each has a per-key Zod validator). The exact 26-key allowlist: `LOG_LEVEL`, `OLLAMA_KEEP_ALIVE`, `OCR_MODEL`, `RERANKER_MODEL`, `WEBSTUDIO_ROOT_DIR`, `WEBSTUDIO_PREVIEW_PORT_RANGE`, `WEBSTUDIO_MAX_CONCURRENT_PREVIEWS`, `WEBSTUDIO_PREVIEW_IDLE_TTL_MS`, `WEBSTUDIO_CHAT_LOCALE`, `OLLAMA_CONTAINER_NAME`, `GDRIVE_API_BASE_URL`, `GRAPH_API_BASE_URL`, `GMAIL_API_BASE_URL`, `TELEGRAM_API_URL`, `DISCORD_API_URL`, `DISCORD_GATEWAY_URL`, `SLACK_API_URL`, `WHATSAPP_API_URL`, `OAUTH_SLACK_AUTH_URL`, `OAUTH_SLACK_TOKEN_URL`, `OAUTH_GOOGLE_AUTH_URL`, `OAUTH_GOOGLE_TOKEN_URL`, `OAUTH_MICROSOFT_AUTH_URL`, `OAUTH_MICROSOFT_TOKEN_URL`, `OAUTH_MICROSOFT_TENANT`, `MCP_OAUTH_REDIRECT_URI`.
- **`system-config`** — keys already in `configKeySchema` and managed from Settings (DB > ENV); not writable from the `.env` editor because the DB row would win silently.
- **`readonly`** — bootstrap secrets, provider/OAuth/LDAP/OIDC/SCIM/MCP/VAPID credentials, infrastructure/topology keys, seed values and security/air-gap switches. There is no break-glass write path in this phase; the operator edits the file on disk. The six **always-readonly** infra keys are `JWT_SECRET`, `DATABASE_URL`, `SERVER_PORT`, `COLLECTOR_PORT`, `SERVER_URL`, `COLLECTOR_URL` — classified `readonly` even though they sit in `configKeySchema`.

### Masked read and atomic write

- **Masked read (`GET /api/system/env`)** — response `{ deployment: { mode, supervision }, editor: { writable, reason?, fileName? }, entries: [{ key, class, configured, masked? }] }`. No value ever leaves the server (even for non-secret keys): `configured` is presence only and `masked` is the fixed `********` string when configured, with no length, prefix or suffix (no oracle). `fileName` is the basename `.env` only.
- **Atomic write (`PUT /api/system/env`)** — strict body `{ updates: Record<string, string> }` with at least one key. Unknown or non-editable keys answer `400 env_key_not_editable`, invalid values `400 env_value_invalid` (key names only in `details`), duplicated active keys `400 env_duplicate_key`, and a non-writable deployment `403 env_editor_unavailable`. The writer re-reads the root `.env` and rewrites line by line, preserving comments, blank lines, order, the `export ` prefix, CRLF/LF and trailing-newline state; missing keys are appended sorted. Newline, CR, NUL and `${` are rejected in every value; the serializer quotes only when required and refuses values that cannot round-trip.
- **Backup and atomicity** — before replacement the current bytes are copied to `.env.bak.<YYYYMMDDTHHMMSSZ>` (same directory, mode `0600`, collision suffix, newest 5 retained). The replacement is a temp file `.env.tmp.<random>` in the same directory opened with `0600` and `O_EXCL | O_NOFOLLOW`, written, `fsync`ed, then atomically `rename`d over `.env` (with best-effort directory fsync). Any pre-rename failure leaves the original `.env` untouched and removes the temp file. A symlink or non-regular `.env` is refused, and an in-process mutex serializes concurrent writes.
- **Audit and restart** — a successful write records the `system_config` `config.env_updated` audit event with sorted **key names only** (never values) and returns `200 { updated, backupCreated, restartRequired: true }`. Changing the file on disk does not change the running process, so the UI marks the change as requiring a restart. `.gitignore` ignores `.env.bak.*` and `.env.tmp.*` alongside the existing `.env` rules.

## Fail-loud behavior and diagnostics

Each package's `getEnv()` validates the merged environment once (cached) with `safeParse` and, on failure:

1. Logs an error naming the resolved `.env` absolute path (`Expected .env at:`), the missing required key names, and the Zod field errors — key names only, never secret values.
2. Exits with `process.exit(1)`.

Summary of hard requirements per package:

| Package | Required keys | Additional runtime enforcement |
|---|---|---|
| server | `JWT_SECRET`, `COLLECTOR_SECRET` | `ENCRYPTION_KEY` required when `NODE_ENV=production` (the Docker entrypoint provisions and persists it if absent); `API_KEY_HMAC_SECRET` required at boot whenever `WIDGET_API_KEY` is set (boot-time widget-key seeding signs with it and aborts the process when it is missing or not 32 base64 bytes) and required at first API-key use otherwise (500, not 401 — a 401 would mask the misconfiguration as a spoofing vector); auto-provisioned by the production entrypoint; `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` required when `STORAGE_PROVIDER=s3` |
| collector | `COLLECTOR_SECRET` | — |
| widget | `WIDGET_API_KEY` | — |

## Per-environment overrides

- **Precedence channel:** to override any `.env` value for a single process (CI, systemd, compose), set a real environment variable — `process.env` always wins and is never overwritten by the file.
- **Docker Compose:** `docker/docker-compose.yml` passes `env_file: ../.env` (`required: false` — the stack boots with image defaults if the file is absent) to all three services, and sets its own container-network values (`postgres:5432`, `http://server:3000`, `redis://redis:6379`) in the `environment:` blocks, which win over `env_file`. Those blocks also interpolate a number of application keys as `${VAR:-fallback}` (resolved from the shell, or from the root `.env` when compose is invoked with `--env-file .env`), so the resolved value — not the `env_file` one — reaches the container. Notable fallbacks: `JWT_SECRET` and `COLLECTOR_SECRET` to `change-me-in-production`, `WIDGET_API_KEY` to `sk-default-widget-key`, `WEBSTUDIO_PREVIEW_TOKEN_SECRET` to `dev-webstudio-preview-secret-change-me`, and the collector's `HF_ALLOW_REMOTE_MODELS` to `true`. `JWT_SECRET` and `COLLECTOR_SECRET` remain interpolated as those defaults, but the service **refuses the placeholder at boot** whenever `NODE_ENV=production` (the error names the key, never the value), so production must override them; `ALLOW_PLACEHOLDER_SECRETS=1` is a development-only override, honoured only when `NODE_ENV` is explicitly `development` or `test` (fail-closed: an unset `NODE_ENV` or `production` refuses the placeholder). Set these explicitly for production / air-gap deployments. Do **not** redeclare `LICENSE_KEY` or `ENCRYPTION_KEY` as `${VAR:-}` interpolations in compose `environment:` — shell interpolation resolves to an empty string and silently overrides the `env_file` value (downgrading to Community / disabling at-rest encryption). See the guard comments in `docker-compose.yml`. **`ALLOW_REGISTRATION` deploy pins (D-03):** `docker/docker-compose.yml` and `docker/docker-compose.coolify.yml` pass `ALLOW_REGISTRATION=${ALLOW_REGISTRATION:-false}` — a default that still makes the variable *present* in the container (so it wins over the DB toggle under the ENV-first resolver) unless an explicit deployment value overrides it; it is **not** a literal hard pin. To use the **Settings → Mail e registrazione** switch, the operator removes that interpolation line from the compose `environment:` block. The literal `ALLOW_REGISTRATION=false` forms in `docker/Dockerfile`, `.env.example` and `templates/compose/simmetric-chat.yaml` are the hard pins.
- **Production:** set `NODE_ENV=production`, provide `ENCRYPTION_KEY` (hard requirement), and override `SEED_ADMIN_PASSWORD` / `SEED_BOOTSTRAP_ADMIN` to avoid shipping the well-known bootstrap credential (a production install refuses to create the admin from the default literal).
- **Tests:** server unit tests load the tracked `packages/server/.env.test` first (via the `setupEnv.ts` jest `setupFiles` helper) and mock the DB. The package's `loadRootEnv()` call still runs at import, but it is fill-only and never overwrites keys already present, so `.env.test` (plus its per-test fallbacks and module mocks) wins; the root `.env` can still supply any key the test env leaves unset. The E2E Enterprise `LICENSE_KEY` comes from the gitignored root `.env`; `.env.test` carries only a test-signed license token for the license smoke path.
- **Tauri desktop:** the packaged layout has no `pnpm-workspace.yaml` marker, so `loadRootEnv()` is a graceful no-op and configuration arrives through real environment variables supplied by the shell (`src-tauri/src/sidecars.rs`, `src-tauri/src/secrets.rs`). All three sidecars share `NODE_ENV=production`, loopback bind hosts (`SERVER_HOST=127.0.0.1`, `COLLECTOR_HOST=127.0.0.1`, `NITRO_HOST=127.0.0.1`), per-launch ports and origins (`SERVER_PORT`, `COLLECTOR_PORT`, `NITRO_PORT`, `SERVER_URL` = the Nitro origin, `COLLECTOR_URL`), `OLLAMA_BASE_URL=http://127.0.0.1:11434`, the fixed-loopback `MCP_OAUTH_REDIRECT_URI`, `API_PROXY_ORIGIN` (the loopback API target Nitro proxies `/api` to), `SIM_INSTANCE_NONCE` (the loopback readiness handshake), `RRF_NATIVE_PATH` and `OCR_TESSDATA_PATH` (bundled artifacts), and an offline model cache (`HF_CACHE_DIR` / `RERANKER_CACHE_DIR` pointing at a writable dir seeded from the bundled `runtime/models`, `HF_ALLOW_REMOTE_MODELS=false`). Scoping is per sidecar: the collector gets `COLLECTOR_SECRET`; the server additionally gets the shell-generated secrets (`JWT_SECRET`, `COLLECTOR_SECRET`, `ENCRYPTION_KEY`, `API_KEY_HMAC_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`), `DATABASE_URL`, `SIM_SETUP_TOKEN` (the setup-wizard header token), and any allowlisted OAuth provider client credentials (`GOOGLE_CLIENT_*`, `MICROSOFT_CLIENT_*`, `SLACK_CLIENT_*`) present in the launching environment; the server and Nitro sidecars get `SIM_DESKTOP=1` (the collector never does). A desktop install therefore needs no root `.env` and no pre-set environment variables.

## Tripwires: schema ↔ `.env.example` parity

Three test suites — `packages/server/src/__tests__/envExampleParity.test.ts` (148-key sentinel), `packages/collector/src/__tests__/envExampleParity.test.ts` (18 keys), and `packages/widget/src/__tests__/envExampleParity.test.ts` (6 keys) — fail the moment a Zod schema key loses documentation in the root `.env.example` (active `KEY=` and commented `# KEY=` lines both count). When you add or rename a schema key, update `.env.example` in the same change.

## Related docs

- [`docs/GETTING_STARTED.md`](GETTING_STARTED.md) — first-run setup, including the minimal `.env` secrets.
- [`docs/DEPLOYMENT.md`](DEPLOYMENT.md) — production deployment, Docker, and air-gap guidance.
- [`docs/SEARXNG.md`](SEARXNG.md) — internal SearXNG deployment, secret, admin test, error codes, backup and upgrade runbook.
- [`docs/SCALING.md`](SCALING.md) — Redis-backed horizontal scaling.
- [`docs/ENCRYPTION_KEY_ROTATION.md`](ENCRYPTION_KEY_ROTATION.md) — `ENCRYPTION_KEY` / `LEGACY_PREVIOUS_ENCRYPTION_KEYS` rotation procedure.
- [`docs/ENTERPRISE_PLUGIN.md`](ENTERPRISE_PLUGIN.md) — `LICENSE_KEY` JWT shape and air-gap install.
- [`docs/LDAP.md`](LDAP.md) — per-IdP LDAP connection guides (AD/OpenLDAP/FreeIPA): cert trust, filters, group mapping, reachability, and the fallback semantics for the `LDAP_*` keys above.
- [`docs/QUOTAS.md`](QUOTAS.md) — token quotas + cost-quota engine (Phase 207/216 system-settings keys) + the tier catalog and kind-token metering wall.
- [`docs/PRIVACY_LEDGER.md`](PRIVACY_LEDGER.md) — the online/local request ledger (choke-point, masking, retention, surfaces).

## Model pricing

See [docs/MODEL_COSTS.md](MODEL_COSTS.md) — per-model per-token pricing via the Plugin/Providers settings UI (Phase 203).
