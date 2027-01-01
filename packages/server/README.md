<!-- generated-by: gsd-doc-writer -->
# @simmetric-chat/server

Express API backend for Simmetric Chat. Handles authentication (JWT, API keys, TOTP multi-factor authentication), RBAC, multi-tenant organization scoping, agent orchestration with SSE streaming, full-text chat search and vaulted-secret reveal, document management, workspace/project scoping, custom skills, DLP document masking, storage providers (LocalFS/S3), webhooks, push notifications, analytics, cost/usage quotas, chat connectors, image generation (request lifecycle, composer catalog, and gallery), the plugin manager (native enterprise/SaaS/Web Studio seams plus in-process managed plugins), the MCP marketplace, per-chat model management, hardened web search, the host-native env editor, and the embeddable widget system.

Part of the [Simmetric Chat](../../README.md) monorepo. This is a **private package** — it is not published to any registry; it is built and run from the workspace. For a navigation-oriented map of the server (entry point, middleware order, route ownership, boot sequence), see [`docs/server/overview.md`](../../docs/server/overview.md).

## Overview

This package is the core HTTP API server for the Simmetric Chat platform. It exposes REST + SSE endpoints consumed by the frontend, collector, and external widget clients, and orchestrates LLM interactions via a ReAct agent loop with hybrid RAG search.

- **Port**: `3000` (configurable via `SERVER_PORT`)
- **Protocol**: HTTP/SSE (Web Push via VAPID)
- **ORM**: Prisma 7.10.x (`^7.10.1`) with PostgreSQL (`@prisma/adapter-pg` + `pg` Pool, singleton at `src/utils/prisma.ts` with the `withSoftDelete()` helper — never `new PrismaClient()` outside the singleton)
- **Job scheduling**: pg-boss cron jobs (MCP health check + OAuth refresh, MCP/synthesis/upload-draft/chat-message reapers, generated-image retention reaper, image-generation stale-row sweep, vector cleanup, fidelity sampling, wiki consistency, token-quota reset sweep, privacy-ledger retention prune, DLP unmask-event retention prune, connector health sweep) plus the one-shot DLP scan/backfill, image-generation, and image byte-purge queues — graceful degradation to offline when Postgres is unavailable; the OCR and synthesis pipelines run as in-process 10-second pollers
- **Privacy ledger**: every LLM call is logged online/locally by a client-level choke-point (`services/privacyLedgerService.ts` — ollama client method-wrapper + llmStreaming dispatch arms); online rows carry the DLP-masked payload (64KB cap); the per-request aggregate rides the `done` event + user-message metadata; admin panel + scoped surfaces (`routes/privacyLedger.ts`, `routes/chatPrivacyLedger.ts`); widget verdicts are boolean-only
- **Auth**: JWT (Bearer, with UUIDv4 `jti` claims), API keys (`X-Api-Key`, HMAC-SHA256 verified), and core-owned TOTP multi-factor authentication (`otpauth` — enrollment, single-use login challenge, recovery codes, global 2FA policy, `rl:mfa:` limiter)
- **Module system**: CommonJS, TypeScript target `ES2022`, `strict: true`
- **Plugin seams**: optional native plugins loaded at boot — `@simmetric-chat/enterprise` via `src/services/enterpriseLoader.ts` (SSO/SCIM/LDAP, audit log, white-label branding, backups), `@simmetric-chat/saas` via `src/services/saasLoader.ts` (SaaS contract v2 — multi-tenancy, storage providers), and `@simmetric-chat/web-studio` via `src/services/webstudioLoader.ts` (contract v3 — IDE shell and preview proxies, gated first by the `web_studio_enabled` tier flag). In-process managed plugins installed through `/api/plugins` are loaded via `src/services/managedLoader.ts`. Shared loader machinery lives in `src/services/pluginLoaderCore.ts`. Absent = community mode (graceful); a broken enterprise/SaaS/Web Studio install is fail-loud `process.exit(1)`, managed plugins fail soft. Plugin-shipped assets are served by `routes/pluginAssets.ts` and WebSocket upgrade handling goes through the single core-owned dispatcher in `services/upgradeDispatcher.ts`. See `docs/ENTERPRISE_PLUGIN.md`, `docs/PLUGINS.md`, and `docs/ARCHITECTURE.md`.
- **Multi-tenancy**: every authenticated JWT router carries `tenantContextMiddleware` (auth → tenant → permission); `src/utils/scopedPrisma.ts` adds the tenantScope Prisma extension (defense-in-depth read scoping on direct non-null-org models). `DEFAULT_ORG_ID` covers community installs.
- **Native RRF core**: hybrid RAG ranking runs in the shared Rust core through the napi-rs addon loaded by `src/services/rrfNative.ts`. The loader uses `createRequire` to resolve `packages/wasm-core-node/native/rrf.node` and throws at import time with the exact rebuild command when the artifact is missing or incomplete — there is **no TypeScript fallback** by design. `hybridSearch` and `multiWorkspaceHybridSearch` call the native `fuse` / `fuseWorkspaces`; the exported TS `rrfFuse` / `rrfFuseWorkspaces` remain only as the parity reference.
- **Scale layer**: optional Redis (`REDIS_URL`) enables multi-instance horizontal scaling — shared rate-limit stores, distributed locks (redlock), per-connector ownership leases, JWT `jti` revocation blacklist, auth-context caching, SSE pub/sub fan-out, cross-instance chat-run abort, a per-process cache-invalidation bus, instance-license convergence, and system-config caching. All Redis features degrade gracefully to single-instance mode when `REDIS_URL` is absent.
- **Chat connectors**: a community feature end to end. CRUD + webhook + OAuth-callback routes and the Telegram/Discord/Slack/WhatsApp platform adapters all live in this build; `initConnectors()` registers the four adapters into the fail-closed registry and arms the Discord Gateway reconciler at boot, with no licence flag and no plugin. The shared poller (`services/connectors/connectorPoller.ts`) ticks every `CONNECTOR_POLL_INTERVAL_MS` (default 3s) in dev and production.
- **Usage & cost quotas**: token quotas with an hourly reset sweep (`routes/quota.ts`, `services/quotaService.ts`), a hold-and-settle cost-quota engine (`services/costQuotaService.ts`), per-user model pricing (`routes/userModels.ts`, `/api/users` + `/api/me`), per-currency cost endpoints (`routes/chatCost.ts`), and a plugin-provided SaaS pricing surface at `/api/system/saas-pricing` (`saas_pricing_markup` flag; the core keeps only a catch-all 402/501 fallback). See `docs/QUOTAS.md` and `docs/MODEL_COSTS.md`.
- **System configuration & env editor**: `GET`/`PUT /api/system/env` (admin-only, host-native deployments only — masked values, shared allowlist of 26 editable env keys, key-name-only audit) plus `POST /api/system/restart` (audits, returns 202, then runs the graceful shutdown sequence); deployment detection (`services/deploymentDetectionService.ts`) classifies host-native / docker / coolify / desktop deployments and keeps the editor read-only outside host-native. Twelve settings are runtime-promotable through `services/runtimeSettingsService.ts` (DB > ENV > default, no restart).
- **Web search hardening**: runtime SearXNG search and the admin `POST /api/system/settings/web-search-test` diagnostic share one guarded fetch path (`services/webSearchGuard.ts` — SSRF check + DNS pinning), one URL normalizer (`webSearchUrl.ts`), one sanitized failure log (`webSearchFailureLog.ts`), and a closed error taxonomy (`webSearchErrorClassifier.ts` + shared constants).
- **Chat search & vaulted secrets**: full-text chat search (`GET /api/workspaces/:workspaceId/chats/search`) and on-demand reveal of local-chat vaulted DLP secrets (`POST /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal`, owner/author only, `Cache-Control: no-store`, audited as `chat_reveal`).

## Entry Points

