<!-- generated-by: gsd-doc-writer -->

# Server architecture and navigation

`@simmetric-chat/server` is the modular Express 5 core of Simmetric Chat. It owns the REST and SSE APIs, relational persistence, authentication and tenancy, RBAC and license gates, agent orchestration, provider dispatch, and background work. It is a CommonJS TypeScript package with its real entry point at `packages/server/src/index.ts` and a default HTTP port of `3000`.

This guide explains where to make a change and which contracts must survive it. For the whole-system topology, see [Architecture](../ARCHITECTURE.md); for individual HTTP contracts, see [API](../API.md).

## Runtime at a glance

The normal request path is layered, but chat has a deliberate detour through filters and the agent runtime:

```text
HTTP request
  -> global Express middleware in createApp()
  -> domain router in src/routes/
  -> auth -> tenant context -> RBAC/resource/license gates
  -> shared Zod validation
  -> service in src/services/

Chat request
  -> routes/chat.ts
  -> filters/filterChain.ts (inlet)
  -> agent/orchestrator.ts
  -> skills + provider parser + retrieval/pricing/privacy services
  -> progressive DLP handling and SSE events in routes/chat.ts
```

Three other surfaces reuse server capabilities rather than creating parallel implementations:

- The widget service calls `routes/internalWidget.ts`, which delegates streaming chat to `handleChatStream` in `routes/chat.ts`.
- Inbound chat connectors reach the agent through `services/connectors/messageRouter.ts` and `connectorChatService.ts`.
- The inbound MCP server in `agent/mcpServer.ts` exposes workspace search over Streamable HTTP; it is distinct from outbound MCP connections in `agent/mcpClient.ts`.

Only `@simmetric-chat/shared` may cross the TypeScript package boundary. In particular, server code must never import collector or widget implementation modules.

## Start at the real entry point

`src/index.ts` has two separate roles.

| Surface | What it owns | Development consequence |
|---|---|---|
| `createApp()` | Express construction, global middleware, core route mounts, Swagger, health routes, and the inbound MCP mount | Supertest can import the app without opening a listener or running database/plugin/scheduler boot. It deliberately does **not** mount the final 404/error handlers. |
| Direct execution of `src/index.ts` | Environment safety checks, listener creation, database connection, seeds and backfills, license and plugin loading, job registration, connector startup, and signal handlers | This is the process lifecycle. Do not reproduce pieces of it in a route or test setup. |
| `mountCatchAlls(app)` | SaaS pricing fallback, canonical 404, and terminal error mapping | Call it only after every plugin loader. Tests that need terminal handlers must mount them explicitly. |

### Global middleware order

`createApp()` installs the cross-cutting request pipeline in a load-bearing order:

1. Proxy trust, Helmet, and `requestIdMiddleware`.
2. Allowlist-based CORS, excluding `/api/internal/widget` so `widgetCors` remains its only CORS authority.
3. Raw-body capture for connector webhooks and the SaaS billing webhook, before the global JSON parser can consume signed bytes.
4. Global JSON parsing, signed cookies, and the API rate limiter.
5. Public asset/health/documentation routes and the domain routers.

Keep signature-sensitive raw-body parsers ahead of `express.json()`. Keep more-specific routers ahead of generic siblings when they share a mount; the public OAuth callback routers and `userModels` before `users` are existing examples.

### Boot sequence

The direct-run callback performs the process-only work in this broad order:

1. Connect Prisma, run idempotent seeds, initialize and resolve the license, and start license convergence.
2. Seed configuration and templates, run startup backfills, initialize PostgreSQL FTS, discover filters, and auto-detect Ollama.
3. Repair pg-boss queue duplicates if needed, then start the queue.
4. Load native plugins in the fixed order **Enterprise -> SaaS -> Web Studio**, announce cost-enforcement posture after SaaS, then load managed plugins.
5. Install plugin asset routes and the optional WebSocket upgrade dispatcher, mount the LDAP/local composite login route, and only then mount catch-alls.
6. Refresh Ollama models, register production pg-boss consumers, and start the all-mode OCR/URL, synthesis, wiki-consistency, and connector lifecycles.
7. Register SIGTERM/SIGINT handlers backed by the single `gracefulShutdown` implementation.

