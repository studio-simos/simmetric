<!-- generated-by: gsd-doc-writer -->
# Simmetric Chat

A real Enterprise-grade, Local-First, Privacy-First AI chat Workspace with RAG, RBAC, and Full Air-Gap capability — for teams that need Strict Data Residency, Offline Operations, and Fine-Grained Access Control.

[![Version](https://img.shields.io/badge/version-0.41.0-blue)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D26-green)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-12.30.1-orange)](https://pnpm.io)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

Simmetric Chat pairs a ReAct agent with hybrid RAG search, role-based access control, image generation, and an embeddable chat widget — deployable fully air-gapped with zero cloud dependencies. External website visitors can chat with an AI assistant powered by the platform's RAG knowledge, while internal teams get a full chat workspace with fine-grained permissions.

## Why Simmetric Chat?

- **Privacy-first & air-gap ready** — runs fully offline with Ollama (local LLM), LanceDB (local vector store), and HuggingFace Transformers v4 (local embeddings). Zero cloud dependencies. A DLP filter redacts PII (email, credit cards, API keys, private keys) before it ever leaves your network.
- **Privacy ledger (online vs local, verifiable)** — every LLM call is logged with an explicit **online** (data left the machine; payload DLP-masked) or **local** (metadata only) verdict; every message shows its server-truth badge, the admin gets a filterable ledger with retention, and the widget receives boolean-only verdicts. See [docs/PRIVACY_LEDGER.md](docs/PRIVACY_LEDGER.md).
- **RAG with citations + RBAC** — hybrid vector + PostgreSQL full-text search fused with Reciprocal Rank Fusion (RRF), with source citations and relevance scores in every response. 49 permissions across 16 menu sections (incl. a per-role section-visibility lattice), workspace-level access grants, and IDOR prevention keep knowledge siloed by design.
- **Web search, self-hosted** — the `web_search` agent skill queries a self-hosted SearXNG instance (pinned in both compose files, internal-network only and never published) or a Tavily endpoint, behind the `ALLOW_WEB_SEARCH` hard gate (default OFF). The admin Web search panel ships a `SearXNG (internal)` preset plus a connectivity test with per-code remediation and sanitized failure logs. See [docs/SEARXNG.md](docs/SEARXNG.md).
- **Image generation, air-gap included** — an asynchronous image domain with three engine adapters (OpenAI-compatible, Gemini, and local A1111). Prompts are DLP-masked before any remote send, cost is held and settled per image with online/local provenance in the privacy ledger, and bytes are stored through the tenant-aware storage layer. `NETWORK_EGRESS_BLOCKED` fails every remote engine closed before DNS or HTTP, while A1111 reuses the SSRF guard. The web chat ships a composer and a workspace `/images` gallery with quota and retention controls.
- **Embeddable widget** — iframe/script embeddable chat widgets for external websites, with isolated anonymous sessions, per-widget origin allowlists, rate limiting, layered knowledge-base access, and lead capture. Powered by the same RAG pipeline and agent infrastructure as the internal chat. (Enterprise tier.)
- **Rust WASM core** — one Rust crate (`packages/wasm-core`, wasm-bindgen) built with `pnpm wasm:build` ships the client-side DLP PII pre-filter, 12 structural normalizers, and the RRF fusion core as a same-origin `.wasm` — air-gap safe, with no JS fallback (an explicit `wasm.loadError` state replaces it). The server runs the same RRF core through the `packages/wasm-core-node` napi-rs addon; TS-vs-WASM and TS-vs-native parity suites pin both bindings in CI.
- **Multi-LLM + MCP** — Ollama, OpenAI, Anthropic, and OpenRouter, plus 18 provider presets (Gemini, DeepSeek, Mistral, Kimi/Moonshot, NVIDIA NIM, Qwen, xAI, Z.AI/GLM, MiniMax, LM Studio/llmster, GitHub Copilot, and more) with per-chat model selection, a dedicated model-picker page, side-by-side model comparison (Ctrl/Cmd+Shift+M), and graceful fallback. Bidirectional MCP: expose RAG to IDEs, or connect external MCP servers as agent skills via the category-grouped marketplace, which reports availability states and supports per-connection OAuth client credentials (write-only, encrypted at rest).

## Features at a glance

- **Hybrid RAG** — vector + PostgreSQL FTS (RRF), source citations, document upload (PDF/MD/CSV/DOCX/XLSX/PPTX, YouTube transcripts), up to 5 documents attached per chat message (persistent until removed), and PNG/JPEG/WEBP/TIFF images ingested as OCR-to-text rather than embedded directly
- **ReAct agent** — reason-then-act orchestrator with built-in skills (`rag_search`, `memory_search`, `web_search`, `workspace_memory`, `document_temp_process`, `wiki_query`, `wiki_write`) and pluggable MCP tools
- **Web search** — the `web_search` skill backed by self-hosted SearXNG (or Tavily), off by default behind `ALLOW_WEB_SEARCH`; admin connectivity test with closed error-code taxonomy and sanitized diagnostics
- **MCP marketplace** — category-grouped catalog with honest availability states (`available`, `partner_gated`, `self_hosted`, `unavailable`), per-connection OAuth client credentials, and typed connection diagnostics with reconnect
- **Usage & cost quotas** — per-user/group token quotas with an hourly reset sweep, a hold-and-settle cost-quota engine (`QuotaBalance`/`QuotaHold`) settling €-in-cents at the usage seam, a named-plan tier catalog (`QUOTA_COST_TIERS`), and a kind-based token metering wall (reserve-before-call, exact true-up at settle); per-model cost accounting with per-currency cost endpoints
- **Chat connectors** — inbound chat channels: Telegram (webhook/polling), Discord (Gateway), Slack (Events API + HMAC verify), WhatsApp Cloud API — the four platform adapters are in-tree in the community build behind the shared `PlatformAdapter` contract, configured through the admin API
- **RBAC** — 49 permissions, 16 menu sections, workspace + project access grants, IDOR prevention
- **Embeddable widget** — iframe/script embed, per-widget origin allowlists, isolated sessions, lead capture, layered knowledge access (Enterprise)
- **Image generation + gallery** — per-chat composer for OpenAI-compatible, Gemini, and local A1111 engines; per-row progress, cancel, and per-image cost with online/local provenance; a workspace gallery with cursor pagination, quota, and instance-global retention (default OFF)
- **PWA** — installable app backed by a generated shell service worker that precaches only shell assets, serves navigations network-first with a localized offline page, and never caches authenticated SSR HTML or API/SSE responses
- **Wiki knowledge engine** — workspace-scoped multi-page archives with wikilinks, graph view, and AI-synthesized wiki pages with a per-archive schema prompt
- **Custom skills** — `/slug-skill` invocable prompt skills with workspace scoping and a `max_skills` freemium limit (community 3, enterprise unlimited)
- **Document DLP** — async per-workspace PII scan with numbered placeholders, AES-256-GCM encrypted originals, and permission-gated unmask (`dlp:unmask`)
- **Security hardening** — image OCR is bounded before decode (≤40 MP, ≤256 MiB decoded raster, fail-closed) and configuration failures return a generic `503` without leaking internals; production dependencies are kept patched, with `pnpm deps:check:audit` reporting zero high/critical production advisories
- **Admin diagnostics** — `SHOW_SERVER_ERRORS` (admin-only, default OFF) adds a sanitized `code`/`detail` from closed taxonomies to signed-in chat and message-edit error responses, never persisted and never shown to widget users
- **OCR** — in-process tesseract.js OCR for image-based PDFs, scanned documents, and uploaded PNG/JPEG/WEBP/TIFF images (OCR-to-text only, never direct image embedding) by default (air-gapped), with an optional Ollama vision-model engine for higher quality
- **Synthesis pipeline** — multi-document synthesis with contradiction detection, budget tracking, and selective approval
- **Backups** — scheduled and on-demand, encrypted, with retention policies (Enterprise)
- **i18n** — 8 locales (en, it, ru, de, fr, es, zh, pt) with parity checks
- **Analytics** — token usage dashboards (daily, by model, top users) plus per-currency cost aggregates and per-model cost rows
- **Webhooks + Web Push** — HMAC-SHA256 signed webhooks and VAPID browser push (always-on in Community)
- **HMAC API keys** — `sk-` prefixed keys verified with a dedicated HMAC-SHA256 secret (`API_KEY_HMAC_SECRET`), decoupled from JWT/encryption key rotation
- **Job queue** — pg-boss (Postgres-backed): 14 production-only cron schedules (incl. the privacy-ledger and DLP-unmask retention prunes, the generated-image retention reaper, and the image stale-row sweep) plus four queue consumers (two one-shot DLP queues, the image generation consumer, and the image byte-purge worker), plus the every-mode wiki-consistency cron and the shared connector poll ticker; OCR + synthesis pipelines stay as setInterval 10s pollers — works across instances, no extra infrastructure
- **Multi-instance scaling** — horizontally scalable server behind a load balancer: Redis-backed rate limits, JWT revocation, SSE fan-out relay, distributed locks, connector single-poller election, cross-replica chat-run abort and license convergence, plus an invalidation bus for the DLP-pattern and widget-origin caches (graceful single-instance fallback when Redis is absent)
- **Enterprise license tiers** — Community vs Enterprise, feature-flagged (SSO, immutable audit logs, white-label, backups, widgets, custom agents + skills, numeric limits) with graceful degradation

Full feature guide: [docs/USAGE.md](docs/USAGE.md).

## Installation

**Prerequisites:** Node.js >= 26, pnpm 12.30.1 (pinned via `packageManager`; `corepack enable && corepack prepare pnpm@12.30.1 --activate`), PostgreSQL 19, [Ollama](https://ollama.com) for local LLMs, and a Rust toolchain via rustup (server `dev`/`build`/`test` compile the native RRF addon; `pnpm wasm:build` also needs the `wasm32-unknown-unknown` target and wasm-pack 0.15.1).

```bash
# 1. Pull the default local model
ollama pull gemma4:latest

# 2. Clone and install
git clone git@github.com:studio-simos/simmetric.git simmetric-chat
cd simmetric-chat
pnpm install

# 3. Configure — the repo-root .env is THE single runtime config
cp .env.example .env
# Then set the required secrets in .env (openssl rand -hex 32):
#   JWT_SECRET        — server
#   COLLECTOR_SECRET  — server + collector
#   WIDGET_API_KEY    — widget service
#   API_KEY_HMAC_SECRET — server; mandatory once WIDGET_API_KEY is set,
#                         because boot-time widget-key seeding signs with it
#                         (base64, 32 bytes: openssl rand -base64 32)

# 4. Initialize the database (needs PostgreSQL 19 — start the bundled one first:
#    docker compose -f docker/docker-compose.infra.yml up -d postgres)
pnpm db:generate
pnpm --filter server db:migrate
pnpm --filter server db:seed   # optional — see note below
```

## Quick start

```bash
# 1. Build the client WASM core (the server's native RRF addon is compiled
#    by turbo during `pnpm dev`)
pnpm wasm:build

# 2. Start all services
pnpm dev
```

Open **http://localhost:5173**. If you ran `pnpm --filter server db:seed`, log in with the seeded admin account:

- User: `admin`
- Password: `admin123`

The seeded account carries `mustChangePassword=true`, so on first login you are required to set a new password before using the app (the setup-wizard path skips the forced rotation). Three admin paths exist: run `pnpm --filter server db:seed` — seeds RBAC roles + permissions, menu sections, the MCP marketplace catalog, provider presets, system config, the `widget-service` account, the `admin` / `admin123` account and a demo `user` / `user123` account that is dev/test only and also carries `mustChangePassword=true` (templates are seeded at server boot) — or skip seeding and let the 4-step setup wizard create the admin on first launch (create the admin account, pick an LLM provider, pick a vector DB, confirm). If the wizard is not active and no admin exists yet, the server auto-seeds a bootstrap admin (`SEED_BOOTSTRAP_ADMIN=true` by default; credentials configurable via `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_EMAIL`, defaults `admin` / `admin123` / `admin@example.com`). Self-service registration is closed by default (`ALLOW_REGISTRATION=false`); additional users are created by an admin from Settings.

> Services: frontend `:5173` · server `:3000` · collector `:3210` · widget `:3211`.

## Usage examples

**Chat with your documents (RAG):** in chat, attach up to five documents to a message — they stay attached until you remove them, and images (PNG/JPEG/WEBP/TIFF) are accepted as OCR-to-text, never embedded directly. You can also upload PDFs, Markdown, CSV, DOCX, XLSX, or PPTX from the Documents page; the collector parses, chunks, and embeds them. Then ask a question — the ReAct agent calls `rag_search` (hybrid vector + FTS with RRF) and answers with source citations and relevance scores.

**Connect external models:** open Settings and add a provider preset (Ollama is the local default; OpenAI, Anthropic, OpenRouter, Gemini, and OpenAI-compatible presets like DeepSeek or Mistral are one click). Select the model per chat from the model selector (or the dedicated model-picker page), or compare two models side by side with Ctrl/Cmd+Shift+M.

**Embed a widget on your site** (Enterprise): create a widget from Settings, then add the embed snippet to your site:

```html
<div
  id="simmetric-chat-widget"
  data-widget-id="<widget-id>"
  style="position: fixed; bottom: 0; right: 0; width: min(400px, calc(100% - 40px)); height: min(600px, calc(100% - 96px)); z-index: 9999; border: none; pointer-events: none;"
></div>
<script
  data-target="simmetric-chat-widget"
  src="http://localhost:3211/widget/<widget-id>.js"
></script>
```

See [docs/WIDGET.md](docs/WIDGET.md) for the full integration guide.

## Architecture

```mermaid
flowchart LR
  FE[Frontend<br/>TanStack Start · Nitro SSR] -->|/api| API[Server · Express 5]
  API --> Agent[Agent Orchestrator · ReAct]
  Agent --> LLM[LLM<br/>Ollama · OpenAI · Anthropic · OpenRouter · Gemini + OpenAI-compatible]
  Agent --> RAG[rag_search · hybrid RRF]
  RAG --> VDB[(Vector DB<br/>LanceDB · Qdrant · pgvector · Chroma · Milvus)]
  RAG --> PG[(PostgreSQL<br/>tsvector FTS)]
  Agent --> COL[Collector<br/>parse · chunk · embed]
  COL --> VDB
  Agent --> MCP[MCP tools<br/>external servers]
  Agent --> WEB[web_search<br/>SearXNG · Tavily]
  API -->|SSE token| FE
  API --> WH[Webhooks<br/>HMAC-SHA256]
  API --> PUSH[Web Push · VAPID]
  API --> W[Widget · :3211]
  API --> JQ[(pg-boss<br/>jobs · cron · queue)]
  REDIS[(Redis 7<br/>optional scale layer)] -.->|SSE fan-out · rate limits · locks · cache invalidation| API
```

Monorepo packages: `@simmetric-chat/shared` <- `@simmetric-chat/server`, `@simmetric-chat/collector`, `@simmetric-chat/frontend`, `@simmetric-chat/widget`, plus the two Rust crates `@simmetric-chat/wasm-core` (wasm-bindgen) and `@simmetric-chat/wasm-core-node` (napi-rs, which links the pure RRF module from `wasm-core`). Strict unidirectional dependency graph — `shared` is the only cross-package TypeScript import; server and collector never import from each other and communicate via HTTP only.

The frontend is a TanStack Start **SSR** application built by Nitro with the `node-server` preset: development runs `vite dev` on 5173, and the production artifact is `.output/` (`.output/server/index.mjs` + `.output/public/`). In the container image, nginx on 8080/8443 fronts the Nitro server on loopback 3000.

**Rust core.** `packages/wasm-core` is one crate compiled twice: wasm-pack (`pnpm wasm:build`, pinned 0.15.1) emits the browser module in `pkg/`, consumed through the `@wasm-core` Vite alias, while the same pure RRF module is linked by the napi-rs crate `packages/wasm-core-node` into the host-native `native/rrf.node` for the server. The `.wasm` binary is copied into `packages/frontend/public/wasm/` and fetched same-origin by `packages/frontend/src/lib/wasm-loader.ts` — never bundled, never from a CDN, and with no JavaScript fallback (failures surface as a localized `wasm.loadError` state). The server's `services/rrfNative.ts` loader likewise has no TypeScript fallback: a missing addon throws at import time. `docker/Dockerfile.server` builds the musl addon in a digest-pinned `rust:1.99-alpine` stage with `-C target-feature=-crt-static`; `docker/Dockerfile.frontend` builds the `.wasm` in its own digest-pinned Rust stage. CI pins the Rust toolchain and rust-cache actions to commit SHAs, pins wasm-pack 0.15.1, runs the TS-vs-WASM (`dlp-parity`, `normalizers-parity`, `rrf-parity`) and TS-vs-native (`rrfNativeParity`) suites, and enforces the cargo license allowlist (`scripts/cargo-license-check.cjs`) in the `license-policy-check` job. Full guide: [docs/WASM.md](docs/WASM.md).

Deep dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Node.js, Express 5, Prisma ORM |
| Frontend | React 19, TanStack Start + Router + Query, Nitro `node-server` (SSR), Vite 8, Tailwind CSS 4, generated PWA shell worker |
| Widget | Preact 10 + Vite 8 — loader bundle served by the widget service, Tailwind CSS 4 |
| WASM core | Rust (wasm-bindgen, `wasm32-unknown-unknown`) via wasm-pack 0.15.1 — client DLP pre-filter, structural normalizers, RRF fusion; napi-rs native addon for the server |
| State | TanStack Query + Zustand (persisted client stores) + React Context |
| Database | PostgreSQL 19 (all deployment paths) |
| Scale layer (optional) | Redis 7 — auth cache, token revocation, SSE fan-out, distributed locks, connector poll election, MCP OAuth refresh lease, cross-instance cache invalidation, Redis-backed rate limits (graceful in-memory fallback when absent) |
| Job queue | pg-boss (Postgres-backed) — 14 production-only cron schedules + 4 queue consumers (two one-shot DLP queues, image generation, image byte purge) + the every-mode wiki-consistency cron and connector poll ticker; OCR + synthesis stay setInterval 10s pollers |
| Schema/migrations | Prisma 7 (`@prisma/adapter-pg` driver adapter) |
| Vector DB | LanceDB (local default) · Qdrant · pgvector · Chroma · **Milvus** (dedicated compose profile) |
| Embeddings | HuggingFace Transformers v4 (local, default) · Ollama · OpenAI |
| LLM | Ollama (local) · OpenAI · Anthropic · OpenRouter · Gemini + OpenAI-compatible presets |
| Image generation | OpenAI-compatible images · Gemini · local A1111 — raw HTTP adapters, no image SDK |
| Web search | Self-hosted SearXNG (pinned, internal compose service only) · Tavily — `ALLOW_WEB_SEARCH` hard gate |
| Auth | JWT + bcrypt, HMAC-SHA256 API keys (`sk-` prefix), RBAC middleware |
| Streaming | SSE via `@microsoft/fetch-event-source` |
| Monorepo | pnpm workspaces (pnpm 12.30.1 pinned via `packageManager`) + Turborepo |
| Desktop | Tauri v2 — standalone Linux (`.deb` + AppImage), Windows (NSIS) and macOS (`.dmg`/`.app`) apps with the runtime bundled; see [docs/TAURI_DESKTOP.md](docs/TAURI_DESKTOP.md) |

> **Desktop (Tauri) — supported.** The desktop app bundles PostgreSQL 19 + pgvector, the Prisma migrations, the model cache and the Node sidecars, and ships as a `.deb` and an AppImage for Ubuntu 22.04/Debian 12 and Fedora 45 (Linux x64), an NSIS installer for Windows 10/11 with offline WebView2 (Windows x64), and `.dmg`/`.app` bundles for macOS 14+ on arm64 (full local RAG; the macOS x64 target is parked for now). Both Tauri hooks run the real commands (`beforeBuildCommand = pnpm build`, the unguarded dev command), so `pnpm tauri`, `pnpm tauri:dev` and `pnpm tauri:build` build the app. Builds are unsigned by default (signed releases use the protected signing environments), and no auto-updater ships. Install, data directory, backup, manual updates and the known limits are in [docs/TAURI_DESKTOP.md](docs/TAURI_DESKTOP.md); the dated evidence is in [docs/TAURI_SPIKE.md](docs/TAURI_SPIKE.md).

> **Private plugins (Enterprise / SaaS)** — two optional proprietary packages (separate private repos, distributed as private tarballs) are loaded at boot through two-step `require.resolve` seams (`packages/server/src/services/enterpriseLoader.ts` and `saasLoader.ts`). Both import only `@simmetric-chat/shared`; when absent the server runs in Community mode via graceful degradation. The enterprise package ships SSO/SAML/OIDC/SCIM, immutable audit logs, white-label, and backups; the SaaS package owns the billing/plans side of the cost quota. The four platform adapters (Telegram, Discord, Slack, WhatsApp Cloud API) are not part of either plugin — they live in the community build under `packages/server/src/services/connectors/` (AGPL-3.0-or-later). See [docs/ENTERPRISE_PLUGIN.md](docs/ENTERPRISE_PLUGIN.md) and the 4-repo boundary map in [docs/REPO_BOUNDARIES.md](docs/REPO_BOUNDARIES.md).

## Documentation

| Doc | Purpose |
|---|---|
| [docs/INDEX.md](docs/INDEX.md) | Documentation hub |
| [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md) | Install, configure, first run |
| [docs/USAGE.md](docs/USAGE.md) | Feature guide (chat, documents, widgets, MCP, settings) |
| [docs/ADMIN.md](docs/ADMIN.md) | RBAC, roles, license management, admin tasks |
| [docs/CONNECTORS.md](docs/CONNECTORS.md) | Connector tools (Drive/Graph/Gmail) + chat connectors setup guide |
| [docs/MCP_MARKETPLACE.md](docs/MCP_MARKETPLACE.md) | MCP marketplace catalog (category-grouped, availability states), install flow, and pre-install probe |
| [docs/CUSTOM_SKILLS.md](docs/CUSTOM_SKILLS.md) | Custom prompt skills — scoping, `/slug` invocation, and the `max_skills` limit |
| [docs/WIDGET.md](docs/WIDGET.md) | Embeddable widget integration guide |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture deep dive |
| [docs/WASM.md](docs/WASM.md) | Rust → WASM pipeline: build, same-origin loader, parity gates, native RRF addon |
| [docs/API.md](docs/API.md) | API reference |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Full configuration |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deployment guide |
| [docs/SEARXNG.md](docs/SEARXNG.md) | Self-hosted SearXNG deployment, secret, admin test, error codes, backup and upgrade runbook |
| [docs/MIGRATION_SAFETY.md](docs/MIGRATION_SAFETY.md) | Additive-only migration policy, audit gate, and restore safety |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Development setup |
| [docs/TESTING.md](docs/TESTING.md) | Testing guide |
| [docs/SCALING.md](docs/SCALING.md) | Multi-instance horizontal scaling guide (Redis layer, SSE fan-out, pg-boss) |
| [docs/QUOTAS.md](docs/QUOTAS.md) | Usage & cost quota engines (token quotas, hold-and-settle cost quota, tier catalog) |
| [docs/PRIVACY_LEDGER.md](docs/PRIVACY_LEDGER.md) | Privacy ledger — online/local verdicts, masking, retention, surfaces |
| [docs/REPO_BOUNDARIES.md](docs/REPO_BOUNDARIES.md) | The 4-repo boundary map (AGPL core vs private plugins) |
| [docs/ENTERPRISE_PLUGIN.md](docs/ENTERPRISE_PLUGIN.md) | Enterprise plugin model, PluginContext contract, air-gap install runbook |
| [docs/PLUGINS.md](docs/PLUGINS.md) | Native vs managed plugins, packaging, and license modes |

Interactive API docs (Swagger / OpenAPI 3.0) are served at `/api-docs` when the server is running.

## Deployment

```bash
docker compose --env-file .env -f docker/docker-compose.yml up --build -d
```

The server image compiles the native RRF addon in a digest-pinned `rust:1.99-alpine` stage and copies only `native/rrf.node` into the runtime image; the frontend image builds the `.wasm` in its own digest-pinned Rust stage before `copy-wasm.mjs` gates the bundle. The all-in-one `docker/Dockerfile` is pinned to `node:26-alpine3.25` and bundles PostgreSQL 19 with the distro's prebuilt pgvector 0.8.7; the Compose, Coolify and infra/dev paths now also ship PostgreSQL 19 via `pgvector/pgvector:0.8.7-pg19`. Their entrypoints fail closed on a `PG_VERSION` other than 19, so existing PostgreSQL 16 volumes need the one-time dump/restore in the [all-in-one runbook](docs/MIGRATION_SAFETY.md#postgresql-major-upgrade-all-in-one-image) or the [Compose and Coolify runbook](docs/MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify).

Full guide (multi-container Compose, single-container all-in-one for air-gapped environments, Coolify stack, dev overrides): [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

Both compose files also ship an optional internal `searxng` service backing the self-hosted `web_search` skill: pinned image, config versioned in `docker/searxng/`, `expose` only (never a published port or public domain), and not a hard dependency of the server. Runbook: [docs/SEARXNG.md](docs/SEARXNG.md).

Community one-click Coolify Service template — six services (`frontend`, `server`, `collector`, `widget`, `postgres`, `redis`) with pinned prebuilt GHCR images and no build context: [templates/compose/simmetric-chat.yaml](templates/compose/simmetric-chat.yaml); operator runbook in [docs/COOLIFY_TEMPLATE.md](docs/COOLIFY_TEMPLATE.md).

Horizontal scaling (N server instances behind a load balancer with shared Postgres + Redis, SSE fan-out, pg-boss job queue): [docs/SCALING.md](docs/SCALING.md).

## Configuration

The repo-root `.env` is the **single runtime config file** (the per-package `.env` override layer was removed): copy `.env.example` to `.env` and fill in the bootstrap secrets (`JWT_SECRET`, `COLLECTOR_SECRET` for the server and `WIDGET_API_KEY` for the widget service, plus a base64 32-byte `API_KEY_HMAC_SECRET`; optional `ENCRYPTION_KEY`, `REDIS_URL`, `LICENSE_KEY`). The root `.env.example` documents every schema key of every package, organized in per-package sections with `[server]`/`[collector]`/`[widget]` applicability markers. Packages load the root file via a zero-dependency loader in `@simmetric-chat/shared` (marker-walk discovery up to the repo root). Precedence: `process.env` > root `.env` > code default. The server refuses to boot without `JWT_SECRET` and `COLLECTOR_SECRET` (Zod `.min(1)`); the widget service refuses to boot without `WIDGET_API_KEY`; `ENCRYPTION_KEY` is required when `NODE_ENV=production`. `API_KEY_HMAC_SECRET` is optional in the schema but **fatal at boot whenever `WIDGET_API_KEY` is set**: `seedWidgetApiKey()` mints the widget service key by HMAC at startup, so a missing or wrongly sized secret aborts the process (generate it with `openssl rand -base64 32`). `DATABASE_URL` has a code default and `LICENSE_KEY` is optional (absent = Community build). `ALLOW_WEB_SEARCH` (default `false`) is the hard gate for the `web_search` skill; its backend is `SEARXNG_URL` (default `http://localhost:8888`, set to the internal `http://searxng:8080` by both compose files; a `SystemConfig` `searxng_url` row overrides it) plus `SEARXNG_SECRET` for the SearXNG container. Runtime configuration precedence: `ALWAYS_READONLY` infra keys are ENV-only; every other UI-editable setting resolves DB > ENV > default.

Full details: [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Contributing

Contributions are welcome! By submitting a pull request, you agree to the
[Contributor License Agreement](CLA.md) (v1.0). Include this line in your PR
description:

```
I have read and agree to the Simmetric Chat Contributor License Agreement (v1.0).
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines, development setup, and coding standards.

```bash
pnpm dev          # Start all services in dev mode
pnpm build        # Production build for all packages
pnpm typecheck    # TypeScript type checking
pnpm lint         # oxlint across all packages
pnpm test         # Unit tests (vitest for the frontend, Jest for the other packages)
pnpm test:e2e     # Playwright end-to-end tests
pnpm i18n:check   # Validate translation parity
pnpm wasm:build   # Build the Rust -> WASM core into packages/wasm-core/pkg (needs wasm-pack)
pnpm check:wasm   # Assert the expected pkg/ artifacts exist after wasm:build
pnpm --filter @simmetric-chat/wasm-core-node build  # Native RRF addon (turbo does this for server dev/build/test)
pnpm db:generate  # Regenerate Prisma client
pnpm db:seed      # Seed roles, permissions, menu sections, MCP catalog, provider presets, system config, service account, admin/demo users, builtin DLP patterns (templates seed at server boot)
```

## License

**Dual-license model:**

- **Community build** — GNU AGPL-3.0-or-later — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
- **Shared kernel** — `packages/shared` is dual-licensed:
  `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial` — see
  [packages/shared/LICENSE-COMMERCIAL.md](packages/shared/LICENSE-COMMERCIAL.md).
- **Enterprise plugin** — proprietary commercial — see [LICENSE_EE.md](LICENSE_EE.md) and [docs/ENTERPRISE_LICENSE_TERMS.md](docs/ENTERPRISE_LICENSE_TERMS.md).

Versions published before the dual expression was introduced (e.g. the
public `v0.25.0` snapshot) were offered under `AGPL-3.0-or-later` alone and
remain so for anyone who received them — license changes are not retroactive.

The full license-model rationale is available from the Licensor on request.
Non-standard dependency licenses are justified in
[docs/LICENSE_JUSTIFICATIONS.md](docs/LICENSE_JUSTIFICATIONS.md).

## See also

- [Documentation index](docs/INDEX.md) — hub for all canonical dev docs
- [Getting Started](docs/GETTING_STARTED.md) — install, configure, first run
- [Contributing](CONTRIBUTING.md) — guidelines and coding standards
