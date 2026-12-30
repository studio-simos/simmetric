<!-- generated-by: gsd-doc-writer -->

# Architecture

Simmetric Chat is a local-first, air-gap-capable AI chat workspace with hybrid RAG, RBAC, DLP, a privacy ledger that makes every LLM call's data-flow verifiable (online vs local), and an embeddable website widget. It is a pnpm + Turborepo monorepo (Node >= 26, pnpm 12.30.1 pinned via `packageManager`, root version 0.40.0) with seven workspace packages: five TypeScript services/apps plus a shared Rust compute core compiled twice — to WebAssembly for the browser and to a native napi-rs addon for the server. The runtime shape is a modular monolith (the API server) plus a companion microservice (the document collector), with runtime plugin seams for enterprise, SaaS, and Web Studio features.

## System Overview

Three long-running services cooperate over HTTP:

| Service | Package | Port | Role |
|---|---|---|---|
| API server | `packages/server` | 3000 | Express 5 REST + SSE API, RBAC, licensing, agent orchestration, all relational DB access |
| Collector | `packages/collector` | 3210 | Document parse, chunk, embed, vector-store write, status callback; no Prisma/ORM access |
| Widget service | `packages/widget` | 3211 | Public embeddable chat widget API; serves the Preact bundle and proxies chat to the server |

The shared Rust compute core (`packages/wasm-core` + `packages/wasm-core-node`) is deliberately not a fourth service: it is a library compiled into the frontend bundle as a same-origin `.wasm` module and into a server-side native addon loaded in-process. Neither binding talks over the network. See [Shared Rust Compute Core](#shared-rust-compute-core-wasm--native).

The admin/chat UI is a TanStack Start **SSR** application (`packages/frontend`): TanStack Start + Router + Query on Vite 8, with Nitro's `node-server` preset producing the production bundle. Development runs `vite dev` on `:5173`; E2E serves the production output with `vite preview` on the same port. The build artifact is `packages/frontend/.output/` — `.output/server/index.mjs` (the Nitro server) plus `.output/public/` (client assets) — not a `dist/` SPA bundle. Its server entry is request-scoped where correctness requires it: every HTML render gets its own CSP nonce and i18n clone, while the effective UI language is resolved from the instance policy plus the visitor's `simmetric-language` cookie before the router renders.

The container image runs nginx as a non-root user (uid 1000) on `8080`/`8443`: `/`, `/assets/`, `= /healthz` and `/sw.js` (the worker location follows `VITE_BASE_PATH`: `/sw.js` at `/`, `/next/sw.js` at `/next/`) go to the Nitro server on loopback `3000`; `/api/`, `/api/mcp/`, `/avatars/`, `/branding/` and `/webstudio` go to `http://server:3000`; `/widget/` and `^/api/(sessions|config|chat|lead)` go to `http://widget:3211`; every other path falls through to the catch-all `location /`, which proxies to the Nitro SSR server on `http://127.0.0.1:3000`. The Web Studio preview backend (`http://server:41400`) is served by a **separate** `server` block selected by `server_name ~^preview-[^.]+\.app\.localhost$`, never by a URL prefix. `/healthz` is answered by the SSR entry (`packages/frontend/src/server.ts`) as a constant JSON body without rendering a page. The app is served under the base path `/`, set by `VITE_BASE_PATH` and applied to every emitted URL through `withBase()`. The build also emits the four `/plugin-runtime/*.js` facades (all reaching a single React core chunk), the generated PWA manifest, and a generated shell service worker that precaches the entry-chunk static closure, the manifest, the PWA icons and the static offline page; navigations are network-first, and the worker never caches authenticated SSR HTML or API/SSE responses.

The Tauri v2 desktop shell (`src-tauri/`) is a supported deployment: it packages the frontend, the server, the collector and a bundled PostgreSQL 19 + pgvector runtime for three platforms — Linux x64 (`.deb` and AppImage for Ubuntu 22.04/Debian 12 and Fedora 45), Windows x64 (NSIS installer with offline WebView2) and macOS arm64 (`.dmg` containing `.app` with the system WKWebView, macOS 14+; the macOS x64 target is parked and not built by CI/release). The pre-boot splash is the Tauri `frontendDist`, and the release build starts the bundled runtime through the shell. The install and update guide is [TAURI_DESKTOP.md](TAURI_DESKTOP.md); the go/no-go evidence is [TAURI_SPIKE.md](TAURI_SPIKE.md).

The overall style is layered inside the server (routes → middleware → filters → agent/services), strategy-patterned at every external boundary (LLM providers, embedding providers, vector stores, storage), and gracefully degrading for every optional dependency (pg-boss, Redis, collector, plugin packages). Fail-loud is reserved for license/plugin-binary situations, the native compute addon, and invalid environment configuration.

## Package Dependency Graph

Seven workspace packages. The TypeScript packages keep a strict unidirectional dependency: **`@simmetric-chat/shared` is the ONLY cross-package TypeScript import.** Every TypeScript package imports `@simmetric-chat/shared` (Zod schemas, constants, types — its only runtime dependency is `zod`); no package imports server, collector, frontend, or widget code from another package. The two Rust crates are the deliberate exception: `packages/wasm-core` is a library crate (`cdylib` + `rlib`) consumed by `packages/wasm-core-node` as a cargo path dependency and by the frontend as a compiled `.wasm` artifact — never as TypeScript source.

```mermaid
graph TD
    subgraph Clients
        FE["packages/frontend<br/>TanStack Start SSR + Nitro :5173"]
        WGT["packages/widget<br/>Preact bundle :3211"]
    end

    SRV["packages/server<br/>Express 5 API :3000"]
    COL["packages/collector<br/>parse/chunk/embed :3210"]
    SHARED["packages/shared<br/>Zod schemas, constants, types"]
    WCR["packages/wasm-core<br/>Rust: DLP · normalizers · RRF"]
    WCN["packages/wasm-core-node<br/>napi addon native/rrf.node"]

    FE -- "REST + SSE (/api via dev/preview proxy)" --> SRV
    WGT -- "HTTP + SSE proxy to /api/internal/widget" --> SRV
    SRV -- "HTTP + X-Collector-Secret" --> COL
    COL -- "PUT /api/documents/:id/status" --> SRV

    FE -- "bundles glue, fetches .wasm same-origin" --> WCR
    WCN -- "cargo rlib path dependency" --> WCR
    SRV -- "createRequire(native/rrf.node)" --> WCN

    SRV -- "imports" --> SHARED
    COL -- "imports" --> SHARED
    FE -- "imports (source alias)" --> SHARED
    WGT -- "imports" --> SHARED
```

Key boundary rules (verified in the source):

- Every package declares `@simmetric-chat/shared` as a workspace dependency. The server declares both `@simmetric-chat/enterprise` and `@simmetric-chat/saas` as optional **peer** dependencies (`^1.0.0`, `peerDependenciesMeta.optional`); the workspace root pins both to local paths in `overrides` (`link:../simmetric-enterprise`, `link:../simmetric-saas`). All native plugins are resolved at runtime by the plugin loader core (see the plugin seams below); `@simmetric-chat/web-studio` is not declared at all and only resolves if a customer installs it. `pnpm-workspace.yaml` sets `autoInstallPeers: false` so `pnpm install` succeeds when the private packages are absent.
- Server and collector never import each other's code. All server-to-collector calls are HTTP with the shared secret on the `X-Collector-Secret` header (17 server source files: `routes/documents.ts`, `routes/archiveImport.ts`, `routes/system.ts`, `routes/settings.ts`, `services/archiveImportService.ts`, `services/archiveConsistencyService.ts`, `services/wikiEmbeddingService.ts`, `services/vectorCleanupJob.ts`, `services/dlpDocumentMasking.ts`, `services/hybridSearchService.ts`, `services/rerankService.ts`, `services/tenantDataPurger.ts`, `agent/builtinSkills.ts`, `agent/memoryService.ts`, `agent/memoryRetrieval.ts`, `agent/mcpServer.ts`, `agent/connectors/ingestBridge.ts`; plus the maintenance scripts `packages/server/scripts/reindex-chunkids.ts`, `packages/server/scripts/inspect-rag.ts` and `packages/server/scripts/inspect-embeddings.ts`). The collector calls back via `PUT ${SERVER_URL}/api/documents/:documentId/status`, archive-import callbacks (`PUT /api/archives/import/:jobId/callback`), the cancellation poll `GET ${SERVER_URL}/api/documents/:documentId/status` (`packages/collector/src/routes/ingest.ts:76`), and two system-settings reads — `GET ${SERVER_URL}/api/system/settings/vector-db-config` (`packages/collector/src/services/vectorStore.ts:1038`) and `GET ${SERVER_URL}/api/system/settings/embedding-config` (`packages/collector/src/services/embeddings.ts:56`); the header name is not centralized as a shared constant — each consumer re-hardcodes the `x-collector-secret` lookup (`routes/documents.ts`, `routes/archiveImport.ts`, and the collector's `requireCollectorSecret` helper in `packages/collector/src/routes/ingest.ts`).
- The collector has zero Prisma/ORM usage. Its only Postgres touchpoint is the pgvector provider (`packages/collector/src/services/pgVectorProvider.ts`), which opens a raw `pg.Pool` and queries directly — used only when pgvector is the selected vector-store strategy.
- The shared package's `loadRootEnv()` (`packages/shared/src/config/loadEnv.ts`) is Node-only; the browser bundles must not value-import it (guarded by `packages/shared/src/__tests__/loadEnv.test.ts`).
- The Rust compute core crosses package boundaries as **compiled artifacts, not source imports**. The frontend resolves `@wasm-core` through a Vite/vitest/tsconfig alias to `packages/wasm-core/pkg/simmetric_wasm_core.js` and fetches the `.wasm` binary from its own origin (`packages/frontend/public/wasm/`); the server loads `packages/wasm-core-node/native/rrf.node` by absolute path with `createRequire` (`services/rrfNative.ts`) and declares **no** workspace dependency on the addon — the artifact is a build input, not an npm import. Neither artifact is committed: `packages/wasm-core/pkg/`, `packages/wasm-core-node/native/`, and `packages/frontend/public/wasm/` are gitignored and produced by turbo.