`src/__tests__/bootOrder.test.ts` pins the significant ordering. A missing native plugin package is an info-level Community no-op; a broken native install is fail-loud. Managed plugin registration instead fails soft and records the row error. Do not normalize those policies.

## Route map: find the owning domain

The authoritative mount list is `createApp()` in `src/index.ts`. Use the route file for HTTP composition and a service for reusable business logic.

| Mount or domain | Primary modules | Responsibility |
|---|---|---|
| `/api/auth`, `/api/users`, `/api/me`, `/api/roles`, `/api/agency` | `auth.ts`, `users.ts`, `userModels.ts`, `roles.ts`, `agency.ts`; `authLdapComposite.ts` at boot | Identity, local/bootstrap authentication, users and roles, personal provider keys/models, agency administration |
| `/api/projects`, `/api/workspaces`, `/api/documents`, `/api/uploads` | `projects.ts`, `workspaces.ts`, `documents.ts`, `uploads.ts` | Core tenant resources, uploads, collector dispatch and callbacks |
| `/api/workspaces` chat family | `chat.ts`, `chatCrud.ts`, `chatList.ts`, `chatAgentConfig.ts`, `chatExport.ts`, `chatImport.ts`, `chatRetention.ts`, `chatTokens.ts`, `chatCost.ts`, `chatPrivacyLedger.ts` | Chat execution plus independently mounted list, lifecycle, import/export, retention, usage, cost, and privacy surfaces |
| `/api/agent`, `/api/skills`, `/api/chats`, `/api/memories` | `skills.ts`, `mcpPins.ts`, `memories.ts` | Skill discovery/CRUD/preview, per-chat MCP pins, and user/workspace memories |
| `/api/providers`, `/api/provider-presets`, `/api/quota` | `providers.ts`, `providerPresets.ts`, `quota.ts` | Provider/model administration, discovery probes and presets, usage and quota reads |
| `/api/mcp-connections`, `/api/mcp-marketplace`, `/api/mcp/mcp` | `mcp.ts`, `mcpOAuthCallback.ts`, `marketplace.ts`; `agent/mcpServer.ts` | Outbound MCP administration/OAuth, marketplace catalog, and the separate inbound MCP server |
| `/api/archives`, `/api/archive-schema-templates`, `/api/synthesis`, `/api/ocr` | `archive*.ts`, `ocr.ts`, `synthesis.ts` | Wiki/archive pages, graph/search/import/export/indexing, synthesis, and OCR |
| `/api/internal/widget`, `/api/widgets`, `/api/connectors` | `internalWidget.ts`, `widgets.ts`, `connectors.ts`, `connectorOAuthCallback.ts` | Widget server-to-server surface, widget administration, inbound chat webhooks/OAuth/CRUD |
| `/api/system`, `/api/system/settings`, `/api/system/dlp`, `/api/privacy-ledger`, `/api/filters` | `system.ts`, `settings.ts`, `dlpPatterns.ts`, `privacyLedger.ts`, `filters.ts` | Instance configuration and operations, DLP patterns, privacy-ledger reads, filter administration |
| `/api/license`, `/api/plugins`, `/api/api-keys` | `license.ts`, `plugins.ts`, `apiKeys.ts`, `pluginAssets.ts` | License state, managed plugin lifecycle and assets, API-key administration |
| `/api/templates`, `/api/html-snippets`, `/api/wiki-write`, `/api/wikilinks`, `/api/wiki-edits` | `templates.ts`, `htmlSnippets.ts`, `wikiChat.ts`, `wikilinks.ts` | Workspace templates, curated snippets, and wiki-writing/link surfaces |
| `/api/webhooks`, `/api/system/push`, `/api/system/analytics` | `webhooks.ts`, `push.ts`, `analytics.ts` | Outbound webhooks, browser push, and analytics |