| File | Purpose |
|------|---------|
| `src/index.ts` | Main application entry point — exports `createApp()` (route wiring, used by supertest integration tests; deliberately omits the 404/error catch-alls), `mountCatchAlls()`, `isE2eHelpersMounted(env)` (pure predicate gating the `/api/__tests__` harness router on non-production plus `E2E_RUN=1` or `NODE_ENV=test`), `initFidelitySamplingScheduler()`, and a default export. When run directly it creates the HTTP server without binding and awaits the pre-bind boot chain in `services/bootServer.ts` (real implementations bound by `services/bootDefaults.ts`): production guards (`ENCRYPTION_KEY` fail-loud, `REDIS_URL` advisory) → `prisma.$connect()` → auto-seed (roles/permissions/menu sections → `initLicense()` → `resolveInstanceLicenseFromDB()` → workspace templates → config defaults + setup-wizard-mode derivation → widget service account + widget API-key row, bootstrap admin (the MCP marketplace catalog is not seeded at boot; it is owned by `prisma db seed` — `prisma/seed.ts`, `MCP_CATALOG_ENTRIES`) → workspace-role advisory → idempotent backfills incl. ArchivePage titles, `localLLMOnly` propagation, `raw/`→`raw_sources/` rename, `searchVectorMulti`, `chatCreatedBy`, `chatSearchVectorMulti` → `initPostgreSQLFTS()` → `initFilters()` → `autoDetectOllama()` → `healPgbossQueueDuplicates()` → `startJobQueue()` (pg-boss) → `loadEnterprisePlugin(app)` → `loadSaaSPlugin(app)` → cost-enforcement posture → `loadWebStudioPlugin(app)` → `loadManagedPlugins(app)` → `installPluginAssetRoutes(app)` → `attachUpgradeDispatcher(server, …)` → community LDAP composite route (`/api/auth`) → `mountCatchAlls()` → `server.listen()` → post-bind Ollama model refresh → production-only schedulers (MCP health check, MCP/synthesis/upload-draft/chat-message reapers, generated-image retention reaper, vector cleanup, fidelity sampling, quota reset, privacy-ledger prune, DLP unmask-event prune, connector health check, MCP OAuth refresh, MCP connection init, DLP document scan + backfill one-shot queues, image-generation consumer + stale-row sweep, image byte-purge worker) → orphaned `raw/` file cleanup, the OCR + synthesis pipeline pollers, the wiki-consistency cron, the connector poller, and `initConnectors()` (dev and production alike) → graceful shutdown via `services/shutdownSequence.ts` (SIGTERM/SIGINT and the plugin-manager restart route; 5s race; teardown order: connector poller + Discord Gateway stop and license-convergence probe stop → MCP connections → pg-boss drain → managed plugins → upgrade-dispatcher detach → Web Studio → SaaS → enterprise → `prisma.$disconnect()`; then `process.exit(0)`) |
| `src/services/bootServer.ts` / `bootDefaults.ts` | Awaited, sequential, DB-free-testable pre-bind boot chain (`BootDependencies`, ends with the single `server.listen()`) and the production-defaults factory that binds every DB/seed/loader/mount step. Fail-loud on a pre-bind throw lives in the caller (`index.ts`). |
| `dist/index.js` | Compiled output for production (`pnpm build` then `pnpm start`, guarded by `check:build-freshness`) |

Production boot requires `ENCRYPTION_KEY` (fail-loud `process.exit(1)` when unset — the legacy `scryptSync(JWT_SECRET)` fallback is disabled in production).

## Prerequisites

- **Node.js >= 26** (root `package.json` `engines`: `>=26.0.0`)
- **pnpm 12.30.1** (root `packageManager`)
- **PostgreSQL** reachable via `DATABASE_URL`
- **Rust toolchain** (`cargo` on `PATH`) — the server imports the native RRF addon at module load and has no TypeScript fallback. Turbo builds `@simmetric-chat/wasm-core-node#build` automatically for server `build` / `test` / `dev`; direct `pnpm --filter server test` / `test:integration` runs bypass turbo and need `pnpm --filter @simmetric-chat/wasm-core-node build` first.

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start the server with `tsx watch` (auto-reload). This package script starts only the server — run the root `pnpm dev` (Turborepo) to run all services, which also builds the native RRF addon first |
| `pnpm start` | Verify build freshness then run compiled production build (`node dist/index.js`) |
| `pnpm build` | Compile TypeScript to `dist/` (via `tsconfig.build.json`) and copy workspace templates (`src/templates/*.json` → `dist/templates/`) and the DLP eval fixtures (`scripts/copy-build-assets.cjs`). Via turbo, `@simmetric-chat/wasm-core-node#build` runs first |
| `pnpm typecheck` | Run `tsc --noEmit` |
| `pnpm lint` | Run oxlint on `src/` |
| `pnpm test` | Run Jest unit tests (mocked DB, `@swc/jest` transform). Turbo builds the native RRF addon first; a direct `pnpm --filter server test` needs `pnpm --filter @simmetric-chat/wasm-core-node build` pre-run |
| `pnpm test:integration` | Run Jest integration tests against real PostgreSQL (`jest.config.integration.js --forceExit`). Bypasses turbo, so build the native RRF addon first |
| `pnpm db:generate` | Regenerate Prisma client + run `scripts/fix-prisma-pnpm.cjs` symlink fix |
| `pnpm db:migrate` | Apply Prisma migrations interactively (`prisma migrate dev`) |
| `pnpm db:migrate:guard` / `pnpm db:migrate:reset:guard` | Guarded migration/reset runners (safety checks before destructive DB operations) |
| `pnpm db:seed` | Seed default roles, permissions, templates, config |
| `pnpm audit:migrations` | Audit Prisma migrations for destructive operations (regenerates `docs/MIGRATION_AUDIT.md`) |
| `pnpm generate-apikey` | Mint a general user-scoped API key (HMAC-SHA256 `key_hash`; needs an admin user + `API_KEY_HMAC_SECRET`) — not the widget runtime key |
| `pnpm rotate-encryption-key` | Rotate the AES-256-GCM encryption key |
| `pnpm verify-encryption-key` | Verify encryption key integrity |
| `pnpm license:check` | License diagnostics CLI — exit codes: `0` valid/entitled, `1` key does not entitle, `2` env error; `-- --json` for machine-readable output |
| `pnpm check:build-freshness` | CI/local guard ensuring `dist/` is up to date with `src/` |
| `pnpm smoke:ollama` | Dual-runtime (tsx CJS vs node dist) `ollama` package resolution gate |
| `pnpm smoke:license-e2e` | End-to-end gate for the license diagnostics surface (diagnose endpoint + CLI, canary-absence checks) |
| `pnpm smoke:multi-instance` | Two-instance Redis scale smoke (jti revocation, shared rate-limit bucket, distributed locks) |

`pnpm db:generate` must run before build/lint/typecheck/test — the turbo `build` task depends on it.

Run any of these from the workspace root with `pnpm --filter server <script>` (e.g. `pnpm --filter server test`).

## Directory Structure

```
src/
  index.ts              # Express app bootstrap (createApp + mountCatchAlls) and server startup; pre-bind boot chain lives in services/bootServer.ts
  routes/               # Domain route files (one per resource, 68 files)
  services/             # Business logic and domain services (185 top-level .ts files + connectors/, images/, storage/, synthesis/, __tests__/ subdirectories)
  middleware/           # Express middleware (auth, RBAC, rate limit, license, widget CORS, archiveAccess, uploadGate, tenantContext)
  agent/                # ReAct orchestrator, LLM streaming (llmStreaming/), MCP client/server, skills, memory, first-party connectors
  config/               # Environment validation (env.ts), Swagger spec (swagger.ts)
  filters/              # Content filter plugin chain (filterRegistry, filterChain, plugins/dlp.ts)
  ocr/                  # OCR pipeline internals (modelRegistry, stages, quality scoring, pdf renderer, tesseract client, image-attachment gate in ocrSettings)
  urlIngestion/         # URL ingestion pipeline
  utils/                # Prisma singleton + tenantScope extension, logger, tenant context, process instance identity, file/archive helpers, SSRF guard
  types/                # Ambient type declarations (redlock.d.ts, swagger-jsdoc.d.ts)
  templates/            # Workspace template definitions (JSON)
  smoke/                # Runtime smoke scripts (ollamaJs.smoke.ts)
  __mocks__/            # Test mocks
  __tests__/            # Unit and integration tests + helpers/fixtures (621 files under src/__tests__/; 541 unit + 39 integration test files under src/, plus 3 under scripts/__tests__/; 654 files across all src/**/__tests__/ directories)
prisma/
  schema.prisma         # Database schema (single source of truth)
  schema-enterprise.prisma  # Enterprise SSO schema fragment (merged at generate time by Prisma directory mode)
  schema-saas.prisma    # SaaS billing schema fragment (merged the same way)
  schema-webstudio.prisma  # Web Studio physical tables (WebStudioProject/AuditReport/Setting), merged the same way
  seed.ts               # `prisma db seed` — idempotent RBAC seed
  migrations/           # Prisma migration files
prisma.config.ts        # Prisma 7 config (directory mode via `schema: "prisma"`, migrations path, datasource URL)
scripts/
  generate-widget-apikey.js
  lib/apiKeyDigest.js   # HMAC digest shared with apiKeyService, parity-tested
  lib/prismaClient.js   # Prisma 7 driver-adapter client for standalone scripts
  fix-prisma-pnpm.cjs
  audit-migrations.ts
  migrate-guard.ts
  migrate-reset-guard.ts
  check-license.ts
  rotate-encryption-key.ts
  verify-encryption-key.ts
  encrypted-columns.ts  # dependency-free registry of every encrypted column, shared by the two key CLIs
  smoke-license-e2e.ts
  smoke-multi-instance.ts
  backfill-model-display-names.ts
  backfill-usage-chatid.cjs
  backfill-widget-chat-link.cjs
  diag-cost-sources.cjs
  make-plugin-fixture.cjs
  fix-ollama-baseurl.js
  check-build-freshness.cjs
  copy-build-assets.cjs # cross-platform copy of templates + DLP eval fixtures into dist/
  reindex-chunkids.ts
  reindex-archive-wiki.ts
  inspect-embeddings.ts
  inspect-mcp.ts
  inspect-rag.ts
  replay-agent.ts
  fix-vector-url.ts
  verify-squash-identity.ts
  verify-squash-seed.ts
  istruzioni-widget-apikey.txt
  __tests__/            # Script unit tests (check-license, reindex-chunkids, …)
```

The Prisma client is generated into the package-local `node_modules/.prisma/client` (explicit `output` in `schema.prisma`); `scripts/fix-prisma-pnpm.cjs` creates the symlink that makes the runtime `@prisma/client` require chain resolve under pnpm. There is no `src/generated/` directory.

### Key Directories

- **`routes/`** — HTTP route handlers. One file per domain: `auth.ts` + `authLdapComposite.ts` (community LDAP local-fallback router), `users.ts`, `roles.ts`, `agency.ts` (web-agency sub-users), `workspaces.ts`, `projects.ts`, `documents.ts`, `chat.ts` + chat splits (`chatCrud.ts`, `chatList.ts`, `chatAgentConfig.ts`, `chatExport.ts`, `chatImport.ts`, `chatRetention.ts`, `chatTokens.ts`, `chatCost.ts`, `chatPrivacyLedger.ts`, `chatSearch.ts` full-text search, `chatSecrets.ts` vaulted-secret reveal), `images.ts` (image request lifecycle: submit/status/file/cancel) + `imageGallery.ts` (chat-scoped and workspace image lists), `privacyLedger.ts` (admin surface), `widgets.ts`, `internalWidget.ts`, `htmlSnippets.ts` (widget HTML snippet library), `mcp.ts`, `mcpPins.ts`, `mcpOAuthCallback.ts`, `oauthStartCapacity.ts` (shared 503/429 capacity-refusal mapping for the MCP and connector OAuth-start routes), `marketplace.ts`, `connectors.ts` + `connectorOAuthCallback.ts`, `archives.ts` + archive splits (`archiveIndex.ts`, `archivePages.ts`, `archiveSearch.ts`, `archiveGraph.ts`, `archiveConfig.ts`, `archiveExport.ts`, `archiveImport.ts`, `archiveSchemaTemplates.ts`), `synthesis.ts`, `ocr.ts`, `providers.ts`, `providerPresets.ts`, `userModels.ts` (serves both `/api/users` and the `/api/me` own-key family), `analytics.ts`, `quota.ts`, `settings.ts` (`POST /vector-db-test` + the `vector-db-config` milvus arm, `PUT /two-factor-policy`, `GET`/`PUT /dlp-model`, `POST /web-search-test`, `POST /mail-test`), `system.ts`, `systemEnv.ts` (admin host-native env editor + `POST /restart`), `license.ts`, `templates.ts`, `skills.ts`, `uploads.ts`, `wikilinks.ts`, `wikiChat.ts`, `webhooks.ts`, `push.ts`, `apiKeys.ts`, `health.ts`, `memories.ts`, `filters.ts`, `dlpPatterns.ts`, `plugins.ts`, `pluginAssets.ts` (core-served plugin asset mounts), `e2eHelpers.ts`. SSO (SAML/OIDC), SCIM, backups, and Web Studio are mounted by their plugins (`ctx.mountProtected` / `ctx.mountPublic`, plus `registerUpgradeHandler` for Web Studio) — in a community build those paths 404 (except `POST /api/auth/ldap/login`, which falls through to `authLdapComposite.ts` local auth when the SsoConfig row reports provider `ldap`). The SaaS pricing surface (`/api/system/saas-pricing`) is not a route file — it is a plugin-owned inline catch-all fallback mounted in `src/index.ts`.
- **`services/`** — Business logic. Auth/RBAC (`authService.ts`, `apiKeyService.ts`, `mfaService.ts`, `mfaChallengeService.ts`, `mfaPolicyService.ts`, `loginGuardRegistry.ts`, `licenseService.ts`, `pluginLicenseService.ts`, `organizationService.ts`, `agencyUserService.ts`, `visibilityService.ts`, `visibilityScopeService.ts`, `personalWorkspaceService.ts`), search/RAG (`hybridSearchService.ts`, `ftsService.ts`, `rrfNative.ts` — the fail-loud native RRF loader, `chatSearchService.ts`, `wikiEmbeddingService.ts`, `rerankService.ts`), archives/wiki (`archiveService.ts` + archive helpers, `wikiGraphService.ts`, `wikiLinkService.ts`, `wikiWriteService.ts`, `wikiLockService.ts`, `wikiMarkdownService.ts`), quotas/costs (`quotaService.ts`, `costQuotaService.ts`, `quotaResetJob.ts`, `modelPricingService.ts`, `userModelService.ts`, `billingProviderRegistry.ts`), image generation (`images/` — request orchestration, per-workspace byte quota, retention and byte-purge jobs, OpenAI/Gemini/A1111 adapters, egress guard, sharp normalization), DLP (`dlpFilter.ts` + `dlpDocumentMasking.ts`, `dlpDocumentScanJob.ts`, `dlpBackfillService.ts`, `dlpEntityService.ts`, `dlpRecomposeService.ts`, `dlpUnmaskEventService.ts`, `dlpUnmaskPruneJob.ts`, `dlpEvalService.ts`, `dlpChecksum.ts`, `dlpNer.ts`, `dlpSafeScanner.ts`), chat secrets (`chatSecretService.ts`, `chatSecretAccessService.ts`), web search (`webSearchService.ts`, `webSearchGuard.ts`, `webSearchUrl.ts`, `webSearchFailureLog.ts`, `webSearchErrorClassifier.ts`), connectors (`connectors/`), OAuth (`oauthProviderRegistry.ts` — data-driven provider defs for google, microsoft, slack, slack_mcp, dropbox, canva, zoom, higgsfield, lovable, `oauthStateService.ts`, `oauthTokenLifecycle.ts`), plugins (`pluginLoaderCore.ts`, `enterpriseLoader.ts`, `saasLoader.ts`, `webstudioLoader.ts`, `managedLoader.ts`, `pluginManagerService.ts`, `upgradeDispatcher.ts`), infrastructure (`bootServer.ts`, `bootDefaults.ts`, `bootGuards.ts`, `systemConfigService.ts`, `runtimeSettingsService.ts`, `envEditorService.ts`, `deploymentDetectionService.ts`, `redisService.ts`, `distributedLock.ts`, `tokenRevocation.ts`, `activeRunRegistry.ts`, `cacheInvalidationBus.ts`, `licenseConvergence.ts`, `jobQueue.ts`, `pgbossQueueHealthService.ts`, `shutdownSequence.ts`, `eventLogService.ts`, `mailService.ts`, `privacyLedgerService.ts`), storage (`storageProvider.ts` + `storage/`), per-user provider keys (`userProviderKeyService.ts`), providers (`providerService.ts`, `providerUrl.ts`, `providerCapabilities.ts`, `providerPresetVerification.ts`), plus `seedService.ts`, `templateService.ts`, `uploadDraftService.ts`, `documentAttachmentService.ts`, `ragOcrService.ts`, `avatarService.ts`, `ollamaAutoDetectService.ts`, `postProcessingService.ts`, and more.
- **`middleware/`** — Cross-cutting concerns: `auth.ts` (JWT/API key + jti revocation), `rbac.ts` (role/permission checks + IDOR prevention), `tenantContext.ts` (multi-tenant resolution: auth → tenant → permission chain; fail-closed 404), `rateLimit.ts` (tiered rate limiting incl. the dedicated `mfaRateLimiter`, Redis-backed when available), `license.ts` (feature gating, HTTP 402), `widgetCors.ts` (dynamic CORS for widget embeds), `archiveAccess.ts` (archive-scoped access), `uploadGate.ts` (non-admin upload gating).
- **`agent/`** — Agent orchestration (`orchestrator.ts`), LLM streaming adapters (`llmStreaming/` — per-provider parsers for Ollama/OpenAI/Anthropic/Gemini + reasoning formats; facade at `llmStreaming.ts`), built-in skills (`builtinSkills.ts`), skill registry (`skills.ts`), custom skill executor (`services/skillService.ts` — spotlight-wrapped template compilation), MCP client/server (`mcpClient.ts`, `mcpServer.ts`), first-party connector tools (`connectors/` — `gmail.ts`, `googleDrive.ts`, `microsoftGraph.ts`, `ingestBridge.ts`, plus registry/token/provider helpers), implicit tool-call mapping (`implicitToolCall.ts`), tool-call resolver (`toolCallResolver.ts`), turn model-chain resolver (`modelChain.ts` — shared by the streaming and non-streaming loops; `""`/`"default"` mean "no pin, follow the chain"), model fallback (`modelFallback.ts`), plan parser/runner (`planParser.ts`, `planRunner.ts`), context compaction (`contextCompaction.ts`), citation dedup (`citationDedup.ts`), actor-claim parsing (`actorClaim.ts`), memory subsystem (`memoryExtraction.ts`, `memoryRetrieval.ts`, `memoryPathRank.ts`, `memorySandbox.ts`, `memoryService.ts`), agent types (`agentTypes.ts`).
- **`utils/`** — `prisma.ts` (Prisma singleton with the `withSoftDelete()` extension) + `scopedPrisma.ts` (tenantScope read-scoping extension), `tenantContext.ts` (AsyncLocalStorage tenant store + `runInTenant`/`bypassTenantScope`), `instanceId.ts` (one process identity per replica — `INSTANCE_ID` when set, else a boot UUID; shared by the distributed-lock logs and the connector leases), `processIdentity.ts` (boot id + process start timestamp used by system endpoints), `envBoolean.ts` (explicit string-boolean parser — `Boolean("false")` is never used), `ssrfGuard.ts` (outbound-request URL screening), `collectorDispatchAgent.ts` (undici-based collector dispatch), `logger.ts`, `auth.ts`, `httpError.ts`, `boundaryError.ts` (renders a contained boundary failure as a stable code + error class name — never the driver/provider message or a cause chain), `requestValidation.ts` (`parseBody` + `RequestValidationError` for explicit Zod→400 mapping at service boundaries), `csvSafety.ts`, `attachmentNotice.ts`, file/archive helpers (`fileUtils.ts`, `archivePath.ts`, `pdfjsFonts.ts`), `slugify.ts`, `deriveTitle.ts`, `fetchDiagnostics.ts`, `parseMetadata.ts`.
- **`filters/`** — Content filter plugin chain: `filterRegistry.ts`, `filterChain.ts`, `initFilters.ts`, `types.ts`, and the DLP plugin (`plugins/dlp.ts`, priority -1) wrapping `src/services/dlpFilter.ts`.
- **`config/`** — `env.ts` validates all environment variables via Zod on startup (148 schema keys; `getEnv()` cached, `process.exit(1)` on invalid with the resolved `.env` path and missing key names logged). `swagger.ts` configures OpenAPI 3.0 documentation (swagger-jsdoc 6.x + swagger-ui-express 5.x) served at `/api-docs`.

## API Surface

Every application endpoint is mounted under `/api`; the health router also serves the root `/` uptime endpoint. The authoritative per-endpoint reference — auth details, request/response shapes, error envelope, rate limits — is [`docs/API.md`](../../docs/API.md); the live OpenAPI UI is served at `/api-docs` and the raw spec at `/api-docs/json`.

| Prefix | Purpose | Auth |
|--------|---------|------|
| `/api/health`, `/` | Health checks (DB, collector, disk) plus `/api/health/rag`; root `/` returns uptime | public |
| `/api/auth` | Login, registration, password reset, token logout, TOTP MFA (status/enroll/verify/disable/recovery-codes), auth-config, community LDAP composite fallback | public + JWT |
| `/api/users`, `/api/me` | User administration; per-user model enablement/pricing and own per-provider API keys | JWT |
| `/api/roles` | Role and permission management | JWT + admin permission |
| `/api/agency` | Web-agency sponsored sub-users | JWT |
| `/api/quota` | Quota reset and usage reads (admin, or sponsor-of-target) | JWT |
| `/api/projects`, `/api/workspaces` | Project and workspace CRUD and access | JWT |
| `/api/documents`, `/api/uploads` | Documents and upload drafts | JWT |
| `/api/workspaces/:workspaceId/image-requests`, `/api/workspaces/:workspaceId/images` | Image generation lifecycle (submit/status/file/cancel), chat-scoped and workspace gallery lists, workspace content stream, and delete | JWT + `image:generate` + `image_generation` |
| `/api/api-keys` | User API key management | JWT |
| `/api/workspaces` (chat family) | Chat CRUD, SSE streaming, agent config, export/import, tokens, cost, privacy ledger, full-text chat search, vaulted-secret reveal (chat retention is separate at `PUT /api/system/chat-retention`) | JWT (SSE) |
| `/api/agent`, `/api/skills` | Skill invocation and custom-skill CRUD | JWT |
| `/api/plugins` | Plugin manager admin surface (install/update/enable/disable/uninstall/license/restart) | JWT + `plugins:manage` |
| `/api/mcp-connections`, `/api/chats` (pins), `/api/mcp-marketplace` | MCP connection CRUD/OAuth (per-connection client credentials, provider roster), per-chat pins, marketplace catalog | JWT; OAuth callback public |
| `/api/connectors` | Connector CRUD, webhook router, OAuth install callback | JWT + public webhook/callback arms |
| `/api/privacy-ledger` | Admin privacy-ledger reads | JWT + `privacy:ledger:read` |
| `/api/system/analytics` | Analytics aggregates | JWT |
| `/api/archives`, `/api/archive-schema-templates`, `/api/ocr`, `/api/synthesis` | Archives/wiki graph, schema templates, OCR jobs/catalog, synthesis runs | JWT |
| `/api/webhooks`, `/api/system/push` | Outbound webhooks (HMAC-signed, retried) and Web Push subscriptions | JWT |
| `/api/license` | License diagnostics and the instance-license paste slot (`/info` public, `/diagnose` and `/instance` JWT + admin) | mixed |
| `/api/templates`, `/api/system/settings`, `/api/system`, `/api/system/dlp`, `/api/system/saas-pricing` | Workspace templates, system config (incl. `PUT /api/system/settings/two-factor-policy`, `GET`/`PUT /dlp-model`, `POST /web-search-test`), host-native env editor (`GET`/`PUT /api/system/env`, `POST /api/system/restart`), DLP patterns, plugin SaaS-pricing fallback | JWT (admin for write/diagnostic arms) |
| `/api/widgets`, `/api/html-snippets` | Widget CRUD (license-gated, plus non-admin ownership) and curated HTML snippets | JWT |
| `/api/internal/widget` | Internal widget-service API | `X-Api-Key` + per-origin CORS |
| `/api/memories`, `/api/providers`, `/api/provider-presets` | Memory CRUD, LLM provider config/model refresh, provider presets, image-model catalog (`GET /api/providers/models/image`) | JWT |
| `/api/wiki-write`, `/api/wikilinks`, `/api/wiki-edits` | Wiki write preview/approve, wikilink resolution, edit flow | JWT |
| `/api/filters` | Content filter status/toggles | JWT |
| `/api/mcp` | MCP server (`POST /api/mcp/mcp`, stateless Streamable HTTP) | `MCP_API_KEY` Bearer, else localhost-only |
| `/api/__tests__` | Fake connector endpoints for E2E tests | E2E harness only (`E2E_RUN=1` or `NODE_ENV=test`, never production) |

Error responses use the canonical `sendError`/`sendInternalServerError` envelope from `utils/httpError.ts` — `{ "error": { "code", "message", "details"?, "requestId" } }` — and every request receives `X-Request-Id`; legacy `{ "error": "…" }` string envelopes still exist in older handlers. Common statuses: `400` validation (Zod `safeParse`), `401` auth, `403` permission, `404` for cross-scope reads (fail-closed, never 403), `402` for a license-gated feature (`{ error, feature, tier }`), `409` for a concurrent restart or lock-coordination conflict, `429`/`503` with `Retry-After` for OAuth-start capacity refusals, and `500` with a generic body. Chat streaming emits SSE events (`chat`, `token`, `thinking`, `status`, `plan`, `wiki_edit`, `citations`, `done`, `error`). Image routes use the stable image error family (`IMAGE_ERROR_CODES` in `packages/shared/src/constants/image.ts` — `image.egress_blocked`, `image.quota_exceeded`, `image.request_not_found`, and friends); see [`docs/API.md`](../../docs/API.md#image-generation).

## Subsystems

### Authentication & RBAC

- **JWT auth**: Bearer tokens validated by `authMiddleware`; `SESSION_EXPIRY` controls lifetime (default 24h, no refresh). Every token minted by `generateToken` carries a UUIDv4 `jti` claim (`authService.ts`), enabling per-token revocation (see Redis Scale Layer below).
- **API key auth**: `X-Api-Key` header with `sk-` prefix, verified with HMAC-SHA256 against the base64 32-byte `API_KEY_HMAC_SECRET` (`apiKeyService.ts`). The raw key is shown only once at creation.
- **TOTP multi-factor authentication** (`services/mfaService.ts`, `mfaChallengeService.ts`, `mfaPolicyService.ts`): core-owned RFC 6238 TOTP (`otpauth`; 30s period, 6 digits, SHA-1, ±1 window) with encrypted pending→active enrollment (5-minute TTL), 10 single-use recovery codes, a 5-attempt/15-minute lockout, and single-use 5-minute login challenges (only the hash of the challenge id is stored). A global `MFA_POLICY` SystemConfig (`optional` | `instance` | `roles`, fail-safe default `optional`) is written via `PUT /api/system/settings/two-factor-policy` and enforced at login. All MFA routes sit behind `mfaRateLimiter` (10/min prod, 100/min dev). The optional SaaS login-guard seam (`services/loginGuardRegistry.ts`) fails closed (`mfa_unavailable`) when a guard throws.
- **Forced first-login password change**: new users are created with `mustChangePassword: true` (see `authService.ts`). The frontend gates the password-change flow on this flag, and `/set-initial-password` is itself gated on `mustChangePassword` to prevent account takeover.
- **Self-service Registration**: closed by default. `ALLOW_REGISTRATION` defaults to `false` in `src/config/env.ts`; when false, only admins can create users via the admin panel.
- **RBAC**: 49 permissions defined in `packages/shared/src/constants/permissions.ts` (workspace, project, chat, document, admin, creation, provider, archive, backup, memory, filters, skills, DLP-unmask, costs, connectors, mcp-oauth, plugins, agency sub-users, event-log/analytics read, widget ownership, privacy-ledger read, webstudio, image generation). 4 default roles seeded: `admin`, `user`, `Utente Cloud`, `Web Agency` (admin acts as superuser; the seed twin lives in `packages/server/prisma/seed.ts`). 16 menu sections control sidebar visibility (`dashboard`, `chat`, `documents`, `knowledgeBase`, `workspaces`, `projects`, `marketplace`, `mcpConnections`, `eventLog`, `analytics`, `widget`, `settings`, `uploads`, `skills`, `plugins`, `webStudio`) via the `RoleMenuSection` join table, with a per-role visibility LATTICE (per-section visibility/modify keys with parent gating and deny-wins) and analytics-visibility gates.
- **IDOR prevention**: `requireProjectAccess` and `requireWorkspaceAccess` middleware verify ownership/access on every relevant route; soft-deletable queries pass `where: { deletedAt: null }` explicitly — `withSoftDelete()` is a type-preserving no-op that returns its argument unchanged and only keeps the generated Prisma type intact. Chat-scoped `archiveId` is threaded deterministically (LLM-passed `metadata.archiveId` ignored for wiki skills) to prevent cross-archive IDOR.
- **Agency & visibility scopes**: Web Agency roles manage sponsored sub-users through `routes/agency.ts`; `visibilityScopeService.ts` resolves the per-actor visible set used by scoped event-log, analytics, cost, and quota surfaces (cross-scope reads resolve to 404, never 403).

### SSO (SAML / OIDC / LDAP / SCIM) — enterprise plugin

SSO lives in the `@simmetric-chat/enterprise` plugin (mounted via `ctx.mountPublic` / `ctx.mountProtected` in `register(ctx)`): SAML 2.0 SP-initiated login (`/api/auth/saml/*`), OIDC/OAuth with built-in Google/GitHub/Microsoft providers (`/api/auth/oidc/:provider/login` — env keys override the DB SsoConfig row for infra-as-code deployments), LDAP/Active Directory direct-bind login (`POST /api/auth/ldap/login` — group→role sync with `assignedVia: "ldap"` revocation semantics), and SCIM 2.0 provisioning (`/scim/v2`, Bearer-token auth via `SCIM_BEARER_TOKEN`). The community build exposes none of these paths except the LDAP composite fallback: `src/routes/authLdapComposite.ts` serves local auth to `POST /api/auth/ldap/login` when the SsoConfig row reports provider `ldap` and the enterprise route defers via `next()` (fallback-eligible arms) — uniform 401 `{ error: "Invalid credentials" }` on every failure arm, no path disclosure. All SSO flows use JIT user provisioning and replay-protection (SAML `InResponseTo` validation, OIDC `nonce` + signed state cookies). See `docs/ENTERPRISE_PLUGIN.md` and `docs/LDAP.md`.

### Agent & RAG

- **ReAct orchestrator** (`src/agent/orchestrator.ts`): iterative tool-calling loop with wallclock/token/context/loop abort reasons enforced by `agentBudgetService.ts`. Skills are sandboxed — only registered skills can be invoked.
- **Skill registry** (`src/agent/skills.ts`): `registerSkill()` / `getSkillsForWorkspace()` / `resolveSkillsForChat()`. Seven built-in skills (`rag_search`, `memory_search`, `web_search`, `workspace_memory`, `document_temp_process`, `wiki_query`, `wiki_write`) registered on module import; MCP skills registered dynamically with `mcp_${connectionId}_${toolName}` namespacing. `web_search` is double-gated (`ALLOW_WEB_SEARCH` env hard gate + the `web_search_provider` SystemConfig); memory retrieval/extraction is always ON (the only gate is `AGENT_MEMORY_REVIEW_INTERVAL` > 0).
- **Implicit tool-call mapping** (`src/agent/implicitToolCall.ts`): maps raw `<search><query>` XML emitted by some cloud providers to skill invocations (exact/endsWith matching, no `includes`). Wired into both ReAct loops.
- **Tool-call resolver** (`src/agent/toolCallResolver.ts`) + **model fallback** (`src/agent/modelFallback.ts`): parse tool calls across the provider formats; `buildFallbackConfig` builds an env-based provider config when DB resolution fails, and `shouldFallbackForDoneReason` maps the LLM termination reason (`doneReason`) to an auto-fallback decision.
- **Hybrid RAG** (`src/services/hybridSearchService.ts`): merges vector store results (LanceDB default, Qdrant, pgvector, Chroma, or Milvus — resolved via collector HTTP API) with PostgreSQL tsvector full-text search via Reciprocal Rank Fusion with `RRF_K = 60`. The ranking math runs in the native Rust core: `hybridSearch` calls `rrfNative.fuse` and `multiWorkspaceHybridSearch` calls `rrfNative.fuseWorkspaces` (see [Native RRF addon](#native-rrf-addon-wasm-core-node)); the exported TS `rrfFuse` / `rrfFuseWorkspaces` are parity references only. Results are tagged `vector`, `fts`, `both`, or `archive`; multi-workspace queries apply per-workspace corpus-size normalization in the second pass. Metadata re-attachment, the `slice(limit)` cap, and the post-retrieval metadata backstop stay in TypeScript.
- **Multi-document attachments** (`src/services/documentAttachmentService.ts`): a chat turn accepts up to 5 `attachedDocumentIds` (`chatRequestSchema`, `.max(5)` in `packages/shared/src/schemas/chat.schema.ts`). `resolveAttachedDocuments` resolves the requested ids in one workspace-scoped, soft-delete-filtered query and silently narrows to the found subset — unknown/cross-workspace ids never become a mid-chat 4xx existence oracle. `buildAttachedDocumentsContext` folds each document's chunks into the turn's `ragContext`, and a document still ingesting (or failed/cancelled) contributes the honest per-file attachment notice instead of an empty injection. The widget seam strips attachment fields.
- **LLM streaming** (`src/agent/llmStreaming/`): unified SSE output for Ollama, OpenAI, Anthropic, OpenRouter, and Gemini providers (plus any OpenAI-compatible endpoint via the `openai` adapter), with per-provider parsers and reasoning-format support (ollama-thinking, deepseek-tag, gpt-oss-harmony, openai-reasoning, anthropic-thinking-delta). SSE events emitted by `routes/chat.ts`: `chat`, `token`, `thinking`, `status`, `plan`, `wiki_edit`, `citations`, `done`, `error`. The `done` event carries `chatId`, `messageId`, `iterations`, `tokenUsage`, `cost`, `model`, `providerType`, `mcpSources`, `resolvedWikilinks`, `privacy`, `doneReason`, `pipeline`, `dlp_matches` (when DLP is enabled and matches were found), and the optional per-request re-composed `content` for `dlp:unmask`-permitted users (canonical persistence stays masked).
- **Model resolution priority**: one turn model-chain resolver (`src/agent/modelChain.ts`) is shared by the streaming and non-streaming agent loops: explicit request selection → workspace agent config → global default (`Provider.isDefault` + `ProviderModel.isDefault`) → environment fallback (`buildFallbackConfig` → `LLM_PROVIDER`, `LLM_MODEL`). The sentinels `""` and `"default"` mean "no pin — follow the chain"; an explicit user-selected model stays strict (`missingExplicitModel`), while an unusable workspace default logs and falls through. Provider/model availability is refreshed at startup (`refreshModels` for Ollama providers) and on demand (`POST /api/providers/:id/models/refresh`).
- **Web search hardening** (`services/webSearchService.ts`, `webSearchGuard.ts`, `webSearchUrl.ts`, `webSearchFailureLog.ts`, `webSearchErrorClassifier.ts`): runtime SearXNG search and the admin `POST /api/system/settings/web-search-test` diagnostic share one guarded fetch path (SSRF guard + DNS pinning with Host/TLS SNI preserved), one URL normalizer (query/hash stripped, `/search` appended once), one sanitized failure log (host/path only, redacted headers, 200-char body preview, never the query or keys), and a closed error taxonomy exported via `@simmetric-chat/shared`. Redirects are disabled on pinned-URL requests.

### Image Generation

- **Request lifecycle** (`src/routes/images.ts` + `src/services/images/imageService.ts`): four workspace-mounted endpoints (`POST …/image-requests`, `GET …/image-requests/:requestId`, `GET …/images/:imageId/file`, `POST …/image-requests/:requestId/cancel`), all behind `requireFeature("image_generation")`; submit and cancel additionally require `image:generate`. Reads are scoped on the requesting actor (`userId` + `workspaceId`), and a foreign or missing id answers the same non-enumerating 404.
- **Engine adapters** (`src/services/images/`): OpenAI-compatible, Gemini native, and local A1111 adapters behind one `ImageAdapter` contract; `egressGuard.ts` fail-closes remote calls when the air-gap posture forbids egress (`image.egress_blocked`).
- **Worker & quota**: one pg-boss job per request (`image_generation`, 3600s expiry, no retry) plus a 15-minute stale-row sweep; per-workspace byte quota (`imageQuotaService.ts`), hold-and-settle cost accounting through `costQuotaService.ts`, and a privacy-ledger row per provider call. Every produced image is decoded, validated, and re-encoded through sharp without metadata before storage (`imageNormalize.ts`).
- **Gallery & retention** (`src/routes/imageGallery.ts`, `imageRetentionJob.ts`, `imageBytePurgeJob.ts`): `GET …/images?chatId=` is actor-scoped; `GET …/images` widens to the workspace (succeeded, non-deleted, keyset-paginated); `DELETE …/images/:imageId` soft-deletes synchronously and enqueues the byte purge. The daily 03:00 UTC reaper applies the admin `image_retention_days` window and reclaims tombstones.
- **Storage & settings**: bytes stream through the tenant-aware `StorageProvider` (never a presigned URL); the admin panel writes retention/quota through `PUT /api/system/settings/images` (global-only). See [`docs/API.md`](../../docs/API.md#image-generation).

### Native RRF addon (wasm-core-node)

The single-workspace and multi-workspace fusion math lives in the Rust crate `packages/wasm-core` and reaches the server through the napi-rs twin `packages/wasm-core-node`. The server loads it in-process — there is no network hop and no npm workspace dependency on the addon.

- **Loader** (`src/services/rrfNative.ts`): `createRequire` anchored at the repo-root `package.json` resolves the first existing candidate — `<repo-root>/packages/wasm-core-node/native/rrf.node`, then two cwd-relative fallbacks (`packages/wasm-core-node/native/rrf.node` and `../wasm-core-node/native/rrf.node`). It probes by `require` rather than `existsSync`, verifies that `fuse` and `fuseWorkspaces` are exported, and throws at import time with the exact rebuild command and every checked path when the artifact is missing or incomplete. **No TypeScript fallback exists** (design decision Q6=b): a deployment can never silently serve different ranking semantics than the parity gate pins.
- **Wrappers**: `fuse(vectorResults, ftsResults, k)` and `fuseWorkspaces(perWorkspaceResults, workspaceIds, corpusSizes, k)` keep the TypeScript input shapes at the call site; the corpus-size `Map` is flattened to one number per workspace id (missing entries become `NaN`, which the Rust `|| 1` guard maps to divisor 1). Fields outside the parity contract (`score`, `rank`) are ignored at the boundary, and metadata is re-attached in `hybridSearchService.ts`.
- **Parity tests**: `src/services/__tests__/rrfNativeParity.test.ts` runs the shared fixed corpus against the native addon and the TS reference functions; `rrfNativeMissing.test.ts` pins the fail-loud contract (descriptive error, build command, all checked paths, missing-exports arm) through the exported `loadAddon(candidates)` seam. `src/services/__tests__/rrfFuse.test.ts` pins the TS reference semantics.
- **Build orchestration**: turbo wires `@simmetric-chat/wasm-core-node#build` into the server `build`, `test`, and `dev` tasks (`packages/server/turbo.json`). Direct `pnpm --filter server test` / `test:integration` and E2E runs (plain `tsx`) bypass turbo and need `pnpm --filter @simmetric-chat/wasm-core-node build` first. `TARGET=<triple>` cross-builds; musl targets get `-C target-feature=-crt-static` automatically.
- **Container image**: `docker/Dockerfile.server` builds the musl addon in a digest-pinned `rust:1.99-alpine` stage (`build.mjs`, then `test -s native/rrf.node`) and copies only `native/rrf.node` into the build and runtime images — no toolchain and no remote script at runtime.
- **Prerequisite**: a Rust toolchain (`cargo`) is required for server `build` / `test` / `dev` because the artifact is gitignored and produced at build time.

### License Gating

- **Feature flags** (`src/middleware/license.ts`): `requireFeature(flag)` gates boolean enterprise features with HTTP 402 `{ error, feature, tier }`; `requireFeatureLimit(flag, model)` gates numeric limits. 16 flags defined in `packages/shared/src/constants/license.ts`: `sso_enabled`, `audit_log_immutable`, `white_label`, `max_workspaces` (Community 3), `max_projects` (Community 3), `max_users` (Community 5 — seat limit enforced at user creation via `checkUserSeatLimit()`), `custom_agents` (Community 3), `max_skills` (Community 3), `widget_enabled`, `max_widgets` (Community 1), `backup_enabled`, `max_backup_destinations` (Community 1), `widget_credits_editing`, `saas_pricing_markup`, `web_studio_enabled` (Community false — `loadWebStudioPlugin()` skips Web Studio with a distinct tier-flag info log; Enterprise true) and `image_generation` (Community true — the image composer ships to the community web chat, so a fresh install is not dead on arrival; Enterprise true). Community defaults are off/limited except `image_generation`; Enterprise defaults unlock everything (`Infinity` for numeric limits). The shared FEATURE_FLAGS regression-pin test must be bumped with every flag addition.
- **Graceful degradation**: `getLicenseInfo()` checks expiration at runtime. An expired Enterprise license automatically reverts to Community tier — no restart needed (limit overrides are cleared reactively).
- **Instance-license slot** (`routes/license.ts`): `GET`/`PUT`/`DELETE /api/license/instance` (admin) paste, inspect, or clear an enterprise license JWT with no `.env` edit and no restart for flag-based features. The slot lives in `SystemConfig` under `INSTANCE_LICENSE` as AES-256-GCM ciphertext only; `GET` returns metadata only (source `slot` / `plugin` / `env` / `community`, tier, licensee, expiry, the closed reject reason) and the JWT/ciphertext never reach a response. A rejected key is never stored (probe-first). `DELETE` re-derives the cache with the same sequence the next boot runs, and the boot path (`resolveInstanceLicenseFromDB()`) and the slot routes share one resolver, so runtime state equals next-boot state. Replicas converge through the Redis version-key probe (see Redis Scale Layer).
- **Diagnostics**: two operator-facing surfaces built on the shared `verifyLicenseKey` verifier:
  - `GET /api/license/diagnose` — admin-only endpoint returning tier, licensee, expiry, the closed verification reason enum (`ok` / `missing` / `expired` / `bad-signature` / `malformed` / `schema-mismatch`), env presence booleans, and structural JWT checks. The response body is string-redacted: any occurrence of `LICENSE_KEY` is replaced with `[REDACTED]` (canary-absence guarantee — the raw token never leaves the server).
  - `pnpm license:check` CLI (`scripts/check-license.ts`) — exit-code contract for operators: `0` = valid Enterprise key or Community-entitled state (no key configured), `1` = key exists but does not entitle, `2` = env/config error. `-- --json` emits a machine-readable `CheckResult`. stdout/stderr never carry the key, secret, or decoded payload.

### Plugins

Four native facades share the `createPluginLoader` machinery in `src/services/pluginLoaderCore.ts` (two-step `require.resolve` → `require`, apiVersion acceptance, fail-loud or fail-soft semantics, per-loader registries for reverse teardown):

| Plugin | Loader | Contract | Behaviour when absent |
|--------|--------|----------|----------------------|
| `@simmetric-chat/enterprise` | `enterpriseLoader.ts` | apiVersion `[1]` | community no-op (info log); broken install = `process.exit(1)` |
| `@simmetric-chat/saas` | `saasLoader.ts` | apiVersion `[2]` | community no-op; broken install = `process.exit(1)` |
| `@simmetric-chat/web-studio` | `webstudioLoader.ts` | apiVersion `[3]` | skipped first by `web_studio_enabled` (tier info log), then community no-op; broken install = `process.exit(1)` |
| Managed packages | `managedLoader.ts` | apiVersion `1`/`2` | enabled `PluginInstall` rows load fail-soft (`status=failed` + `lastError`, boot continues) |

- **Managed plugin manager**: `src/routes/plugins.ts` exposes the admin surface at `/api/plugins` (permission `plugins:manage`): list (managed rows + native detection), install from a `.zip` (≤ `MAX_UPLOAD_SIZE_MB`, multer memory storage), update/enable/disable (restart-deferred), uninstall (disabled rows only), paste license, verify license, and restart. `pluginManagerService.ts` owns the install path; `managedLoader.ts` iterates enabled `PluginInstall` rows at boot. Only `licenseMode=platform` rows consult the license service; managed plugin files live under `storage/plugins/`. See `docs/PLUGINS.md`.
- **Plugin assets**: `routes/pluginAssets.ts` turns each `ctx.mountPluginAssets(prefix, dir)` registration into a same-origin authenticated route — a path-scoped `plugin_assets` cookie (minted with the authenticated manifest) or the Bearer `authMiddleware` fallback, with traversal/NUL/dotfile rejection and private caching headers. A community build registers no mounts and the installer is a no-op.
- **WebSocket upgrade dispatch**: `services/upgradeDispatcher.ts` owns the single `'upgrade'` listener on the HTTP server. Web Studio (and any plugin) registers handlers via `ctx.registerUpgradeHandler(match, handler)`; first match wins, a declined match passes to the next route, and an unclaimed upgrade closes with a deterministic 404. The listener is attached only when at least one handler is registered. Web Studio is the only first-party consumer (preview proxies); its product surface is not shipped in the community tree, but the loader facade, tier flag, `WEBSTUDIO_*` env keys, and `webstudio:read`/`webstudio:write` permissions stay in core by design (see `docs/ARCHITECTURE.md` and `docs/REPO_BOUNDARIES.md`).

### Connectors

The community build ships the whole connector surface: `routes/connectors.ts` (admin CRUD + validate/webhook-setup/test-message, gated on `connector:manage` / `connector:view`), the public webhook mini-router (`connectorsWebhookRouter`), the OAuth install callback (`routes/connectorOAuthCallback.ts`, mounted before the JWT routers because the browser redirect carries no JWT), and the four in-tree platform adapters (Telegram, Discord REST + Gateway WS, Slack Events, WhatsApp Cloud API) under `services/connectors/`. `initConnectors()` registers them into the fail-closed registry and arms the 10-second Discord Gateway reconciler; no licence gate applies. `services/connectors/connectorPoller.ts` runs one shared interval ticker for polling-mode connectors, and `connectorHealthCheckJob.ts` sweeps all enabled connectors daily through the `validateBotToken` adapter contract. The OAuth-start routes share the capacity-refusal mapping in `routes/oauthStartCapacity.ts` (`503` + `Retry-After` when the PKCE store is saturated, `429` + `Retry-After` when one connection's quota is exceeded). The E2E fake servers live under `services/connectors/*ApiEndpoint.ts` + `discordGatewayEndpoint.ts` and are exposed through the dev/test-only `/api/__tests__` router in `routes/e2eHelpers.ts`.

### Usage & Cost Quotas

- `routes/quota.ts` — quota reset + usage reads (admin any target, or sponsor-of-target; cross-scope 404). Storage usage is read-only.
- `services/quotaService.ts` — token-quota composition and the kind-token metering wall; `services/quotaResetJob.ts` runs the recurring 30-day token reset hourly.
- `services/costQuotaService.ts` — hold-and-settle cost-quota engine (`QuotaBalance`/`QuotaHold`, €-in-cents), named-plan tier catalog.
- `routes/userModels.ts` and `services/userModelService.ts` / `modelPricingService.ts` — per-user model enablement and pricing (permission `user:costs:manage`).
- `routes/chatCost.ts` — per-chat, per-workspace, and system cost aggregates; the `saas_pricing_markup` admin surface at `/api/system/saas-pricing` is plugin-provided (the core keeps only the catch-all 402/501 fallback in `index.ts`).

### Redis Scale Layer

When `REDIS_URL` is set, the server operates in multi-instance mode: multiple instances share one Redis for cross-instance state. When absent, every consumer degrades gracefully to single-instance behavior (in-memory / DB fallbacks) — Redis is never required. All interactions go through the lazy singleton `getRedis()` in `src/services/redisService.ts` (ioredis, linear-backoff reconnect via `Math.min(times * 50, 2000)` ms, non-blocking `[redis]`-prefixed warnings on failure). Consumers:

- **Rate-limit stores** (`src/middleware/rateLimit.ts`): the express-rate-limit tier buckets (`rl:auth:` 10/min per IP prod, `rl:api:` 200/min per IP prod, `rl:lead:` 3/h per IP prod, `rl:probe:` 10/min per IP prod for the wizard's public probe endpoints, `rl:reset:` 5 per 15 min per IP, `rl:mfa:` 10/min per IP prod) back onto `rate-limit-redis` stores when Redis is available; otherwise in-process `MemoryStore` (single-instance). Dev mode raises the auth/probe/mfa limits to 100/min and api to 2000/min; `rl:reset:` stays 5/15min. Widget-originated upstream calls are skipped by the API limiter (`X-Widget-Id` header — the widget service throttles them per-widget instead).
- **JWT jti revocation** (`src/services/tokenRevocation.ts`): tokens minted with a UUIDv4 `jti` are checked against a `rev:jti:{jti}` key (SET + TTL, default = `SESSION_EXPIRY / 1000` = 86400s) in `authMiddleware` and the auth/register/OCR query-token paths — a blacklisted jti returns 401 "Token revoked" on every instance. Pre-deploy tokens without a `jti` are unaffected.
- **Auth-context cache** (`src/services/authService.ts`): `getCachedUserWithRoles` caches user+roles on `auth:user:{userId}` with TTL = `Math.min(Math.floor(SESSION_EXPIRY / 1000), 300)` (capped at 5 minutes to bound the fail-open window), falling through to the DB on miss. `invalidateAuthCache` (fire-and-forget `DEL`) is called on role change, password change, and user delete to prevent stale privilege escalation.
- **SSE pub/sub fan-out** (`src/routes/chat.ts`): each streaming chat publishes events to `sse:chat:{chatId}` after the local write; other instances subscribe via `redis.duplicate()` so any instance can serve a chat stream, not just the one that started it. Single-instance mode skips pub/sub entirely.
- **Chat-run abort fan-out** (`src/services/activeRunRegistry.ts`): the in-process registry of live `AbortController`s keyed by chat still owns the abort. On a replica that does not own the run, an explicit stop publishes `run:abort:{chatId}` and the owning replica's subscriber aborts the controller, so a stop issued through a load balancer reaches the right instance. Without Redis the local map is the whole mechanism.
- **Cache-invalidation bus** (`src/services/cacheInvalidationBus.ts`): one shared `cache:invalidate` channel carrying only a topic NAME (never data). A cache owner registers a private clearer with `onCacheInvalidation(topic, clear)` and the write path calls `publishCacheInvalidation(topic)`; a peer drops its cache and reloads from PostgreSQL, so caches can only disagree on read time, not content. Delivery is fire-and-forget (the per-cache TTL is the fallback), and an unknown topic is a silent no-op. Consumers: `dlpPatternService.ts` and `widgetOriginAllowlistService.ts`.
- **Distributed locks** (`src/services/distributedLock.ts`): redlock 5.0.0-beta.2 singleton with `retryCount: 0`. `withDistributedLock(resource, durationMs, routine)` wraps the routine in `redlock.using()` (auto-extension heartbeat) and returns `null` on contention (skip — another instance holds the lock); when Redis is absent the routine runs locally and the caller's own guards (`isRunning`, PG mutex) stay authoritative. The legacy backup-mutex/lock helpers moved to the enterprise plugin.
- **Connector leases** (`src/services/connectors/connectorLease.ts`): one connector is driven by one replica only. A per-`(scope, connector)` renew-or-take lease (single Lua round trip: `PEXPIRE` when the key is already ours, else `SET … NX PX ttl`) with scopes `poll` (Telegram long-poll cursor) and `gateway` (Discord Gateway IDENTIFY), valued by the process instance id. Holders renew on their own cadence; the TTL bounds failover after a replica dies. Without `REDIS_URL` there is one replica and the election is a no-op; a Redis error answers "owns it" (duplicate beats silent).
- **Instance-license convergence** (`src/services/licenseConvergence.ts`): the license cache is synchronous and process-local, so only its invalidation crosses instances. `PUT`/`DELETE /api/license/instance` stamp a version key; every replica probes it on a 30s timer and, when it moved, re-derives its cache with the same sequence boot uses. A timer (not pub/sub) is deliberate — a replica that reconnects after a publish cannot miss the change. Without `REDIS_URL` the module does nothing.
- **System-config cache** (`src/services/systemConfigService.ts`): non-`ALWAYS_READONLY` settings are cached on `config:{key}` (TTL 300s) and invalidated on write; ENV-only keys skip Redis entirely.

### Job Scheduling (pg-boss)

`src/services/jobQueue.ts` manages the `PgBoss` singleton (own `pg.Pool`, auto-creates the `pgboss` schema). `start()` failure degrades to `getBoss() === null` — never throws, never exits. Cron jobs (registered at boot; all production-only except wiki consistency and the connector poller, which run in every mode):

| Queue | Schedule | Purpose |
|-------|----------|---------|
| `healthcheck_mcp` | every 30 min | Marketplace MCP server health checks |
| `reaper_mcp` | every 5 min | Probes `listTools` on enabled connections, disconnects stale ones |
| `mcp-oauth-refresh` | every 5 min | Proactive MCP OAuth token refresh (lock-wrapped) |
| `reaper_synthesis` | every 15 min | Flips orphaned `PROCESSING` synthesis runs to `FAILED` |
| `fidelity_sampling` | weekly Sun 03:00 UTC | Synthesis output quality sampling |
| `cleanup_vector` | every 5 min | Retries pending collector vector purges for soft-deleted documents |
| `reaper_upload-draft` | daily 03:00 UTC (cron configurable via the `upload_draft_reaper_cron` SystemConfig) | Soft-deletes expired UploadDrafts + best-effort unlink |
| `reaper_chat-message` | daily 03:00 UTC | Two-pass soft/hard chat-message retention purge (7-day grace, audit logged) |
| `reaper_generated-images` | daily 03:00 UTC | Generated-image retention reaper — soft-deletes images older than the admin `image_retention_days` window and purges their bytes (OFF keeps images indefinitely; the tombstone reclaim still runs) |
| `image_generation_sweep` | every 15 min | Flips stale `running` image requests to a terminal state and releases their cost holds |
| `consistency_archive` | hourly | Archive wiki graph drift detection + reindex |
| `quota_reset_sweep` | hourly | Recurring 30-day token-quota reset |
| `privacy-ledger-prune` | hourly at :07 | Privacy-ledger retention prune (`PRIVACY_LEDGER_RETENTION_DAYS`) |
| `dlp-unmask-prune` | hourly at :17 | `dlp_unmask_events` retention prune (`DLP_UNMASK_RETENTION_DAYS`, DB > ENV > default 365 days, floor 90) in bounded batches — no off switch |
| `healthcheck_connectors` | daily 04:00 UTC | Connector health flip across Telegram/Discord/Slack/WhatsApp |

Beyond the crons, production-only send/work queues back the DLP document scan + legacy backfill pipelines (`initDlpDocumentScanScheduler()` / `initDlpBackfillScheduler()`), the per-request image-generation consumer (`initImageGenerationScheduler()`), and the image byte-purge worker (`initImageBytePurgeWorker()`) — each null-guards `getBoss()` internally; pg-boss offline = that pipeline offline, logged at warn, never blocks boot.

The OCR pipeline, URL ingestion, and synthesis pipeline run as in-process 10-second pollers (with `isRunning` guards and a 2-job concurrency cap for OCR), in dev and production alike. The connector poller is a shared interval ticker. The backup scheduler is registered by the enterprise plugin via the scheduler lifecycle hook. Shutdown (`services/shutdownSequence.ts`, single-flight) stops the connector poller, the Discord Gateway clients and the instance-license convergence probe, closes MCP connections, drains pg-boss in-flight jobs (4.5s cap), then tears down managed plugins, detaches the upgrade dispatcher, and shuts down Web Studio, SaaS, and enterprise (strict reverse load order) before `prisma.$disconnect()`, all raced against a 5s hard timeout that force-exits (`process.exit(0)`); the same sequence serves SIGTERM/SIGINT and the plugin-manager restart route (`POST /api/system/restart`).

### Other Subsystems

- **Synthesis pipeline** (`src/services/synthesisService.ts`): 5-pass pipeline with budget tracking, approval flow, contradiction detection, and scheduled runs. Schemas in `packages/shared/src/schemas/synthesis.schema.ts`.
- **Wiki system**: `[[Page Title]]` wikilink resolution, write preview/approve flow, distillation triggers into the synthesis pipeline. `wiki_query` / `wiki_write` built-in skills; graph services (`wikiGraphService.ts`, `wikiLinkService.ts`, `wikiMarkdownService.ts`) with graphology for graph analytics.
- **OCR pipeline** (`src/services/ocrJobService.ts` + `src/ocr/`): job lifecycle (PENDING → PROCESSING → COMPLETED/FAILED/CANCELLED) with approve/reject actions on completed output (approval creates the archive page), tesseract.js as the air-gapped default engine plus an optional Ollama vision model, vision pipeline stages (grounding cleanup, hallucination guard, quality scoring, PDF renderer), model catalog, per-user preferences. New OCR models addable via configuration without code changes. Chat and Knowledge→RAG attachments also accept PNG/JPEG/WebP/TIFF images (gate and MIME/extension detection in `src/ocr/ocrSettings.ts`, `assertImageOcrEnabled`): the server extracts their text through `ragOcrService.extractTextFromImage` and ingests it as an ordinary persistent Document — image bytes are never embedded directly.
- **Marketplace**: MCP server catalog with install/uninstall, per-chat pin resolution, trust tiers (`official` / `verified_community` / `unverified`), canonical kebab-case categories (`prisma/seed.ts` `MCP_CATALOG_ENTRIES`), and an install-time availability gate — catalog entries not marked `available` are rejected.
- **DLP filter** (`src/services/dlpFilter.ts` + `src/filters/plugins/dlp.ts`): regex-based PII scanning (email, credit_card, ssn, api_key, aws_key, private_key) for air-gap privacy. Registered as a filter plugin at priority -1 via `initFilters()`, toggled by the `DLP_ENABLED` system config. Applied to both agent input and SSE output (progressive flush with tail-holdback).
- **DLP document pipeline**: whole-document PII masking — admin-triggered scans (`dlpDocumentScanJob.ts`, one-shot pg-boss queues), masked-chunk persistence + collector re-embed (`dlpDocumentMasking.ts` — the original unmasked text is never re-embedded), legacy backfill (`dlpBackfillService.ts`), entity catalog + checksum dedup (`dlpEntityService.ts`, `dlpChecksum.ts` via `stdnum`), chat-stream re-composition for `dlp:unmask`-permitted users (`dlpRecomposeService.ts` — placeholders `[PERSON_1]` → decrypted originals at stream end), an eval harness (`dlpEvalService.ts`, `dlpNer.ts`), and an unmask audit trail — every unmask arm writes through the single `dlpUnmaskEventService.ts` writer to `dlp_unmask_events`, which `dlpUnmaskPruneJob.ts` prunes hourly at :17 under the global `DLP_UNMASK_RETENTION_DAYS` window (floor 90 days, no off switch). See `docs/DLP_DOCUMENT_PIPELINE.md`.
- **Custom skills**: user-authored prompt-template skills (`src/services/skillService.ts`) — whitelisted `{{param}}` compilation, spotlight-delimiter injection guard, per-request DB resolution (never registered into the builtinSkills map), owner-or-admin delete, `max_skills` license limit, `/api/skills` CRUD + `/api/agent` invocation. See `docs/CUSTOM_SKILLS.md`.
- **Storage providers**: per-org storage strategy (`src/services/storageProvider.ts`) — LocalFS default or S3-compatible (`storage/s3Provider.ts`: AWS S3, MinIO, R2, Wasabi via `@aws-sdk/client-s3` + multipart upload), resolved per-request from SystemConfig (`STORAGE_PROVIDER` + 5 `S3_*` keys; fail-loud named errors when S3 config is incomplete — never a silent LocalFS fallback). Document/draft/avatar byte flows cross this interface; `/avatars` + `/branding` serving use provider-first download handlers with a permanent fs fallback arm.
- **Per-user provider keys** (`src/services/userProviderKeyService.ts` + `/api/me/provider-keys`): each user can store an own API key per provider — AES-256-GCM encrypted at write, decrypted only inside the use-time resolution scope, masked on every read, and scoped by `userId`. A sponsored sub-user may USE the sponsor's key for the same provider but can never read it; keys never appear in logs or error payloads.
- **MCP connections**: admin CRUD at `/api/mcp-connections`, live status map, test endpoint (10s timeout), `sse` and `streamable-http` transports; OAuth start/revoke/refresh (`mcp:oauth:manage`, `GET /oauth/providers` derived from the data-driven registry, `routes/mcpOAuthCallback.ts`, `mcpOAuthRefreshJob.ts`). Per-connection OAuth client credentials (`oauthClientId` + encrypted `oauthClientSecret`, `clearOAuthClientCredentials`) override env fallbacks; responses expose only `hasOAuthClientSecret`, and the refresh/revoke paths re-read the stored row (best-effort revoke on grant invalidation and uninstall). MCP server mounted at `/api/mcp` (`POST /api/mcp/mcp`, stateless Streamable HTTP, protected by the `MCP_API_KEY` Bearer secret or localhost-only fallback).
- **System configuration & env editor** (`routes/systemEnv.ts`, `services/envEditorService.ts`, `deploymentDetectionService.ts`, `runtimeSettingsService.ts`): `GET /api/system/env` returns the masked classification table (`system-config` / `editable` / `readonly`) only in host-native deployments; `PUT /api/system/env` writes only the 26-key `EDITABLE_ENV_KEYS` allowlist (shared schema) atomically and audits sorted key names, never values. `POST /api/system/restart` audits, answers 202 and triggers the graceful shutdown sequence (a concurrent call gets 409). Twelve settings are runtime-promotable (DB > ENV > default): `LLM_TIMEOUT`, `CHAT_MAX_CONCURRENT_PER_USER`, `OCR_TIMEOUT`, `OCR_NUM_PREDICT`, `OCR_NUM_CTX`, `PRIVACY_LEDGER_RETENTION_DAYS`, `COLLECTOR_INGEST_TIMEOUT_MS`, `WIKI_EMBED_TIMEOUT_MS`, `CONNECTOR_POLL_INTERVAL_MS`, `ALLOW_WEB_SEARCH`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODEL`.
- **Chat search & vaulted secrets**: `GET /api/workspaces/:workspaceId/chats/search` runs access-scoped full-text search over messages and titles (default limit 20, cap 50, 200-char `ts_headline` snippet); `POST /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal` reveals local-chat vaulted DLP secrets for the chat owner with `dlp:unmask` (fail-closed gate ladder, all-or-nothing resolution, `Cache-Control: no-store`, `chat_reveal` audit; never logged).
- **Widget API**: admin CRUD at `/api/widgets` (license-gated, with the non-admin `widget:manage` ownership arm); internal API at `/api/internal/widget` (API-key auth, dynamic per-origin CORS via `widgetCors.ts`); curated HTML snippets at `/api/html-snippets` sanitized through `htmlSanitizeService.ts`.
- **Push notifications** (VAPID Web Push via `web-push`; auto-generated keys in dev), **webhooks** (HMAC-SHA256, exponential backoff retry, auto-disable after 10 consecutive failures), **OpenAPI docs** at `/api-docs`, **Winston** structured logging to `storage/logs/`.
- **Mail** (`src/services/mailService.ts`): outbound mail behind a carrier abstraction — SMTP when `SMTP_*` is configured, otherwise the reset-link delivery logs and skips.
- **Memories** (`src/routes/memories.ts`): per-user memory CRUD with auto-extraction every `AGENT_MEMORY_REVIEW_INTERVAL` turns and a `<memory_context>` system-message injection capped by `AGENT_MEMORY_CHAR_LIMIT`. Always-on.
- **Filter plugins** (`src/filters/` + `src/routes/filters.ts`): runtime-registered content filter plugins (DLP at priority -1), discovered at startup via `initFilters()`.

## Dependencies

### Internal

- `@simmetric-chat/shared` — Shared types, Zod schemas, constants, permissions (workspace dependency; must be built before server/collector runs: `pnpm --filter @simmetric-chat/shared build`).
- `@simmetric-chat/wasm-core-node` — **build input, not an npm import**. The package is deliberately not declared in `package.json`; `src/services/rrfNative.ts` loads its output (`native/rrf.node`) by absolute path via `createRequire`. Build it with `pnpm --filter @simmetric-chat/wasm-core-node build` (turbo does this for `build` / `test` / `dev`).
- `@simmetric-chat/enterprise` — optional **peer** dependency (`peerDependenciesMeta.optional: true`; the enterprise plugin; not published, air-gap installed). See `docs/ENTERPRISE_PLUGIN.md`.
- `@simmetric-chat/saas` — optional **peer** dependency (`peerDependenciesMeta.optional: true`; resolved through the pnpm-workspace override `link:../simmetric-saas`, air-gap tarball in production). Provides the multi-tenancy + storage-provider surfaces the community build defaults (single `DEFAULT_ORG_ID` org, LocalFS). Absent = community no-op; broken install = `process.exit(1)`.
- `@simmetric-chat/web-studio` — **not declared** in `package.json`; resolved at runtime only when installed (air-gap), and only when the `web_studio_enabled` tier flag is on.

### External (key)

- `express` (^5.3.0) — HTTP framework
- `prisma` + `@prisma/client` + `@prisma/adapter-pg` + `@prisma/client-runtime-utils` (^7.10.1) — ORM with PostgreSQL driver adapter
- `pg` (^8.23.1) — PostgreSQL driver (Prisma adapter + pg-boss own pool)
- `pg-boss` (^12.43.0) — cron job queue + one-shot scan jobs
- `ioredis` (^5.11.1) + `rate-limit-redis` (^6.0.2) + `redlock` (5.0.0-beta.2) — Redis scale layer
- `@modelcontextprotocol/client` (2.6.0) / `node` (2.1.3) / `server` (2.6.0) — MCP client/server (SDK 2.x split packages)
- `jsonwebtoken` (^9.0.3) — JWT auth
- `axios` (^1.22.0) — HTTP client (collector callbacks, LLM APIs, webhooks)
- `undici` (^7.30.2) — HTTP client for the collector dispatch agent
- `helmet` (^9.0.0) — Security headers
- `cors` (^2.8.6) — CORS (allowlist from `ALLOWED_ORIGINS`)
- `cookie-parser` (^1.4.7) — Signed cookies (OIDC state/nonce, SSO session)
- `express-rate-limit` (^8.7.6) — Rate limiting
- `winston` (^3.19.0) — Structured logging
- `web-push` (^3.6.7) — VAPID push notifications
- `nodemailer` (10.6.7) — SMTP transport for password reset / notifications
- `swagger-jsdoc` (^6.3.0) + `swagger-ui-express` (^5.0.1) — OpenAPI docs at `/api-docs`
- `jsonrepair` (^3.15.0) — Malformed-JSON fallback for tool-call parsing
- `puppeteer` (^26.3.0) + `@mozilla/readability` (^0.6.0) — URL ingestion / readability
- `pdfjs-dist` (^6.5.438), `sharp` (^0.35.6), `tesseract.js` (^7.0.0) — Document parsing, image processing, air-gapped OCR
- `@aws-sdk/client-s3` + `@aws-sdk/lib-storage` (3.1193.0) — S3-compatible storage provider (multipart upload)
- `@zilliz/milvus2-sdk-node` (^2.6.17) — Milvus vector-DB connection probe
- `graphology` (0.26.0) + `graphology-communities-louvain` (2.0.2) — wiki graph analytics
- `zod` (^4.6.7) — Schema validation
- `bcryptjs` (^3.0.3) — Password hashing
- `otpauth` (9.6.0) — TOTP multi-factor authentication
- `stdnum` (^1.17.4) — Entity-checksum validation for DLP checksums
- `dompurify` (^3.5.1) + `jsdom` (^29.1.1) + `turndown` (^7.2.5) + `markdown-it` (^15.1.0) — HTML/Markdown processing
- `archiver` (^8.0.0) + `adm-zip` (0.6.1) — Archive compression / plugin-package extraction
- `simple-git` (^4.3.0) — Git operations for the archive system
- `gray-matter` (^4.0.3) — Frontmatter parsing
- `uuid` (^14.0.3) — ID and API key generation
- `multer` (^2.5.0) — File upload handling
- `dotenv` (^18.0.10) — Environment variable loading
- `tsx` (^4.23.16) — TypeScript execution for dev mode
- `ollama` (^0.6.4) — Ollama client (keep-alive warm KV cache)
- `@tavily/core` (^1.1.0) — Tavily web search
- `ws` (8.23.3) — WebSocket client for the Discord Gateway connector and plugin upgrade handlers
- `@json2csv/plainjs` (^7.0.8) — CSV export (leads, backups)

Test-time: `jest` (^30.5.2) with `@swc/jest` (^0.2.39) transform, `supertest` (^7.3.2), `commander` (^15.1.0) for the `license:check` CLI, `typescript` (7.1.2), and `http-proxy-middleware` (4.2.2) for Web Studio preview-proxy tests.

See `package.json` for the complete list.

## Testing

- **Unit suite (`pnpm test`)**: Jest 30 with the `@swc/jest` transform; matches `**/__tests__/**/*.test.ts` under `src/` and `scripts/`, excluding `*.integration.test.ts` (544 files: 512 under `src/__tests__`, 29 more under nested `src/*/__tests__/` directories, 3 under `scripts/__tests__`). Database access is mocked (`__mocks__/` + `helpers/mockPrisma.ts`), so no PostgreSQL is required. `src/__tests__/helpers/setupEnv.ts` loads `packages/server/.env.test` and supplies fallbacks for `JWT_SECRET`, `COLLECTOR_SECRET`, and `NODE_ENV`. The config pins `maxWorkers: 4` and a 15s per-test timeout to keep the contention-sensitive loader/plugin suites deterministic.
- **Integration suite (`pnpm test:integration`)**: `jest --config jest.config.integration.js --forceExit`, matches `src/__tests__/**/*.integration.test.ts` (39 files), and talks to a real PostgreSQL (`localhost:5434` by default via `.env.test`; the DB user needs `CREATEDB`). The setup clones a template database per test file. `jest.config.integration-nodb.js` runs integration-pattern tests that need no database. See `docs/TESTING.md` for the full harness.
- **Shared test helpers**: `src/__tests__/helpers/testApp.ts` (fresh app via `getTestApp()`), `integration.ts` (test Prisma client + `clearTestData()`), `mockPrisma.ts`, `mockAuth.ts`, `mockCollector.ts`, `mockStorageProvider.ts`, and provider fixtures such as `fakeGatewayServer.ts` and `echoMcpServer.ts`.
- **Native RRF gate**: `src/services/__tests__/rrfNativeParity.test.ts` compares the shared corpus between the native addon and the TS reference functions, and `rrfNativeMissing.test.ts` pins the fail-loud loader contract. Both require `packages/wasm-core-node/native/rrf.node`: turbo builds it for `pnpm test`, while a direct `pnpm --filter server test` or `test:integration` needs `pnpm --filter @simmetric-chat/wasm-core-node build` first.
- **Script tests**: `scripts/__tests__/` covers the operator CLIs (`check-license`, `reindex-chunkids`, …).
- **Coverage**: no coverage threshold is configured; the suite is gated on passing, not on a percentage.

CI (`.github/workflows/ci.yml`) runs `pnpm test` in the `test-unit` job, `pnpm --filter server test:integration` against a real PostgreSQL service in `test-integration-server`, and the server unit suite again under `NETWORK_EGRESS_BLOCKED=1` in `test-airgap`. See `docs/TESTING.md`.

## Environment Variables

The server loads the repo-root `.env` (the single runtime config for all packages; see the root `.env.example`). Unit tests load `packages/server/.env.test` via `src/__tests__/helpers/setupEnv.ts`.

Required for startup (Zod-validated in `src/config/env.ts`; `getEnv()` is cached and calls `process.exit(1)` on invalid env):

| Variable | Description |
|----------|-------------|
| `JWT_SECRET` | Secret for signing JWT tokens (`.min(1)` — required; scaffolding placeholders are rejected in production) |
| `COLLECTOR_SECRET` | Secret for server-collector communication on the `X-Collector-Secret` header (`.min(1)` — required; scaffolding placeholders are rejected in production) |

`DATABASE_URL` has a code default (`postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat`); `ENCRYPTION_KEY` is required in production only (fail-loud boot refusal when unset). `ALLOW_PLACEHOLDER_SECRETS=1` permits placeholder `JWT_SECRET`/`COLLECTOR_SECRET` values outside production only.

Twelve settings are runtime-promotable — resolved DB > ENV > default by `services/runtimeSettingsService.ts` without a restart: `LLM_TIMEOUT`, `CHAT_MAX_CONCURRENT_PER_USER`, `OCR_TIMEOUT`, `OCR_NUM_PREDICT`, `OCR_NUM_CTX`, `PRIVACY_LEDGER_RETENTION_DAYS`, `COLLECTOR_INGEST_TIMEOUT_MS`, `WIKI_EMBED_TIMEOUT_MS`, `CONNECTOR_POLL_INTERVAL_MS`, `ALLOW_WEB_SEARCH`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODEL`.

Commonly configured:

| Variable | Description | Default |
|----------|-------------|---------|
| `NODE_ENV` | `development`, `production`, or `test` | `development` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat` |
| `SERVER_PORT` | HTTP port | `3000` |
| `SERVER_HOST` | Explicit listen host. Unset keeps Node's all-interfaces bind for Docker; the Tauri desktop shell passes `127.0.0.1` (env-only) | — |
| `APP_BASE_PATH` | Optional deployment sub-path prefix for browser-facing redirects (normalized, `""` = root; env-only) | — |
| `COLLECTOR_PORT` | Collector service port | `3210` |
| `SERVER_URL` | Public server URL (production rejects any `www.` host — that hostname is only Resend email link tracking) | `http://localhost:3000` |
| `COLLECTOR_URL` | Collector service URL | `http://localhost:3210` |
| `COLLECTOR_INGEST_TIMEOUT_MS` | Server→collector `/api/ingest` wait cap (ms); unset or `0` = unbounded | — |
| `WIKI_EMBED_TIMEOUT_MS` | Server→collector wiki-page embed wait cap (ms); `0` disables | `1800000` |
| `WIDGET_SERVICE_URL` | Widget service URL | `http://localhost:3211` |
| `WIDGET_API_KEY` | Shared secret between server and widget service (seedService mints the matching `api_keys` row at boot) | — |
| `ENCRYPTION_KEY` | Base64 32-byte key for AES-256-GCM at rest (falls back to `scryptSync(JWT_SECRET)` in dev/test; required in production) | — |
| `API_KEY_HMAC_SECRET` | Base64 32-byte HMAC-SHA256 signing key for API keys (required when API keys are used) | — |
| `SESSION_EXPIRY` | JWT session lifetime (ms) | `86400000` |
| `MAX_UPLOAD_SIZE_MB` | Upload cap in MB (multer walls, express.json, plugin installs, shared Zod policy) | `100` |
| `REDIS_URL` | Redis connection URL. When set, enables the multi-instance scale layer; when absent, all features degrade to single-instance mode | — |
| `INSTANCE_ID` | Process identity used in distributed-lock logs and connector leases (env-only; a boot UUID is generated per process when unset; changing it only re-elects in-flight connector leases) | boot UUID |
| `MCP_API_KEY` | Shared-secret Bearer token for the MCP server; when unset the MCP server is localhost-only | — |
| `MCP_PROBE_ALLOW_PRIVATE` | Let MCP probes (`services/mcpProbe.ts`) reach private-network targets; cloud-metadata addresses stay blocked unconditionally. A literal `false`/`0`/`no`/`off`/empty stays false | `false` |
| `LLM_PROBE_ALLOW_PRIVATE` | Let the setup-wizard Ollama probe reach RFC1918 targets only when the requested host matches `OLLAMA_BASE_URL`; link-local, ULA and cloud-metadata stay blocked unconditionally | `false` |
| `NETWORK_EGRESS_BLOCKED` | Air-gap switch: remote image engines fail closed (`image.egress_blocked`) before any DNS/HTTP; set to `1` in the air-gap CI job | `false` |
| `ALLOW_PLACEHOLDER_SECRETS` | Permits scaffolding placeholder `JWT_SECRET`/`COLLECTOR_SECRET` outside production only (env-only) | — |
| `SCIM_BEARER_TOKEN` | Bearer token for SCIM 2.0 provisioning; when unset SCIM endpoints return 404 | — |
| `LLM_PROVIDER` | Default LLM provider (`openai`, `anthropic`, `ollama`, `openrouter`) | `ollama` |
| `LLM_MODEL` | Default LLM model | `gemma4:latest` |
| `LLM_TEMPERATURE` | LLM temperature (0-2) | `0.7` |
| `LLM_MAX_TOKENS` | Max tokens per completion | `4096` |
| `LLM_TIMEOUT` | LLM request timeout (ms); `0` = no timeout (local LLMs on underpowered hardware need unlimited time) | `0` |
| `LLM_API_KEY` / `LLM_API_BASE_URL` | Optional overrides for the default provider | — |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | OpenAI provider key/model | — |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | Anthropic provider key/model | — |
| `OPENROUTER_API_KEY` / `OPENROUTER_BASE_URL` / `OPENROUTER_MODEL` | OpenRouter provider key / base URL / model | — / `https://openrouter.ai/api` / — |
| `OLLAMA_BASE_URL` | Ollama API base URL | `http://ollama:11434` |
| `OLLAMA_MODEL` / `OLLAMA_API_KEY` | Ollama model override / key | — |
| `OLLAMA_CONTAINER_NAME` | Ollama container for the Ollama Cloud `docker exec … ollama login` flow | `simmetric-chat-ollama` |
| `OLLAMA_KEEP_ALIVE` | Ollama keep-alive window for warm KV cache | `10m` |
| `EMBEDDING_PROVIDER` | `local`, `openai`, `ollama`, or `hf-local` | `local` |
| `EMBEDDING_MODEL` / `EMBEDDING_API_KEY` | Embedding model name / key for remote providers | — |
| `VECTOR_DB_PROVIDER` | `lancedb`, `qdrant`, `pgvector`, `chroma`, or `milvus` | `lancedb` |
| `VECTOR_DB_URL` / `VECTOR_DB_API_KEY` | Vector DB connection (remote providers; the milvus token rides the same key as `user:password`) | — |
| `MILVUS_URL` | Milvus gRPC endpoint alias (settings `VECTOR_DB_URL` wins > this env; compose default `http://milvus:19530`) | — |
| `ALLOW_WEB_SEARCH` | Enables the `web_search` skill (hard env gate, alongside the `web_search_provider` SystemConfig) | `false` |
| `SEARXNG_URL` | SearXNG instance for web search (air-gap primary). Both docker compose files set the literal `http://searxng:8080` on the `server` service; the host-native default is `http://localhost:8888` (see [docs/SEARXNG.md](../../docs/SEARXNG.md)) | `http://localhost:8888` |
| `SEARXNG_SECRET` | Native SearXNG override of `server.secret_key`, consumed **only** by the `searxng` container (the server never reads it); generate with `openssl rand -hex 32`, required for shared deployments, never committed (see [docs/SEARXNG.md](../../docs/SEARXNG.md)) | — |
| `TAVILY_API_KEY` | Optional Tavily cloud search key | — |
| `LICENSE_KEY` | Enterprise license JWT | — |
| `ALLOW_REGISTRATION` | Open user self-service registration | `false` |
| `ALLOWED_ORIGINS` | Comma-separated CORS origin allowlist | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000` |
| `LOG_LEVEL` | Winston log level (`debug`, `info`, `warn`, `error`) | `info` |
| `PRIVACY_LEDGER_RETENTION_DAYS` | Privacy-ledger retention window in days (`0` = never prune) | `30` |
| `DLP_UNMASK_RETENTION_DAYS` | `dlp_unmask_events` retention window in days (DB > ENV > default; floor 90, including `0`/negatives; no off switch) | `365` |
| `OCR_MODEL` | OCR model name | `glm-ocr:latest` |
| `OCR_TIMEOUT` | OCR request timeout (ms) | `600000` |
| `OCR_NUM_PREDICT` | Max output tokens for the vision OCR model (min 256) | `8192` |
| `OCR_NUM_CTX` | Runtime `num_ctx` override for the OCR model; `0` = use the registry context window | `0` |
| `SYNTHESIS_LLM_MODEL` | Model for auto-synthesis pipeline | `gemma4:latest` |
| `AGENT_WALLCLOCK_TIMEOUT_MS` | Max wall-clock time per agent request | `600000` |
| `AGENT_MAX_TOTAL_TOKENS` | Max total tokens per agent request | `200000` |
| `AGENT_MAX_CONTEXT_BYTES` | Context array size cap (bytes) | `500000` |
| `AGENT_MAX_TOOL_OUTPUT_LENGTH` | Per-skill output truncation length | `5000` |
| `AGENT_MAX_SKILL_EXECUTION_MS` | Per-skill execution timeout | `60000` |
| `AGENT_LOOP_DETECTION_WINDOW` | Abort after N identical (tool, input) in a row | `3` |
| `CHAT_MAX_CONCURRENT_PER_USER` | Per-user concurrent chat cap | `5` |
| `AGENT_MEMORY_REVIEW_INTERVAL` | Turns between automatic memory extractions (0 disables) | `10` |
| `AGENT_MEMORY_CHAR_LIMIT` | Cap for the injected `<memory_context>` block | `2000` |
| `AGENT_MEMORY_DEDUP_THRESHOLD` | Cosine similarity threshold for memory dedup (0.85-0.99) | `0.92` |
| `CONNECTOR_POLL_INTERVAL_MS` | Shared connector-poller tick cadence (ms) | `3000` |
| `OIDC_ENABLED` / `OIDC_PROVIDER` / `OIDC_DISCOVERY_URL` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_REDIRECT_URI` / `OIDC_SCOPE` | OIDC env overrides of the DB SsoConfig row (Enterprise; air-gap infra-as-code deployments) | — |
| `LDAP_URL` / `LDAP_BIND_DN` / `LDAP_BIND_PASSWORD` / `LDAP_SEARCH_BASE` / `LDAP_SEARCH_FILTER` / `LDAP_GROUP_SEARCH_BASE` / `LDAP_GROUP_SEARCH_FILTER` / `LDAP_USE_TLS` / `LDAP_ACCEPT_CERT` / `LDAP_FALLBACK_TO_LOCAL` | LDAP provider env overrides (Enterprise; env overrides the DB row, no `.min(1)` on the password) | — |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | OAuth client credentials for MCP OAuth and the Slack "Add to Slack" install (env-only; unset hides the connect flows) | — |
| `DROPBOX_CLIENT_ID` / `DROPBOX_CLIENT_SECRET` / `CANVA_CLIENT_ID` / `CANVA_CLIENT_SECRET` / `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` / `HIGGSFIELD_CLIENT_ID` / `HIGGSFIELD_CLIENT_SECRET` / `LOVABLE_CLIENT_ID` / `LOVABLE_CLIENT_SECRET` / `SLACK_MCP_CLIENT_ID` / `SLACK_MCP_CLIENT_SECRET` | Wave 1 OAuth provider env fallbacks for MCP connections (per-connection client credentials stored on the connection win when set; unset = provider not env-configured) | — |
| `MCP_OAUTH_REDIRECT_URI` | Fixed-loopback MCP OAuth callback override passed by the Tauri desktop sidecar; unset = `${SERVER_URL}/api/mcp-connections/oauth/callback` | — |
| `OAUTH_GOOGLE_AUTH_URL` / `OAUTH_GOOGLE_TOKEN_URL` / `OAUTH_MICROSOFT_AUTH_URL` / `OAUTH_MICROSOFT_TOKEN_URL` / `OAUTH_MICROSOFT_TENANT` / `OAUTH_SLACK_AUTH_URL` / `OAUTH_SLACK_TOKEN_URL` | OAuth endpoint overrides for air-gapped/proxied installs; unset = provider defaults | — |
| `GDRIVE_API_BASE_URL` / `GRAPH_API_BASE_URL` / `GMAIL_API_BASE_URL` | First-party connector API base-URL overrides (air-gap lever); unset = provider defaults | — |
| `TELEGRAM_API_URL` / `DISCORD_API_URL` / `DISCORD_GATEWAY_URL` / `SLACK_API_URL` / `WHATSAPP_API_URL` | Chat-connector API base URLs (air-gap overridable) | `https://api.telegram.org` / `https://discord.com/api/v10` / `wss://gateway.discord.gg` / `https://slack.com/api` / `https://graph.facebook.com/v18.0` |
| `WEBSTUDIO_ROOT_DIR` | Filesystem jail root for Web Studio project directories; optional in core, required by the plugin's `register()` when it loads | — |
| `WEBSTUDIO_PREVIEW_TOKEN_SECRET` | HMAC secret for Web Studio preview tokens; optional in core, required by the plugin | — |
| `WEBSTUDIO_AGENT_CLAIM_SECRET` | Separate HMAC secret for Web Studio agent claims (kept independent of the preview-token secret so rotating one does not invalidate the other); absent = the plugin answers `ws_agent_unavailable`, never a boot failure | — |
| `WEBSTUDIO_PREVIEW_PORT_RANGE` | Allowed preview port range (`<start>-<end>`) | `41000-41999` |
| `WEBSTUDIO_MAX_CONCURRENT_PREVIEWS` | Max simultaneous preview servers | `4` |
| `WEBSTUDIO_PREVIEW_IDLE_TTL_MS` | Idle TTL before a preview is reaped (ms) | `1800000` |
| `WEBSTUDIO_CHAT_LOCALE` | Web Studio IDE chat locale (`it` or `en`) | `it` |
| `WEBSTUDIO_LICENSE_KEY` | Web Studio self-license JWT | — |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web Push VAPID keys — **required in production** (fail-loud at boot); auto-generated with a warning only in development/test | — |
| `SEED_BOOTSTRAP_ADMIN` | Seed the bootstrap admin when no admin exists yet (literal `false` disables) | `true` |
| `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_EMAIL` | Bootstrap admin credentials (password min 8 chars; carries `mustChangePassword=true`) | `admin` / `admin123` / `admin@example.com` |
| `DISABLE_TELEMETRY` | Telemetry opt-out | `true` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | SMTP for password reset (features log+skip when unset) | — |
| `PUPPETEER_EXECUTABLE_PATH` | Chromium path for archive PDF export | — |

See `src/config/env.ts` for the complete Zod-validated schema and the root `.env.example` for the deployment-oriented list.

## Monorepo Context

The server is one of seven workspace packages in the Simmetric Chat monorepo — five TypeScript packages plus the two Rust crates that form the shared compute core:

```
shared  ←  server
shared  ←  collector
shared  ←  frontend
shared  ←  widget

wasm-core  ←(cargo path)  wasm-core-node  --(native/rrf.node artifact)-->  server
```

- **Strict boundary**: The server only imports from `@simmetric-chat/shared` (plus the optional plugin packages via the loader seams). It never imports from `collector`, `frontend`, or `widget`. pnpm strictness enforces no phantom deps.
- **Native RRF boundary**: `packages/wasm-core-node` is not an npm dependency of the server. The compiled addon crosses the boundary as a build artifact loaded by absolute path in `src/services/rrfNative.ts`; source imports from either Rust crate are forbidden.
- **Server-Collector communication** is HTTP-only: the server delegates document ingestion to the collector via POST to `/api/ingest` and receives status callbacks via `PUT /api/documents/:id/status`. `COLLECTOR_SECRET` is validated on both sides (`X-Collector-Secret` header).
- **Frontend communication** goes through the Vite proxy in development (`/api` -> `localhost:3000`, overridable with `VITE_BACKEND_TARGET`) and direct API calls in production.

## Quick Start

Prerequisites: `Node.js >= 26`, `pnpm 12.30.1`, a reachable PostgreSQL instance, and a Rust toolchain (`cargo`) on `PATH`.

```bash
# From the monorepo root
pnpm install

# Configure environment — copy the template and fill in the required values
cp .env.example .env
# Minimum: JWT_SECRET, COLLECTOR_SECRET (DATABASE_URL has a code default)

# Build the shared package first — the server imports its compiled dist
pnpm --filter @simmetric-chat/shared build

# Build the native RRF addon — the server imports it at module load (no TS fallback)
pnpm --filter @simmetric-chat/wasm-core-node build

# Generate Prisma client (required before build/lint/typecheck/test)
pnpm db:generate

# Apply migrations and seed defaults (roles, permissions, config)
pnpm --filter server db:migrate
pnpm --filter server db:seed

# Start the server (tsx watch)
pnpm --filter server dev
```

The `pnpm --filter server …` commands bypass turbo, so the native addon and shared build above are mandatory. Running the root `pnpm dev` (Turborepo) starts every service and builds the addon automatically.

The API will be available at `http://localhost:3000`. Swagger UI is served at `/api-docs`.

---

Part of the [Simmetric Chat](../../README.md) monorepo.