### Module formats per package

Module formats intentionally differ; respect each package's `tsconfig` `module` setting:

| Package | Module format | Notes |
|---|---|---|
| Root workspace | ESM (`"type": "module"`) | Turborepo task graph in `turbo.json`; Jest runs per package (no root aggregator) |
| `packages/frontend` | ESM (`module: ESNext`, `moduleResolution: bundler`) | TanStack Start SSR, built by Vite 8 + Nitro `node-server`; tests run under vitest |
| `packages/server` | CJS (`module: commonjs`, target ES2022) | Entry `src/index.ts`; exports `createApp()` for tests |
| `packages/collector` | CJS | Entry `src/index.ts` |
| `packages/shared` | CJS | `main: ./dist/index.js` — server/collector/widget consume the **build**; the frontend aliases the **source** in Vite and vitest, and widget tests map it in Jest |
| `packages/widget` | CJS service + Preact bundle | `build:widget` produces the gitignored `dist-widget/` |
| `packages/wasm-core` | Rust `cdylib` + `rlib` (`wasm-pack --target web`) | Emits ESM glue, `.d.ts`, and `.wasm` into the gitignored `pkg/`; the frontend aliases the glue and fetches the binary; `wasm-core-node` links the `rlib` |
| `packages/wasm-core-node` | Rust `cdylib` via napi-rs (Node native addon) | `build.mjs` runs `cargo build --release` and stages the platform artifact as `native/rrf.node`; no JS source and no bundler |

## Shared Rust Compute Core (WASM + native)

One Rust crate, `packages/wasm-core`, owns three behaviors that must stay identical on both sides of the client/server boundary: the client-side DLP PII pre-filter (`src/dlp/`, `DlpEngine::scan`/`redact`), twelve structural normalizers for hot frontend paths (`src/normalizers.rs`, the `Normalizers` struct), and the Reciprocal Rank Fusion math behind hybrid RAG (`src/rrf.rs`). It is compiled twice:

| Binding | Build | Output | Consumed by |
|---|---|---|---|
| wasm-bindgen (`wasm-pack --target web`) | `pnpm wasm:build` (`--filter @simmetric-chat/wasm-core build`) | `packages/wasm-core/pkg/{simmetric_wasm_core.js,.d.ts,_bg.wasm}` | `packages/frontend/src/lib/wasm-loader.ts` via the `@wasm-core` alias |
| napi-rs (`packages/wasm-core-node`) | `pnpm --filter @simmetric-chat/wasm-core-node build` | `packages/wasm-core-node/native/rrf.node` | `packages/server/src/services/rrfNative.ts` |

**Browser path.** `loadWasmCore()` builds a base-aware same-origin URL (`wasmCoreUrl`, using `withBase`), `fetch`es the binary, tries `WebAssembly.compileStreaming`, falls back to manual compilation when the server does not answer `application/wasm`, and returns a discriminated result — `{ ok: true, module }` or `{ ok: false, error: "wasm-load-failed" }`. Every failure (network, non-OK status, wrong MIME, compile error) collapses to the typed error; the loader never throws across the app boundary. There is **no TypeScript runtime fallback** (design decision Q6=b): the server-side DLP gate is authoritative, and consumers surface the `wasm.loadError` state. The module is cached for the app lifetime by `packages/frontend/src/lib/wasm-normalizers.ts` (`getWasmNormalizers()`), which memoizes the settled result for the page session — success and failure alike — so a failure costs exactly one fetch and only a full page reload re-attempts. `packages/frontend/scripts/copy-wasm.mjs` copies only `.wasm` files into `public/wasm/` and fails the frontend build when `pkg/` has no binary.

**Server path.** `packages/wasm-core-node` is a thin napi-rs twin: its structs and pre-normalization deliberately mirror the wasm wrapper's field extraction, so the pure `rrf` core receives identical `RankedItem` values from either binding. `rrfNative.ts` resolves the addon from the first existing candidate (`<repo-root>/packages/wasm-core-node/native/rrf.node`, then cwd-relative fallbacks), probes by `require` rather than `existsSync`, and throws at import time with the exact rebuild command when the artifact is missing or lacks `fuse`/`fuseWorkspaces`. `hybridSearchService.ts` calls `rrfNative.fuse` (single workspace) and `rrfNative.fuseWorkspaces` (per-workspace merge); the exported TS `rrfFuse` / `rrfFuseWorkspaces` remain only as the parity reference. Only strings/numbers/`Option<String>` cross the native boundary — field assembly, `source` flags, `slice(limit)`, metadata re-attachment, and the metadata backstop stay in TypeScript. A missing addon is an import-time failure, never a silent degradation.

**Parity gates.** Four suites pin cross-language equivalence on fixed corpora under `packages/wasm-core/fixtures/`: `dlp-parity.test.ts` (TS `dlpFilter.ts` vs WASM, 50 entries), `normalizers-parity.test.ts` (TS normalizers vs WASM, key order included), and `rrf-parity.test.ts` (TS reference vs WASM) in the frontend, plus `rrfNativeParity.test.ts` (TS reference vs native addon) in the server. Rust-side `cargo test` mirrors the same corpora.