The chat files are an intentional split, not unfinished duplication. Add behavior to the owning sibling and preserve the existing public route shapes; do not re-merge the family into `chat.ts`.

The unauthenticated `/api/__tests__` helpers mount only outside production when `E2E_RUN=1` or `NODE_ENV=test`. Never use them as a general runtime integration seam.

## Middleware and request contracts

Most authenticated JWT routers compose their gates in this order:

```text
authMiddleware -> tenantContextMiddleware -> permission/resource gate -> optional license gate -> handler
```

| Module | Use it for |
|---|---|
| `middleware/auth.ts` | JWT authentication, account/password-rotation checks, and the separate API-key principal path |
| `middleware/tenantContext.ts` | Server-side organization resolution and the AsyncLocalStorage tenant window; unresolved tenants fail closed |
| `middleware/rbac.ts` | Named permissions, admin checks, project access, and workspace role/read/write gates |
| `middleware/license.ts` | Tier feature checks and pluggable per-tenant feature-limit enforcement |
| `middleware/rateLimit.ts` | API, auth, widget-lead, provider-probe, and reset limiters, with optional Redis stores |
| `middleware/widgetCors.ts` | Widget-specific origin validation and CORS responses |
| `middleware/archiveAccess.ts` | Archive-level access assertions used by archive/wiki handlers |
| `middleware/uploadGate.ts` | Upload permission and storage-quota enforcement |

Request bodies use schemas from `packages/shared/src/schemas/` and `safeParse` in the handler. Do not declare a second package-local schema for the same wire contract. Permission names likewise come from shared constants.

New and touched handlers should use `sendError`/`sendInternalServerError` from `utils/httpError.ts`. The canonical envelope is `{ error: { code, message, details?, requestId } }`, and every request also receives `X-Request-Id`. Legacy `{ error: string }` responses still exist; do not describe them as the target contract or expand their use.

## Chat and agent orchestration

`agent/orchestrator.ts` exposes the two execution functions, `runAgent` and `runAgentStreaming`, plus `generatePlan`. They share types and helper modules but contain separate ReAct loops. **A semantic change normally has to be made in both loops.**

A streaming chat turn follows this path:

1. `routes/chat.ts` authenticates and authorizes the workspace, validates `chatRequestSchema`, establishes SSE/run state, and runs the inlet filter chain.
2. The orchestrator loads workspace agent configuration, template constraints, user instructions, archive/widget prompt rules, and the skills resolved by `agent/skills.ts`.
3. `providerService.resolveProviderConfigStrict` honors the user-selected model on the JWT chat path. Lenient callers use `resolveProviderConfig`, whose final fallback is built by `agent/modelFallback.ts`.
4. Local-only and per-user model gates run before the first LLM call. Cost/token holds are reserved after model resolution so the estimate uses the selected model.
5. Optional plan mode calls `planRunner.generatePlan`, emits the plan, and injects it into the execution prompt. Planning failure falls back to direct execution.
6. Each ReAct iteration performs one `streamLLM` decision call. First-turn memory injection and context compaction happen before that call.
7. `toolCallResolver.ts` decides whether the model finished or invoked a known tool. Tool execution goes through the resolved `AgentSkillDefinition`, the budget watchdogs in `services/agentBudgetService.ts`, and the run's abort signal. A non-configurable 50-iteration backstop remains behind the normal watchdogs.
8. Tool output is truncated, recorded, and added to the next iteration's context. On a final answer, buffered tokens replay through the chat route's progressive DLP outlet handling.
9. `finally` seams release the budget slot, persist token usage/cost, and settle quota holds on success and failure paths. The route composes citations, privacy metadata, and terminal SSE events.

Do not add a second LLM decision call inside an iteration, bypass `resolveToolCall`, or stream tool-iteration buffers to the user. For streaming DLP changes, follow the existing progressive flush in `routes/chat.ts`; wrapping every token in a generic full-text `runOutlet` call changes the contract.

### Skills, MCP, and connector vocabulary

| Area | Location | Direction and role |
|---|---|---|
| Built-in skills | `agent/builtinSkills.ts`, registered through `agent/skills.ts` | In-process implementations such as `rag_search`, memory, web search, temporary document processing, and wiki read/write |
| Custom skills | `services/skillService.ts` plus `routes/skills.ts` | Database-backed prompt skills resolved per request and merged without entering the built-in registry |
| Outbound MCP | `agent/mcpClient.ts`, `routes/mcp.ts`, OAuth services | The server connects to external MCP servers, discovers their tools, and exposes eligible tools as agent skills |
| Inbound MCP | `agent/mcpServer.ts` | External MCP clients call this server at `POST /api/mcp/mcp` for `rag_query` and `list_workspaces` |
| Agent data connectors | `agent/connectors/` | OAuth-backed Google Drive, Gmail, and Microsoft Graph tools, including ingest bridges into the document pipeline |
| Inbound chat connectors | `routes/connectors.ts`, `services/connectors/` | Telegram, Discord, Slack, and WhatsApp conversations feed the same chat/agent capability through platform adapters and `messageRouter.ts` |

`agent/skills.ts` is the palette and scope boundary: it combines workspace-enabled built-ins, pinned/workspace MCP tools, eligible custom skills, connector skills with authorized OAuth connections, and reserved plugin skills. Keep organization/workspace validation upstream of `skill.execute`; do not trust model-supplied archive or workspace identifiers as authorization.

## Provider-specific modules

Provider work spans discovery, configuration resolution, and three execution paths. Use this map before adding a field or protocol:

| Concern | Modules |
|---|---|
| HTTP administration and probes | `routes/providers.ts`, `routes/providerPresets.ts`, `routes/userModels.ts` |
| Persistence, model discovery, key resolution, and provider selection | `services/providerService.ts`, `services/userProviderKeyService.ts`, `services/userModelService.ts` |
| Versioned endpoint construction | `services/providerUrl.ts` (`buildProviderUrl`) |
| Capability and native-tool metadata | `services/providerCapabilities.ts`, `services/providerPresetVerification.ts` |
| Streaming dispatch and parsers | `agent/llmStreaming.ts` facade, `agent/llmStreaming/index.ts`, and the Ollama/OpenAI/Anthropic/Gemini parser modules |
| Shared streaming concerns | `agent/llmStreaming/types.ts`, `reasoningParsers.ts`, `toolCallParser.ts`, `toolBuilders.ts` |
| Non-streaming utility and planning | `providerService.callNonStreamingLLM`, plus the module-private `callLLM` in `agent/planRunner.ts` |
| Ollama/Gemini specializations | `services/ollamaClient.ts`, `ollamaAutoDetectService.ts`, `geminiRequest.ts` |

A stored `generic` provider is a persistence/UI category, not a runtime protocol. `effectiveProviderType` converts it to its required `endpointType` (`openai`, `anthropic`, or `gemini`) before discovery or `ProviderConfig` construction. Never pass the literal `generic` into a streaming switch.

`buildProviderUrl` is the single version-prefix rule: preserve vendor path prefixes, append the protocol's default version only when the base does not already end in one, and avoid `/v1/v1`-style duplication. Do not replace it with `new URL(endpoint, base)`, which can discard a vendor prefix.

OpenAI and OpenRouter share the OpenAI streaming parser. Native Xiaomi and MiniMax handlers are still pending and fail fast; their OpenAI-compatible variants are the supported execution path.

For a genuinely new protocol, update all applicable seams together: shared provider types/schemas, discovery and configuration resolution, streaming parser and dispatcher, non-streaming utility, planning call, tool/reasoning normalization as needed, and privacy-ledger coverage. Reuse an existing `generic` endpoint type instead when the service already speaks one of those protocols.