**Build orchestration.** Turbo wires `frontend` `build`/`test`/`lint`/`typecheck` to `@simmetric-chat/wasm-core#build` and `server` `build`/`test`/`dev` to `@simmetric-chat/wasm-core-node#build`, caching `pkg/**` and `native/**`. A bare `pnpm --filter frontend dev`, a direct `pnpm --filter server test:integration`, and E2E (plain `tsx`, bypassing turbo) need the artifacts pre-built; a Rust toolchain is therefore a server development prerequisite. `docker/Dockerfile.server` builds the musl addon in a digest-pinned `rust:1.99-alpine` stage (host triple already musl; `build.mjs` adds `-C target-feature=-crt-static` because musl's static CRT is incompatible with a `cdylib`) and copies only `native/rrf.node` into the runtime image. CI installs the Rust toolchain plus pinned `wasm-pack` 0.15.1 and builds both artifacts explicitly where turbo's dependency edges are bypassed (`test-airgap`, the e2e job).

Full detail, port set, corpora, and the security model live in [docs/WASM.md](WASM.md).

## Enterprise, SaaS, and Web Studio Plugin Seams

Three optional native plugin packages extend the server at runtime, all loaded through shared machinery in `packages/server/src/services/pluginLoaderCore.ts` (the resolver seam, the per-loader ctx factories, and the fail-loud semantics live there once). A fourth, separate mechanism loads managed third-party plugins (see below).

- **`simmetric-enterprise/`** (`@simmetric-chat/enterprise`, accepted `apiVersion` `[1]`) lives in a separate private repo (IP isolation, air-gap, single-package contract). The community repo imports nothing from it, and it imports only `@simmetric-chat/shared`. Enterprise-provided capabilities are SSO, audit log, white-label branding, backup, and license-limit overrides. The four connector adapters (Telegram, Discord, Slack, WhatsApp Cloud API) are **community** transports: they live in-tree under `packages/server/src/services/connectors/` and register into the core connector registry (`services/connectors/registry.ts`) through the explicit `initConnectors()` boot call.
- **`simmetric-saas/`** (`@simmetric-chat/saas`, accepted `apiVersion` `[2]`) is the SaaS plugin seam with the same shape. Its `SaaSPluginContext` adds `prismaUnscoped?` (the unextended client, for cross-organization reads the tenant-scope extension would hide) and five real forward registries — `registerBillingProvider` (`services/billingProviderRegistry.ts`), `registerQuotaEnforcer` (the `middleware/license.ts` `requireFeatureLimit` slot), `registerTenantProvisioner` (`services/tenantProvisionerRegistry.ts`), the optional `registerTenantResolver?` (`services/tenantResolverRegistry.ts`) and the optional `registerLoginGuard?` (`services/loginGuardRegistry.ts`) — plus the optional `getSessionUser?` and `registerTenantDataPurger?`. `registerPlanResolver` and `issueTenantLicense` remain throwing/rejecting stubs ("not wired until Parte II") — no private key and no signing code in core.
- **`@simmetric-chat/web-studio`** (accepted `apiVersion` `[3]`) is the fourth native facade (`services/webstudioLoader.ts`). It is gated FIRST by the `web_studio_enabled` tier flag (Community `false`, Enterprise `true`), so a Community boot logs a tier-skip and never resolves the module. Its `WebStudioPluginContext` adds `registerUpgradeHandler(match, handler)` for the WebSocket upgrade path that Express cannot serve (preview proxies) and `registerSkill(skill)` for plugin-contributed builtin agent skills, whose names must carry the reserved `webstudio-` prefix; the single core-owned `'upgrade'` listener is attached only when at least one handler is registered. The plugin package and its product surface are not shipped in the community tree (Web Studio lives on an unpublished branch), while the three shared Prisma models, the `WEBSTUDIO_*` env keys, and the `webstudio:read`/`webstudio:write` permissions stay in the community tree by design (see `docs/REPO_BOUNDARIES.md`).
- **The boundary map is FOUR maintained repos** (see `docs/REPO_BOUNDARIES.md`): this AGPL core, the two private plugin repos (`simmetric-enterprise`, `simmetric-saas`), and `simmetric-license-tool` (private license MINTING — the public verify key is embedded in core by design). The Web Studio product surface lives on an unpublished branch, not a fifth maintained repo (the v3 loader facade and its tier flag remain in core). The public release mirror (`simmetric-public`) is a generated snapshot target, not one of the four maintained repos. The boundary is CI-enforced: `scripts/repo-boundary-check.cjs` matches the private-package specifiers and fails the build on any reference outside its explicit allowlist (the two loader seams, contract-level schema comments, dependency manifests, and seam tests).

The SaaS tenant seams added after the v2 contract shipped are all optional and additive (the contract version stays `2`), and each keeps the pre-seam behavior byte-identical when absent: `resolveOrgFor` falls through from a null or throwing tenant resolver; `authService.login` converts a throwing login guard into the typed `mfa_unavailable` refusal (fail-closed, no token minted); and the tenant-data purger is the ONE destructive callable the core hands to the plugin (`services/tenantDataPurger.ts`) — the core owns the FK order, the storage keys, the collector URL/secret and auth-cache eviction, and an absent consumer leaves erase unavailable rather than partial.

Loader semantics (byte-identical for all three native seams, enforced per-loader):

- The loader performs a deliberate **two-step** resolve — `require.resolve(specifier)` followed by `require(modulePath)` (test-injectable via the `__pluginResolver` seam). These two steps must never be collapsed into a single `try { require(name) }` — that would conflate "not installed" with "broken install".
- **Not installed** (`MODULE_NOT_FOUND`): community mode — logged at info level, boot continues.
- **Broken install** (load throws, missing `register`, or `apiVersion` mismatch): fail-loud `process.exit(1)` — a paying customer's broken install must never silently degrade.
- Each plugin receives a `PluginContext` (type in `packages/shared/src/schemas/plugin.schema.ts`): `app`, `prisma` (the singleton, cast through `unknown`), `logger`, `env`, `licenseInfo`, `mountProtected`/`mountPublic` (path overloads; core applies `authMiddleware` + `tenantContextMiddleware` for protected mounts), `generateToken`, `getVisibilityScope`, `encrypt`/`decrypt`, `registerScheduler`, `onShutdown`, `registerAuditLogWriter`, `registerConfigKeyValidator`, `overrideFeatureLimit`, `invalidateAuthCache`, `provisionPersonalWorkspace`, `registerChatConnectorAdapter`/`handleChatConnectorInbound`, the typed `auditLog` contract, and the optional plugin-UI seam (`registerFrontendModule?`, `mountPluginAssets?`) plus the optional `registerBilledCostStamper?`.
- Boot order is a test-enforced invariant (`packages/server/src/__tests__/bootOrder.test.ts`):

```
prisma.$connect() -> seedDatabase() -> initLicense() -> seeds/backfills
  -> startJobQueue() -> loadEnterprisePlugin(app) -> loadSaaSPlugin(app)
  -> announceCostEnforcementPosture()
  -> loadWebStudioPlugin(app) -> loadManagedPlugins(app)
  -> installPluginAssetRoutes(app) -> attachUpgradeDispatcher(server)
  -> /api/auth LDAP composite route -> mountCatchAlls(app)
  -> production schedulers -> graceful shutdown hook
```

Plugins load after the license is validated so `ctx.licenseInfo` reflects the current tier. Immediately after the SaaS loader, `announceCostEnforcementPosture()` announces whether its billing/enforcement slot is complete, partial, or absent; this is an observable boot-time log signal, never a second plugin loader or a boot exit. Teardown runs in REVERSE load order (managed → Web Studio → SaaS → enterprise → `prisma.$disconnect()`), all through `services/shutdownSequence.ts`. The community composite login route (`routes/authLdapComposite.ts`) mounts after every plugin loader (and after the plugin asset/upgrade seams) and before the catch-alls so it can serve requests the enterprise LDAP route defers via `next()`. Catch-all (404 + error) handlers mount last so plugin routes stay reachable (`mountCatchAlls` in `packages/server/src/index.ts`).

### Managed plugin registry

Third-party plugins upload as `.zip` via `/api/plugins`, guarded by the `plugins:manage` permission (one of the 49 names declared in `packages/shared/src/constants/permissions.ts`). Installation is a six-step pipeline (`services/pluginManagerService.ts`): parse the archive → raw-entry guard matrix → staged extraction → npm-name validation before slug derivation → probe WITHOUT calling `register` (captures `apiVersion`, `hasRegister`, `licenseMode`) → atomic install plus a `PluginInstall` row.

At boot, `loadManagedPlugins` runs AFTER `loadWebStudioPlugin` and BEFORE the plugin asset routes, the upgrade dispatcher, and the catch-all mounts, loading enabled rows through a two-step resolver chain (native `require.resolve` WINS over a managed install of the same slug, then `createRequire(storage/plugins/<slug>)`) with `failureMode: "fail-soft"` — a register throw records `status=failed` plus `lastError` and boot continues, while the native enterprise/SaaS/Web Studio loaders keep `process.exit(1)` byte-identically. `licenseMode: "platform"` rows are gated by `resolvePluginLicense` (closed-enum reasons only) BEFORE register; none/self rows are never gated. Teardown is managed → Web Studio → SaaS → enterprise → `prisma.$disconnect` through the single `gracefulShutdown` in `services/shutdownSequence.ts` (SIGTERM/SIGINT and the `POST /api/plugins/restart` route all share it).

## Component Overview

```mermaid
graph TD
    subgraph "packages/server (Express 5, :3000)"
        R["routes/ (65 files: 62 domain routers + 3 support modules)"]
        MW["middleware/<br/>auth, tenantContext, rbac, rateLimit,<br/>license, widgetCors, archiveAccess, uploadGate"]
        FL["filters/<br/>DLP filter chain"]
        AG["agent/<br/>ReAct orchestrator, memory, MCP,<br/>skills, connectors, provider parsers"]
        SV["services/ (155 top-level .ts files)<br/>hybridSearch, jobQueue, redis,<br/>license, systemConfig, quota, wiki, archive,<br/>privacyLedger, documentAttachment, plugin loaders"]
        PR["Prisma 7 singleton<br/>utils/prisma.ts"]
    end

    subgraph "packages/collector (:3210)"
        ING["routes/ingest.ts"]
        PARSER["parser.ts"]
        CHUNK["chunker.ts"]
        EMB["embeddings.ts"]
        VS["vectorStore.ts<br/>LanceDB / Qdrant / Chroma / pgvector / Milvus"]
    end

    subgraph "packages/widget (:3211)"
        WROUTES["routes/<br/>loader, session, chat proxy, config, lead"]
        WSEC["middleware/<br/>session, rateLimit"]
    end

    R --> MW --> SV
    R --> FL --> AG
    AG --> SV
    SV --> PR
    R -- "HTTP ingest + X-Collector-Secret" --> ING
    ING --> PARSER --> CHUNK --> EMB --> VS
    WROUTES --> WSEC
```

The shared Rust compute core sits inside the server's `services/` tier (`hybridSearchService.ts` → `rrfNative.ts`) and inside the frontend bundle (`loadWasmCore()`); it has no network surface of its own, so it is omitted from the service diagram but detailed in [Shared Rust Compute Core](#shared-rust-compute-core-wasm--native).

Within the server, large domain files are split into byte-identical modules that must be kept (do not re-merge): the chat domain is one router per file — `routes/chat.ts` owns the SSE streaming/agent chat route, while the sibling routers (`chatCrud`, `chatList`, `chatExport`, `chatImport`, `chatRetention`, `chatTokens`, `chatAgentConfig`, `chatCost`, `chatPrivacyLedger`) are mounted independently in `packages/server/src/index.ts` (under `/api/workspaces`, plus `/api/system` for `chatRetention`). Similarly, `agent/orchestrator.ts` delegates to `planRunner`/`modelFallback`/`toolCallResolver`, and `agent/llmStreaming.ts` keeps one parser module per provider in `agent/llmStreaming/`.

## Data Flow

### Core TOTP authentication (2FA)

Core-owned TOTP two-factor authentication lives in the server's auth domain. Three additive tables — `totp_credentials`, `totp_recovery_codes` and `totp_challenges` — hold the encrypted active/pending secret, the sha256-hashed single-use recovery codes, and the sha256-hashed single-use login challenges (with TTL and replay/lockout counters). The login pipeline is password → disabled-account gate → **core TOTP factor** → untouched single-slot plugin `LoginGuard` (`loginGuardRegistry`) → session composition and token mint. An enrolled user (`enabledAt` is the sole activation marker) receives a `factor: "totp"` challenge; an unenrolled user covered by the optional global `MFA_POLICY` setting (`optional` | `instance` | `roles`, default `optional`, fail-safe to `optional`) receives a `factor: "enroll"` envelope with a 10-minute single-use enrollment token. Lockout is checked before code validation, a conditional TOTP counter guards replay, secrets are AES-256-GCM encrypted via `encryptionService` and registered in `encrypted-columns.ts`, and the QR code / `otpauth://` URI are rendered client-side from the one-time server URI (`otpauth` + `qrcode.react`) with no remote QR service. The plugin guard keeps its contract and registry and is consulted only after the core factor passes; its challenge/deny/unavailable envelope (`uiUrl` + `plugin_assets` cookie) stays byte-compatible. LDAP/SSO cannot complete the core challenge and refuses with the flat `mfa_sso_deferred` code.

### Request-scoped SSR and UI language

1. `packages/frontend/src/server.ts` intercepts `GET`/`HEAD /healthz` without booting the router. For every other request it creates a random CSP nonce; for HTML document navigations it also resolves the effective UI language before calling the TanStack Start server entry. Assets, server-function calls, and non-HTML requests do not pay for the policy fetch.
2. The instance policy is owned by `packages/server/src/services/uiLanguagePolicyService.ts`: `UI_LANGUAGES_ENABLED` and `UI_DEFAULT_LANGUAGE` use the normal DB > ENV > default config cascade, while the shared `resolveUiLanguagePolicy()` in `packages/shared/src/constants/uiLanguages.ts` canonicalizes both server and browser inputs. An empty, unknown, or unreadable enabled set fails open to all eight bundled locales; an invalid default resolves to Italian when enabled, otherwise the first enabled locale in bundle order.
3. The Nitro server obtains the public policy from `GET /api/auth/auth-config` through the internal `SSR_API_ORIGIN` (never the document origin, which could recurse in dev/preview). `getPolicyForSsr()` applies a 60-second cache and a 300 ms timeout; failures use the last good snapshot for that origin or the shared all-locales/Italian fallback. The visitor's `simmetric-language` cookie then overrides the instance default only when that language is enabled.
4. The root route renders through a request-local `createRequestI18n()` clone inside `I18nextProvider`, so concurrent requests never mutate the shared i18next singleton. On the client the singleton starts from the server-rendered `<html lang>`; an explicit user selection persists to both cookie and localStorage, while policy alignment alone persists nothing. HTML responses carrying the nonce are `Cache-Control: no-store`.

### Streaming chat (SSE)

1. The frontend (`useChatStream` in `packages/frontend/src/hooks/`, using `@microsoft/fetch-event-source`) POSTs to `/api/workspaces/:workspaceId/chat/stream`. `authMiddleware`, `tenantContextMiddleware`, and `requireWorkspaceWriteAccess` run first; the body is validated against the shared `chatRequestSchema` (`packages/server/src/routes/chat.ts`).
2. The DLP filter chain runs its inlet pass (`runInlet` in `packages/server/src/filters/filterChain.ts`); matches are post-processed by `services/dlpFilter.ts` + `services/dlpPatternService.ts`.
3. The request enters the ReAct orchestrator (`packages/server/src/agent/orchestrator.ts`, `runAgentStreaming`): resolve provider config, inject plan-mode context if active, then run the skill/tool loop (hard backstop `MAX_ITERATIONS_BACKSTOP = 50`, budget watchdogs in `services/agentBudgetService.ts`). Provider resolution normalizes a `generic` row to its stored `endpointType` (`openai`, `anthropic`, or `gemini`) before constructing `ProviderConfig`; `generic` is a persistence/UI category, never a streaming handler name.
4. When the `rag_search` skill fires, `hybridSearchWithRerank()` (`packages/server/src/services/hybridSearchService.ts`) runs two legs in parallel:
   - **Vector leg** — HTTP POST to the collector (`COLLECTOR_URL`, `/api/ingest/query`; the collector requires `X-Collector-Secret` on every route except `/health` — an unauthenticated liveness probe by design — so the vector leg sends the shared secret exactly as the mutating routes do; a mismatch is a 401 and the leg degrades to FTS-only through the existing catch). An embedding-model mismatch guard can skip this leg entirely (FTS-only degradation).
   - **Full-text leg** — `ftsSearch()` (`packages/server/src/services/ftsService.ts`) over a 7-locale concatenated `tsvector` (`searchVectorMulti`: english, italian, german, french, spanish, russian, simple) in Postgres.
   - **Chat full-text search** — reuses the same 7-config `MULTI_CONFIG_TSVECTOR`/`MULTI_CONFIG_TSQUERY` vocabulary on `ChatMessage.searchVectorMulti` (populated by the write helper and the idempotent startup backfill) and shares the `zh` (no segmentation without spaces) and `pt` (falls back to `simple`, no stemming) limitation; no extension is added.
5. Results fuse via Reciprocal Rank Fusion inside the shared Rust core — `rrfNative.fuse` with `RRF_K = 60` and a deterministic tiebreaker; the multi-workspace fan-out merges through `rrfNative.fuseWorkspaces` with corpus-size normalization. Only the ranking math runs in Rust: field assembly, source flags, `slice(limit)`, and metadata re-attachment stay in `hybridSearchService.ts`. A **metadata backstop** (`applyMetadataBackstop`) then re-filters against the authoritative `documents` table so `documentTypes`/`dateFrom`/`dateTo` are correct on every vector provider. An optional reranker over-fetches via `services/rerankService.ts` (collector `POST /api/ingest/rerank`).
6. LLM tokens stream through the per-provider parsers in `packages/server/src/agent/llmStreaming/` (ollama, openai, anthropic, gemini). SSE events are `chat`, `thinking`, `plan`, `token`, `status`, `wiki_edit`, `citations`, `done`, and `error`. `done` carries `chatId`, `messageId`, `iterations`, `tokenUsage`, `cost`, `model`, `providerType`, `mcpSources`, `resolvedWikilinks`, `dlp_matches`, `pipeline`, `doneReason`, an optional terminal `content` re-composition for permitted DLP users, and the `privacy` run aggregate (the server-truth online/air-gapped verdict that the frontend renders as the per-message badge). Persisted message metadata uses `modelUsed`/`modelProvider`; the frontend maps `data.model` → `modelUsed` and `data.providerType` → `modelProvider`.
7. Every LLM call in the loop is also logged to the **privacy ledger** at a single client-level choke-point (method-wrapper in `getOllamaClient` + the `streamLLM`/non-streaming dispatch arms in `agent/llmStreaming/index.ts`) — one `privacy_ledger` row per call, **online** (remote endpoint) vs **local** (metadata only), online payloads DLP-masked (`[REDACTED]`, 64KB cap via `PRIVACY_PAYLOAD_CAP`), written fire-and-forget. See [docs/PRIVACY_LEDGER.md](PRIVACY_LEDGER.md).
8. With Redis configured, SSE fan-out across multiple server instances uses pub/sub (`publishSSEEvent` → `sse:chat:{chatId}` in `routes/chat.ts`); without it, fan-out is in-process only.

Frontend state follows two tiers: REST server state via TanStack Query (`packages/frontend/src/queries/`, key registry in `packages/frontend/src/lib/query-keys.ts`) with SSE streams driven by `fetchEventSource` + refs (`hooks/`), and client UI state in the small Zustand stores under `src/lib/` (`chat-store.ts`, `settings-store.ts`) plus focused view-state modules (`chat-view-state.ts`, `appearance.ts`). There is no `src/stores/` directory and no monolithic app-wide UI store; each store is module-scoped beside the code that owns it. Framework providers at the root (Query, i18next, tooltip) carry their own scoped state rather than forming a second application store.

### Chat attachments (multi-document + image OCR)

- **Wire contract.** `chatRequestSchema.attachedDocumentIds` is the additive, optional uuid array (`.max(5)`); the legacy single `attachedDocumentId` is still accepted and folded into the array when the array is absent. The widget path cannot use either: `routes/internalWidget.ts` deletes both fields from the raw body it forwards — the second hop of the same defense-in-depth rule it applies to `attachedArchiveIds` and `skillCall`.
- **Composer state.** `useChatAttachment()` (`packages/frontend/src/components/chat/use-chat-attachment.ts`) tracks up to `MAX_ATTACHED_DOCUMENTS = 5` uploads, each with its own upload, ingestion poll and error state; the selection is persisted per `workspaceId + chatId` in localStorage (`packages/frontend/src/lib/chat-attachment-storage.ts`, key `chatAttachment:<workspaceId>:<chatId|new>`) and survives across messages until the user removes a chip. Only `ready` entries are sent, and the optimistic message and the stream body carry the same ids.
- **Server resolution and grounding.** Both `handleChatStream` and the non-streaming `POST /:workspaceId/chat` call `resolveAttachedDocuments()` in `packages/server/src/services/documentAttachmentService.ts` before writing the user row. It performs ONE `document.findMany` scoped to the request workspace with `deletedAt: null`, preserves caller order, dedupes and clamps to 5; unknown, cross-workspace and soft-deleted ids silently do not come back — never a 4xx mid-chat (no document-id existence oracle). The resolved ids are persisted on the user message (`metadata.attachedDocumentIds` is canonical; the legacy `attachedDocumentId` column keeps the first), and `buildAttachedDocumentsContext()` appends every document's chunk text to the turn's `ragContext`, separated by `---`. A document still ingesting (or failed/cancelled) contributes the existing honest per-file notice (`utils/attachmentNotice.ts`, `buildAttachmentNoticeChunk`) instead of an empty injection. `routes/chatList.ts` resolves the stored ids in one workspace-scoped batch and returns `attachedDocumentIds` plus aligned `attachedDocumentNames` (`null` for a vanished document); DLP re-composition (`services/dlpRecomposeService.ts`) treats attached ids as provenance alongside cited ids.
- **Images are OCR-to-text, never embedded.** The four accepted image MIME types (PNG/JPEG/WEBP/TIFF, with an extension fallback for `application/octet-stream`) are owned by `packages/server/src/ocr/ocrSettings.ts` (`isOcrImage` / `OCR_IMAGE_EXT_RE`); `assertImageOcrEnabled()` is a fail-closed gate on the `OCR_ENABLED` setting whose `OcrDisabledError` is the only OCR-gate message safe to surface. The upload assign and retry routes refuse an image destined for RAG when OCR is off (400 with the actionable message; a config-read failure becomes a generic 503), and `forwardToCollector()` in `routes/documents.ts` owns the single shared image branch used by both the direct chat upload and the draft RAG leg (`dispatchRagLeg` in `services/uploadDraftService.ts`). `extractTextFromImage()` (`services/ragOcrService.ts`) runs the same tesseract-default / ollama-vision engine resolver as the PDF path, applies a fail-closed decompression-bomb guard (40 MP / 256 MiB decoded budget), strips NUL bytes, and writes a temp `.txt`; the collector then ingests that text as an ordinary Document (`docType` `"txt"`, `ocrMode` `"skip"`). Images are never embedded directly, and the KB image ingestion path is unchanged (`createOcrJob` / `KB_OCR_MIME` via `dispatchKbLeg`).

### Document ingestion (RAG pipeline)

1. Upload lands in `packages/server/src/routes/documents.ts` (staged/assigned uploads via `routes/uploads.ts` and `services/uploadDraftService.ts`).
2. Text-poor PDFs route through the server-side vision OCR pipeline (`packages/server/src/ocr/ocrPipeline.ts`); a 10-second polling scheduler with global concurrency 2 (`MAX_CONCURRENT_OCR_JOBS = 2`) is registered in `packages/server/src/index.ts` (`initOcrPipelineScheduler`). Image uploads assigned to RAG never reach the collector as images: `forwardToCollector()` OCRs them to a temporary `.txt` first (see [Chat attachments](#chat-attachments-multi-document--image-ocr)); the KB leg keeps its separate `createOcrJob` path.
3. The server POSTs the document to the collector (`POST /api/ingest`, gated by `requireCollectorSecret` in `packages/collector/src/routes/ingest.ts`).
4. The collector parses (`services/parser.ts` — PDF, DOCX, PPTX, XLSX, TXT, MD, CSV, YouTube transcripts), chunks (`services/chunker.ts`), embeds (`services/embeddings.ts` — local HuggingFace (`@huggingface/transformers` v4) default, `hf-local`, OpenAI, or Ollama), and writes to the vector store (`services/vectorStore.ts`, `getVectorStore()` singleton; per-workspace collections; archive/wiki pages route to a dedicated `wiki_pages` table).
5. The collector notifies the server: `PUT /api/documents/:documentId/status` with `X-Collector-Secret`. Chunk text is stored in Postgres server-side (both the single-locale `searchVector` and the multi-locale `searchVectorMulti`); the collector never writes relational data. URL ingestion mirrors this via `packages/server/src/urlIngestion/urlPipeline.ts`.

### Widget embed flow

1. The parent page loads the loader script served by `packages/widget/src/routes/loader.ts`; the loader emits an iframe (`sandbox="allow-scripts allow-forms"`, no `allow-same-origin`) pointing at the widget route and annotates its config literal `: WidgetBlock` from shared.
2. The browser client (`packages/widget/src/widget/hooks/useWidgetConfig.ts`) reads and validates that block with `parseWidgetBlock()` (permissive: every field defaulted and `.catch`ed) and maps its position via `toWidgetClientPosition()`.
3. Session: `packages/widget/src/middleware/session.ts` validates `X-Session-Token` server-side on every request; anonymous sessions are created by `routes/session.ts`. Each widget's `allowedOrigins` is enforced end to end — the loader's `Referer` becomes a normalized `embedOrigin` in the widget block, the app echoes `X-Widget-Origin` on session/chat/lead requests, and the server's `widgetTenantContext` enforces the origin policy. A restricted widget denies session creation (403, before a session exists) when the visitor origin cannot be determined; `null` or an empty array means embeddable anywhere.
4. Chat: `routes/chat.ts` proxies SSE to the server (`services/widgetApi.ts`, `X-Api-Key: WIDGET_API_KEY`) at `/api/internal/widget/chat/stream`, stripping `thinking` events. The server's `routes/internalWidget.ts` applies `apiKeyMiddleware`, the `widget_enabled` license feature gate, the per-route-family `decideOrigin` allowlist check, and `widgetTenantContext` before reusing the same agent pipeline. Privacy verdicts are BOOLEAN-ONLY (badge + card copy, never the payload).
5. Because the iframe has an opaque origin, persistence lives on the parent page via the `postMessage` storage handshake in `packages/widget/src/utils/widgetStateBridge.ts`; the per-widget `chatMemoryMode`/`chatMemoryValue` pair bounds the client-side restore window (`never`/`hours`/`days`/`session`) without deleting the server's chat rows.

### Inbound chat connectors

1. A platform webhook hits `/api/connectors/telegram/:connectorId/webhook`, `/api/connectors/slack/:connectorId/webhook`, or the `GET`+`POST` pair `/api/connectors/whatsapp/:connectorId/webhook` (`connectorsWebhookRouter`, mounted at `/api/connectors`); a path-filtered raw-body parser captures `rawBody` first (`packages/server/src/index.ts`) because Slack/WhatsApp sign raw bytes; the SaaS billing webhook path (`/api/saas/webhooks`) gets the same treatment with a path-scoped `express.raw` mount before the global JSON parser.
2. `packages/server/src/services/connectors/messageRouter.ts` resolves the session (`sessionResolver.ts`), maps the platform user, and feeds the **same** agent pipeline.
3. Replies go out through registered platform adapters (`packages/shared/src/connectors/platformAdapter.ts`; the four in-tree transports register into `services/connectors/registry.ts` from `initConnectors()` at boot).

### Background jobs

- **pg-boss** (Postgres-backed queue, singleton in `services/jobQueue.ts`) runs the cron-style schedulers: MCP health checks, MCP reaper, synthesis reaper, weekly fidelity sampling, vector cleanup, upload-draft reaping, chat-message retention, the hourly token-quota reset sweep (`services/quotaResetJob.ts`), the hourly **privacy-ledger retention prune** (`services/privacyLedgerPruneJob.ts`, `PRIVACY_LEDGER_RETENTION_DAYS`, default 30), the hourly DLP unmask-event retention prune (`services/dlpUnmaskPruneJob.ts`), DLP document scan/backfill, MCP OAuth token refresh, and the daily connector health sweep. A self-heal guard (`services/pgbossQueueHealthService.ts`) repairs queue-table duplicates before `startJobQueue()` opens the queue. `startJobQueue()` latches a start failure for the lifetime of the process; `getJobQueueState()` reports `not-started | started | failed`, and `/api/health` exposes it as `checks.queue` (a `failed` value degrades the body; the HTTP status stays 200 because the container healthcheck uses `wget --spider`). If Postgres is unavailable, `getBoss() === null` and schedulers stay offline with a warning — there is no fallback timer. `initWikiConsistencyScheduler` is also a pg-boss cron, registered in every mode, not just production.
- **In-process intervals**: one combined OCR/URL-ingestion scheduler polls every 10 seconds (dev and production), and the synthesis pipeline scheduler polls every 10 seconds. The production-only pg-boss cron registrations above are skipped outside `NODE_ENV=production`, except `initWikiConsistencyScheduler`, which runs in every mode.
- **Optional Redis layer** (`services/redisService.ts`): rate-limit stores, JWT `jti` revocation, config/auth caches, SSE fan-out, and the cross-instance buses, leases, and locks described below. Every use degrades gracefully when `REDIS_URL` is absent (`getRedis() === null`); multi-instance deployments must set it on every replica.

### Image generation (Phase 263–264)

The image domain is a job pipeline with a shipped UI as of Phase 264: the `/images` page (`packages/frontend/src/routes/images.tsx`, gated by the `image:generate` permission and the `image_generation` licence), chat request cards (`packages/frontend/src/components/chat/image-request-cards.tsx`) and the admin settings panel (`packages/frontend/src/components/settings/images-settings-panel.tsx`). A `POST …/image-requests` writes one `GeneratedImage` row per requested image (1–4) and enqueues a pg-boss job. The row is the authoritative state machine (`queued → running → succeeded | failed | cancelled`, with `progress`), and the client polls the row set or the servable file. Three engines are dispatchable — OpenAI-compatible images, Gemini, and a local A1111 — selected from the `Provider.imageEngine` value; the engine list, job statuses and typed error family live once in `packages/shared/src/constants/image.ts`.

**Air-gap (D-08).** `NETWORK_EGRESS_BLOCKED` is the operator-facing switch. When it is set, a remote engine (`openai` / `gemini`) fails closed with `image.egress_blocked` **before any DNS resolution or HTTP connect**; the guard keys on the resolved destination, not on the engine label, so a provider labelled `a1111` pointed at a public host is still egress. A local A1111 that is simply down yields the distinct `image.engine_unreachable` with no retry storm.

**A1111 SSRF rules.** The existing `assertSafeProbeUrl` + `createPinnedLookup` guard is reused, never re-implemented. A1111 may target loopback and RFC1918 by definition; cloud-metadata and link-local addresses are refused unconditionally, an IPv6 unique-local (ULA) target is unsupported, and redirects are fail-closed (disabled). The connection is pinned to the resolved IP so a rebinding host cannot re-resolve between check and connect.

**Moderation (D-09).** There is **no local classifier** in v1. The policy is declared as `IMAGE_MODERATION_POLICY = "provider_refusal_only"`: a remote provider refusal maps to the typed `image.moderation_blocked`, which is the seam a future classifier plugs into. An air-gapped install without a cloud classifier is a declared condition, not a silent gap.

**A1111 cancel limitation.** The engine's interrupt is engine-global — it aborts the whole A1111 process, not one queued job — so a shared A1111 instance is treated as single-tenant. Cancel is still idempotent and never charges a discarded late response.

**Metadata and cost.** Every saved image is re-encoded through `sharp` without metadata before the storage write, so A1111's generation parameters embedded in PNG text chunks never leave the server. Cost is resolved from the provider/model tier (a hold at submit of `n × pricePerImage`, settled per produced image, with the unused hold released on failure or cancel); a separate per-user image price is left as a future additive tier.

**Tenancy and lifecycle.** Rows carry `organizationId`, `workspaceId` and `userId`; reads are actor- and workspace-scoped and never enumerate. Tenant erasure unlinks image bytes before deleting rows, and a hard user delete purges both even across organizations; rows keep the soft-delete column and the FK cascade backstop.

**Retention and quota (Phase 264).** A daily 03:00 UTC pg-boss cron (`reaper_generated-images`, `services/images/imageRetentionJob.ts`) soft-deletes images strictly older than `image_retention_days` and purges their bytes; OFF (`""`/non-positive/non-finite) disables only the expiry pass, while the tombstone-reclaim sweep still runs every tick as the backstop for failed or unenqueued purges, and the setting is read fresh on every tick. `services/images/imageQuotaService.ts` applies the instance-level `image_quota_mb` setting (seeded `"1024"` = 1 GiB; `""`/0 = unlimited; an invalid value is treated as unlimited) per workspace against the integer sum of `sizeBytes` over non-deleted rows, and is the single MB→bytes mapping so the list route, submit gate and persist gate cannot disagree.

### Cross-instance and cross-service coordination

With `REDIS_URL` configured, these mechanisms make several server replicas behave as one; without it each falls back to the single-instance behavior noted in [docs/SCALING.md](SCALING.md), which is the operator-facing reference.

| Mechanism | Module | Key / channel | Purpose |
|---|---|---|---|
| SSE fan-out | `packages/server/src/routes/chat.ts` (`publishSSEEvent`) | `sse:chat:<chatId>` pub/sub | an event emitted by one replica reaches SSE clients held by another |
| Chat stop bus | `packages/server/src/services/activeRunRegistry.ts` | `run:abort:<chatId>` | the replica that receives a stop wakes the replica that owns the live stream; the `AbortController` map itself must stay in-process |
| Cache invalidation bus | `packages/server/src/services/cacheInvalidationBus.ts` | `cache:invalidate` with a topic-only JSON payload | a writer clears its own cache and publishes; every replica drops the matching cache. Topics today are `dlp-patterns` (published by `dlpPatternService`, 5-minute TTL fallback) and `widget-origins` (published by `widgetOriginAllowlistService`, 60-second TTL fallback). Unknown topics and malformed payloads are silent no-ops; each handler runs in its own try/catch at warn level. |
| Connector leases | `packages/server/src/services/connectors/connectorPoller.ts`, `connectors/discordGateway.ts` | `poll:connector:<id>`, `gateway:connector:<id>` | exactly one replica polls each Telegram connector and holds each Discord gateway session; the lease is one Lua round trip per connector |
| Distributed locks | `packages/server/src/services/distributedLock.ts` (`withDistributedLock`, `withExclusiveLock`) plus write-path locks (`withPageLock`, `withSessionLock`, `mcpRefreshCoordination`) | redlock | serializes reaper schedulers, archive-page writes, connector-session accounting, and MCP OAuth token refresh across replicas |
| Instance-license convergence | `packages/server/src/services/licenseConvergence.ts` | `license:instance:version`, probed every 30 seconds | a license paste/clear applied on the replica that served the admin request reaches peers without a restart; the synchronous in-process license cache stays in memory because every RBAC/limit check reads it |
| Widget config cache-bust | `packages/server/src/services/widgetCacheBustService.ts` | HTTP push to the widget service (`POST /api/config/:widgetId/cache-bust`) | a widget edit invalidates the widget service's 5-minute config cache; fire-and-forget, with the TTL as the safety net |

Pub/sub is fire-and-forget: a message published while a subscriber reconnects is lost, so every bus has a bounded TTL fallback and the TTL — not the message — is the correctness guarantee. The Redis-null path is a no-op, never an error.

## Key Abstractions

| Abstraction | Kind | Location | Purpose |
|---|---|---|---|
| `shared` schemas | Zod schemas + inferred types | `packages/shared/src/schemas/*.schema.ts` (46) | The single cross-package contract; handlers validate with `safeParse` |
| Shared barrel | Re-export surface | `packages/shared/src/index.ts` | Schemas, constants, connector contract, pure utils, Node-only `loadRootEnv` |
| Shared Rust compute core | Pure Rust library + two generated bindings | `packages/wasm-core/src/` (`dlp/`, `normalizers.rs`, `rrf.rs`), `packages/wasm-core-node/src/lib.rs` | One implementation of DLP scanning, structural normalizers, and RRF fusion, compiled to WASM (browser) and napi (server); fixed corpora are the parity contract |
| WASM loader | Same-origin module loader | `packages/frontend/src/lib/wasm-loader.ts`, `wasm-normalizers.ts` | `loadWasmCore()` returns `{ ok, module }` or typed `wasm-load-failed`; never throws, no TS fallback; `getWasmNormalizers()` memoizes the settled result for the page session, success and failure alike |
| Native RRF loader | Fail-loud native wrapper | `packages/server/src/services/rrfNative.ts` | `createRequire` on `native/rrf.node`; typed `fuse`/`fuseWorkspaces`; throws at import with the rebuild command when absent |
| Quota-breach family | Closed enum + sole constructor | `packages/shared/src/schemas/quota.schema.ts` | `QUOTA_BREACH_KINDS` (`tokens/storage/cost/users/widgets`) and `quotaBreach()`; unknown kinds fail compilation |
| Widget block | Permissive runtime schema | `packages/shared/src/schemas/widgetBlock.schema.ts` | `widgetBlockSchema` / `parseWidgetBlock` / `toWidgetClientPosition`; the loader producer is annotated `: WidgetBlock` |
| Settings registry | Descriptor registry | `packages/frontend/src/lib/settings-sections.ts` | `settingsGroups` owns the grouped navigation order and the section translation keys; `findSettingsItem` is the static lookup; the tab mapping (`SETTINGS_SUBSECTION_PARENT`) comes from shared |
| UI-language policy | Shared resolver + SSR adapter | `packages/shared/src/constants/uiLanguages.ts`, `packages/server/src/services/uiLanguagePolicyService.ts`, `packages/frontend/src/lib/ui-language-policy.server.ts` | One canonical eight-locale vocabulary and fail-open resolution chain for stored config, public auth config, SSR, and the cookie override; SSR adds only caching, timeout, and last-good behavior |
| Provider protocol dispatch | Closed schema + normalization seam | `packages/shared/src/schemas/provider.schema.ts`, `packages/server/src/services/providerService.ts`, `services/providerUrl.ts` | `generic` providers carry a required `endpointType`; `effectiveProviderType()` normalizes it before discovery or streaming, and `buildProviderUrl()` centralizes versioned endpoint construction without dropping vendor path prefixes |
| Prisma singleton | Module-level singleton | `packages/server/src/utils/prisma.ts` | Only `PrismaClient` instantiation; driver adapter `@prisma/adapter-pg`; `withSoftDelete()` helper for `deletedAt: null` filters |
| `PluginContext` | Interface (IoC) | `packages/shared/src/schemas/plugin.schema.ts` | Contract handed to a plugin's `register(ctx)`; `SaaSPluginContext` extends it with the billing/quota/tenant registries, `prismaUnscoped`, the login guard and the tenant-data purger (v2), `WebStudioPluginContext` with `registerUpgradeHandler` + `registerSkill` (v3) |
| Plugin seam registries | Single-slot IoC registries | `packages/server/src/services/{tenantResolverRegistry,loginGuardRegistry,tenantDataPurgerRegistry,billingProviderRegistry,tenantProvisionerRegistry}.ts` | Null-reset overwrite slots behind the optional SaaS forwards; the tenant resolver falls through on null/throw, the login guard fails closed, and the tenant-data purger is core-built and handed to the plugin's consumer |
| Plugin loader core | Shared two-step resolver | `packages/server/src/services/pluginLoaderCore.ts` | `require.resolve` → `require` via `__pluginResolver`; community vs. fail-loud semantics; consumed by `enterpriseLoader.ts` (`[1]`), `saasLoader.ts` (`[2]`), `webstudioLoader.ts` (`[3]`), and `managedLoader.ts` |
| Plugin UI delivery seam | Optional manifest + asset route | `packages/shared/src/schemas/plugin.schema.ts` (`registerFrontendModule`, `mountPluginAssets`), `packages/server/src/routes/pluginAssets.ts` | Server-side per-request filtering of plugin UI entries by permission/feature; assets served same-origin behind a signed cookie; no plugin UI in a Community build |
| `VectorStoreProvider` | Strategy | `packages/collector/src/services/vectorStore.ts` | LanceDB (default), Qdrant, Chroma, Milvus (`milvusProvider.ts`), pgvector (`pgVectorProvider.ts`); swappable via `getVectorStore()`, provider switch needs a collector restart |
| `EmbeddingProvider` | Strategy + pre-flight | `packages/collector/src/services/embeddings.ts` | local (`@huggingface/transformers` v4), hf-local, openai, ollama with availability pre-flight |
| Tenant context | AsyncLocalStorage | `packages/server/src/middleware/tenantContext.ts`, `utils/tenantContext.ts`, `utils/scopedPrisma.ts` | Ambient org/workspace scoping; documented bypass surfaces use the tenant sentinel |
| RBAC / license gates | Middleware | `packages/server/src/middleware/rbac.ts`, `middleware/license.ts` | Every endpoint declares permissions; auth chain is `authMiddleware → tenantContextMiddleware → permission`; license-gated failures return 402 `{ error, feature, tier }` |
| Privacy ledger | Choke-point wrapper + service | `packages/server/src/services/privacyLedgerService.ts` (+ `privacyLedgerPruneJob.ts`) | ONE row per LLM call (online/local + DLP-masked payload); consume-once run summary merged into the `done` event + user-message metadata |
| System config resolver | Precedence resolver | `packages/server/src/services/systemConfigService.ts` | `ALWAYS_READONLY` infra keys are ENV-only; every other setting resolves DB > ENV > default |
| Storage provider | Strategy | `packages/server/src/services/storage/` | `localFsProvider.ts` / `s3Provider.ts` behind a provider seam |
| LLM streaming parsers / facades | Per-provider modules | `packages/server/src/agent/llmStreaming/` | One parser per provider; dispatcher in `index.ts`; `reasoningParsers.ts`, `toolCallParser.ts`, `toolBuilders.ts` shared |
| Chat run registry | In-process map + Redis abort bus | `packages/server/src/services/activeRunRegistry.ts` | `AbortController` per chat; the stop route publishes `run:abort:<chatId>` so the owning replica aborts, with local-only behavior when Redis is absent |
| Cache invalidation bus | Topic fan-out over Redis pub/sub | `packages/server/src/services/cacheInvalidationBus.ts` | Owners register a private clearer per topic (`onCacheInvalidation`) and publish a topic-only message after writing; TTL remains the fallback |
| Connector lease | Single-flight Redis lease | `packages/server/src/services/connectors/connectorPoller.ts`, `connectors/discordGateway.ts` | One replica polls each Telegram connector / holds each Discord gateway session across a multi-replica deployment |
| Instance-license convergence | Version-key probe | `packages/server/src/services/licenseConvergence.ts` | A 30-second probe of `license:instance:version` rebuilds the synchronous in-process license cache on every replica after an admin change |
| Agent memory | Write path + retrieval hook | `packages/server/src/agent/memoryService.ts`, `memoryRetrieval.ts`, `memoryExtraction.ts`, `memoryPathRank.ts`, `memorySandbox.ts` | Per-user-per-workspace memories with authoritative sensitivity classification, DLP/agent-instruction deny-list, and dedup rewrite; `retrieveAndInjectMemory()` is a best-effort per-turn injection in the orchestrator |
| Chat attachment resolver | Silent-filter resolver + context composer | `packages/server/src/services/documentAttachmentService.ts` | `resolveAttachedDocuments()` runs one workspace-scoped `deletedAt: null` query (order-preserving, deduped, 5-cap; unknown/foreign/soft-deleted ids vanish, never a 4xx oracle); `buildAttachedDocumentsContext()` folds each document's chunks into `ragContext` and uses the honest per-file notice for unready documents |
| OCR image-to-text | Shared MIME set + fail-closed gate + extraction | `packages/server/src/ocr/ocrSettings.ts`, `packages/server/src/services/ragOcrService.ts` | `isOcrImage()` owns the accepted image MIME set; `assertImageOcrEnabled()` refuses when `OCR_ENABLED` is off; `extractTextFromImage()` OCRs one image through the same engine resolver as PDFs and returns a temp `.txt` — images are never embedded |

### Single-owner contracts

Five deduplicated contracts are invariants — a fact lives in exactly one module, and producers are pinned by the type system rather than by source-text tests:

- **Quota breach family** — `QUOTA_BREACH_KINDS` is the closed set; `quotaBreach()` is the only blessed constructor; `QuotaError`, `AgencyError`, and the widget-quota verdict are all typed on the payload. The client recognizes the family via `isQuotaBreachPayload` derived from the schema, not a second literal list.
- **Settings registry** — the grouped section order is declared once in `settingsGroups` (`packages/frontend/src/lib/settings-sections.ts`); the tab mapping (`SETTINGS_SUBSECTION_PARENT`) is owned by `packages/shared/src/constants/permissions.ts` because `visibilityService` consumes it too. `settings-sections-i18n.test.tsx` asserts on the registry, not source text.
- **UI-language vocabulary and policy** — `UI_LANGUAGE_CODES` is the canonical ordered locale tuple; `resolveUiLanguagePolicy()` owns fail-open CSV/config resolution and `normalizeUiLanguagePolicy()` owns untrusted public-payload normalization. The frontend's `resources.ts` follows the same bundle order, while the server and SSR layers call the shared functions instead of maintaining independent fallback rules.
- **Widget block** — `widgetBlockSchema` + `parseWidgetBlock` + `toWidgetClientPosition` own the resolved block; the server's wire shape remains `widgetConfigResponseSchema` in `packages/shared/src/schemas/widget.schema.ts` (the pre-resolution row).
- **RRF fusion math** — `packages/wasm-core/src/rrf.rs` is the sole implementation of ranking; the TS `rrfFuse` / `rrfFuseWorkspaces` functions are parity references only, and both bindings apply identical pre-normalization. `hybridSearchService.ts` owns which variant runs and everything around the math.

### Prisma soft-delete pattern

All database access goes through the singleton in `packages/server/src/utils/prisma.ts` — never instantiate `PrismaClient` directly, because the singleton owns the `@prisma/adapter-pg` driver-adapter pool and the `globalThis` guard. Soft deletes via a `deletedAt` timestamp are the norm: 202 server source files (93 excluding tests) filter on `deletedAt: null`, and the exported `withSoftDelete(where)` helper keeps `deletedAt: null` where-clauses type-safe without `as any` casts. Hard deletes are the documented exception (for example MCP connection uninstall). Plugin code receives the same singleton through the plugin context rather than creating its own client.

## External Surfaces: Widget vs MCP vs Chat Connectors

Three external chat/tool surfaces feed the SAME agent pipeline, each with a different trust slot. Terminology (used verbatim across docs and code):

- **MCPConnection** — tools the agent *calls* (org-scoped OAuth connections; skills/MCP servers the agent invokes at execute-time).
- **ChatConnector** — an inbound chat channel (Telegram/Discord/Slack/WhatsApp conversation) feeding the same agent pipeline.
- **Widget** — the embedded web chat channel (the public website visitor surface).

| Property | Widget | MCPConnection | ChatConnector |
|----------|--------|---------------|---------------|
| Tenancy slot | Widget row (org-sentinel default) + workspace/archive binding | MCPConnection row (org + optional workspace scope) | ChatConnector row (org-sentinel default) + workspace (KB) binding |
| Auth surface | Per-site widget API key (`X-Api-Key`, validated via a stored HMAC-SHA256 digest lookup — no plaintext compare); the embed itself is unsigned | OAuth org connections + MCP transports (OAuth/static-header); connector tools resolve tokens server-side | Platform credentials pasted at create (bot token, signing/app secret, verify token), encrypted per-call, never echoed |
| Session semantics | Per-site visitor sessions (`X-Session-Token`, widget session TTL) | No chat session — tool calls ride the chat's ALS tenant window | Persistent ConnectorSession per (connector, platform user), 24h rolling TTL; expired sessions resolve against the SAME Chat (continuity) |
| Sink | Widget SSE chat stream proxied by the widget service (privacy verdicts are BOOLEAN-ONLY) | Skill/tool results back into the chat message stream | Platform outbound API (Bot API / REST / Web API / Graph), reply logged as ConnectorMessage out-rows |

One OAuth stack: the ChatConnector Slack install ("Add to Slack") rides the SAME `oauthProviderRegistry` the MCP connections use — the provider registry, signed-state service, and token lifecycle are shared. The connector callback writes the token into the connector row instead of an MCPConnection row and skips the expiry write (Slack bot tokens do not expire).

## Directory Structure Rationale

```
packages/
  shared/       Zod schemas, constants, types; zod is its only dependency
                (46 schemas). Built to dist/ for server/collector/widget;
                aliased to src/ for frontend and widget tests. Exists to
                guarantee one contract across all packages.
  wasm-core/    Rust core (DLP engine, structural normalizers, RRF fusion).
                wasm-pack emits the gitignored pkg/ consumed by the
                frontend alias; the crate is also linked as an rlib by
                wasm-core-node. Private, never published.
  wasm-core-node/ napi-rs twin over wasm-core::rrf. build.mjs runs cargo
                and stages the platform addon as gitignored
                native/rrf.node, loaded by path from the server.
  server/       Express 5 API. routes/ (65 files: 62 domain routers + the
                e2eHelpers.ts dev/test module, oauthStartCapacity.ts and
                pluginAssets.ts), middleware/, filters/, agent/ (ReAct +
                memory + MCP + skills + connectors), services/ (155 top-level
                .ts files, business logic), ocr/, urlIngestion/, templates/
                (seed templates, copied to dist/templates by build +
                Dockerfile.server), prisma/ (Prisma schemas including the
                enterprise, SaaS, and Web Studio fragments, seed.ts,
                65 migrations).
                The monolith concentrates all relational state here.
  collector/    Parse/chunk/embed pipeline. Deliberately free of the ORM so it
                can be deployed, scaled, and air-gapped separately from the
                server.
  frontend/     TanStack Start SSR app (admin + chat UI): routes/, router.tsx,
                start.ts, server.ts (SSR error wrapper + /healthz), queries/
                (TanStack Query), lib/ (Zustand stores, api client, base-path
                helper), hooks/ (streaming + shared behavior), components/
                (incl. settings registry), i18n/ (8 locales), plugin-runtime/
                (the four emitted facades). Builds to .output/ via Nitro
                node-server — not dist/, and not a static SPA bundle.
  widget/       Embeddable widget: an Express service (routes/, middleware/,
                services/) plus the Preact bundle source (src/widget/) served
                from dist-widget/.
src-tauri/      Tauri v2 desktop shell — supported Linux `.deb`/AppImage,
                Windows NSIS installer and macOS `.dmg`/`.app` app
                (bundled PG19 + sidecars; see docs/TAURI_DESKTOP.md).
e2e/            Playwright specs + seeding (globalSetup.ts).
docker/         Compose files, per-service Dockerfiles, nginx confs, ollama/.
scripts/        CI gates and release tooling (.cjs).
docs/           Architecture, deployment, and operator runbooks (UPPERCASE .md).
```

The organization follows the deployment boundary: anything that must run in its own container (server, collector, widget) is its own package with CJS builds; the frontend is an ESM Vite/Nitro SSR bundle served by nginx, and the widget bundle is ESM/Vite; everything that must stay identical across packages (schemas, constants, permission names, license tiers) lives in `shared` so drift is impossible by construction, and behavior that must stay identical across the TypeScript/Rust boundary (DLP scanning, structural normalizers, RRF ranking) lives in `wasm-core` behind a fixed-corpus parity gate.

## Architectural Constraints

- **One-way package graph.** Only `@simmetric-chat/shared` crosses TypeScript package boundaries. Server-collector communication is HTTP + `X-Collector-Secret` only; the ingest request/response contract is pinned by `packages/shared/src/__tests__/ingestSchemas.test.ts`. pnpm strictness requires every import to be declared by the consuming package. The Rust crates are shared as compiled artifacts (WASM package + native `.node`), not as npm imports.
- **No TypeScript fallback for the compute core.** `hybridSearchService.ts` imports `rrfNative` at module load; a missing or broken `native/rrf.node` throws immediately with the rebuild command, and the frontend `loadWasmCore()` returns a typed `{ ok: false }` that consumers must render as the localized error state. Do not reintroduce a JS fallback, a try/catch degradation, or a second ranking implementation — the server-side DLP gate and the parity corpora are the guarantees.
- **Rust artifacts are build inputs, not committed files.** `packages/wasm-core/pkg/`, `packages/wasm-core-node/native/`, and `packages/frontend/public/wasm/` are gitignored and produced by turbo (`@simmetric-chat/wasm-core#build`, `@simmetric-chat/wasm-core-node#build`) or by the explicit build commands. A Rust toolchain and pinned `wasm-pack` are prerequisites for a frontend/server build; direct commands that bypass turbo (bare `frontend dev`, `server test:integration`, E2E) need the artifacts pre-built.
- **Cross-language behavior is corpus-pinned.** Changing DLP patterns, normalizers, or RRF semantics requires updating the Rust core, the TypeScript reference, and the shared corpus under `packages/wasm-core/fixtures/` together; the four parity suites (`dlp-parity`, `normalizers-parity`, `rrf-parity`, `rrfNativeParity`) fail on any divergence.
- **Module formats differ by package.** Root and frontend are ESM; server, collector, shared, and widget are CJS. The two Rust crates are outside this matrix (`cdylib`/`rlib`). Respect each package's `tsconfig` `module`.
- **Shared must be built** for the server, collector, and widget runtime builds and for the server/collector Jest runs (`shared/dist/index.js`); the frontend aliases shared **source** in both Vite and vitest, and widget tests map it in Jest. After editing `packages/shared/src/**`, rebuild shared or run via turbo.
- **Optional dependencies must degrade.** pg-boss, Redis, the collector (RAG falls back to FTS-only), alternate vector stores, and the plugin packages all have null-safe fallbacks. Never make them boot-critical.
- **Images are OCR-to-text only.** The accepted image MIME set lives once in `packages/server/src/ocr/ocrSettings.ts`; both upload seams and `forwardToCollector` refuse an image when `OCR_ENABLED` is off (fail-closed, actionable message), and the collector receives the OCR-extracted `.txt` (`ocrMode: "skip"`), never image bytes. Do not add direct image embedding, a second MIME list, or an empty-document fallback; the KB image path stays on its separate `createOcrJob` route.
- **Cross-instance correctness has a TTL floor.** Every Redis bus is fire-and-forget, so any per-process cache that participates in one keeps a bounded TTL as the correctness fallback; a missed invalidation is an eventual-consistency case, not a lost update. A new shared cache registers a topic through `cacheInvalidationBus` and documents its TTL.
- **Boot order is test-enforced.** `packages/server/src/__tests__/bootOrder.test.ts` pins the sequence documented above (enterprise before SaaS, then the one-shot cost-enforcement posture announcement, then Web Studio and managed plugins; plugin asset routes and the upgrade dispatcher after every loader; all after license init; catch-alls last). Reordering risks plugin routes mounting before the license tier is known, announcing enforcement before the SaaS billing slot is final, or making plugin routes unreachable.
- **Additive-only migrations.** Schema changes to `packages/server/prisma/schema.prisma` require `pnpm audit:migrations` and a regenerated `docs/MIGRATION_AUDIT.md` in the same PR; destructive migrations need explicit consent. See `docs/MIGRATION_SAFETY.md`.
- **Single runtime config.** The repo-root `.env` is the only runtime environment file (loader: `process.env` > root `.env` > Zod default, in `packages/shared/src/config/loadEnv.ts`). `JWT_SECRET` and `COLLECTOR_SECRET` are strictly required; `DATABASE_URL` has a code default. Infra keys (`JWT_SECRET`, `DATABASE_URL`, ports, URLs) are environment-only; every other system setting resolves DB > ENV > default via `services/systemConfigService.ts`.
- **Settings visibility is shared-owned.** `SETTINGS_SUBSECTION_PARENT` drives both the frontend rail and the server `visibilityService`; do not redeclare the tab mapping per package.
- **Vector-store switching requires a restart.** The collector's `getVectorStore()` is a module-level singleton; the provider (LanceDB default, or Qdrant/Chroma/pgvector/Milvus) is fixed on the first vector operation — the provider name prefers the server's system config (`GET /api/system/settings/vector-db-config`) and falls back to env vars.
- **Graceful shutdown ordering.** MCP connections close, pg-boss drains, and plugin shutdowns run in reverse load order (managed, then Web Studio, then SaaS, then enterprise; each loader gets its own slice inside the 5s outer cap) before `prisma.$disconnect()`, inside the outer shutdown race in `packages/server/src/services/shutdownSequence.ts` (the 5s `setTimeout` + `Promise.race` at lines 117-118).
- **i18n strict parity and request isolation.** The eight locale catalogues in `packages/frontend/src/i18n/locales/` (`en, it, ru, de, es, fr, zh, pt`), gated by `packages/frontend/scripts/i18n-check.mjs`, must stay in parity. SSR uses a request-local i18n clone and never mutates the shared singleton while rendering; language-policy failures remain fail-open rather than turning a page render into a 500/503.

## Cost & Quota Layer

Model pricing on `ProviderModel` (Decimal(18,10)); `WorkspaceTokenUsage` cost snapshot columns (Decimal(18,6)); `modelPricingService` with a TTL-5min cache; cost computed in the orchestrator's finally block (fail-open to no-cost); the `done` event and cost endpoints carry the JSON-safe snapshot. The hold-and-settle COST-quota engine lives in `services/costQuotaService.ts` (`QuotaBalance`/`QuotaHold` rows, EUR-in-cents resolution chain, kind-cost reset + reaper); the TOKEN-quota reset sweep lives in `services/quotaService.ts` + `services/quotaResetJob.ts`. Both settle at the same orchestrator usage seam. The engine also covers the named-plan **tier catalog** (`QUOTA_COST_TIERS` + `users.costQuotaTier`), the **kind-token metering wall** (reserve-before-call, kind-aware exact settle in one transaction), OCR/wiki-embedding pricing (never free), draft commit-door holds, and the retry in-flight guard (409 cancel-first). `services/costEnforcementSeam.ts` resolves the SaaS billing-provider slot on every call: Community without a provider uses the declared no-op, while a commercial license with a missing or throwing reserve member denies the reserve with the fixed client-safe `Cost enforcement unavailable` message. Read failures retain their no-op display fallback, settlement failures leave holds to the TTL reaper, and `licensePostureRegistry.ts` supplies the license truth without introducing a service import cycle. See docs/MODEL_COSTS.md and docs/QUOTAS.md.