## Filters, DLP, and privacy

The filter system is small and separate from native/managed application plugins:

- `filters/types.ts` defines `FilterContext` and `FilterPlugin`.
- `filters/filterRegistry.ts` stores enabled filters and reserves negative priorities for the system DLP filter (`dlp`, priority `-1`).
- `filters/initFilters.ts` discovers default-exported plugins under `filters/plugins/` and applies `filter_<name>_enabled` configuration, defaulting to enabled.
- `filters/filterChain.ts` runs inlet and outlet hooks in ascending priority. A filter may return a replacement context or `undefined` for pass-through; a throw is logged and that filter is skipped.
- `filters/plugins/dlp.ts` integrates the DLP services, role bypass, aggregate match metadata, and streaming behavior. `services/dlpFilter.ts`, `dlpPatternService.ts`, and the other `dlp*` services own scanning, pattern, document, unmask, and retention behavior.

A new filter should default-export a valid `FilterPlugin`, use a non-negative priority, and keep its name aligned with its filename. Test both pass-through and transformed-context behavior, plus crash isolation.

The privacy ledger is a separate choke-point concern. `services/privacyLedgerService.ts` records provider destination, local/online classification, masked/capped payload metadata, and per-chat run summaries. Existing Ollama client wrappers and the non-Ollama streaming/non-streaming dispatch arms deliberately avoid double-recording a single call. New outbound LLM paths must preserve that one-row-per-call rule.

## Services by responsibility

`src/services/` is large; navigate by responsibility rather than treating it as a flat utility bag.

| Responsibility | Start with |
|---|---|
| Hybrid retrieval | `hybridSearchService.ts`, `ftsService.ts`, `rerankService.ts`, `rrfNative.ts`; the agent entry is `rag_search` in `agent/builtinSkills.ts` |
| Archives, wiki, and synthesis | `archiveService.ts`, `archivePageService.ts`, `archiveConfigService.ts`, `wiki*Service.ts`, `archive*Service.ts`, `synthesisService.ts`, `synthesis/` |
| DLP and privacy | `dlpFilter.ts`, `dlpPatternService.ts`, `dlpDocument*.ts`, `dlpUnmask*.ts`, `privacyLedgerService.ts` and its routes/jobs |
| Uploads, OCR, and URL ingestion | `uploadDraftService.ts`, `ocrJobService.ts`, `storageProvider.ts`, `storage/`; the OCR and URL ingestion modules live one level up, in `src/ocr/` and `src/urlIngestion/` |
| Identity and tenant lifecycle | `authService.ts`, `organizationService.ts`, `personalWorkspaceService.ts`, `tenant*Registry.ts`, `tenantDataPurger.ts` |
| Licensing, cost, and quotas | `licenseService.ts`, `costQuotaService.ts`, `quotaService.ts`, `modelPricingService.ts`, `costEnforcementSeam.ts` |
| Plugins | `pluginLoaderCore.ts`, the native loader facades, `managedLoader.ts`, `pluginManagerService.ts`, `pluginLicenseService.ts` |
| Widget and chat channels | `widget*Service.ts`, `services/connectors/`, with HTTP composition in their corresponding routes |
| MCP and OAuth | `oauthProviderRegistry.ts`, `oauthStateService.ts`, `oauthTokenLifecycle.ts`, `mcp*Job.ts`, `mcpProbe.ts`, `mcpRefreshCoordination.ts` |
| Multi-instance coordination | `redisService.ts`, `distributedLock.ts`, `cacheInvalidationBus.ts`, `activeRunRegistry.ts`, `licenseConvergence.ts` |

Prefer an existing domain service over adding orchestration or persistence to a router. Conversely, do not move request authentication, wire validation, or SSE formatting into a service merely to make the route smaller.

## Background jobs and pipelines

There are two execution models.

| Model | Current users | Lifecycle rule |
|---|---|---|
| pg-boss cron or send/work consumers | MCP health/reaper/OAuth refresh, synthesis reaping/fidelity, vector cleanup, upload/chat retention, quota reset, DLP document scan/backfill, privacy-ledger and unmask pruning, connector health | Most register only in production. Wiki consistency is the explicit all-mode pg-boss exception. If the queue is unavailable, these jobs stay offline; do not add a fallback interval. |
| In-process intervals | Combined OCR/URL polling (10 seconds, global concurrency 2), synthesis polling (10 seconds), connector polling, and Discord gateway reconciliation | Registered in development and production. Overlap guards and teardown handles belong to the owning module or the existing boot/shutdown lifecycle. |

`services/jobQueue.ts` owns the pg-boss singleton and its separate Postgres pool. `startJobQueue()` latches failure for the process lifetime; `getJobQueueState()` exposes `not-started`, `started`, or `failed` to health reporting. `stopJobQueue()` drains workers during shutdown.

When adding a queued job:

1. Put the consumer and its `init*Scheduler` function in a domain `*Job.ts` module, following the closest existing job.
2. Guard with `getBoss()` and make queue unavailability observable without crashing REST/SSE.
3. Call `createQueue` before `schedule` or `send`. Use a pg-boss-valid queue name and set an appropriate expiry for long-running work.
4. Validate one-shot payloads with a shared schema and choose an explicit multi-instance lock/idempotency posture. Redis pub/sub alone is not a durable execution guarantee.
5. Register initialization in the correct production-only or all-mode block in `index.ts`, and extend the boot-order/lifecycle tests. Do not add a second queue shutdown path.

## Cross-cutting seams

### Prisma and tenant scope

Always import the singleton from `utils/prisma.ts`; never construct another `PrismaClient`. It owns the `@prisma/adapter-pg` pool, the reload-safe global singleton, and the `tenantScope` extension.

For models listed in `utils/scopedPrisma.ts`, the extension adds the active organization to reads and PK-keyed single-row writes while the tenant AsyncLocalStorage window is active. It does **not** infer organization ownership on `create`/`createMany` or `upsert`: writers must set and validate ownership explicitly. Jobs and boot code run outside that window and therefore need deliberate domain scoping.

Soft deletion through `deletedAt` is the norm. Include `deletedAt: null` in applicable lookups, using `withSoftDelete` where it helps preserve Prisma types. `prismaUnscoped` exists for explicit cross-organization plugin use cases, not as a convenience for request handlers.

### Configuration

Use `config/env.ts` (`getEnv()`) for process/infrastructure configuration. It validates the root environment with Zod, caches the parsed result, and fails loudly on invalid configuration. Use `services/systemConfigService.ts` (`getSetting`, including its organization argument where relevant) for UI-editable settings and their org/global/environment/default resolution.

Do not read a per-package runtime `.env`, introduce a parallel configuration cascade, or log secret values. The full variable contract lives in [Configuration](../CONFIGURATION.md).

### Collector and hybrid RAG

Server-to-collector communication is HTTP only, authenticated with `X-Collector-Secret`. The collector parses/chunks/embeds and owns vector-store access; the server owns relational rows and PostgreSQL FTS. A collector/vector-leg failure can degrade hybrid retrieval to FTS-only.

`hybridSearchService.ts` runs the vector and FTS legs, applies embedding-model mismatch and metadata-filter guards, and calls the native Rust RRF addon through `rrfNative.ts`. The TypeScript RRF functions are parity references, not a runtime fallback. A missing native addon is an import-time failure, not an optional local degradation.

### Storage

`services/storageProvider.ts` resolves the `StorageProvider` strategy per request/organization. LocalFS is the default; selecting S3 with incomplete required settings fails loudly rather than silently writing tenant bytes to local disk. New file flows should use `put`, `get`, `getReadStream`, `delete`, and `exists` instead of bypassing the provider with direct filesystem access.

### Redis and multi-instance state

`getRedis()` returns a singleton client or `null`. Every consumer must retain correct single-instance behavior when it returns `null`.

Existing Redis-backed seams cover rate-limit stores and caches, SSE fan-out, active-run abort relay, cache invalidation, connector leases, distributed locks, and license convergence. Live `AbortController` objects remain in-process; Redis carries only the abort message. Pub/sub invalidation is fire-and-forget, so caches retain a bounded TTL as the correctness fallback.

### Plugins and shutdown

Native plugin facades and managed plugins share `pluginLoaderCore.ts` but keep different failure policies. Plugins receive their contracts from `packages/shared/src/schemas/plugin.schema.ts`; protected mounts reuse core authentication and tenant middleware. Keep plugin routes, assets, schedulers, and upgrade handlers in the existing registries.

`services/shutdownSequence.ts` is the only graceful-shutdown path for signals and the plugin restart route. It stops connector/MCP/queue activity, detaches upgrades, tears down plugins in reverse load order, and disconnects Prisma under the outer timeout. New long-lived resources need an owner in that lifecycle rather than an independent process exit.

## Common development tasks

### Add or change a REST endpoint

1. Find the domain router and mount in `createApp()`; create a new mount only when no existing domain owns it.
2. Add/reuse the shared Zod schema and permission name. Compose auth, tenant, RBAC/resource, and license gates in the established order.
3. Validate with `safeParse`, delegate domain work to a service, and use the scoped Prisma singleton.
4. Return the canonical error helpers for new/touched paths and preserve route-mount ordering.
5. Add focused Jest coverage for validation, authorization/tenancy, the service result, and error mapping. Run the package checks listed below.

### Trace or change a chat behavior

Start at `routes/chat.ts`, then identify whether the behavior belongs to HTTP/SSE composition, filters, one/both orchestrator loops, skill resolution, a specific skill, provider parsing, retrieval, pricing/privacy, or run cancellation. Do not begin by editing the largest file: the split modules usually name the correct seam. If the behavior also applies to widgets or chat connectors, verify those callers instead of testing only the JWT route.

### Add a filter

Create the default export under `filters/plugins/`, implement `FilterPlugin`, use an allowed priority, and test inlet/outlet plus streaming behavior. Keep DLP-specific policy in the existing DLP plugin/services rather than creating a second PII authority.

## Verification commands

Run from the repository root. Generate Prisma and build the shared/native artifacts before direct package commands; direct server Jest runs bypass turbo's artifact dependencies.

```bash
pnpm db:generate
pnpm --filter @simmetric-chat/shared build
pnpm --filter @simmetric-chat/wasm-core-node build
pnpm --filter server typecheck
pnpm --filter server lint
pnpm --filter server test
```

Run one suite with Jest's positional argument:

```bash
pnpm --filter server test -- src/__tests__/auth.test.ts
```

Unit tests use `packages/server/.env.test` and mocked persistence; `src/__tests__/helpers/mockPrisma.ts` is the shared Prisma mock seam. Integration tests are separate and require real PostgreSQL:

```bash
pnpm --filter server test:integration
```

For documentation-only changes, run `pnpm check:docs`. See [Testing](../TESTING.md) for integration/E2E prerequisites and [Development](../DEVELOPMENT.md) for whole-repository checks.

## Further reading

- [Architecture](../ARCHITECTURE.md) — cross-package topology, end-to-end data flows, and system invariants
- [API](../API.md) — endpoint and response contracts
- [Configuration](../CONFIGURATION.md) — environment and runtime settings
- [Scaling](../SCALING.md) — Redis, replica coordination, and operational behavior
- [Privacy ledger](../PRIVACY_LEDGER.md) — provider-call recording and retention
- [Enterprise plugin](../ENTERPRISE_PLUGIN.md) and [Plugins](../PLUGINS.md) — native and managed extension contracts
- `packages/server/AGENTS.md` — package-local commands and hard conventions
