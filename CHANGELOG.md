# Changelog

All notable changes to Simmetric Chat are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
for release tags (`vMAJOR.MINOR.PATCH`).

> **Beta status:** the project is in pre-1.0 beta. Version numbering was
> rebased from the 1.x line back to the 0.x series (2026-08-30) — the 1.x tags
> were development milestones, never published releases. The 0.x line
> continues from where v0.20 left off; versioning discipline (version:check
> + changelog:check + version:bump at every milestone) is unchanged and applies
> to beta releases too.

> **Operator-facing upgrade notes** live in `docs/API_KEY_MIGRATION.md`,
> `docs/ENCRYPTION_KEY_ROTATION.md`, `docs/MIGRATION_SAFETY.md`, and
> `docs/SCALING.md`. This changelog is the chronological summary; those docs
> are the action-required detail.

---

## [Unreleased]

## [v0.42.1] — 2027-01-02

### Changed
- **CI workflow scripts are shellcheck-clean.** `ci.yml` and `release.yml` now use `find | sort | head` instead of `ls | head`, `./`-prefixed globs for the `sha256sum` asset lists, a quoted heredoc for the inline pgvector probe, grouped `$GITHUB_OUTPUT` writes, an explicit `TAG_VERSION` env assertion, and a bash-3.2-compatible array loop for the macOS keychain list, so the local pre-push `actionlint` step passes.

### Fixed
- **Coolify no longer crash-loops on the SearXNG config mount.** `docker/docker-compose.coolify.yml` now builds a derived SearXNG image (`docker/Dockerfile.searxng`: the pinned upstream `searxng/searxng:2026.12.29-66aa12c6f` with `docker/searxng/settings.yml` and `docker/searxng/limiter.toml` copied into `/etc/searxng/` at build time) instead of bind-mounting `./searxng/*`. Coolify's file-copy of bind-mount sources auto-created a directory at the missing path, and the container failed with `"/etc/searxng/settings.yml" is a directory`; the stock compose keeps the read-only bind mounts (it runs from a repo checkout). `docs/SEARXNG.md`, `docs/DEPLOYMENT.md` and `docs/COOLIFY.md` document the split and the troubleshooting signature.
- **Forced first-login password rotation followed by an MFA challenge no longer dead-ends in the UI.** After `POST /auth/set-initial-password` revokes the first-login token, the forced-rotation screen signs in with the new password; when that login answers with a core MFA factor it now renders the native TOTP challenge (`MfaLoginStep`) or the enrollment step (`MfaEnrollRequiredStep`) in place instead of staying on the old form. Plugin-gated arms and cancelled MFA steps clear the revoked session so the login screen owns the plugin challenge.

### Security
- **Forgot-password response timing is equalized between known and unknown identifiers.** `requestPasswordReset` now keeps mail delivery and the audit `logEvent` off the response path (fire-and-forget, fail-soft) and gives the miss arm the same awaited work shape as the hit arm: dummy token generation + hash/compare plus a throwaway two-statement transaction on `password_reset_tokens` (`performDummyResetTransaction`).

## [v0.42.0] — 2027-01-01

### Added
- **MCP per-connection OAuth client credentials, data-driven provider registry and an honest, category-grouped marketplace (MCP-01–MCP-05).** Every MCP OAuth connection can carry its own credentials: the existing `oauthClientId` is reused with an additive write-only `oauthClientSecret` stored AES-256-GCM encrypted (`oauthClientSecretEncrypted`, registered in the key-rotation column registry) and never returned — responses expose only `oauthClientId`, `clientConfigured` and `hasOAuthClientSecret`, and the connection form adds a write-only credentials block with status line, change warning, Remove-credentials confirmation and pair validation. One resolver (`row → env`) feeds start, callback, refresh job, reactive refresh, `mcpClient` and uninstall; a complete row pair wins over the provider env with no mixing, a partial pair fails closed, and a public-client provider (`tokenAuthMethod: none`, Higgsfield/Lovable) accepts a lone client id. Write-time pair validation rejects partial overrides (`400`), allows id-only edits and secret-only rotations on an existing pair, removes both on `clearOAuthClientCredentials`, and changing credentials, provider, URL or auth type invalidates the stored grant (with a best-effort provider revoke where a compatible `?token=` endpoint exists — Google, Zoom) and emits a metadata-only `mcp.oauth_client_credentials_changed` audit. The provider registry gains data fields (`tokenAuthMethod`, `requiresSecret`, `sendScopeOnToken`) and Wave 1 defs (`slack_mcp` distinct from the connector `slack`, `dropbox`, `canva`, `zoom`, `higgsfield`, `lovable`) with expanded Google Workspace default scopes; `GET /api/mcp-connections/oauth/providers` derives its roster from the registry (additive `requiresSecret`), and the new optional `<PROVIDER>_CLIENT_ID`/`<PROVIDER>_CLIENT_SECRET` env keys ship across `env.ts`, `.env.example`, `docs/CONFIGURATION.md` and the parity tests. Catalog entries gain additive `availabilityStatus` (`available | partner_gated | self_hosted | unavailable`) and `availabilityNote` columns; the 37-entry seed adds 12 live-verified Wave 1 available OAuth providers and 10 Wave 2 entries with honest states, notes and documentation URLs, and `POST /api/mcp-marketplace/:entryId/install` refuses non-available entries with `409 provider_unavailable` before credential and duplicate checks. The marketplace is grouped into canonical kebab-case category sections (`packages/shared/src/constants/mcpCategories.ts`, 16 ids with `other` last and legacy values normalized in the UI without a DB rewrite) with single-select chips, localized category and availability badges, plain-text notes, disabled install on non-available entries and all new copy in the eight frontend locales. Documentation is updated in `docs/MCP_MARKETPLACE.md`, `docs/CONNECTORS.md` and `docs/API.md`; the additive migrations are recorded in `docs/MIGRATION_AUDIT.md`.
- **Internal SearXNG deployment, admin web-search connectivity test and sanitized failure diagnostics (SEARCH-01–SEARCH-06).** Both `docker/docker-compose.yml` and `docker/docker-compose.coolify.yml` pin `searxng/searxng:2026.12.29-66aa12c6f` with `expose` only (never a published port or public domain), mount the repo-versioned read-only `docker/searxng/settings.yml` (`use_default_settings: true`, `search.formats: [html, json]`, `server.limiter: false`, `ahmia`/`torch` inactive, non-secret placeholder `server.secret_key`) and `docker/searxng/limiter.toml`, keep the `searxng-data` cache at `/var/cache/searxng` and preserve the legacy `searxng-config` volume, pass `SEARXNG_SECRET` as a bare passthrough (presence-based native override of `server.secret_key`), and reference the service from the server through the literal `SEARXNG_URL=http://searxng:8080`. A new admin `POST /api/system/settings/web-search-test` route (shared `webSearchTestSchema`, `requireAdmin`, SSRF guard allowing loopback/private targets while blocking cloud metadata and credentials, 10s timeout, `{ ok, code, status?, detail? }` with a closed twelve-code taxonomy, no config/cache/audit write and no upstream body, header, key or query echo) shares one URL normalizer and one error classifier with the runtime, backed by a single sanitized metadata-only failure log (`host` + `path` without query or userinfo, code/status, duration, ~200-char sanitized preview; no success log added). The Web search panel gains the `SearXNG (internal)` preset with a request-template preview (draft-only, never `10.0.3.3`), the `Test web search` action with localized per-code remediation in all eight frontend locales, and a `SearXNG documentation` link to the new English `docs/SEARXNG.md` runbook (setup, config, secret, admin test, result codes, troubleshooting, backup/rollback, exposure check and upgrade), also linked from `docs/INDEX.md`, `docs/DEPLOYMENT.md`, `docs/CONFIGURATION.md`, `docs/API.md` and `packages/server/README.md`.
- **Global admin diagnostics for chat errors and typed MCP connection diagnostics (DIAG-01, DIAG-02).** `SHOW_SERVER_ERRORS` is a global-only, admin-only setting with a default of `"false"` whose persisted/seeded global row is the source of truth (the non-empty default shadows any environment value); it is written solely through `PUT /api/system/settings/server-errors` with a strict `{ enabled: boolean }` body (organization id rejected with 400, rejected by the generic bulk settings route, cache invalidated, key-name-only audit) and read per request by one server-side truth-table resolver. When enabled, signed-in non-widget chat responses add top-level `code` and a fixed sanitized `detail` from a closed 11-code taxonomy to SSE `error` events and pre-SSE chat HTTP error bodies, while the legacy `error` string and the structured `QuotaError` payload stay unchanged, the widget always receives the generic message, and the detail is never persisted in chat history, exports, search or audit. MCP connections gain a closed 13-code error classifier and single sanitizer, additive nullable `lastError`/`lastErrorCode`/`lastErrorAt` columns with an additive migration audited in `docs/MIGRATION_AUDIT.md`, sanitized localized hints and timestamps in the connection list, classified `GET /statuses` and `POST /test` results, a new `POST /api/mcp-connections/:connectionId/reconnect` action gated to enabled and authorized rows, and metadata-only structured logs (host+path, status, code/category, duration; no headers, tokens or upstream bodies). Automatic reconnect stays on the existing pg-boss five-minute `reaper_mcp` cron and now considers only enabled, authorized and refreshable connections, with no new timer; new UI copy ships in all eight frontend locales.
- **Attachment readiness explanation, retry/detach and bounded polling (DLP-01).** The chat composer now explains why send is blocked by naming the first blocking attachment state instead of silently disabling send, offers retry and detach affordances in all eight frontend locales, keeps the file to retry per entry, and bounds attachment-status polling with a configurable attempt limit and localized timeout state; the document DLP scan state is never read and never gates send readiness.
- **DLP and pre-SSE edit error visibility under `SHOW_SERVER_ERRORS` (DLP-02).** Residual DLP-stage failures after safe degradation classify as `dlp_blocked` on non-widget requests when `SHOW_SERVER_ERRORS` is on, and the message-edit route (`PUT /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId`) adds top-level `code` and a fixed sanitized `detail` (`invalid_request`/`internal_error`/`dlp_blocked`) to its pre-SSE `400`/`404`/`500` responses under the same gate. Middleware-level `requireWorkspaceWriteAccess` denials keep the legacy `{ "error": "..." }` shape with no `code`/`detail`, detail is live-only and never persisted, and the legacy `error` string and structured `QuotaError` payload stay unchanged.
- **Dated evaluation of Ollama's upstream integration tests (RESEARCH-01).** New English `docs/OLLAMA_INTEGRATION_TESTS.md` records the evaluation of `ollama/ollama` `integration/README.md` at tag `v0.40.26` (commit `e26e8ad74e547a85e3c723c7410cee2ffe87cedf`): Go `1.26.12` and source build (`go build .`), the `fast`/`release`/`library` scopes, model/VRAM/disk/time requirements, and the comparison with this repository's `test-airgap` job (`NETWORK_EGRESS_BLOCKED=1`, Postgres-free unit suites) and existing offline Ollama tests. Verdict: do not adopt the upstream Go suite in CI; a documented app-level opt-in proposal reuses the existing `RUN_OLLAMA_INTEGRATION=1` + `OLLAMA_BASE_URL` gate against a pinned `ollama/ollama:0.40.26` image. No CI job, live suite or dependency is added. Linked from `docs/INDEX.md` and `docs/TESTING.md`.

### Changed
- **Single shared `DLP_ENABLED` truth-table resolver with a fail-safe server wrapper (DLP-02).** `resolveDlpEnabledValue` in `@simmetric-chat/shared` defines one boolean truth table (`false` only for `false`/`0`/`no`/`off`/empty after trim and lowercase; any other non-empty spelling is `true`, fail-safe toward masking) mirroring `parseEnvBoolean`/`resolveShowServerErrors`, and the per-request `isDlpEnabled()` wrapper reads the global `DLP_ENABLED` row through `getSetting`. Chat stream and non-streaming turns, the DLP plugin inlet/outlet, the edit route, secret access/reveal gating, chat import, connector chat and the settings panel all use that resolver with no inline `=== "true"` comparison left; the persisted global row stays the source of truth with the non-empty `"true"` default shadowing `process.env.DLP_ENABLED` (no ENV override is promised), and a config read failure fails safe to enabled with a metadata-only `code=dlp.enabled_read` log. No new settings key, dependency or migration.
- **Stage-tagged DLP safe degradation (DLP-01).** Vault, streaming-scanner, plugin inlet/outlet and inline RAG-scan failures degrade to a persisted `[REDACTED]` canonical (or a no-op) without blocking the turn or leaking raw content, logging metadata-only closed `stage` values (`dlp.inlet`, `dlp.scanner`, `dlp.vault`, `dlp.recompose`, `agent`) with `requestId` and a boundary code/class only; the DLP plugin post-gate fallback emits `[REDACTED]` with empty vault entries, filter-chain/recompose/destination/pattern logs carry no error message, and a bypassed non-streaming turn emits a single `dlp.bypassed` audit row.
- **Shared sticky header, pinned chat composer and permission-aware navigation (UI-01–UI-04).** Every authenticated page now renders one shared `PageHeader` (sticky by default, `sticky={false}` for internal-scroll surfaces) inside a single viewport height chain — `h-dvh overflow-hidden` root, `SidebarInset` as the scroll owner, the chat composer pinned as a `shrink-0` sibling with `pb-[env(safe-area-inset-bottom)]`, and the PWA banner inside the height budget — while breadcrumb trails come from one map with permission-aware reachability so intermediate levels link only when the target is reachable and plugin pages render a clickable parent declared by the additive optional `breadcrumbParent` manifest field; MCP Marketplace links admins to MCP connections and Uploads links to Documents and Wiki under the same gating, with the new strings shipped in all eight frontend locales.
- **Single `ALLOW_REGISTRATION` resolver across registration, `auth-config` and the settings panel (REG-01).** `POST /api/auth/register`, `GET /api/auth/auth-config` and the **Settings → Mail e registrazione** panel now read one shared resolver: a present `ALLOW_REGISTRATION` env var wins (including the empty string, parsed by `envBoolean`), otherwise the global `SystemConfig` toggle decides, otherwise the shared default is `false`; existing DB rows are untouched (no backfill or migration). The settings entry reports `envOverridden` on env presence (including empty) and never `envShadowedByDb`, the panel shows the env gate while the variable is present, and a settings save invalidates the public `auth-config` query. Deploy values stay `false` — literal `ALLOW_REGISTRATION=false` in `docker/Dockerfile`, `.env.example` and `templates/compose/simmetric-chat.yaml`, and `${ALLOW_REGISTRATION:-false}` in `docker/docker-compose.yml` and `docker/docker-compose.coolify.yml`.
- **macOS CI and releases are arm64-only for now; the x64 target is parked.** `ci.yml` and `release.yml` build, smoke and publish only the arm64 `.dmg` (the dedicated `macos-15-intel` runner path was too slow and its smoke still failed). The `macos-x64` target, its darwin-x64 pins and the x64 `verify-bundle` branch stay dormant in `scripts/tauri/` and their tests, and `docs/TAURI_DESKTOP.md`/`docs/TAURI_SPIKE.md` record the target as parked so it can be re-enabled later.
- **The CI desktop path filter is per platform.** `scripts/ci-changes.cjs` now emits `tauri_linux`, `tauri_windows` and `tauri_macos` instead of a single `tauri` output, and each desktop build/smoke job is gated by its own output. An edit confined to one platform's own configuration or smoke harness (macOS overlay/Info.plist/Entitlements/signer/smoke, Windows overlay/smoke, Linux smoke) now skips the other platforms' builds; shared desktop inputs (`packages/**`, lockfiles/configs, `.github/workflows/**`, and any unrecognised file under `src-tauri/` or `scripts/tauri/`) still widen every platform, and a git failure fails closed to all outputs true.
- **Targeted desktop-only CI runs via `CI_SCOPE`.** A repository variable `CI_SCOPE` (`tauri-macos`, `tauri-windows`, `tauri-linux` or `tauri-all`; empty or `all` = full CI) switches CI to a desktop-only run: `scripts/ci-changes.cjs` ignores the diff and enables only the chosen platform's Tauri build/smoke jobs, and every non-desktop job (`test-unit`, `test-e2e`, `build`, audits, …) is gated off while the variable is set. `changes` and `lint-and-typecheck` still run as the Tauri jobs' prerequisites; an unknown value fails closed to all three desktop platforms and an unset variable keeps the normal per-platform filter. `workflow_dispatch` also exposes a one-shot `ci_scope` input that overrides the variable for that single run (`all` default = full CI), so a targeted verification can be dispatched without changing the repository variable.

### Fixed
- **Medium-priority auth and tenancy hardening.** Every agency sub-user mutation (`permissions`, `disable`, `enable`, `reset-password`, `delete`) now carries the `team` section-modify gate the create route already enforced; usernames and emails can no longer collide across fields (a username equal to another account's email or vice versa, at register/sub-user create/user update), and login/password-reset resolve an identifier unambiguously — one identifier matching two accounts fails closed; deleting a user that is still a live member of another organization is refused with 409 (the hard delete is global, the route is an org-admin action); the license user-seat check takes a transaction-scoped advisory lock before counting, closing the READ COMMITTED race where two concurrent registrations could both pass the seat cap.
- **A first chat turn that ends without `done` still binds its chat, and a stopped/failed first turn keeps its retry.** The stream hook now adopts the server-assigned chat id at stream termination too (error or stop after the `chat` event), so the next send continues the created chat instead of creating a duplicate; the new-chat view renders the local assistant bubble for a stopped run before the first token and wires Retry on the local error/stopped bubble to re-send the original prompt (previously the new-chat bubble had no retry action).
- **Deep-linking an older chat resolves it beyond the first sidebar page.** The chat view found the current chat only inside the loaded chat-list pages (100 per page), so a link to an older chat (search hit, old URL) showed "Chat not found". A new `GET /api/workspaces/:workspaceId/chats/:chatId` returns the same summary shape with the shared access gate, and the view falls back to it when the chat is not in the first list page.
- **Medium-priority synthesis, wiki, connector and MCP fixes.** Synthesis `create` changes keep the preview's target slug instead of a title-derived suffixed duplicate; wiki page delete, generated-pages hard-delete and wikilink merge purge the pages' vectors, and a slug rename forces a reindex so vector metadata tracks the new slug; the MCP health check probes through `resolveConnectionHeaders` (static credentials included); the `web_search` audit uses the server-threaded chat id (never the LLM tool input); connector creation requires Slack's `signingSecret` and WhatsApp's `appSecret`/`verifyToken`/`phoneNumberId`, and `webhook-remove` awaits the platform-side removal; the connector OAuth callback honors `APP_BASE_PATH` for both the redirect URI and the post-callback redirect (mirrors the MCP callback); an abandoned MCP OAuth start (`pending` past the 10-minute state TTL) is derived as `none` instead of staying pending forever.
- **Medium-priority admin and RAG fixes.** Project `PUT`/`DELETE` now require `project:write`/`project:delete`; `/api/system/analytics/models` and `/top-users` add a deterministic `ORDER BY` (newest first), an explicit org filter (the admin bypass skipped the extension) and a warn when the 10k-row cap is hit; the quota rollup pins users to the caller's live organization (admin null-scope no longer lists other orgs' usernames); built-in workspace templates stay a shared catalog visible to every org while custom templates stay per-org (admin bypass included) and the seed stamps the default org; imported chat messages persist `metadata.modelUsed` (the key the UI renders, export still reads `modelUsed ?? model`); the RAG query schema keeps the server's `dateFromMs`/`dateToMs` epoch mirrors (they were stripped, making the date filter inert on Qdrant/Milvus) and both providers also fall back to parsing the ISO bounds.
- **Widget runtime and admin polish.** (1) After a 401 session rotation the retry dropped the old session's `chatId` (the server rejects it with 404 `chat_not_found`) and starts a fresh chat. (2) The widget session middleware now maps upstream 403 → 403 `Origin not allowed`, 402 → 503 `Widget disabled` and 404 → the non-enumerating 401 instead of a 500. (3) `allowedOrigins` is validated on write (JSON array of http(s) origins; `null`/blank/`[]` still mean unrestricted) so a malformed blob can no longer be saved and fail closed at runtime. (4) The widget/connector cost ("Spese") window now applies to the session and chat counts as well as the ledger rows. (5) Whitelist updates and widget deletion push the widget cache-bust, and the cache-bust also deletes the per-widget burst-limiter key `rl:widget:<id>` (it had no trailing segment and was missed by the wildcard scan). (6) The widget chat proxy detects client disconnects on `res` `close` (Node 26), not `req`.
- **Widget rate limiting keys per visitor and per widget.** The server's lead limiter defaulted to `req.ip` — the widget service's own address — so every visitor on every widget shared one 3/hour bucket: the widget service now forwards the visitor IP (`X-Visitor-IP`) and the limiter keys `widget + visitor` (session id, then per-widget fallback). The widget service also sends `X-Widget-Id` on its config/session/search/lead upstream calls and the server's global API limiter skips the X-Api-Key-gated internal widget API, so token-addressed calls (session validate/increment) no longer pile every widget onto one service-IP bucket. `resolveClientIp` trusts `CF-Connecting-IP` only when the TCP peer is a private/loopback proxy hop (socket address, never the forgeable `X-Forwarded-For`), so a direct caller can no longer spoof the header to dodge per-visitor limits.
- **Quota hold leaks on upload-draft assignment and pre-dispatch failures.** `POST /api/uploads/:id/assign` and `/:id/retry` reserved the ingest cost/token holds even for KB-only requests (no RAG leg ever attached or settled them), and a RAG leg that failed before dispatch (concurrent row-create error, DB failure, missing workspace) left its holds pending until the TTL reaper. Both routes now reserve only when `rag: true`, and `dispatchRagLeg` releases the reserved pair (`releaseIngestHold`, refund at 0 through the fail-open settle facade) when the pre-dispatch half throws.
- **Client disconnect aborts the chat run again (Node 26).** The SSE stream listened on `req.on("close")` to detect a disconnect, but since Node 16 the request's `close` fires when the request body stream ends — not when the client goes away — so an orphaned LLM run could keep streaming after a disconnect (cost leak). Both the chat stream and the Ollama model-pull SSE now listen on `res.on("close")` and treat only a non-normal end (`!res.writableEnded`) as a disconnect.
- **OCR job routes enforce archive visibility.** The job endpoints (status, list, approve, cancel, reject, page retry, delete and the `?token=` page-image route) only compared `job.archiveId` to the path id, so any caller with `archive:read`/`archive:write` could read or act on jobs of an archive they cannot see. Every route now runs the shared `assertArchiveAccess` visibility check (creator ∈ visibleSet, admin bypass) and maps denials to the same non-enumerating 404 as a missing job/archive.
- **Upload-draft assignment no longer waits for the RAG ingest.** `dispatchRagLeg` awaited `forwardToCollector` (the full parse → chunk → embed collector round-trip) and only then persisted `ragJobId`/`ragEnabled` on the draft: `POST /api/uploads/:id/assign` blocked for the whole ingest, and an aborted or retried request lost the draft↔document link and created a duplicate Document. The draft link is now persisted before dispatch and the RAG ingest runs fire-and-forget (the direct-upload pattern — `forwardToCollector` owns its failure handling and the client polls `GET /api/uploads/pending`).
- **OCR jobs, archive import jobs and synthesis runs carry their archive's organization.** `OcrJob`, `ArchiveImportJob` and `SynthesisRun` have a non-null `organizationId` defaulting to the default org, and every create site omitted it — rows landed in the default org, invisible to their own tenant and visible to the default org. All create sites (`createOcrJob`, upload-draft KB legs, archive import dispatch and upload, synthesis trigger service, synthesis stages, the wiki-graph trigger route) now stamp the parent archive's `organizationId` explicitly, and an additive data-only migration (`20270101150000_archive_child_org_backfill`) backfills existing rows from their archive (idempotent guarded UPDATEs; `docs/MIGRATION_AUDIT.md` regenerated: 75 additive / 0 destructive).
- **Renaming a workspace keeps its RAG vectors.** `buildCollectionName(workspaceId, workspaceName)` embeds the workspace name, so a rename orphaned every vector written before it (search then queried an empty new collection). The workspace `PUT` now asks the collector's new `POST /api/ingest/workspace-rename` to move the collection after the name commits (best-effort, absent source = noop); `VectorStoreProvider.renameTable` is implemented for LanceDB (`renameTable`), Qdrant (paginated scroll → upsert copy, then drop the source), Chroma (`collection.modify`), Milvus (`renameCollection`), and is a no-op for pgvector (rows are keyed by `workspace_id`, not by table name).
- **The semantic memory index is actually written.** Memory rows were stored in Postgres but never embedded: the `user_memory_<userId>_<workspaceId>` collection the pre-LLM recall hook, the `memory_search` skill and the cosine dedup queried was never populated (and the collector's collection naming mangled the namespace into `ws_user_memory_…`). A new `POST /api/ingest/memory/sync` endpoint rebuilds the collection from the complete current memory set (embeds every content, `deleteByWorkspaceId` then `addDocuments`, reader metadata `type`/`path`/`sensitivity`/`chunkText`), the collector keeps the `user_memory_` namespace verbatim so writers and readers target the same table, and the server refreshes the index best-effort after every memory mutation — extraction batches (`applyMemoryOps`), manual `POST`/`PATCH`/`DELETE /api/memories`, and the chat-message reaper's GDPR memory purge.
- **PDF text ingestion keeps every page and the real layout.** The server used to forward its OCR pre-check sample as the ingestion payload: only the first 50 pages, with text items joined by spaces, so pages 51+ were lost and chunking worked on one flattened line. Text PDFs now forward the original PDF with `ocrMode: "skip"` and the collector's `pdf-parse` arm extracts the full document (up to `MAX_PDF_PAGES = 2000`) with its line structure; the pre-check only drives routing. The collector's skip arm no longer reports "OCR skipped" for a document whose text was salvaged, and it honours the dispatch's own `ocrSkipped` reason (e.g. "Vision OCR failed: …", "OCR skipped: disabled by config") over its generic fallback.
- **Widget `data-widget-id` is a widget ID only — the workspace-keyed fallback is removed.** The internal widget resolver used to retry a miss as a workspace ID and serve the oldest active widget bound to that workspace (legacy pre-CRUD embed snippets); any workspace UUID (leaked in chat URLs, exports or old snippets) therefore acted as an entry point to that workspace's widget, of any organization. `widgetTenantContext` and `POST /api/internal/widget/session` now resolve widget IDs only — a workspace ID answers the same honest 404 as any unknown ID — and `docs/WIDGET.md` notes that legacy snippets must be re-copied from the widget's Embed settings.
- **The macOS desktop bundle builds on both architectures.** EDB's `pg_config` reports universal CFLAGS (`-arch x86_64 -arch arm64`), so PGXS compiled and linked pgvector for both slices while the staged `postgres` bundle loader is thinned to the target arch; `prepare-desktop` now pins the pgvector CFLAGS to the target arch and thins Mach-O files with their Mach-O name (`lipo -thin x86_64`, not `x64`). `pg_command_for(Linux, …)` resolves the Linux lib directory instead of the host one, the keyring error test follows the OS-aware guidance, and the Rust cache is pointed at the three cargo workspaces (`src-tauri`, `packages/wasm-core`, `packages/wasm-core-node`).
- **The macOS x64 payload no longer fails at model cache population.** `onnxruntime-node` 1.30.0 publishes no `darwin/x64` binding, so the x64 runner could not load `@huggingface/transformers`; for targets with `localRag: false` `prepare-desktop` now skips the pipeline and stages only an explicit `runtime/models/MANIFEST.json` (`localRag: false`, empty `models`/`files`, the two x64 limitations), keeping the shared `runtime/models` resource mapping and the verify-bundle check valid. Local-RAG targets keep the pinned q8 model cache.
- **The macOS bundle gate passes on the built app and dmg.** `verify-bundle --platform macos` found `@lancedb/lancedb-darwin-arm64` at the wrong tree (it is deployed with the collector, not the server), a universal unsigned `fsevents.node` plus foreign Bare-runtime `prebuilds` under `node_modules`, the runner checkout path in `rrf.node`'s `LC_ID_DYLIB`, and read Gmail's `/users/me/` API route as a macOS home path. `prepare-desktop` now prunes `fsevents` and `bare-*/prebuilds`, `packages/wasm-core-node/build.rs` pins the macOS dylib install name to `@rpath/rrf.node`, the arm64 lancedb manifest/path uses `collector/node_modules`, and the macOS leak scan matches `/Users/<user>/` case-sensitively.
- **The macOS dmg step survives a transient `hdiutil` detach timeout.** On GitHub's macOS runners Tauri's `bundle_dmg.sh` occasionally fails to detach its staging image (`hdiutil: detach: timeout for DiskArbitration expired` / `drive not detached`) after the `.app` is already built. `ci.yml` and `release.yml` now build the macOS bundles through `scripts/tauri/build-macos-dmg.sh`, which retries up to three times only on that signature (detaching leftover staging images first) and exits immediately on any other failure.
- **The macOS smoke run boots the shell and PostgreSQL on a clean runner.** The smoke harness creates an unlocked temporary keychain inside its temp HOME, gives that HOME `Library/Preferences` (the user default lives in `~/Library/Preferences/com.apple.security.plist`; without the directory `security default-keychain -s` exits 0 but never persists), selects it as the default keychain and verifies it with a fresh getter (a fresh HOME otherwise has none, so the shell's keyring failed closed at boot with "A default keychain could not be found"), copies the app into a canonical symlink-free temp directory (Tauri's macOS `resource_dir` rejects paths containing a symlink and `/var/folders/...` goes through the `/var` symlink, so `Contents/Resources` was missed and the shell fell back to `Contents/MacOS`), and probes the clean payload and the bundled Node before launching the shell. The macOS prune now keeps `dict_snowball.dylib` — `initdb`'s `snowball_create.sql` and every English/… `tsvector` load it — which `verify-bundle` also requires on both macOS arches. Both the smoke and the release signing keychains use a random in-memory password instead of an empty `-p ""`, and the smoke keychain is named `simmetric-smoke.keychain-db` — `security unlock-keychain` fails with error 51 on a temporary keychain carrying the `login.keychain-db` name on macOS 15 arm64 runners.

### Security
- **Newly published production advisories are closed by workspace overrides (2027-01-01).** `ws` 8.x (`GHSA-rx28-c24h-x234`, `GHSA-w7p6-25gg-jppr`, `GHSA-8862-65x6-997w`, `GHSA-25qv-j4h4-x525`) resolves to 8.23.4 (catalog bump plus the `ws@>=8.0.0 <8.23.4` override) and the 5.x arm moves to 5.2.10; `js-yaml` (`GHSA-2xrw-5p2q-h55j`) resolves to 3.15.3 / 4.3.3; `thrift` (`GHSA-8cj2-994r-9fpq`) resolves to 0.24.0 instead of the exact 0.23.0 pin under `@shanghaikid/parquetjs` 1.8.8. `pnpm audit --prod --audit-level=high` and `pnpm deps:check:audit` report 0 high/critical in production; `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` are regenerated.

## [v0.41.0] — 2026-12-29

### Added
- **macOS arm64 and x64 desktop bundles with system WKWebView (DESK-03, DESK-04).** `scripts/tauri/prepare-desktop.cjs` stages native macOS payloads per architecture (`macos-arm64`, `macos-x64`; no universal binary) with sha256-pinned Node.js 26.13.1 darwin arm64/x64 tarballs, EDB PostgreSQL 19.0-3 macOS binaries thinned per arch and re-signed ad-hoc, pgvector 0.8.7 built from source, the Prisma darwin schema engine, the `sharp` darwin binaries and arm64-only local ONNX/LanceDB with explicit x64 limitations (no local ONNX embeddings/reranker, no LanceDB; pgvector plus an external embedding provider only). `src-tauri/tauri.macos.conf.json` selects `dmg`/`app` bundles with macOS 14.0 minimum (the EDB and ONNX binaries target minOS 14.0), hardened runtime, entitlements, ATS local networking and null signing by default; builds are unsigned by default with `UNSIGNED-macos-<arch>.txt` labels, and the tag-only `tauri-bundles-macos` release job under the protected `macos-signing` environment signs runtime Mach-O resources inside-out, notarizes and staples the app. `verify-bundle --platform macos --arch` gates Mach-O architecture/minOS/signature, manifest pins, leaks, foreign artifacts, signing and the 1.5 GiB dmg budget; CI adds the `tauri-build-macos` matrix (`macos-latest` arm64, `macos-15-intel` x64) and the fresh-runner `tauri-smoke-macos` job with a clean-machine smoke harness recording `GUI_VERIFICATION=manual-uat`; publish carries both dmgs, merged unsigned labels and `SHA256SUMS`. `docs/TAURI_DESKTOP.md` and `docs/TAURI_SPIKE.md` document the complete Linux/Windows/macOS matrix, install, Gatekeeper, Keychain, manual updates and dated PENDING macOS evidence, and `THIRD_PARTY_NOTICES.md`/`docs/LICENSE_AUDIT.md` are regenerated with the macOS redistributed binaries.
- **Windows x64 desktop bundle with an NSIS installer and offline WebView2 runtime (DESK-01, DESK-02).** `scripts/tauri/prepare-desktop.cjs` now stages payloads per OS with an explicit target table, sha256-verified downloads and a `MANIFEST.json` target identity: pinned Node.js 26.13.1 win-x64, PostgreSQL 19.0 from the EDB Windows binaries ZIP, pgvector 0.8.7 built from tagged source with `nmake /F Makefile.win`, Microsoft VC++ runtime DLLs and a per-target ONNX prune that keeps `win32/x64` on Windows while the Linux layout stays byte-compatible. `src-tauri/tauri.windows.conf.json` selects an NSIS per-user installer (`currentUser`) with `webviewInstallMode: offlineInstaller` and no auto-updater; builds are unsigned by default and labelled `UNSIGNED.txt` until owner signing credentials exist in the protected release environment. The Tauri shell is portable across OSes for paths, TCP-only loopback PostgreSQL, Job Object sidecar teardown with `SHUTDOWN_ORDER`, `cmd` system-browser opening, OS-aware keyring guidance and `SIGBREAK` shutdown handlers (best-effort `CTRL_BREAK_EVENT` when a console is attached, with ordered per-child teardown otherwise). `verify-bundle.cjs --platform windows` checks the payload, pins, manifest, leak markers, embedded WebView2 entry and the 1.5 GiB size budget; CI adds `tauri-build-windows` and a fresh-runner `tauri-smoke-windows` job, and the release workflow adds the tag-only Windows bundle job with combined publish checksums.
- **Host-native `.env` editor, admin restart and runtime configuration keys (CFG-01–CFG-03).** A server-side deployment detector (desktop `SIM_DESKTOP` > coolify `COOLIFY_*` > docker container markers > host-native `pnpm-workspace.yaml`) drives an honest environment editor availability matrix, with the Tauri shell now passing `SIM_DESKTOP=1` to the server sidecar as well as Nitro. On host-native deployments the admin `configurazione-env` settings section reads the root `.env` through a masked `GET /api/system/env` (fixed `********` mask only when configured, no value, length or prefix ever sent) and writes allowlisted non-secret edits through `PUT /api/system/env` with line-preserving atomic temp/fsync/rename writes, 0600 backups retained to the newest five, `.gitignore` protection for `.env.bak.*` and `.env.tmp.*`, duplicate-key rejection, per-key Zod validation, read-only bootstrap secrets and a key-name-only `config.env_updated` audit. Twelve runtime keys (`LLM_TIMEOUT`, `CHAT_MAX_CONCURRENT_PER_USER`, `OCR_TIMEOUT`, `OCR_NUM_PREDICT`, `OCR_NUM_CTX`, `PRIVACY_LEDGER_RETENTION_DAYS`, `COLLECTOR_INGEST_TIMEOUT_MS`, `WIKI_EMBED_TIMEOUT_MS`, `CONNECTOR_POLL_INTERVAL_MS`, `ALLOW_WEB_SEARCH`, `OPENROUTER_BASE_URL`, `OPENROUTER_MODEL`) are promoted to `SystemConfig` with shared validators and DB > ENV > default resolution, exposed in the admin `parametri-runtime` section and consumed through the async runtime settings seam. The admin `POST /api/system/restart` route answers 202 first, audits `config.restart_requested` and then uses the single `gracefulShutdown("restart")` path, while the Maintenance restart UI shows confirmation, per-deployment supervision warnings, post-202 polling and an honest timeout. All new admin copy ships in the eight frontend locales.
- **Local chat secret vault with transient owner-only reveal (DLP-02).** DLP matches in JWT chat turns whose resolved destination is a local non-`:cloud` model are persisted encrypted in the additive `chat_secrets` vault (`ChatSecret.originalEncrypted`, registered in the key-rotation column registry and deleted by the tenant purger) and replaced with per-message collision-free `[SECRET_N]` placeholders in the canonical transcript, search index, export, memories and model history; widget, connector, cloud/online, unresolvable-destination, DLP-off and bypass-role turns keep the existing irreversible masking and never write vault rows. Both the non-streaming and streaming arms persist only masked canonical user/assistant rows (fixing raw user-message persistence), the streaming scanner holds every active pattern including multi-line private keys so no raw token or fragment reaches SSE, and abort/rejection still finalizes masked rows plus vault rows. The chat owner holding `dlp:unmask` can reveal or copy requested placeholders on demand through `POST /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal`, gated fail-closed by access, explicit owner (legacy NULL fails closed, no admin bypass), `DLP_ENABLED` and a reveal-time local non-`:cloud` destination, with `Cache-Control: no-store`, generic 403 `secret_reveal_forbidden`, byte-identical 404 `chat_secret_not_found` and a primitive-only `chat_reveal` audit row. GET messages attaches response-only `metadata.revealableSecrets` tokens, message bubbles render transient inline Reveal/Copy chips (15 s TTL, blur/unmount/new-turn clearing, eight locales), message edits re-mask and transactionally replace vault rows, and stream-end document recompose is restricted to the chat owner on a local destination.
- **Chat export and import portability for workspaces (EXP-01–EXP-04).** The sidebar thread menu now downloads a single chat as JSON, and the workspace Chat tab exports all chats with status-aware 403/404/network errors and a valid empty `chats: []` file. Import recognizes the Simmetric export round-trip alongside ChatGPT, Claude, Open WebUI and generic JSON, reconstructs tree order from parent/children mappings with cycle safety, preserves model, timestamps and folder mapping with fresh ids and no overwrite, and DLP-scans/redacts imported messages when enabled (honoring bypass roles) with count-only preview warnings and a counts-only `dlp.import_redacted` audit event. Workspace exports exclude soft-deleted messages and emit a counts-only `chat.exported` audit event; the 50 MB upload boundary answers 413 and malformed or unrecognized uploads answer 400.
- **Shared access foundation for chat and document surfaces (RBAC-01, RBAC-02).** `Chat.createdBy` is added as an additive nullable column with a dedicated index and a deterministic idempotent startup backfill (oldest privacy-ledger `userId`, then the connector service account, otherwise explicitly `NULL`), stamped on every chat creation write site. A single server `accessService` resolves the per-request context and exposes `resolveAccessContext`, `resolveChatWorkspaceRole`, `canAccessWorkspace`, `canAccessChat`, `chatAccessWhere`, `assertDocumentAccess` and `documentAccessWhere`, adopted across the chat list/messages/stream/CRUD/export/ledger/tokens/auxiliary surfaces and the document routes with byte-identical non-enumerating 404s, privacy-aware workspace write gates, actor-aware chat attachment resolution and a `rag_search` workspace-result document filter that leaves archive pseudo-workspaces untouched and fails closed on query errors. The `ADMIN_PRIVACY_MODE` skeleton (`full | explicit | none`, default `explicit`, fail-closed) drives the admin bypass in the shared predicates, and `document:read` is enforced on the four document GET routes with the UI hiding read actions when the permission is missing.
- **Local/Cloud badge on Ollama models and automatic Ollama catalogue refresh (PROV-01, PROV-02).** Chat model lists now show the server-truth Local/Cloud badge for Ollama models derived from the `isLocal` field of `GET /api/providers/models/available` (non-Ollama providers show none) across the chat selector, model picker, compare panes and the workspace and widget default-model lists. Opening the chat or compare selector, or mounting the picker or compare page, refetches the available-models catalogue without clearing cached rows; authenticated Ollama cloud login invalidates both provider query keys; and the server refreshes the Ollama catalogue best-effort on the read path and after authenticated login, keeping the last cached list usable when a background refresh fails.
- **Full-text chat search with a workspace-scoped endpoint and dialog (SEARCH-01–SEARCH-03).** `ChatMessage.searchVectorMulti` is added as an additive `tsvector` column with a GIN index, populated at every content write site (chat creation and streaming, connectors, import, message edit) through a single write helper and by an idempotent startup backfill that skips soft-deleted rows. `GET /api/workspaces/:workspaceId/chats/search` searches chat titles and message content, applying access, privacy, workspace, organization and chat/message soft-delete filtering in SQL before ranking and `ts_headline`, returning content matches first then title-only matches with plain-text snippets (no HTML). The chat search dialog surfaces hint, loading, results, empty, error, license and permission states in all 8 locales and deep-links to `/chat/$threadId?message=<messageId>`. The shared 7-config FTS vocabulary is reused as-is, with the documented `pt` (simple fallback, no Portuguese stemming) and `zh` (no segmentation without spaces) limitations and no new extension or dependency.
- **Admin privacy mode with audited break-glass (RBAC-03).** `ADMIN_PRIVACY_MODE` exposes three modes — `full` (legacy admin bypass), `explicit` (default: admins see only owned or granted workspaces, with an audited, revocable viewer break-glass grant) and `none` (same visibility as `explicit`, break-glass disabled with 403) — resolved per request as DB > ENV > default without a restart. `PUT /api/system/settings/admin-privacy` is the sole write path (global-only, strict `{ mode }` body, `organizationId` rejected with 400); the bulk settings PUT rejects the key, and each write invalidates the config cache and audits the key name only. Self-grant admin requests on the generic workspace grant routes are refused and routed through the audited break-glass path.
- **`maxSponsoredUsers` ceiling editable from the admin user dialog (RBAC-05).** The admin user dialog exposes the maximum number of active sub-users a user may sponsor (integer ≥ 0, empty = null = fail-closed 0), sends it on update, and the API echoes the stored value in the update response and the existing user list/detail responses; validation stays in the shared update schema and non-admin writes remain 403.
- **License-driven widget credits visibility (RBAC-06).** A pure server resolver `resolveWidgetCreditsVisible({ whiteLabel, credits })` now decides the widget config's `creditsVisible` flag from the existing `white_label` capability: Community (`white_label=false`) always shows the credits footer, Enterprise (`white_label=true`) hides it only when `credits.enabled === false`, and null or absent credits stay visible. The widget loader and client consume the server flag verbatim, credits editing remains gated by admin + `widget_credits_editing`, and no new license feature flag is added. The behavior is documented in `docs/WIDGET.md`.
- **Per-role document ACL with fail-closed role restrictions (RBAC-04).** Documents gain an additive access mode (`Document.aclMode`, default `workspace`, or `roles`) and an additive `DocumentRoleAccess` table (`[documentId, role]` unique, cascading FK to `Document`, indexed by document; persistable roles `viewer`, `editor`, `owner`, ordered viewer ⊂ editor ⊂ owner, with project access counted as `editor`). In `roles` mode an empty role list is a valid explicit fail-closed state that denies everyone except the creator and full-privacy-mode administrators; the creator always retains access, and in `explicit`/`none` privacy modes an administrator is filtered by role like any other grantee. One server predicate enforces the ACL across document list, detail, text, attachment status, unmasking, pending uploads, archive import sources, chat attachments and DLP recomposition, answering non-enumerating 404s; FTS retrieval joins the documents table and all five vector providers (LanceDB, Qdrant, Chroma, Milvus, pgvector) filter on the allowed document set, with widget and connector retrieval evaluated as the resolved owner principal and anonymous widget sessions seeing only `workspace`-mode documents. `GET`/`PUT /api/documents/:documentId/acl` expose and transactionally replace the strict `{ mode, roles }` contract (audited as `document.acl_updated` with mode and role names only), and the documents UI adds an Access dialog and a Restricted badge in all 8 locales; restricted documents are omitted server-side from lists, search and attachment pickers. The additive migration is recorded in `docs/MIGRATION_AUDIT.md`.
- **Core TOTP two-factor authentication (SEC-01–SEC-04).** Simmetric Chat now ships core-owned TOTP 2FA with a locally rendered QR code (server `otpauth@9.6.0` URI, client `qrcode.react@4.2.0`) and a manual base32 fallback. TOTP secrets are stored AES-256-GCM encrypted via `encryptionService` and registered in the key-rotation column registry (`totpCredential.secretEncrypted`, `totpCredential.pendingSecretEncrypted`). Login adds a native challenge after the password with single-use sha256-hashed recovery codes shown once in `XXXXX-XXXXX` form, lockout checked before code validation (5 failures per 15 minutes), a TOTP replay guard on the accepted counter, and a dedicated `mfaRateLimiter` (10/min production, 100/min development) on the MFA routes. Account security settings (`settings → Sicurezza`) allow re-authenticated enable, disable and recovery-code regeneration with clear offline/clock and SSO/LDAP warnings. Core TOTP composes explicitly with the untouched single-slot plugin `LoginGuard` and with LDAP/SSO (`mfa_sso_deferred`, `mfa_locked`, `mfa_unavailable`) across every token-minting site, and an optional global `MFA_POLICY` admin setting (`optional` / `instance` / `roles`, default `optional`) requires enrollment at login for covered users. The additive `totp_*` migration (`totp_credentials`, `totp_recovery_codes`, `totp_challenges`) is recorded in `docs/MIGRATION_AUDIT.md`, and all new UI copy ships in eight locales.
- **Selectable DLP analysis model with a dedicated admin setting and cloud opt-in (DLP-01).** The global `DLP_MODEL` setting now chooses the provider and model for the document DLP NER pass independently of the chat model chain — the automatic default picks a deterministic local Ollama model, an unresolvable explicit selection skips NER (fail-closed) and the deterministic tiers continue, and no migration or new dependency is added. `GET`/`PUT /api/system/settings/dlp-model` are admin-only global routes with a strict body (unknown keys and `organizationId` rejected), reject `cloud_opt_in_required` and `dlp_model_unresolvable` before writing, persist the empty sentinel or the normalized JSON row, invalidate the config cache and audit the key name only; the generic bulk settings route rejects the key. Settings → DLP shows the model selector with server-classified Local/Cloud badges, an explicit cloud opt-in confirmation and an egress note; a cloud target is refused without opt-in and `NETWORK_EGRESS_BLOCKED` skips cloud NER calls at runtime with no provider call and no ledger row while local Ollama keeps running. NER output keeps the strict JSON schema plus verbatim-substring post-check for both Ollama and non-Ollama dispatch with deterministic fallback on malformed output or timeout, per-document privacy-ledger rows now record `pipeline: "ner"`, provider, model and document (including previously missing Gemini rows), and the deterministic DLP eval (`nerMode: "stub"`, unchanged corpus) stays green.
- **Opt-in scheduled LDAP group→role sync with last-admin guard and admin run-now (LDAP-01).** The enterprise plugin registers an `ldap-group-sync` scheduler that polls mapped directory groups for LDAP-linked users only when an admin opts in — default off, interval default 60 minutes validated 5..1440 — using RFC 2696 paginated group searches, a distributed PostgreSQL advisory run lease and a per-user lock shared with login sync, with `ldapDn` persisted at login plus an escaped-filter self-heal fallback, disabled-account skip (`disabledAt` only), isolated per-user DN/fetch failures counted in `failed` with no revocations or auto-disable, a per-revocation last-admin guard that skips only the single revocation that would leave zero active admins and audits `ldap.sync.last_admin_kept`, auth-cache invalidation on grant/revoke deltas, the existing `assignedVia: "ldap"` provenance contract (a hand-removed `ldap` grant is re-added; `manual`/`sso` grants are never touched), and a dedicated counts-only `ldap.sync.run` audit event. Admin `GET /api/sso/ldap/sync/status` and async `POST /api/sso/ldap/sync/run` (202, or 409 when a run is busy) plus the LDAP admin panel sync controls, last-run status and Run sync now ship in all eight locales; the additive `SsoConfig` sync columns and `IdentityProvider.ldapDn` migration are recorded in `docs/MIGRATION_AUDIT.md`, `docs/LDAP.md` documents the delivered behavior, defaults, guard, failure semantics and operator disable steps, and LDAP push remains SCIM-only.

### Fixed
- **`pnpm peers check` is green, clearing the remaining D-07 gate blocker (TECH-02).** The `ws@>=5.0.0 <5.2.8` override is now scoped to `:prod` so it no longer rewrites `isomorphic-ws@4.0.1`'s `ws: "*"` peer range to `5.2.8` (which made collector's `ws@8.23.1` instance look like an unmet peer), while the vulnerable 5.x direct dependency (`thrift@0.23.0` → `ws@^5.2.3`) stays pinned to the fixed `5.2.8`; the two missing type peers are declared as server devDependencies through the catalog (`graphology-types ^0.24.8`, `openapi-types ^13.1.1`).
- **Chat timeline, default model chain, upload cancellation, composer drafts and the image empty-state link (FIX-01–FIX-05).** While a new chat adopts its server id, the optimistic user turn and the assistant loader stay visible under a deterministic timeline order (timestamp, then local sequence); new chats resolve their model through saved chat → browser default → workspace default → global default → env fallback, honoring `ProviderModel.isDefault` and the empty-model follow-the-chain sentinel; cancelling an in-flight upload calls the cooperative cancel routes, shows a distinct `Cancelled` state and reconciles a terminal `409`, and Tools → Uploads cancels every in-flight leg and queued row of the draft; the composer text draft is stored in `localStorage` per user, workspace and chat (including the new chat) and survives navigation and reload; and the image-generation empty state links to the provider settings section through the router base path.

### Changed
- **TypeScript 7.1.2 compatibility spike passed and TypeScript is bumped to 7.1.2 via the post-porting re-run (TECH-01, TECH-02, D7).** `typescript` moves from `^6.0.3` to `7.1.2` in the `pnpm-workspace.yaml` catalog (frontend literal `~6.0.3` -> `7.1.2`), with `pnpm-lock.yaml`, `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` regenerated. The dated spike in a disposable sibling worktree (removed afterwards) ran the full matrix - oxlint 1.99.0, knip 6.56.2, Vite 8.4.4 (frontend and widget), Vitest 5.1.2, Prisma and @prisma/client 7.10.1, Jest 30.5.2 with @swc/jest 0.2.39, tsx 4.23.16, turbo 2.11.17, tsc 7.1.2 and `pnpm peers check` - and every gate exits 0: `pnpm test` 9/9 tasks (shared 43 suites / 1239 tests, widget 35 / 555, collector 25 / 285, frontend Vitest 353 files / 3986 tests, server 530 suites / 8956 passed), plus typecheck, lint, build, knip, db:generate and tsx. The two Jest suites that previously blocked the bump (`loadEnv.test.ts` barrel guard and `widgetImageExclusion.test.ts` comment stripper) and `packages/frontend/scripts/i18n-check.mjs` (the `pnpm i18n:check` gate in `pnpm check:push` and CI) read source text with file-local scanners instead of the removed TypeScript compiler API; `pnpm peers check` is green after the `ws` override was scoped to `:prod` and `graphology-types`/`openapi-types` were declared; `pnpm check:push` and `pnpm test` are green on the bumped tree. Matrix and verdict live in `docs/TYPESCRIPT7_SPIKE.md`.
- **Lint toolchain migrated from ESLint + typescript-eslint to oxlint 1.99.0 (LINT-01, LINT-02).** The repo now uses a single strict-JSON root `.oxlintrc.json` with 8 React Compiler rules at `error` and 4 deferred with a dated rationale, folds the former frontend ESLint overrides into path-scoped overrides, and runs `oxlint src/` / `oxlint .` from the five package lint scripts via `turbo lint`; the dated tech-adoption, rule-parity, command-results and rollback record lives in `docs/OXLINT_MIGRATION.md`. The migration removes the `typescript-eslint` TypeScript peer cap and leaves lint at 0 errors.
- **Dependency ranges centralized in the pnpm default catalog (CAT-01).** `pnpm-workspace.yaml` now holds a 175-entry `catalog:` block consumed as `"catalog:"` by all six manifests, with literal exceptions for the server-scoped holds (`ioredis ^5.11.1`, `jsdom ^29.1.1`, `undici ^7.30.2`, `@zilliz/milvus2-sdk-node ^2.6.17`), the divergent majors (widget `ioredis ^6.2.0`, frontend `jsdom ^31.3.0`, collector `@zilliz/milvus2-sdk-node ^3.0.12`), `vite` (frontend exact `8.4.4`, widget `^8.4.4`), the frontend `typescript 7.1.2` literal and private plugin links/peers; `i18next` is safely unified to `^26.7.2`, the lockfile resolution is unchanged, and Renovate reads catalog entries as `pnpm.catalog.default` with an explicit `rangeStrategy: replace` rule.
- **Desktop IPC trust boundary hardening and no-workspace composer guard (D-13, D-14, folded todos).** `app.withGlobalTauri` is now `false` and `packages/frontend/src/lib/desktop-bridge.ts` is the only module calling `window.__TAURI_INTERNALS__.invoke`; `scripts/tauri-desktop-session.test.cjs` statically fails if another source references the Tauri internals or the global façade, if the `ipc:` transport leaves `csp.ts`/`server.ts`, or if the capability exceeds its five session/OAuth permissions. Same-document plugin chunks can still reach `__TAURI_INTERNALS__`; a hard boundary requires an isolated iframe or an opaque handle and is not claimed. The chat composer's `sendBlocked` now includes `workspaceId === null`, so with no workspace the existing `NoWorkspaceBanner` explains the disabled send button and no `/chat/stream` request is issued; no new i18n key or server change.
- **The changelog and version-bump gates are range-aware and refuse empty sections.** `changelog-check` diffs the explicit base→head range (`CHANGELOG_BASE_SHA`/`CHANGELOG_HEAD_SHA`, or `origin/main...HEAD`; never `HEAD~1`), treats Prisma, Rust, Docker and workflow paths as source changes, requires a bullet in `[Unreleased]` and in the newest released section, and `version:bump` aborts with exit 1 and no file writes when `[Unreleased]` is empty unless the target version header already exists.

### Removed
- **The ESLint toolchain is removed from the repository (LINT-02).** `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `eslint-plugin-react-compiler`, `eslint-plugin-react-refresh` and `globals` leave the root and frontend devDependencies and the regenerated `pnpm-lock.yaml`, and the two ESLint config files (`eslint.config.mjs`, `packages/frontend/eslint.config.js`) are deleted.
- **`ts-jest` is removed from shared, server, collector and widget (TECH-01).** The dead rollback dependency is dropped from the four package manifests and from the regenerated `pnpm-lock.yaml`, and the remaining references — the seven Jest config rollback comments, the testing and development docs, the server README, the knip and Renovate entries, the CI comment and the six source comments — are cleaned up; every Jest suite already runs on `@swc/jest` with no transform, mock or test change.

## [v0.40.0] — 2026-12-19

### Added
- **A unified admin spend view behind `GET /api/system/analytics/spend` (SPEND-VIEW).** The endpoint is read-only, runs a single `GROUP BY` over the token-usage ledger, attributes rows to widget, connector, user or unattributed principals in that order, exposes explicit `N/D` and orphan buckets, keeps currencies separate with no FX conversion, requires `analytics:read`, clamps `days` to 1..365 and applies two-axis visibility. A new Spend tab under Analytics renders per-currency blocks, fixed-order principal tables with cross-links and complete empty/loading/error states in all 8 locales; an additive shared contract plus `billedByCurrency` on the chat cost response defines the wire shape, and a real-PostgreSQL suite reconciles the view, ledger and rollup within 1 cent per currency. No migration; `usedCents` is unchanged.
- **A typed spend metric contract, a five-source cross-check and a shared amount formatter (SPEND-VERIFY).** `docs/SPEND_METRICS.md` and closed shared constants define the five spend surfaces and are locked by a parity test. The diagnostic compares ledger, chip, panel, rollup and widget/connector sources in integer micros over one population and one currency predicate, reports `unpricedRows`, `nullCurrencyRows` and the orphan buckets, and exits non-zero on a mismatch; a real-PostgreSQL suite plants a 2-cent delta to pin the failure, and a dated redacted production report records the owner's SC-5 PASS. `formatSpendAmount` implements the hybrid display policy (2 decimals by default, 4 below one cent, an honesty floor below `0.0001`, `N/D` for an unavailable amount, no FX conversion).
- **A complete OAuth connection lifecycle for MCP connectors and the desktop app (CONN).** The connections page shows a five-state OAuth badge (`none`, `pending`, `authorized`, `expiring`, `error`) with error summary and a Connect/Reauthorize/Retry/Revoke/Test action matrix gated by `mcp:oauth:manage`, provider readiness, collapsible scopes, 4 s/30 s polling and a stale-pending recovery hint. OAuth entries can be created and edited with provider and reduced scopes, Slack OAuth works end to end (without PKCE or token refresh), marketplace installs start at `oauthStatus: "none"` and a re-authorization warning appears before changing URL, provider or auth type. The desktop app uses a fixed loopback relay (`127.0.0.1:17421`) with the system browser and a readiness flag while the web callback follows the app base path; the chat adds a non-blocking no-workspace banner with a CTA to `/workspaces/new` and a connector-hidden skills-palette hint linking to `/mcp-connections`, all translated in 8 locales.

### Changed
- **Runtime dependencies bumped to the latest releases that clear the 24-hour release-age window.** Server: `@aws-sdk/client-s3` and `@aws-sdk/lib-storage` pinned exact at 3.1193.0 (the newer 3.1194.0 was under 24 hours old), `@modelcontextprotocol/client` 2.6.0 with `@modelcontextprotocol/server` 2.6.0 and `@modelcontextprotocol/node` 2.1.3 resolving one `@modelcontextprotocol/core` 2.6.0, `nodemailer` 10.6.7, `ws` 8.23.3, `express-rate-limit` 8.7.6, `markdown-it` 15.1.0, `pg-boss` 12.43.0, `sharp` 0.35.6 (paired with the workspace `sharp` override at 0.35.6), `simple-git` 4.3.0, plus the majors `helmet` 9.0.0 and `puppeteer` 26.3.0. Collector: `@langchain/core` 1.5.6, `@lancedb/lancedb` 0.42.1, `@zilliz/milvus2-sdk-node` 3.0.12 (telemetry stays disabled in `milvusProvider.ts`), `mammoth` 1.13.1, `read-excel-file` 9.3.29. Widget: `express-rate-limit` 8.7.6, `helmet` 9.0.0, `ioredis` 6.2.0, `markdown-it` 15.1.0. Held Tier-5 packages and the server-only holds (`ioredis`, `jsdom`, `undici`, `@zilliz/milvus2-sdk-node`) did not move.
- **Frontend and widget UI dependencies bumped as one cohort.** The bundler pair moved together: frontend `vite` exact 8.4.4 and widget `vite` ^8.4.4 with `rolldown` ~1.5.0 resolving a single 1.5.1 copy (matching `vite@8.4.4`'s own dependency) and `@tanstack/devtools-vite` 0.8.8. The 26 `@radix-ui/react-*` packages moved to their latest patch/minor lines, alongside `lucide-react` 1.94.0, `@hookform/resolvers` 7.0.22, `react-hook-form` 7.93.0, `react-day-picker` 10.0.3, `react-resizable-panels` 4.27.5, `@tanstack/react-query` 5.108.8, exact `@tanstack/charts` 1.5.1, `@fontsource-variable/geist` and `geist-mono` 5.3.1, widget `@fontsource-variable/inter` 5.3.2, and `tw-animate-css` 1.5.0 in both packages. The TanStack Start/Router/router-plugin trio and the other Tier-5 holds did not move; router dedup still resolves one `@tanstack/react-router` 1.170.46.
- **Dev tooling dependencies bumped to the latest releases that clear the 24-hour release-age window.** Root: `@playwright/test` 1.66.1, `eslint` 10.17.0, `knip` 6.56.2, `turbo` 2.11.17, `typescript-eslint` 8.76.0. Frontend: `@babel/core` 8.1.8, `@types/node` 26.6.12, `@types/react` 19.3.4, `eslint` 10.17.0, `typescript-eslint` 8.76.0, dev `jsdom` 31.3.0. Shared, server, collector and widget: `@swc/core` 1.16.31; `tsx` 4.23.16 in server (dependencies), collector and widget; widget `postcss` 8.5.35. The Playwright fact in `docs/TESTING.md` now reads 1.66 (`^1.66.1`). Held packages did not move.
- **pnpm toolchain bumped from 12.25.1 to 12.30.1.** The root `packageManager` pin, the lockfile `packageManagerDependencies` section and every pnpm version claim in the docs and READMEs now read 12.30.1; `lockfileVersion` remains `9.0` and a frozen-lockfile install is green.
- **`SERVER_URL` has one apex truth and the docs match it.** The stock compose server reads the operator's public origin from `env_file` with no internal override, the env schema normalizes trailing slashes and rejects a production `www.` host (the Resend link-tracking host), and the new `compose-url-check` gate pins the per-service posture in `pnpm check:docs`; `.env.example`, `docs/CONFIGURATION.md`, `docs/DEPLOYMENT.md`, `docs/COOLIFY.md`, `docs/COOLIFY_TEMPLATE.md` and `docs/TAURI_DESKTOP.md` state the rule.
- **OAuth callback return, grant invalidation and reconnect rules are consistent across the stack.** OAuth callbacks return to `/mcp-connections?oauth=<authorized|error>` (base-path aware) and the page consumes the parameter once with a localized toast and refetch; changing a connection's URL, provider or auth type clears stored credentials and OAuth grants (anti-retargeting) and warns first; revoke disables the row and stops reconnect probing, reauthorization re-enables it, and unauthorized OAuth rows are never probed by the reconnect sweep or startup init. OAuth responses never expose client secrets, and invariant suites pin secret absence, the four-value persisted status enum, the derived `expiring` state and the unchanged plugin/loader boundaries.

### Fixed
- **The cost-enforcement estimation arms now reserve in cents, and an unchanged wiki reindex costs nothing.** `estimateTurnCents` and `resolveIngestEmbedding` multiplied a per-token currency price by the token count and rounded it as if it were cents, so a priced model's hold was reserved at one hundredth of its value; both arms now cross the money boundary through `costToCents` and an exact ×100. The wiki index path also checks the stored content hash and vector provider before dispatching: the collector re-embeds every call, so the old post-dispatch transition guard paid the provider on an unchanged reindex and settled nothing. A dispatched page now settles its reported usage even when the metadata transition loses a concurrency race. Regression tests pin the priced estimation arms and both wiki paths.
- **The per-message cost badge declares an unavailable price as `N/D`, and quota views share one formatter.** The chat cost badge previously omitted an absent amount instead of showing it as unavailable; it now renders the translated `N/D` through the shared formatter, and the quota panel and user quota dialog use the same formatter. The old frontend currency formatter is deleted.
- **Collector progress callbacks cannot reopen terminal documents and ledger rows carry the owning organization (DEBT-01).** The collector progress-notify branch now uses the same terminal status guard as the completion branch; wiki-embed and OCR usage rows stamp the owning organization resolved from the Archive or OcrJob row, never the request context; historical default-org rows are exposed through an explicit default-org bucket and a read-only `--default-org` report. Hold/settle and `billedCost` semantics are unchanged, with zero migrations.
- **Tenant boundaries fail closed in document processing, wiki skills, uploads, MCP tool lookup and the widget loader (CLEAN-01..07, 261219-epy CR-01).** `document_temp_process` rejects any LLM-supplied `filePath` and resolves only a workspace/organization-scoped `documentId` with `realpath` containment under the ingest directory and the upload size cap; `wiki_query` and `wiki_write` validate archive ids against the organization and live Archive rows, ignore unresolved metadata and fail closed on slug lookups; per-user archive visibility is threaded from chat and connector callers into wiki skills; the upload route unlinks multer temp files on every non-success response and both early returns; MCP token refresh treats the stored row's `oauthScopes` as authoritative and tool lookup filters by workspace only (both-null rows fail closed); and `GET /widget/:widgetId` rejects malformed ids and maps upstream failures closed (402 to 503, 404 to 404, other failures to 502) without ever serving a default-config 200 or an unrestricted CSP.
- **Cost and token-quota holds settle exactly once per ReAct run (261219-epy CR-02).** Both ReAct loops now settle their holds in one path with regression tests covering exact-once settlement.
- **Card grids on `/widgets` and `/mcp-marketplace` contain long names.** The grids constrain items with a single column on narrow viewports and `min-w-0` so a 120-character widget or catalog name ellipsizes inside its card without horizontal overflow; the Spend principal tables apply the same long-name handling across widget, connector and user rows.
- **The commercial cost 501 is key-scoped, production refuses to boot without VAPID keys, and the archive-write 403 test is real (DEBT-02).** A storage-only sponsor PUT reaches the normal path while cost/token/anchor keys still answer 501 before validation; in production `resolveVapidKeys` throws at module load when either key is unset so ephemeral keys cannot invalidate subscriptions; the skipped archive-write 403 arm is a live test; and the Phase 266 advisory ledger carries dated dispositions with zero open rows under the new disposition gate.
- **The widget embed loader restores the fixed viewport-anchored container and propagates the configured corner.** The desktop embed rule returns to a fixed bottom box and the configured bottom-left or bottom-right position is applied consistently between the core script snippet, loader and widget FAB; the WordPress plugin contract and docs match the restored shape.

### Removed
- **The bundled WordPress plugin and its three core self-tests are removed from the core tree (WP-01..06).** The plugin moved to its own GPL-2.0-or-later repository with a deterministic `simmetric-chat/`-prefixed ZIP, pinned PHP 8.1/8.3 lint plus PHPCS/WPCS and Plugin Check 2.2.0 CI, a strict `vX.Y.Z` version guard and a tag-triggered release workflow that attaches the built ZIP; the block editor settings link opens in a new tab, and the core boundary gates, `knip.json`, publication rules and docs were updated in the same atomic change.

### Security
- **The three moderate `css-what` advisories are a dated accept, and the production audit is clean (DEBT-06).** Version 8.1.0 is ESM-only and cannot replace the CommonJS `css-select@5` chain on the dev-only widget build path; `docs/DEPENDENCIES.md` records the three GHSA identifiers, the scope and the unlock condition, and `scripts/dependency-accept-check.cjs` fails if that record disappears. `pnpm deps:check:audit` reports zero high or critical production advisories.

### Infrastructure
- **CI's path filter fails closed and every job is time-bounded (DEBT-03).** The changed-path computation moved into `scripts/ci-changes.cjs` with a pure filter and a fail-closed catch (a git error runs E2E and desktop rather than skipping them), all 17 previously unbounded jobs gained `timeout-minutes`, and `scripts/ci-workflow-check.cjs` pins both contracts.
- **The WINDOWS ledger is clear with dated rationale, and the desktop sessions are closed after owner UAT (DEBT-05, DEBT-07).** All 10 open `WINDOWS.md` rows are resolved (one fixed through the tool, nine waived with a dated rationale naming the unlock condition), one measured `--retries=0` E2E run on a fresh PostgreSQL 19 stack recorded 160 passed / 3 pre-existing deterministic failures / 0 flaky with an empty quarantine list, and the two G-265 desktop sessions closed as documented platform limits after an owner UAT on Fedora 45 / GNOME / Wayland (session restore and second launch).

## [v0.39.2] — 2026-12-12

### Changed
- **The local gate chain now runs before every push, and the two costliest CI jobs are path-scoped.** `pnpm hooks:install` installs a `pre-push` hook alongside the existing `pre-commit` one; it runs the new `check:push` script — the `check` chain without `version:check`, which is red by design between a release bump and its tag — and `actionlint` when the push touches the workflows. CI computes the changed paths in a `changes` job and runs `tauri-build` (with its smoke jobs) only when the push touches `src-tauri/`, `scripts/tauri/`, `packages/`, the workspace manifests or the workflows, and `test-e2e` only for frontend/server/widget/shared/e2e changes; a manual dispatch or an unknown base SHA runs both. The release procedure is codified as one commit and one push, with the tag created only after that CI run is green.
- **Cost enforcement is wired through the quota seam.** `reserveCostQuota` accepts an optional `ttlMs`, `readCostResolutionInput` is exposed to the enforcement layer, the cost facades delegate to that seam, empty holds settle idempotently and the typed 501 arms are restored.

### Fixed
- **The desktop bundle gate can no longer wedge its job.** In release run `48860446892` `scripts/tauri/verify-bundle.cjs` printed `BUNDLE_OK` and the step never ended, and CI run `48958562925` reproduced it with the gate's stdout already redirected to a file: the process stays alive after printing its verdict. Both the release and CI gate steps now write the output to a file, bound the gate with a 10-minute step timeout and a `timeout --signal=KILL 300` watchdog, and — when the watchdog fires — accept the recorded `BUNDLE_OK` verdict and surface the wedge as a warning; any other non-zero status still fails the step. Because that invocation shape is no longer visible to knip's GitHub Actions parser, `scripts/tauri/verify-bundle.cjs` is a declared `knip.json` entry. The artifact checks and the `BUNDLE_OK`/`FAIL` verdict are unchanged.

## [v0.39.1] — 2026-12-11

### Added
- **The GitHub Release now carries the Linux desktop packages.** The release workflow rebuilds the `.deb`, the AppImage and `SHA256SUMS` from the tagged tree and attaches them to the release, so the desktop app is downloadable without a separate build. The build job keeps `contents: read` and a separate publish job holds `contents: write`; every tag-derived value reaches `run:` through `env:` (never `${{ }}`), the tag format is validated, a stale cached bundle is wiped before the build and the artifact names are asserted to carry the release version. The AppImage fallback plugin is pinned to `1-alpha-20250213-1` and verified against its sha256 before execution, and the two HuggingFace model revisions are pinned so a manifest mismatch fails closed.

### Fixed
- **The `tauri-build` job no longer exhausts the hosted runner's disk.** The 2026-12-10 run died with `No space left on device`: the Rust cache restores `target/` including the previous `bundle/` (the extracted `appimage_deb` alone measured 6.3 GB on a runner with ~14 GB free). Both Tauri jobs now free ~30 GB at start, CI removes any cache-restored `bundle/` before building, and the manual AppImage assembly drops the failed linuxdeploy AppDir before extracting the `.deb`; the runner reports 25 GB free at assembly.
- **The manual AppImage fallback assembles correctly.** The pinned plugin hash had one wrong hex digit, and the assembly invoked the plugin and `--appdir` through relative paths after a `cd`. The constant was re-derived from the official release asset (15,889,136 bytes) and `BUNDLE` is derived from `$PWD` so every path is absolute.
- **The pinned PGDG packages survive pool churn.** `apt.postgresql.org` pruned `postgresql-19-pgvector_0.8.7-1` when it moved to 1.0.0, 404ing the staging step; the four pinned files now come from the official `apt-archive.postgresql.org` (byte-identical, every sha256 verified). The bundled extension stays 0.8.7.
- **No build-machine path reaches the shipped desktop bundle.** Rust embeds source paths in the wasm and native addon and TanStack Start records each route's absolute source path in the server manifest; the Tauri jobs build with `--remap-path-prefix=/home/runner=/build`, `RUSTFLAGS` is declared in turbo's `globalEnv` (strict env mode had stripped it), and desktop staging rewrites the manifest's informational `filePath` prefix away. The artifact gate is also hardened: the AppImage extraction runs with `stdio: 'ignore'` and a SIGKILL timeout (a piped extraction wedged the gate for 80 minutes), `ar`/`tar`/`readelf` are bounded, progress lines make a stall visible, and both Tauri jobs are capped at 90 minutes.
- **The desktop first-run wizard survives the boot seed's transaction.** A fast `POST /api/system/initialize` could overlap the boot seed's Serializable writes, abort at commit with P2034, and be answered `409 "System is already initialized"` although no admin existed. The transaction is now retried up to three times; a competing initializer's retry sees the flipped mode (404/409 as before), while a seed conflict clears and the wizard proceeds. The SSRF grep-gate's line pins were recalibrated after the shift (all seven guard calls intact).
- **The bundled model cache matches the loader's layout.** The staging downloads with pinned HF revisions, which wrote `Xenova/<id>/<sha>/...`, while the collector loads by id and resolves `Xenova/<id>/onnx/...`; the first air-gapped ingest failed on the missing ONNX. The pinned tree is flattened after the download (same bytes) before the manifest is written.
- **The CI boot waiters, the settings rail count and the server's private-sibling dependency follow the v0.39 shape.** The e2e and integration waiters match `[server] Listening on <host>:<port>`; the settings navigation expects 40 sections; and `@simmetric-chat/saas` is an optional peer like the enterprise plugin (with the root dev link and the knip ignore at the root), so `pnpm deploy` in CI exits 0 without the private sibling.

## [v0.39.0] — 2026-12-09

### Added
- **The server now ships an asynchronous, air-gap-aware image-generation domain (IMG-01/IMG-02/IMG-05/IMG-06).** The additive `GeneratedImage` model plus the `Provider` image fields (`imageEngine`, image pricing, discovered image models) arrive as one additive migration with a `users` FK and an `ON DELETE CASCADE` backstop; the `image:generate` permission and the `image_generation` licence feature are appended without changing `licensePayloadSchema`. Three engine adapters — OpenAI-compatible images, Gemini, and a local A1111 — speak raw HTTP through axios, with no new runtime dependency (no `openai` or `@google/genai` SDK). A pg-boss worker drives the row as the authoritative state machine (`queued → running → succeeded | failed | cancelled`, with `progress` and a bounded cancel watcher); the prompt is DLP-masked before any remote send; cost is held at submit and settled per produced image with online/local provenance recorded in the privacy ledger under `pipeline: "image"`; and bytes are streamed through the tenant-aware `StorageProvider` on a workspace-scoped, non-enumerating route, re-encoded through `sharp` without metadata before the write. `NETWORK_EGRESS_BLOCKED` makes every remote engine fail closed before DNS or HTTP, while A1111 reuses the existing SSRF guard (loopback/RFC1918 allowed, cloud-metadata and link-local refused, ULA unsupported, redirects disabled). No local moderation classifier ships in v1: the declared `provider_refusal_only` policy maps a provider refusal to the typed `image.moderation_blocked`, and an air-gapped install without a cloud classifier is a declared condition. The image error family is a closed set of nine codes on the canonical envelope, and CI now enforces the image air-gap proof, the no-SDK boundary and an image-scoped outbound-primitive grep. Tenant erasure unlinks image bytes before deleting rows, and a hard user delete purges both across organizations. Verification: the image test directory, the full server suite, `pnpm audit:migrations` with the committed report, `pnpm changelog:check`, `pnpm check:docs`, `pnpm knip` and `pnpm check` green.
- **The web chat gains an image composer and a workspace image gallery (IMG-03/IMG-04).** The composer popover picks an image model from `GET /api/providers/models/image` and adapts its parameters to the engine: the remote engines (OpenAI-compatible and Gemini) expose prompt, size and count, while the local A1111 engine adds negative prompt, seed, steps and CFG scale, clearing the unsupported fields on an engine switch. The result card polls per-row progress, shows a labelled progress bar, offers cancel, and renders cost and online/local provenance per tile; a mixed outcome keeps failed tiles beside their succeeded sisters, and each image's accessible name is the server-masked prompt truncated to 120 characters. The `/images` gallery lists the workspace's succeeded images newest-first with opaque cursor pagination and a quota summary, opens a full-size preview, downloads through the Bearer-only content route (never a presigned URL or a URL-borne token), and soft-deletes a tile with an asynchronous byte purge. Retention is instance-global (`image_retention_days`, default OFF) and the per-workspace byte cap (`image_quota_mb`, default 1 GiB, an explicit empty/`0` meaning unlimited) is written only through `PUT /api/system/settings/images`; a full workspace is refused with the typed `image.quota_exceeded` at submit or at persist. The composer and gallery are a web-chat surface with a structural widget exclusion — no widget key, route or locale changed. Verification: `pnpm i18n:check` (8 frontend locales in strict parity, widget key set unchanged), `pnpm changelog:check`, and `pnpm check` green.
- **The app is installable as a PWA backed by a generated, base-aware shell service worker (PWA-01..04).** The worker precaches only shell assets — the entry-chunk static closure, the icons, the web manifest and one localized offline page — and serves navigations network-first with a static offline fallback. It never caches authenticated SSR HTML, API/SSE responses, chat, DLP, documents, uploads or generated images, and the offline state disables send. Worker updates are user-initiated and deferred while a chat stream is active, and the nginx `/sw.js` rule follows `VITE_BASE_PATH` (`/sw.js` at `/`, `/next/sw.js` at `/next/`). Verification: `pnpm --filter @simmetric-chat/frontend build` including the new post-build artifact gate that asserts the worker, its precache list, the offline page and the manifest, the frontend suite, the nginx parity gate, and `e2e/csp-app.spec.ts` in a real browser.
- **The public repository now receives the filtered dev commit history from v0.38.0, not a new snapshot.** `scripts/replay-public-history.cjs` builds one gated public commit per dev commit from git objects, applying the exact `prepare-public-release` filters (EXCLUDE, `.env` keep, private `link:` stripping, published `.gitignore` filtering) and scanning every emitted tree and commit message for personal data and credentials before any ref moves. The first commit is grafted onto the current public tip and later commits are linearised, so the push is a fast-forward with no force-push; commits whose filtered tree has no public content are skipped, the private `.planning/public-release-marker.json` records the last published dev sha (initialised at `v0.38.0^`), the full prepare gates plus gitleaks run before publication, and release tags are mirrored lockstep onto the mapped public commits. `history:replay` exposes `--check` (offline preflight) and `--dry-run` (local rehearsal); only `--confirm-publish` mutates or pushes, and it refuses to continue without gitleaks.
- **The project now ships a self-hosted Linux desktop app for the full stack (TAURI-01..TAURI-05).** `src-tauri/` is a Tauri 2.13 shell that boots the product without Docker: it allocates ephemeral loopback ports, initialises and supervises a bundled PostgreSQL 19.0 + pgvector 0.8.7 (PGDG jammy packages laid out under the compiled `usr/lib/postgresql/19` + `usr/share/postgresql/19` prefixes so `initdb` finds its data files), runs `prisma migrate deploy` with the build-time schema engine, and spawns three Node.js 26.13.1 sidecars — the server, the collector and the Nitro frontend — through `std::process` with explicit SIGTERM/SIGKILL ordering, never `tauri-plugin-shell`. Secrets (JWT, collector, encryption, API-key HMAC and the loopback PG password) live in the OS keyring; the data directory is `~/.local/share/simmetric-chat` with `0700`; every child binds `127.0.0.1` only; and the frontend proxy added to Nitro preserves streaming/SSE and uploads so the window reaches `/api` without nginx. Builds produce `.deb` and AppImage artifacts gated by `scripts/tauri/verify-bundle.cjs`, and the air-gap-safe manual update path is documented in `docs/TAURI_DESKTOP.md` (download, verify, replace, relaunch; no updater endpoint). PostgreSQL 19 + pgvector 0.8.7 on the desktop is the same accepted out-of-matrix combination recorded for the server on 2026-12-08 (PGDG builds it; upstream does not list PG19). Verification: the Tauri build and bundle gate, the Rust unit tests, `docs/TAURI_SPIKE.md` GO evidence on Fedora 45 and Ubuntu 22.04, and `pnpm check` green.
- **The Coolify one-click template now has an executable AC-6 verifier, a dated catalog submission-readiness package, and a static guard against upstream automation (COOL-01/COOL-02/COOL-04).** `scripts/coolify-ac6-check.cjs` runs the machine-check half of the AC-6 checklist against a running instance — `/healthz`, the `is-initialized` payload, the rejection of the literal `admin`/`admin123` pair, the post-setup `initialize` 404, the closed registration 403, and the PostgreSQL and pgvector versions through `docker exec` — prints one PASS/FAIL/INCONCLUSIVE line per check and exits 1 on any non-PASS, leaving the wizard, provider, chat and banner steps to the owner's UAT. `docs/COOLIFY_SUBMISSION.md` pairs each current Coolify catalog rule with the observed repository state, both dated 2026-12-09, and records the external blockers (1,000 GitHub stars, paused external contributions with no ETA) and the unresolved license/trademark and `build:` questions instead of resolving them, with a 90-day review-by and a re-check-before-every-submission trigger. `scripts/coolify-upstream-guard.cjs` scans the executable surfaces — GitHub workflows and composite actions, repository and package `scripts/`, `e2e/`, and the workspace manifests — case-insensitively for the upstream Coolify identity, the PR-creation verbs (`gh pr create|new`, `gh repo fork`) and the REST equivalents (`gh api …/pulls|/forks`); it lets documentation cite the official URLs, reads `git ls-files -z` so non-ASCII paths cannot be quoted out of scope, and runs from `check:docs` and the `repo-boundary-check` CI job. Verification: the three self-test suites, `pnpm check:docs` and `pnpm knip` green; the two owner runs (0.38.0 now, 0.39.0 after the tag) are recorded in `266-UAT.md` at verify-work.

### Changed
- **The publication filters and the credential scanner are now reusable helpers.** `prepare-public-release.cjs` exposes `selectTrackedPaths`, `sanitizeGitignoreContent` and `sanitizeManifestContent`, and `audit-publication-secrets.cjs` exposes `scanContent`, so the snapshot sync and the v0.38.0+ replay share one rule set instead of duplicating it.
- **The cargo license gate now covers the desktop crate tree, and the third-party notices name every redistributed binary.** `scripts/cargo-license-check.cjs` scans `src-tauri` alongside the two wasm crates, normalizes `/`-separated SPDX expressions to `OR`, strips `WITH <exception>` clauses, and evaluates a disjunction as satisfied by any acceptable branch while keeping a conjunction fully required. `MPL-2.0` (cssparser, selectors and the GTK stack), `CDLA-Permissive-2.0` (the optional updater's webpki-root-certs), `MIT-0` and `Zlib` are recorded as motivated exceptions; the eight-id core allowlist is unchanged. `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` now record PostgreSQL 19.0, pgvector 0.8.7, Node.js 26.13.1 and the bundled jammy compatibility libraries outside the generated npm table. Verification: `node scripts/cargo-license-check.cjs`, its self-test, `node scripts/generate-notices.cjs --check`, `pnpm changelog:check` and `pnpm license:check-self` green.
- **The Coolify template's four project image pins now move with the release version, and the bump is their only writer (COOL-03).** `scripts/version-bump.cjs` rewrites exactly the `ghcr.io/studio-simos/simmetric-chat-{frontend-coolify,server,collector,widget}` tags in `templates/compose/simmetric-chat.yaml`, computes every manifest, the template and the CHANGELOG rename before the first write, and aborts with zero writes unless exactly four project images are present; the `pgvector/pgvector:0.8.7-pg19` and `redis:7.4.12-alpine` infrastructure pins are structurally unreachable. `scripts/coolify-template-check.cjs` remains the independent verifier that every project tag equals the root `package.json` version. Verification: `scripts/version-bump.test.cjs`, `scripts/coolify-template-check.cjs`, `scripts/postgres-image-pin-check.cjs` and `pnpm changelog:check` green.

### Removed
- **The v0.32 Tauri freeze guard is retired.** `src-tauri/FROZEN.md`, `scripts/tauri-frozen.cjs` and `scripts/tauri-frozen.test.cjs` are removed, together with the `tauri-frozen` prefix in `tauri.conf.json`. The AGPL publication tree now ships `src-tauri/` (Cargo.toml, the tracked Cargo.lock and the Rust source) while explicitly excluding the generated `target/`, `binaries/` and `runtime/` trees; `scripts/prepare-public-release.cjs` asserts both sides of that boundary.

### Fixed
- **The desktop app restores the admin session after a restart or an AppImage replacement, even though the loopback origin changes on every launch (TAURI-03, G-265-1).** The admin JWT now lives in the OS keyring (service `simmetric-chat`, account `session_token`) instead of only in the window's per-origin `localStorage`, and the auth gate restores it before deciding between `/login` and the workspace. Login, logout and every `401` mirror the change to the keyring, and logout or `401` clear both copies; no plaintext file is written and the existing fail-closed keyring behaviour is unchanged. The desktop-only document CSP gains the `ipc:` and `http://ipc.localhost` transport so the loopback page can reach the shell; the default web CSP is unchanged and no dependency was added. Verification: the desktop bridge and session suites, `scripts/tauri-desktop-session.test.cjs`, the four-row Ubuntu 22.04 + Fedora 45 matrix on the rebuilt artifacts, and `BUNDLE_OK`.
- **A second launch now unminimizes, shows, focuses and requests critical user attention for the running desktop window (TAURI-03, G-265-2).** The single-instance callback previously only showed and focused the main window, which Wayland/GNOME focus-stealing prevention can refuse. It now unminimizes and shows the window, calls `set_focus()`, requests critical user attention when the compositor keeps the raise from taking effect, and then exits without starting a second cluster. On Wayland the raise remains compositor policy and is documented as a limit rather than promised. No dependency was added and the single-instance registration order is unchanged. Verification: the single-instance static pin, the Rust unit tests, `pnpm check:docs`, the four-row matrix on the rebuilt artifacts, and `BUNDLE_OK`.

## [v0.38.0] — 2026-12-07

### Breaking changes — operator action required
- **All deployment paths move to PostgreSQL 19 + pgvector 0.8.7.** The Coolify Service template, the Coolify compose with plugins, the standard compose and the dev infra compose now use `pgvector/pgvector:0.8.7-pg19`, and the PostgreSQL data volume mounts at `/var/lib/postgresql` (the PostgreSQL 18+ image layout), so a tag-only change is not a valid upgrade. An existing PostgreSQL 16 volume fails closed with a message naming `PG_VERSION` and pointing to the `docs/MIGRATION_SAFETY.md` "PostgreSQL Major Upgrade (Compose and Coolify)" runbook. The migration is a one-time `pg_dump`/`pg_restore` because `pg_upgrade` cannot run inside the image, with the `vector` extension verified at 0.8.7 before `prisma migrate deploy`. The PostgreSQL 16 CI lane is removed deliberately: `test-integration-collector` and `test-e2e` now run on `pgvector/pgvector:pg19` alongside the already-PG19 server job, so the server, collector and end-to-end suites all exercise PostgreSQL 19. Prisma ORM 7.10.1 is exercised against PostgreSQL 19 although its published support matrix lists PostgreSQL up to 18; the out-of-matrix status is an accepted, documented risk.

### Security
- **Deploy composes no longer open public registration by default.** `docker/docker-compose.coolify.yml` and `docker/docker-compose.yml` interpolated `ALLOW_REGISTRATION=${ALLOW_REGISTRATION:-true}`, so a deployment that did not define the variable inherited open self-registration, even though the Coolify Service template, `docker/Dockerfile` and `.env.example` all set it to `false` and the AC-6 checklist expects `POST /api/auth/register` to answer `403`. Both composes now default to `false`; an explicit `ALLOW_REGISTRATION` still overrides it. Found while running the PostgreSQL 19 UAT on a Coolify compose deployment, where a probe registration with a valid payload succeeded.

### Fixed
- **Filtered vector search in the pgvector provider numbers its parameters correctly, so metadata pre-filters stop breaking or silently mis-filtering the query.** `PgVectorProvider.search` started the parameter counter at a hard-coded `$5` while the metadata filters (`documentTypes`, `dateFrom`, `dateTo`) are spliced **before** the trailing `limit` parameter: the first filter was emitted as `$5::text[]` but landed at position 4, so it compared against `limit` — a cast error for the array filter and silently wrong date bounds for the date filters — and `limit` shared the index with it. The counter now starts at `params.length`, the filters therefore occupy `$4+` and `LIMIT` stays the last parameter. Pre-existing since the initial public source release (0.22.0), found while aligning the collector with PostgreSQL 19. Verification: `pgVectorProvider.test.ts` and the filtered-search case of `pgVectorProvider.integration.test.ts` green, plus the real-stack collector integration suite on `pgvector/pgvector:0.8.7-pg19`.

## [v0.37.0] — 2026-12-05

### Breaking changes — operator action required
- **The all-in-one image moves to Alpine 3.25 and PostgreSQL 19.** `docker/Dockerfile` now pins `node:26-alpine3.25` and installs the distro `postgresql19` / `postgresql19-client` / `postgresql19-contrib` + prebuilt `postgresql-pgvector` 0.8.7, replacing the PostgreSQL 16 packages and the pgvector 0.8.1 source build against `postgresql16-dev`; `postgresql-common`'s `pg_versions` trigger keeps the unversioned `/usr/bin` commands used by `docker/entrypoint.sh`. Existing all-in-one volumes are PostgreSQL 16 data directories and must be migrated with a one-time dump/restore before the new image can boot; the entrypoint now fails closed on a `PG_VERSION` other than `19` and points to `docs/MIGRATION_SAFETY.md` ("PostgreSQL Major Upgrade (All-in-One Image)"). Verification: the full server integration suite on PG19 + pgvector 0.8.7 (28/30 suites, 216/223 tests, 0 failures) and a PG16→PG19 `pg_dump`/`pg_restore` with vector data intact. Prisma 7.10.1 is exercised by that suite although its published support matrix currently lists PostgreSQL up to 18. The split server/frontend/widget images are pinned to the same `node:26-alpine3.25` base, and `test-integration-server` now runs the integration suite against `pgvector/pgvector:pg19` (collector integration and `test-e2e` stay on PG16, so both majors remain covered).

### Changed
- **Dependency refresh: safe patches and minors updated, majors held where they need migration work.** Updated `@aws-sdk/client-s3` / `@aws-sdk/lib-storage` 3.1175.0 → 3.1184.0, `axios` 1.21.1 → 1.22.0 (server/collector/widget), `dompurify` 3.5.0 → 3.5.1 (server/widget), `ioredis` 6.1.0 → 6.1.1 (widget), `@langchain/core` 1.5.1 → 1.5.2, `lucide-react` 1.85.0 → 1.87.0, `nodemailer` 10.6.1 → 10.6.3, `pg-boss` 12.40.1 → 12.41.0, `ws` 8.23.0 → 8.23.1, `@babel/core` 8.1.4 → 8.1.5, `@vitejs/plugin-react` 6.3.0 → 6.3.1 and `knip` 6.50.0 → 6.51.1. `sharp` 0.35.6 is held by the 24-hour `minimumReleaseAge` window, so the manifest and lockfile stay on `^0.35.5` until it clears. Held intentionally: TypeScript 7, Prisma 8 RC, Preact 11, i18next 27 / react-i18next 18, jsdom 31, undici 8, web-push 4, pdf-parse 2 and @zilliz/milvus2-sdk-node 3 (the Renovate-disabled set), the server's ioredis 5 → 6 major, puppeteer 26 (browser API/Chromium pairing), @lancedb/lancedb 0.42 (0.x native), and the deliberately pinned Vite 8 / rolldown pair. Verification: `pnpm check:full` green (typecheck, lint, knip, i18n, license/notices, docs, script self-tests, unit tests), the server integration suite green (28/30 suites, 216/223 tests, 0 failures), and `pnpm deps:check:audit` reports 0 high/critical production advisories. The knip bump also surfaced two dead exports in `quotaService.ts` (`STORAGE_ATTRIBUTION_HORIZON_DAYS`, `latestAnchor`), now module-local.
- **Documentation regenerated and verified against the code for v0.37.0.** The 9 canonical docs and the 7 package READMEs were fact-checked and refreshed (including the PostgreSQL 19 all-in-one migration, the multi-document/OCR surfaces, and the two-repo release tag-lockstep procedure); the review queue's inaccuracies were repaired and `docs/LICENSE_AUDIT.md` regenerated in the same pass.

### Fixed
- **LDAP local fallback now works for env-only deployments.** The community composite LDAP login router served local auth only when an `SsoConfig` row reported provider `ldap`; an env-only LDAP deployment (no row, `LDAP_*` keys in the environment) resolved in the enterprise plugin but, on an unreachable or bind-failure defer, landed on the composite and returned `404`, so local login never ran even though `LDAP_FALLBACK_TO_LOCAL` defaults to true. The router now mirrors `resolveLdapConfig`'s env-over-DB rule: with no row, any `LDAP_*` key plus a non-false `LDAP_FALLBACK_TO_LOCAL` serves local auth, while a staged SAML/OIDC row stays authoritative. Regression tests cover the env-only enabled, env-only disabled and staged-SAML cases.

## [v0.36.6] — 2026-12-05

### Fixed
- **The all-in-one image builds again on the current Node base image.** The floating `node:26-alpine` tag moved to Alpine 3.25, which no longer ships `postgresql16`, `postgresql16-client`, `postgresql16-contrib`, `postgresql16-dev`, `clang16-dev` or `llvm16-dev`; the release's `apk add` failed with `unable to select packages` and only the all-in-one image was missing from `v0.36.5` (the other five published normally). Both stages are now pinned to `node:26-alpine3.24`, the Alpine line that still carries the PostgreSQL 16 toolchain the existing all-in-one data volumes depend on; upgrading to PostgreSQL 17/18 remains a separate, operator-facing migration.

## [v0.36.5] — 2026-12-05

### Added
- **Chat accepts up to five documents per message, and they stay attached until removed.** The composer replaced the single-slot `useChatAttachment` with a per-file list: every chip carries its own upload/processing/ready/error state and its own removal, the localStorage draft is an array with `MAX_ATTACHED_DOCUMENTS = 5` (a legacy single-object draft is still read), and the sixth file is refused both in the UI and by the shared schema. The wire stays additive: `attachedDocumentIds: string[]` (max 5) rides beside the legacy `attachedDocumentId` and wins when present, so existing clients keep working. Both chat arms resolve every id in one workspace-scoped, soft-delete-filtered query, concatenate every resolved document's chunks into `ragContext` with the existing per-file ingest notice for documents still processing, and persist the array in the user-message metadata (the legacy column keeps the first id for read-through). `chatList.ts` serializes the new ids/names additively, the message view renders one chip per document, and the widget proxy strips the attachment fields so a leaked widget key cannot ground a visitor answer in workspace documents. Verification: `documentAttachmentService` suite (14), full frontend suite 2957, `i18n:check` (8 locales), typecheck, lint, `knip`, WASM `cargo test` (99) and `pnpm check:docs` green.
- **PNG/JPEG/WEBP/TIFF are accepted in chat and in Knowledge → «Chat only (RAG)» as OCR-to-text.** Images are never embedded directly: a shared branch in `forwardToCollector`, used by both the direct chat upload and `dispatchRagLeg`, runs the global OCR engine resolver (in-process tesseract by default, Ollama vision opt-in), writes the extracted text to a temp `.txt`, and dispatches it to the collector with `docType: txt` and `ocrMode: skip`, keeping the original image name as the display name. The extracted text becomes an ordinary persistent workspace Document — searchable and deletable like any other attachment — bounded by the existing `MAX_UPLOAD_SIZE_MB` and ingest hold, with no new config key or dependency. The two D-69-06 `400 Images can only be assigned to Knowledge Base, not RAG` guards are replaced by an OCR-enabled gate: with `OCR_ENABLED` off, upload and assign fail with an actionable `400` and create no Document row; the KB image path (`createOcrJob`) is unchanged. Verification: focused server suites 155, typecheck, lint and `pnpm check:docs` green.

### Security
- **Image OCR is bounded against decompression bombs and no longer echoes internal configuration errors.** `extractTextFromImage` reads header-only dimensions through sharp's `limitInputPixels`, rejects more than 40 megapixels or a decoded raster over 256 MiB (counting channels and libvips bit depth, so a 16-bit four-channel image cannot slip under a pixel-only cap; an unmapped sample depth fails closed instead of being undercounted) and fails closed before any decode, because `preprocessForOcr` is fail-open by contract. The OCR gate on the direct upload, `/assign` and `/retry` now uses the same `isOcrImage` predicate as the dispatch path (extension fallback included, mirrored by the multer file filter); it maps a typed `OcrDisabledError` to the actionable `400 image_ocr_disabled`, while any other config-read failure becomes a generic `503 image_ocr_unavailable` logged server-side — the driver message never reaches the client.

## [v0.36.4] — 2026-12-04

### Changed
- **Documentation generated and verified against the code (9 canonical docs + 7 package READMEs).** Fact-check of the claims across 68 existing documents (4453 claims; 30 corrected in 16 files), with `pnpm check:docs` green. Also fixed two stale source comments (`chatMessageReaperJob.ts`: the write does not invalidate the Redis cache for 300 s; `routes/settings.ts`: actual path `GET /api/system/settings/vector-db-config`). No functional change.

## [v0.36.3] — 2026-12-03

### Security
- **The LLM provider seed in the setup wizard can no longer be hijacked to an internal target (SSRF).** The `Provider` row created in `POST /api/system/initialize` was born with the `baseUrl` supplied by the wizard and the model refresh immediately performed an outbound request without going through the SSRF guard. Now the URL is validated with `assertSafeProbeUrl` and the same policy as the probe: loopback only for the `OLLAMA_BASE_URL` host or for the default `localhost:11434`, RFC1918 only for the host configured with `LLM_PROBE_ALLOW_PRIVATE=true`; a rejected URL skips the seed and leaves the setup untouched.
- **`POST /api/system/probe-llm` is no longer an oracle on the server's loopback.** The Ollama arm opened `allowLoopback` for any URL supplied by the wizard, so `http://127.0.0.1:<porta>` could reveal whether that port speaks Ollama. The policy is now single and shared (`utils/ollamaGuardPolicy.ts`) between probe and seed: loopback only for the configured endpoint or for the default `localhost:11434`.

### Fixed
- **The Discord gateway's first heartbeat is no longer flaky.** The jitter is `interval × Math.random()`, uniform in `[0, interval)`: the test asserting «nessun heartbeat entro 100 ms» failed on about 0.24% of draws and brought down `test-airgap` in CI. The test now pins `Math.random` to 0.5 and `afterEach` restores the spies.

## [v0.36.2] — 2026-12-03

### Added
- **The setup wizard immediately creates the `Provider` row for the chosen LLM provider.** Until now the choice only ended up in `systemConfig` (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_BASE_URL` / `OLLAMA_BASE_URL`), invisible in Settings → Providers, which lists the `Provider` rows. In `POST /api/system/initialize`, right after the commit, the server creates (if it does not already exist for type + base URL) the row with the wizard URL or the API default, encrypts the API key with the same `encryptionService` as normal providers and marks it `isDefault`; the model refresh stays best-effort, a failure of it does not undo the setup. The mapping is isolated in `services/setupProviderSeed.ts` with unit tests.

### Fixed
- **The setup wizard's connection test can reach a self-hosted Ollama on the Docker network.** In a compose topology (Coolify, `docker/docker-compose.coolify.yml`) the `ollama` hostname resolves to an RFC1918 IP and the SSRF guard of `POST /api/system/probe-llm` rejected it; `http://localhost:11434`, on the other hand, is the server container itself. The new opt-in env `LLM_PROBE_ALLOW_PRIVATE` (default `false`, same pattern as `MCP_PROBE_ALLOW_PRIVATE`) allows only the Ollama arm of the probe to reach private targets, and **only when the requested host matches the one in `OLLAMA_BASE_URL`** (the compose sibling); an arbitrary private target supplied by the wizard remains rejected. Link-local, IPv6 ULA and cloud-metadata stay blocked always, and runtime calls to the provider do not go through the guard. Documented in `.env.example`, `docs/CONFIGURATION.md` and in the Coolify compose.

## [v0.36.1] — 2026-12-03

### Fixed
- **The public snapshot builds on Docker again: the `link:`s to private repos no longer end up in the published tree.** The snapshot build failed with `ENOENT` on `packages/server/node_modules/@simmetric-chat/saas`: the published manifests kept the `link:`s to the private siblings (`@simmetric-chat/enterprise` at the root, `@simmetric-chat/saas` in the server), which do not exist in the container. `prepare-public-release.cjs` now removes both from `dependencies` (root and server), from the overrides in `pnpm-workspace.yaml` and from `pnpm-lock.yaml`, with an exit gate that fails if a private `link:` survives; the optional peer `@simmetric-chat/enterprise` stays declared (plugin seam). Dedicated self-test in `scripts/prepare-public-release.test.cjs`.
- **The `repo-boundary` gate also covers the sanitization self-test.** By construction the file cites the private packages it removes; the allowlist names it with the rationale.

### Changed
- **`sync-public-release.cjs` is fail-closed.** Unknown arguments — including `--help`, which was previously ignored and ran the whole publication — now exit with code 2; `--help` prints the usage; the push requires an explicit `--confirm-publish`. Without the flag the script stops after assembly and the gates.

### Security
- **`glob` 14.0.6** (GHSA-qxr8-q827-836c, Dependabot alert 22) for the three copies forced by the overrides (`glob@10.5.0`, `glob@13.0.6`, `glob@11.1.0`); `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` regenerated (969 packages). The lockfile diff touches only `glob`.

## [v0.36.0] — 2026-12-02

### Added
- **The Community deploy on Coolify becomes a one-click service template with six services, pinned prebuilt images and zero configuration beyond the domain (phase 999.10, plans 999.10-01/02/03/04/05)**. `templates/compose/simmetric-chat.yaml` replaces the manual path for the Community build: `frontend`, `server`, `collector`, `widget`, `postgres` and `redis` with tag `0.36.0`, `SERVICE_*` magic variables for secrets and URLs (including `SERVICE_PASSWORD_REDIS`, which protects Redis in the command and in the consumers' URLs), named volumes and Compose healthchecks; the collector stays air-gap-safe (no model download at runtime, `xenova-cache` cache to be pre-seeded or explicit opt-in) and does not mount the server's secrets volume. The `scripts/coolify-template-check.cjs` gate validates structure and render with `docker compose config` and the Docker-free self-test `scripts/coolify-template-check.test.cjs` proves the failure on every forbidden pattern; an explicit step of the `compose-config` CI job runs the real render. The release publishes the proxy-aware variant `simmetric-chat-frontend-coolify` (`NGINX_CONF_FILE=nginx.coolify.conf`), so the session cookie stays `Secure` behind Traefik. Without a usable model the chat shows a non-blocking banner with a CTA to the provider settings, without blocking the rest of the app. The `docs/COOLIFY_TEMPLATE.md` runbook covers the first start from the `/setup` wizard, the security invariants (no default credentials, registration closed) and the UAT AC-6 checklist. Zero new dependencies, zero Prisma migrations.

## [v0.35.0] — 2026-11-30

### Added
- **The profile picture cap becomes an instance rule, written by a single admin route and served without a restart (phase 259, plan 259-03, 2026-11-29)**. `AVATAR_MAX_SIZE_KB` resolves DB > ENV > default 512 KB through `getSetting`; the dedicated route `PUT /api/system/settings/avatar-cap` accepts a whole body `{ maxSizeKb: number | null }` (`null` = reset that writes the empty sentinel, never a `DELETE`), applies the clamp server-side in the `[64, 5120]` KB range before persisting and invalidates the global configuration cache after every write, so the next limit applies without a restart. An `organizationId` write (in the body or in the query) is an explicit `400`; the generic `PUT /api/system/settings` rejects the key already at the schema level and `updateSettings` rejects it again for any caller that bypasses the route (defense in depth). The echo `200 { maxSizeKb, maxAvatarBytes }` reports the stored value and the effective cap in bytes. Zero Prisma migrations, zero new dependencies.

- **Custom providers speak the same protocol as OpenAI, Anthropic or Gemini and build the URL with a single helper (phase 258, 2026-11-28)**. The shared contract introduces the `generic` type with a mandatory `endpointType` (`openai`/`anthropic`/`gemini`), accepted by `POST /api/providers` and persisted in a new nullable `providers.endpointType` column, added by an additive-only migration without backfill. `buildProviderUrl(baseUrl, endpointType, path)` applies a single rule: if the base URL ends in a version segment it appends only the endpoint, otherwise it adds the protocol's default version then the endpoint, leaving non-version prefixes intact (`/api/paas/v4`, `/inference/openai/v1`); OpenAI discovery now goes through it, so `<root>/v1` produces a single `/v1/models`. The full phase also brings the dry-run Test `POST /api/providers/probe` and the `uncensuredai` preset; here the column, the contract and the helper come in. Zero new dependencies.

- **The widget's Cloudflare prerequisite becomes executable instead of only documented (phase 260, 2026-11-26)**. `scripts/cf-web-analytics.cjs` carries the two halves of the WIDGET-02 prerequisite: `pnpm check:widget-beacon --url <documento>` verifies the **deployed** document without credentials — it fails (exit 1) on any third-party `<script>` (naming the `static.cloudflareinsights.com` beacon), on a `script-src` widened beyond the request origin plus `'unsafe-inline'` and on a document without a CSP, while an unreachable or non-2xx document is exit 2, because a check that cannot look is not a green; `pnpm cf-analytics:off --host <hostname>` resolves the account's Web Analytics site and disables it via the public API (`PUT /accounts/{account_id}/rum/site_info/{site_id}` with `enabled: false`), is idempotent (a site already off or with `auto_install: false` is a no-op) and rejects an ambiguous match, reading the token only from `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` and never printing it. The `scripts/cf-web-analytics.test.cjs` self-test pins the four failure cases, the fail-closed, the resolution by host, the PUT's uniqueness and the token's absence from the output. In the same round: the `test-e2e` job of `ci.yml` builds `packages/widget/dist-widget/` (`build:widget`) — without that step the widget arms failed for an artifact reason, measured on the opaque-origin pair 2 failed — and the prerequisite enters `docs/TESTING.md`/`docs/DEVELOPMENT.md`. Verification: `node scripts/cf-web-analytics.test.cjs`, `pnpm check:scripts` (28/28), `pnpm check:docs`, `pnpm knip` and the E2E pair `opaque-origin iframe arm` green in the `licensed` (201/200) and `community` (503/401) profiles.

### Changed
- **The provider catalog declares verified and dated facts, and the verification line is visible in the card (phase 257, plan 257-01, 2026-11-28)**. Every preset of the shared constant now exposes `supported` and a `verification` with an ISO date, first-party source and method — `probe` only when a discovery call actually succeeded with an existing key, `doc` for the citation of the vendor documentation. The `GET /api/provider-presets` joins these metadata by slug to the DB rows and computes `stale` with the threshold named `PROVIDER_VERIFICATION_MAX_AGE_DAYS = 90` in a pure server module, so the client does not duplicate the threshold; a slug that left the constant disappears from the list and the detail without any `DELETE` on the DB. The card always shows the line: «Verificato il {data}», «Ultima verifica: {data}» beyond 90 days, «Nessuna verifica registrata» when the field is missing. The client-side normalizer discards a malformed date (never an invented date), reduces the source to http/https before the `href` and treats a missing `supported` as `false`. Zero Prisma migrations, zero new dependencies.
- **The catalog drops to seventeen presets with first-party values, and the four slugs without a correct replacement remain only as orphan rows (phase 257, plan 257-02, 2026-11-28)**. `deepseek`, `kimi-moonshot`, `nvidia-nim`, `openai-codex`, `qwen-apikey`, `xai-apikey`, `zai-glm`, `nous-portal`, `minimax`, `minimax-china`, `gemini` and `xiaomi-mimo` carry the values verified on 2026-11-27 on their respective vendor pages; `gemini` finally declares `authMethod: "x-api-key"`, `xiaomi-mimo` is a `type: "openai"` preset on `https://api.xiaomimimo.com/v1`, `minimax` and `minimax-china` have distinct bases and `zai-glm` stays on the documented `/api/paas/v4` with `glm-5.3`. OpenCode is a single preset (`opencode`, base `https://opencode.ai/inference/openai/v1`, default `deepseek-v4.1-flash`) and the description declares the two limitations: the free tier works only inside the OpenCode client and the Responses/Messages/native Gemini families are not covered. `opencode-go`, `opencode-zen`, `qwen-oauth` and `xai-grok-oauth` leave the constant and disappear from the GET, while the `provider_presets` rows remain and the cleanup is manual (SQL in `docs/PROVIDER_CATALOG.md`); `openai-codex`, `nous-portal` and `copilot-acp` remain visible with `supported: false`, `github-copilot` remains a verified manual reference. The probe is attributed only to the two keyless reads of the model catalog (`opencode`, `nvidia-nim`), re-read green on 2026-11-28; the explicit enumeration of the credentials found the DB unreachable and no provider variable present, so every non-keyless preset stays `doc` and the per-preset outcome is recorded in `257-PROBE-RESULTS.md` (only row or variable names, never values). The new `docs/PROVIDER_CATALOG.md` makes inspectable the verification table, the orphan policy, the `isInstalled` rule by name and the manual fix of the OpenCode providers installed by the old presets. Verification: shared build, `providerPresets` tests (13 green), the node gates of the type→endpoint match on every `probe`, `pnpm check:docs` and `pnpm changelog:check`.

### Fixed
- **The provider dialog no longer overwrites an unknown type when only the name changes, and the `xiaomi` repair path at 0 models stays open (quick 261129-prj, 2026-11-29)**. The update sends `type`/`endpointType` only when the type selector was actually used: the `openai` default with which an `UNKNOWN` provider is shown is a display repair, not a decision, so saving only the name leaves the stored type intact; a change to only the protocol of a `generic` provider still travels as `endpointType`. The real case of the `xiaomi-mimo` row installed before the type change is covered by a regression test (0 models → `type: "openai"`, `endpointType: null`) and by a repair procedure in `docs/PROVIDER_CATALOG.md`; the name gate at 409 and the preset name stay unchanged by choice. In the same round the Test's model list is deduplicated before becoming React keys (count and rows coincide), `Provider.endpointType` is typed `EndpointType | null` in the shared contract, `messageFor` is shared by the panel and three dead provider keys are removed from the eight locales. Verification: `provider-dialog.test.tsx`, `custom-provider-dialog.test.tsx`, `provider-preset-catalog.test.tsx`, `i18n:check` (2894 keys × 8), shared build, `pnpm typecheck`, `pnpm lint`, `pnpm knip` and `pnpm check:docs` green.
- **The login forms recover from a transient error, while the header stays protected from the fetch loop; and `SSR_API_ORIGIN` is declared in the image (phase 256 WR-01/WR-02, 2026-11-29)**. `useAuthConfig` now accepts an options object: `retryOnMount` goes back to `true` by default, so login and registration retry when a new consumer mounts on a failed query, while the `header` (PageActions) passes `false` and keeps the protection against the loop the phase had measured (4608 fetches in 500 ms). `SSR_API_ORIGIN` enters `Dockerfile.frontend` with `http://127.0.0.1:3000` — the correct default for the all-in-one image — and the two composes keep overriding it with the separate stack; in production a missing value produces a warning only once instead of a silent fail-open. Verification: mount/remount tests for both postures in `use-auth-lifecycle.test.tsx`, new `ssr-api-origin.test.ts`, frontend suite 2943 green.
- **Impossible verification dates no longer pass, and the «Fonte» links and the block reason are keyboard reachable (phase 257 WR-01/WR-03/WR-04/WR-05, 2026-11-29)**. `Date.parse` rounds an out-of-calendar day (`2026-02-30` → 2 March), so the ISO shape alone let a false date through: the client normalizer now validates with a round-trip of the components and also discards February 29 of a non-leap year, while a real February 29 survives. Every «Fonte» link carries `aria-label` «Fonte — <preset>», so seventeen links no longer share the same accessible name (the visible text stays a prefix, WCAG 2.5.3). The reason why an unsupported preset is not installable lives in an `sr-only` node connected with `aria-describedby`, no longer only in a `title` on a non-focusable span. In the same round the repair SQL of `docs/PROVIDER_CATALOG.md` uses the real quoted columns (`"baseUrl"`, `"lastError"`, `"lastSyncAt"`) and the two now-false comments about the native guard and the `@public` tag are corrected. Verification: new cases in the normalizer and catalog tests, frontend suite 2938 green, `pnpm check:docs` green.
- **The connection probe answers with tokens that the dialog translates, and the «tipo di endpoint» field has its own copy in all eight languages (phase 258 WR-03/WR-04, 2026-11-29)**. `probeDiscovery` returned a redacted English string («Probe failed: could not reach the server») that the localized dialog rendered literally, turning a 401 into «server irraggiungibile». Now the wire carries a token (`auth`/`timeout`/`network`) and the client maps it to the localized copy; an unknown or legacy value falls back to a generic message, never to the raw text. The error path of the missing *endpoint type* field used `settings.llm.providerRequired` («Scegli un tipo di provider fra quelli ammessi»): a dedicated key `settings.providers.dialog.endpointTypeRequired` in the 8 locales describes the real field. Verification: new cases in `providerService.test.ts` and `custom-provider-dialog.test.tsx`, `i18n:check` (2897 keys × 8 locales, 0 missing), frontend suite 2936 green and server 6876 green.
- **`endpointType` lives only on generic providers, and changing it with models present goes through the 409 gate (phase 258 WR-01/WR-02, 2026-11-29)**. The create stored `endpointType` even on a concrete type: a subsequent `PUT {type:"generic"}` inherited the stale protocol. Now the service writes the protocol only for `type: "generic"` and the route normalizes to `null` an `endpointType` sent on a concrete provider. The models gate looked only at the change of `type`, while the change of `endpointType` also re-derives the handler: now it rejects both changes with 409 as long as model rows exist. Verification: 3 new cases in `providers.test.ts` and `providerService.test.ts`, server suite 6874 green.
- **Planning in plan mode also speaks the native Gemini protocol, instead of silently degrading to direct execution (phase 258 WR-05, 2026-11-29)**. `planRunner.callLLM` did not have the `gemini` arm: a native Gemini provider — or a `generic` provider with `endpointType: "gemini"`, a configuration that phase 258 makes reachable — ended up in the default and failed both plan attempts. The arm now reuses the same helpers as the non-streaming path (`services/geminiRequest.ts`: `systemInstruction` body + multi-part extraction), builds the URL with the single `buildProviderUrl` rule and authenticates with `x-goog-api-key`. The helpers leave `providerService` into a lightweight module, re-exported for compatibility, so the planner does not drag in the provider service graph. Verification: new case in `planRunnerUrl.test.ts` (URL `/v1beta/models/<model>:generateContent`, correct header, parsed plan), server suite 6871 green.
- **A provider created without a resolved tenant no longer ends up in the `0000…` organization, and deleting a nonexistent one answers 404 instead of 500 (2026-11-29)**. The `POST /api/providers` route trusted `req.organizationId!` (the `!` is only TypeScript): if the field was absent — the re-entry and the collector/MCP bypass of `tenantContextMiddleware` did not populate it — Prisma applied the schema default and the row became invisible to every scoped read (`PUT` 404, `DELETE` 500). Now the re-entry copies the organization from the ALS store (never the `BYPASS` sentinel, never over an already-present value) and the route rejects a missing organization with the tenant 404 before the write. The deletion service exposes `ProviderNotFoundError` with code `P2025` and the route also maps its own not-found contract, so a nonexistent id no longer goes out as a 500. Tests: `providers.test.ts` and `providerService.test.ts` (182 green on the touched files, server suite 6870 green).

## [v0.34.0] — 2026-11-24

### Added
- **The static credential of an MCP server becomes an encrypted write-only secret and the connection form masks it (quick 261117-stu, 2026-11-17)**. `POST`/`PUT /api/mcp-connections` and installation from the marketplace accept an optional non-empty `credential` only with `authType: "static"`; the value is encrypted into `credentialsEncrypted` and no response returns it — the only derived field is `hasCredential: boolean`. The form shows an authentication selector (none / static API key), a password field never pre-filled with the «già configurata» indicator on edit, and an advanced line for header name and value prefix. A catalog entry can declare `authType: "static"` with `authHeaderName`/`authValuePrefix`: installing it without a credential is an explicit 400 and the supplied value is encrypted by copying the shape onto the connection. `resolveConnectionHeaders` decrypts and injects the credential under the configured header (the credential wins over a same-named header), fails closed on an unreadable blob and never logs the secret; changing `authType` away from static zeroes the blob in the same update, with audit events `mcp.credential_set` / `mcp.credential_cleared` devoid of the value. The migration is additive (four columns with defaults) and `docs/MIGRATION_AUDIT.md` is regenerated. Verification: shared suite `mcp-connection-schema`, `mcpClient`, `mcpRoutes`, `marketplace`, frontend form and install dialog, `pnpm audit:migrations`, typecheck/lint and `i18n:check` green.
- **The MCP probe can reach self-hosted servers on loopback or LAN only with an explicit operator opt-in, while ULA, link-local and cloud-metadata stay always blocked (quick 261117-stu, 2026-11-17)**. `MCP_PROBE_ALLOW_PRIVATE` (default `false`, explicit boolean transform) is read only inside `createPinnedMcpProbeTarget`: when it is `true` the two probe routes — `POST /api/mcp-connections/:connectionId/test` and `POST /api/mcp-marketplace/:entryId/test` — pass `allowLoopback` and `allowPrivate`, with no effect on install or live connections. The IPv6 `fc00::/7` block returns unconditional as already declared by the `assertSafeProbeUrl` contract, and link-local and metadata hosts stay rejected in every configuration. `.env.example` and `docs/MCP_MARKETPLACE.md` document the narrow scope and the trade-off. Verification: `mcpProbe`, `ssrfGuard` and `envExampleParity` green (schema count 129 → 130), `pnpm check:docs` green.
- **The marketplace detail exposes the pre-installation probe with the «Prova» button (quick 261117-s7p, 2026-11-17)**. The administrator verifies a catalog entry without installing it: the button stays disabled and shows «Verifica in corso…» while the probe runs, a toast reports «N strumenti disponibili» on success or the server message on error, and the page re-reads the entry so the health badge reflects the measurement. OAuth entries stay rejected by the server with their explanation. Verification: `marketplace-detail-page.test.tsx` (6 cases: Install/Uninstall branch, URL with workspace, probe succeeded/failed/running), frontend typecheck and lint, `i18n:check` green.
- **The RRF fusion of hybrid search becomes Rust math shared between browser (WASM) and server (native napi addon), with a single parity corpus (wasm plan RRF step D, 2026-11-12)**. `packages/wasm-core/src/rrf.rs` implements `fuse` and `fuse_workspaces` with the semantics pinned by the suites: the array index is the rank and each leg contributes `1/(k+rank+1)` (`RRF_K=60`), each entry is created once only from the first occurrence (duplicates only accumulate score and the `source` flag), the ordering is score DESC / documentId ASC / chunkIndex ASC with a **stable** sort on complete ties, the corpus size has the `|| 1` guard (`NaN` → 1) and `chunkIndex` derives from the chunkId suffix with JS `parseInt` semantics. The same core is compiled twice: by the wasm-bindgen functions `rrfFuse`/`rrfFuseWorkspaces` in `lib.rs` (no UI consumer: it serves the browser parity gate) and by the new private crate `packages/wasm-core-node` (napi/napi-derive, MIT license in the allowlist) that produces `native/rrf.node`. `hybridSearchService.ts` now calls `rrfNative.fuse`/`rrfNative.fuseWorkspaces` in `hybridSearch` and `multiWorkspaceSearch` respectively; only the ranking computation moved — field assembly, the `source` flag, `slice(limit)` and metadata enrichment stay in TS, and the metadata never crosses the Rust boundary (only strings, numbers and `Option<String>`). No TS fallback (Q6=b): the `rrfNative.ts` loader throws on import with the build command if `native/rrf.node` is missing or does not expose the two functions, so a deploy cannot silently degrade. The single corpus `packages/wasm-core/fixtures/rrf-corpus.json` (14 `rrfFuse` entries + 10 `rrfFuseWorkspaces`) is run by `rrf-parity.test.ts` (TS vs WASM) and `rrfNativeParity.test.ts` (TS vs native) with deep equality, key order and absence of optional keys included; `rrf-tests.rs` mirrors it in `cargo test`. The artifact is platform-specific: `build.mjs` handles `.so`/`.dylib`/`.dll`, `TARGET` and the musl host (`-C target-feature=-crt-static`), turbo builds before server build/test/dev, and `docker/Dockerfile.server` compiles the addon in a digest-pinned `rust:1.99-alpine` stage (whose host triple is already `<arch>-unknown-linux-musl`) copying only `native/rrf.node` into the runtime image. `docs/WASM.md` documents the «RRF fusion (WASM step D)» section. Verification: `pnpm check:docs`, `pnpm changelog:check` (16 entries in `[Unreleased]`), `pnpm lint` (0 errors, only pre-existing debt warnings), `pnpm typecheck`, `pnpm test` (401 suites, 5860 tests passed, 3 skipped, 15 todo), `NETWORK_EGRESS_BLOCKED=1 pnpm test --force` (0 cache hits), `pnpm knip --exclude duplicates --no-tag-hints`, `node scripts/cargo-license-check.cjs` (43 crates), `cargo test --manifest-path packages/wasm-core/Cargo.toml` (99 tests), `pnpm --filter server test rrfNativeParity` (25/25), `pnpm --filter frontend test rrf-parity dlp-parity normalizers-parity` (212 passed, 3 skipped) and `pnpm --filter frontend build` all green.
- **CI parity gate for the WASM normalizers and a dedicated section in docs/WASM.md (wasm plan step B Task 4, 2026-11-12)**. Twelve structural normalizers of the hot paths (chat list, streaming view, console token section, DLP panels) are now served by the `packages/wasm-core` crate (`normalizers.rs`, `Normalizers` struct on the same same-origin loader) with no-fallback semantics: if WASM loading fails the consumers show the existing `wasm.loadError` error state, without a TS runtime fallback. TS-vs-WASM parity is guarded by `normalizers-parity.test.ts` on the fixed corpus `packages/wasm-core/fixtures/normalizers-corpus.json` (entries for null/missing keys, wrong types, numeric strings, Unicode, array-vs-objects; deep equality asserts including key order), run in the `test-unit` job of `ci.yml` right after the DLP gate (`pnpm --filter frontend test normalizers-parity`, same Rust toolchain + pinned wasm-pack 0.15.1) and in the `test-airgap` job under `NETWORK_EGRESS_BLOCKED=1` as part of the full frontend suite. The JSON boundary is manual (`json_value.rs` on `js-sys` + `indexmap` — no serde_json, whose transitive dependencies do not fall within the cargo gate's license allowlist). The three `Intl` formatters of `analytics-format.ts` stay in TS. The anti-bloat tripwire stays under the 9337 cap (measured 9099, the new suite adds 3 counts). Verification: `pnpm --filter frontend test normalizers-parity` (136 passed, 3 skipped), `pnpm check:docs`, `pnpm changelog:check`, lint, typecheck, full unit suite and air-gap run green.
- **CI parity gate for the WASM pipeline: fixed TS-vs-WASM corpus + cargo license check (wasm plan Task 4, 2026-11-11)**. A fixed corpus of 50 strings (`packages/wasm-core/fixtures/corpus.json` — true positives per pattern, IBAN/email/tax code near-misses, Unicode cases with UTF-16 offsets, empty and long string) is scanned both by the TS reference (`scanContent` of `packages/server/src/services/dlpFilter.ts`, imported directly into the vitest `dlp-parity.test.ts`) and by the compiled WASM engine, asserting identical `matches` arrays (type/index/length/matchedText) and identical `redactedText`; the gate runs in the `test-unit` job after `pnpm wasm:build` (Rust toolchain via `dtolnay/rust-toolchain` + `wasm32-unknown-unknown` target, pinned wasm-pack 0.15.1, `Swatinem/rust-cache` cache, `cargo test` included) and the `test-airgap` job now builds the pkg with `NETWORK_EGRESS_BLOCKED=1` to prove that the suite runs with the wasm artifacts present without egress. `scripts/cargo-license-check.cjs` (with self-test in `scripts/cargo-license-check.test.cjs`, run by `pnpm check:scripts`) reads the `cargo metadata` of `packages/wasm-core` and enforces the same 8-license allowlist as the npm gate, with the documented Unicode-3.0 exception for `unicode-ident` (COPY_VERDICTS-style record in the header); it is wired into the `license-policy-check` job. Verification: `pnpm wasm:build && pnpm --filter frontend test dlp-parity` (51/51 green), `cargo test` (35/35), `node scripts/cargo-license-check.cjs` exit 0, frontend typecheck/lint green, parity green even with `NETWORK_EGRESS_BLOCKED=1`.
- **The chat connectors become a community feature again under AGPL-3.0-or-later (phase 247, 2026-11-11)**. The platform adapters for Telegram, Discord (REST + Gateway WS), Slack and WhatsApp Cloud API return to `packages/server/src/services/connectors/` together with the v0.25 tests, and the explicit `initConnectors()` registers them in the fail-closed registry at startup (no side effect on import); the Discord Gateway reconciler reconnects the enabled ones and evicts the disabled ones every 10 seconds, with shutdown in `shutdownSequence` before `prisma.$disconnect()`. The E2E fake-kit returns to community inside `routes/e2eHelpers.ts` (the four `connectors-*` specs no longer self-skip by license and return to the publication), the `connectors_enabled` flag disappears from the shared contract (16 → 15) — already-issued licenses keep working because unknown JWT flags are ignored — and the Settings → Connectors section shows a static community notice in the eight locales, with the dedicated admin UI deferred to a frontend phase. The two seams `PluginContext.registerChatConnectorAdapter` / `handleChatConnectorInbound` stay in the contract as an extension for third-party plugins, with no in-tree consumers. Verification: `pnpm check:full`, `pnpm audit:migrations` (no migration) and `node scripts/license-artifacts.test.cjs` green; test-count cap recalibrated on the job's measurement.
- **The Console returns to the chat as an overlay anchored to the header: three sections, no polling and no persisted state (phase 246, 2026-11-08)**. A `PanelRight` button opens the panel next to the language/theme controls and the model comparison, above the message column and without reflow: it closes with a click outside, with `Esc` or with a second click on the button, and remembers nothing between one load and the next. The sections are **Token** (IN/OUT/TOT of today, conversation total and ordinal detail per response), **Privacy** (click-through from a message's badge, payload masked by the server) and **Skill & MCP** (static reference of the five built-in skills and in-scope connections); the panel reads the data only on opening, invokes nothing and does not change the model. Zero, unreadable payload and HTTP error remain three distinct facts. Verification: `pnpm --filter @simmetric-chat/frontend i18n:check`, `pnpm changelog:check` and the Console suites (`chat-view-console`, `chat-console`, `use-chat-tokens`) green.
- **The chat composer bar brings back dictation, knowledge attachments and the skill palette, and the client emits `skillCall` again (phase 245, 2026-11-08)**. Dictation uses the browser Speech API without any new dependency and is not continuous: one phrase per activation, inserted at the cursor without discarding the text already written, with the button absent — not disabled — where the browser does not expose it. Knowledge attachments become removable chips above the field, with a maximum of five selections aligned to the request body limit, and travel as `attachedArchiveIds`: they are context of the question, never user text. The `/` palette lists only the invocable skills (custom ∪ accessible, enabled) without the builtin group and stops at ten rows; selecting a row inserts `/slug ` into the field and does not send. Typed invocation `/slug argomenti` now produces a structured `skillCall` alongside the message, which stays exactly the text written; an invocation with required parameters missing is not sent and shows an inline warning, while an unknown slug passes as a normal message. Verification: `pnpm --filter @simmetric-chat/frontend i18n:check`, `skill-args.test.ts`, `skill-invocation-transport.test.tsx` and `chat-model-selection.test.tsx` green.

### Changed
- **The upgrade cohort phase closes with a single full run and the residual risks published (phase 253, plan 253-08, 2026-11-23)**. Four cohorts and the toolchain moved the tree in separate commits: Tier 1 runtime (MCP 2.4.0 paired, AWS SDK pinned to 3.1175.0, `dompurify` 3.5.0, `dotenv` 18, collector Milvus 3.0.10), Tier 2 frontend (`vite` 8.3.8 with `rolldown` on the 1.2.x line), Tier 3 build/test (eslint 10.15.0, `typescript-eslint` 8.73.0, turbo 2.11.13, knip 6.48.0, `@playwright/test` 1.65.1, `vitest` 5.1.1, `@testing-library/jest-dom` 8), Tier 4 dev-only (`http-proxy-middleware` 4.2.2, Tauri excluded) and pnpm 12.23.0. `pnpm outdated -r` drops from 68 to 18 package-rows, the production tree stays at 973 packages and `pnpm audit --prod` goes from one high to **zero**. The production high on `effect` is closed by the same-major override (`effect@3.20.0: 3.22.1`), the `picomatch` advisory is **withdrawn upstream** and only the accepted dev-only `zod` high remains; the Docker image's global `prisma@7.10.0` pin is documented as a second surface of the `effect` advisory, out of scope. Overall proof: `pnpm test` green (shared 982, server 6717 + 3 skipped, frontend 2786 + 3 skipped, collector 256, widget 512), server integration on real Postgres (with the single pre-existing red `wikiGraphStage`, reproduced at HEAD before the cohorts and recorded in `deferred-items.md`), collector integration run on pgvector (4 tests green; the Chroma and Milvus suites self-skip for absence of the servers), the four unit suites under `NETWORK_EGRESS_BLOCKED=1` green with the air-gap grep gates, and the community count steady at 10271 under the 10568 cap. The licensed and community E2E runs are **executed** and stay **red** for pre-existing and out-of-scope causes — the phase 252 CSP blocks three in-page cross-origin fetches and the sibling plugin topology on this host produces a Free-plan 402 and a manifest wider than expected — with the outcome and diagnosis recorded in the phase ledger, not declared green. Verification: `pnpm test`, `pnpm --filter @simmetric-chat/server test:integration`, `env -u DATABASE_URL pnpm --filter @simmetric-chat/collector test:integration`, `pnpm test:e2e` / `pnpm test:e2e:community`, `node scripts/e2e-spec-coverage.cjs`, `pnpm check`, `node scripts/generate-notices.cjs` + `git diff --exit-code`, `node scripts/license-policy-check.cjs`, `pnpm audit --prod` and `pnpm changelog:check`.
- **The pnpm toolchain moves to 12.23.0 in a separate final commit, and the two gates that consume it stay green (phase 253, plan 253-07, 2026-11-23)**. `packageManager` goes from `pnpm@12.21.0` to `pnpm@12.23.0`. In the lockfile only the `packageManagerDependencies` section changes, with the realignment of its `@pnpm/exe.*` entries (12.21.0 → 12.23.0, plus the new `linux-loong64` platform): `lockfileVersion` stays `'9.0'` and no `variant:` field appears — the removal of platform variants is the only breaking change in 12.23.0 that touches this lockfile, while the rejection of local subdeps of registry packages does not trigger because the repo's `link:`s live in the workspace manifests. No package manifest changes, no application dependency moves, `minimumReleaseAge` and `minimumReleaseAgeExclude` stay unchanged and no per-run flag bypasses them. Proof of the gates that CI and images actually use: a copy of the tree without `.git`, `node_modules` and dotenv files passes `pnpm install --frozen-lockfile` with 12.23.0 without modifying the lockfile (the temporary copy is removed right after); `pnpm check` is green at the same version; `docker build -f docker/Dockerfile.server` completes with `corepack enable` and the two install stages report `pnpm v12.23.0`. The pnpm version does not enter the production tree: regenerating `node scripts/generate-notices.cjs` leaves `THIRD_PARTY_NOTICES.md` byte-identical and in `docs/LICENSE_AUDIT.md` only the `Generated:` line changes (973 packages), so no legal artifact is committed. The documents that declare the pinned version — README, CONTRIBUTING, AGENTS, the three package READMEs and `docs/{GETTING_STARTED,TESTING,ARCHITECTURE,DEVELOPMENT}.md` — are aligned to 12.23.0. Verification: `pnpm check` with pnpm 12.23.0, `pnpm install --frozen-lockfile` on a copy without secrets, `docker build -f docker/Dockerfile.server -t simmetric-chat-server:253 .`, `node scripts/generate-notices.cjs` without content delta, `pnpm check:docs`.
- **The Tier 4 dev-only cohort moves in a single commit and stays outside the frozen perimeter (phase 253, plan 253-06, 2026-11-23)**. On the server, in dev, `http-proxy-middleware` **4.2.2** (exact pin: published 199.0 h before the measurement, MIT license, clean OSV). `@tauri-apps/cli` stays **excluded and frozen** at `^2.12.4` in the root devDependencies: `src-tauri` is frozen by design (`src-tauri/FROZEN.md`, guard `scripts/tauri-frozen.cjs`) and the package is not part of the cohort, although `pnpm outdated` proposes 2.12.6. The `pnpm` bump is not in this commit: `packageManager` stays `pnpm@12.21.0` and it is the separate final commit (plan 253-07, D-04). Since the bump is dev-only the production tree does not change: it stays at 973 packages, `node scripts/generate-notices.cjs` is idempotent and produces no diff — `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` are byte-identical and are not committed — and `pnpm audit --prod` stays at zero high (`effect` closed by plan 253-02). `pnpm outdated -r` drops from 20 to 19 package-rows, with only `http-proxy-middleware` removed and no row added; `pnpm-workspace.yaml` is unchanged (`minimumReleaseAgeExclude` not widened, no `pnpm audit fix` nor `pnpm update -r`). Verification: `pnpm install`, `pnpm db:generate`, `pnpm check`, `pnpm --filter @simmetric-chat/server test` (437 suites, 6717 passed, 3 skipped), `node scripts/generate-notices.cjs` with empty `git diff --exit-code`, `node scripts/license-policy-check.cjs` and `pnpm audit --prod`.
- **The Tier 3 build/test cohort moves in a single commit, installs the browser of the new revision and regresses no gate (phase 253, plan 253-05, 2026-11-23)**. At the root: `eslint` 10.15.0, `typescript-eslint` 8.73.0, `knip` 6.48.0 (manifest `^6.47.0`; the caret resolver picks 6.48.0, above the 24 h window), `turbo` 2.11.13 and `@playwright/test` 1.65.1; on the frontend, in dev: `eslint` 10.15.0, `typescript-eslint` 8.73.0, `jsdom` 31.0.1, `vitest` 5.1.1 and `@testing-library/jest-dom` **8.0.0** (major 7→8, absorbed here for D-10); on the server, in dev: `supertest` 7.3.2 and `commander` 15.1.0; on the collector, in dev: `commander` 15.1.0. `@testing-library/jest-dom` 8 requires only `vitest >= 5 < 6`: 5.1.1 satisfies the peer and the setup stays `import "@testing-library/jest-dom/vitest"`. Still **excluded and frozen** are `@tauri-apps/cli` 2.12.4 (frozen `src-tauri`), `http-proxy-middleware` 4.2.1 (Tier 4, next commit), the server's `jsdom` 29.1.1 (production parser, Tier 5 hold) and `packageManager` `pnpm@12.21.0` (bump in a separate commit). Playwright 1.65.1 brings the `chromium-headless-shell` revision v1255: the browser is installed, no E2E run in the cohort (the full suite is the end-of-phase gate). `pnpm outdated -r` drops from 30 to 20 package-rows (dev 15 → 5), the production tree stays at 973 packages (`THIRD_PARTY_NOTICES.md` byte-identical, `docs/LICENSE_AUDIT.md` changes only the timestamp) and `pnpm audit --prod` stays at zero high. Verification: `pnpm check` (eslint 10.15.0, typescript-eslint 8.73.0, turbo 2.11.13, knip 6.48.0; `knip.json` allowlist unchanged), frontend suite (301 files, 2786 tests passed, 3 skipped), server (437 suites, 6717 passed, 3 skipped) and collector (23 suites, 256 passed), `npx playwright install chromium` (the `--with-deps` variant requires sudo and has no TTY on this host: the v1255 browser is installed, the system dependencies are the ones already present; CI uses `--with-deps`), `node scripts/generate-notices.cjs` idempotent after the commit, `node scripts/license-policy-check.cjs` and `pnpm audit --prod`.
- **The Tier 2 framework/frontend cohort moves in a single commit with the coupled bundler, and the frontend builds and does SSR without regressions (phase 253, plan 253-04, 2026-11-23)**. On the frontend: `@tanstack/react-query` 5.108.2, `@tanstack/charts` 1.5.0 (exact pin), `react-hook-form` 7.92.0, `@hookform/resolvers` 7.0.8, `react-resizable-panels` 4.24.1, `zustand` 5.1.0, `lucide-react` 1.77.0, `tailwind-merge` 3.7.1 and `recharts` 3.11.0; in dev: `@vitejs/plugin-react` 6.3.0, `@babel/core` 8.1.3, `@rolldown/plugin-babel` 0.3.1, `eslint-plugin-react-refresh` 0.5.8 and `@tanstack/devtools-vite` 0.8.7; on the widget, in dev: `postcss` 8.5.33 and `autoprefixer` 10.7.0. The bundler is coupled: `vite` 8.3.8 **exact** in the frontend (caret `^8.3.8` in the widget) declares `rolldown: ~1.2.18`, so the manifest declares `rolldown` `~1.2.18` and the lockfile stays on the 1.2.x line (resolved 1.2.19) — never 1.3.x, even if `pnpm outdated` proposes it as latest. `i18next` 26.7.2, `react-i18next` 17.1.13 and the TanStack trio (`@tanstack/react-start` 1.168.61, `@tanstack/react-router` 1.170.46, `@tanstack/router-plugin` 1.168.48) stay held and frozen, `minimumReleaseAgeExclude` is not widened and no target is taken from «latest». `pnpm outdated -r` drops from 46 to 30 package-rows, the production tree stays at 973 packages and `pnpm audit --prod` stays at zero high. Verification: `pnpm check`, frontend suite (301 files, 2786 tests passed, 3 skipped), `pnpm --filter @simmetric-chat/frontend build`, `smoke:build`, `node scripts/check-router-dedup.mjs`, `pnpm --filter @simmetric-chat/frontend airgap:check`, `node scripts/generate-notices.cjs` (idempotent), `node scripts/license-policy-check.cjs` and `pnpm audit --prod`.
- **The Tier 1 runtime cohort moves in a single commit and the runtime does not regress (phase 253, plan 253-03, 2026-11-23)**. On the server: `axios` 1.21.1, `dompurify` 3.5.0 (sensitive minor — a security release with behavior changes, with the three call sites on explicit configs), `express-rate-limit` 8.7.5, `pg-boss` 12.39.0, `ws` 8.23.0 (exact), `simple-git` 4.1.0, `puppeteer` 25.18.1, `stdnum` 1.17.4, `pdfjs-dist` 6.5.438, `nodemailer` 10.6.1 (exact), `@aws-sdk/client-s3` and `@aws-sdk/lib-storage` 3.1175.0 (exact pin of an aged version: the nightly train makes «latest» unusable), `dotenv` 18.0.10 (major 17→18, Prisma CLI-only surface), `@modelcontextprotocol/client` and `@modelcontextprotocol/server` 2.4.0 (exact, paired bump: `@modelcontextprotocol/core` dedupes to a single 2.4.0 and the `^2.4.0` peer of `@modelcontextprotocol/node` 2.1.2 is finally satisfied) and `@tavily/core` 1.1.0 (major 0.x→1); on the collector `@langchain/core` 1.5.0, `@zilliz/milvus2-sdk-node` 3.0.10 (air-gap: `telemetry: { enabled: false }` unchanged), `read-excel-file` 9.3.20, `youtube-transcript-plus` 2.0.5 and `axios` 1.21.1; on the widget `axios` 1.21.1, `dompurify` 3.5.0 and `express-rate-limit` 8.7.5; at the root `dotenv` 18.0.10. Tier 5 stays frozen (`undici` 7.30.2, the Prisma family 7.10.1, `jsdom` 29.1.1, server Milvus 2.6.17) and `minimumReleaseAgeExclude` is not widened. `pnpm outdated -r` drops from 68 to 47 package-rows, the production tree stays at 973 packages and `pnpm audit --prod` stays at zero high. Verification: `pnpm check`, server suite (437 suites, 6717 tests), collector (23 suites, 256 tests) and widget (33 suites, 512 tests), MCP suite (170), sanitizer/export (42), collector under `NETWORK_EGRESS_BLOCKED=1` (256), `milvusProvider` + `hfLocalEmbedding.airgap` (27), S3/MinIO arm run (60), `node scripts/generate-notices.cjs` byte-stable, `node scripts/license-policy-check.cjs` and `pnpm audit --prod` green.
- **In Settings → Providers every row of the model list exposes two checkboxes, OCR and Embedding, which persist `isOcr` / `isEmbedding` with only the changed field (quick 261108-m1j, 2026-11-08)**. The checkboxes reflect the stored value and write through the existing model update endpoint, sending exclusively the touched flag; when neither flag is active the row shows the «Linguaggio» badge, derived on every render and never stored. Without `provider:write`, or while a write on the row is in progress, the checkboxes stay visible but disabled. A server rejection — the 400 «not found on the Ollama server» and the availability-verification 504 are the realistic cases — puts the checkbox back to the previous state and shows the server message: a silent revert would be indistinguishable from a broken control. The old read-only Embedding/OCR badges disappear, so the row does not declare the same fact twice. Verification: `pnpm --filter @simmetric-chat/frontend i18n:check`, `provider-models.test.tsx`, typecheck and lint green.
- **Removed the `contact.custom` key from the widget's eight locales, and fixed the report that flagged live keys as unused (2026-11-08)**. The key was not read by any component: the contact card builds the label for the custom link from the text supplied by the operator (`contactConfig.customLabel`, with a fallback to the URL), not from a translated string. The reverse report in `packages/widget/scripts/i18n-check.cjs` flagged two, though: besides this one, also `chat.openLabel`, which is live (`ChatFab.tsx` uses it in a ternary together with `chat.closeLabel`, plus the tests). The cause was the recognizer: it looked for `t(` followed immediately by a string, so it did not see keys passed as a conditional argument. It now walks the entire call argument (balanced parentheses) and counts every literal containing a dot; the choice is declared in the comment — better to over-count than to suggest deleting a rendered key. Verification: the widget's `i18n-check` green on eight locales and the reverse report at 0.
- **The provider card and model row buttons show only the action, no longer the entity name (quick 261108-lke, 2026-11-08)**. In Settings → Providers the visible labels become «Imposta predefinito», «Aggiorna», «Modifica», «Elimina» on the provider card and «Imposta predefinito», «Rinomina», «Elimina» on the model rows; the provider/model name stays in the `aria-label`, which keeps identifying the row for assistive technologies, and the `setDefault` value now begins with the same visible action (WCAG 2.5.3 Label in Name). The confirmation dialog titles keep the entity name. The model list uses a shared three-column grid (name | badge | actions) via `subgrid`, so the columns align across rows, and the provider card adopts a single spacing token at 3 units. Verification: `pnpm --filter @simmetric-chat/frontend i18n:check`, `provider-models.test.tsx`, `providers-panel.test.tsx`, typecheck and lint green.

### Fixed
- **The collector parser pool is lintable again: the two timers of `acquireSlot` and `runParseInWorker` are declared `const` at the assignment point (phase 253, Step 0, 2026-11-23)**. `pnpm check` was red on `main` for two leftover `prefer-const` in `packages/collector/src/services/parserWorkerPool.ts` (lines 112 and 176): the timer was declared `let` and assigned only once. The declaration is now `const timer = setTimeout(...)` immediately after the closure that reads it — the closure reads it only when invoked, so there is no TDZ at runtime — with no behavior change: `done`, `settled` and `slotReleased` stay `let` because they are reassigned. The fix is isolated in a commit neutral with respect to the upgrade cohorts, so a later red is attributable to the cohort that introduces it. Verification: `npx eslint packages/collector/src/services/parserWorkerPool.ts` (0 errors), `pnpm --filter @simmetric-chat/collector test -- parseWorker` (9/9), `pnpm check` green.
- **The marketplace detail read returns `isInstalled` scoped to the active workspace, so an entry that is already installed shows «Disinstalla» instead of «Installa» (quick 261117-s7p, 2026-11-17)**. The server computes the flag with the same query as the list (`source="marketplace"` in the given workspace) and the detail request carries the `workspaceId` both in the URL and in the cache key, so a workspace change redoes the read. `workspaceId` is validated by a shared Zod schema and authorized before the query (owner, WorkspaceAccess or ProjectAccess; administrators pass): an unreadable workspace responds with an explicit 403, not a silent `isInstalled: false`. Verification: `marketplace.test.ts` (installed/not installed/no workspace, 403 and 400 on both reads) and `marketplace-detail-page.test.tsx` green.
- **Seven curated catalog endpoints now use their current `/mcp` URLs and `streamable-http` (quick 261117-s7p, 2026-11-17)**. Cloudflare Workers, Cloudflare Observability, Cloudflare Docs, Linear, Sentry, DeepWiki and Semgrep had remained on the old `/sse` paths; Notion is the only `sse` entry left and the catalog stays at 15 entries. Existing databases receive the fix on the next `prisma db seed`, which the Docker entrypoint runs on every start; on development hosts an explicit `pnpm db:seed` is required. Verification: `seedCatalog.test.ts` (pinning of the seven id/url/transport traits, 15 entries) green.
- **Changes to DLP patterns and widget origins reach every replica without waiting for the TTL (quick 261117-go2, 2026-11-17)**. `packages/server/src/services/cacheInvalidationBus.ts` introduces the single cross-instance invalidation bus: the writer first clears its own cache and publishes on the Redis channel `cache:invalidate` a payload that contains only the topic name, never data — a peer that receives it drops its cache and the next scan or request re-reads from Postgres, so caches cannot diverge on content, only on the time of the last read. The DLP patterns (`dlpPatternService`) and the union of widget origins (`widgetOriginAllowlistService`) are the first two consumers: a newly added pattern is applied and a removed origin is no longer allowed on all replicas immediately, while without `REDIS_URL` the behavior stays identical to today (local clearing is the whole mechanism) and the unchanged 5-minute and 60-second TTLs remain the fallback for a lost message. The handler registered on the bus is the private clearer, not the exported invalidator: a received message therefore cannot republish and trigger a loop among replicas. Pricing, the OCR catalog and the widget configuration cache remain limited by the TTL and are documented, with the per-cache freshness table, in `docs/SCALING.md` (which now lists nine Redis consumers). Verification: the bus and the two service suites, `dlpFilter`/`dlpScanAsync`/DLP/widget/cors routes, typecheck, lint, `pnpm check:docs` and `pnpm changelog:check` green.
- **The pg-boss job table self-heal now runs before start, and the queue state is visible in `/api/health` (2026-11-17)**. The service declared «run once per boot BEFORE any pg-boss work» but `index.ts` invoked it after `startJobQueue()`: `boss.start()` bootstraps its own queues against that table, so on the corruption the service exists for it started on a broken index, failed, and the boot latch — which does not retry — left the queue off; the repair then landed on a process that could not use it until restart. The order is now the declared one and `bootOrder.test.ts` pins it. The latch stays as it is, and that is correct: the boot path reaches `startJobQueue()` only after the Prisma connection guard (which exits with `process.exit(1)`), so a failure there is a persistent cause — corrupted schema, missing privileges — where a retry would repeat the same error; hot failures are covered by the pg-boss pool. What was missing was visibility: `GET /api/health` now exposes `checks.queue = { ok, state }` with `state` in `started` / `not-started` / `failed`, and `failed` degrades the payload with a `details` entry that names restart as the remedy (`not-started` is not a failure: it is the state of a process that has not run boot, like the tests). The HTTP status stays 200, so the container healthcheck (`wget --spider`) does not turn a queue failure into a restart loop. `docs/SCALING.md` §3 and §7.2 are rewritten on the three real cases. Verification: `bootOrder.test.ts` (103 tests), `health.test.ts` (4 cases), `jobQueue.test.ts` (3 cases on `getJobQueueState`), full server suite green (408 suites, 6139 tests passed), typecheck and lint without errors, `pnpm check:docs` and `pnpm changelog:check` green.
- **A widget's `allowedOrigins` list is now actually enforced end to end (quick 261117-fqz, 2026-11-17)**. Previously the check existed only on the internal mount and the browser never reached it: the path is browser → widget service → internal API, and the widget service sent no origin, so anyone who knew the widget id (public in the embed markup) could create a session and chat. Now the visitor's origin is derived from the `Referer` set by the browser on the iframe document request, is normalized and injected as `embedOrigin` into the widget block; the client echoes it as `X-Widget-Origin` on session creation, on the chat stream and on lead submission; the widget service forwards it on every internal call and the server compares it with the widget row in `widgetTenantContext`, responding 403 before a session exists (a denied iframe request responds 403 with an empty body). `null`, an empty value and the empty list `[]` remain unrestricted; for a widget with a configured list, instead, the routes that create a session or serve tenant data **deny** an origin that cannot be determined — suppressed referrer, opaque `Origin: null`, direct server-to-server call — and also deny on a malformed blob (unreadable JSON, non-array or no usable entry) until an admin fixes it, instead of silently widening access. The iframe document continues to be served in those same cases, so a suppressed referrer costs the conversation, not the page. The check stops unauthorized embeds that use the distributed loader and re-evaluates the list on every session creation, but it is not an authentication boundary against a script that talks directly to the widget service: that script can forge the `Referer` sent to the loader (an HMAC-signed origin proof would add nothing, because the ticket would be issued by the same unauthenticated loader GET). Admin previews request the document with `referrerPolicy="no-referrer"`, so they remain usable without inventing a bypass. Verification: server and widget suites (allow, deny, cannot-decide, malformed and casing on both sides), typecheck and lint, `pnpm changelog:check` and `pnpm check:docs` green.
- **Every control has a distinct accessible name per row (IN-04, 2026-11-08)**. The button that opens and closes the models and the Save/Cancel buttons of the rename repeated the same text on different cards and rows ("Mostra i modelli (1)" existed on every provider with a model; "Salva" on every row being edited), so screen readers and voice commands could not tell them apart. The accessible name is now built from the text **already rendered** plus the entity name (provider or model): since the visible part is a prefix of the accessible one by construction, the WCAG 2.5.3 rule holds in every language without new translation keys. Verification: `providers-panel.test.tsx` and `provider-models.test.tsx` (36/36) now look up the controls by full name, so a regression makes the query fail.
- **`postgresql-client` is installed in the runtime stage of `docker/Dockerfile.server`, so the backup works inside the image (quick 261108-mho, 2026-11-08)**. Previously `pg_dump` existed only on a development host: the backup launched from the container failed. The package is in the runtime stage (not only in the builder), so the binary is present in the shipped image. Verification: build of `docker/Dockerfile.server` and `pg_dump --version` responding inside the started container.
- **Removing the `permissions:` block from `pnpm-workspace.yaml` unblocks the build of every image (quick 261108-mho, 2026-11-08)**. pnpm 12 rejected that block and made the install fail in the Docker build; the guard comment in the file documents why it must stay out. Verification: `pnpm install --frozen-lockfile` and the image build jobs green.
- **`BackupLog.fileSize` goes from INTEGER to BIGINT with the additive migration `20261108080000_backup_log_file_size_bigint`, so backups over 2 GiB no longer fail (quick 261108-mho, 2026-11-08)**. The conversion is lossless and additive, recorded in the migration audit record. These three infrastructure fixes (the `postgresql-client` runtime, pnpm's `permissions:` block, the `fileSize` width) are outside the scope watched by `changelog:check` (`packages/*/src/**`): they are noted here because they are visible to the operator, not because the gate requires them. Verification: `pnpm audit:migrations` (additive) and a test backup over the 2 GiB threshold.
- **Logout actually revokes the token server-side, and reports the outcome instead of pretending success (quick 261108-i61, 2026-11-08)**. The *enforcement* part (`isTokenRevoked` in `authMiddleware` and in the two direct call sites of `verifyToken`) was already armed, but nobody ever wrote a revocation: `revokeToken` had remained a non-route-wired "reviewed-keep" from Phase 180, so in a Docker topology with `REDIS_URL` an already logged-out token stayed valid against the API until its `exp`. Now `POST /api/auth/logout` re-verifies the caller's same Bearer token, writes **its** `jti` with the **remaining** TTL (`exp - now`, not the 86400s default) and responds honestly: `200 { revoked: true }` when the write has landed, `200 { revoked: false, reason }` with `redis-unavailable` / `redis-error` / `no-jti` otherwise, and `401` only for an unauthenticated request. The `jti` comes exclusively from the verified token, never from the body. On the client `useLogout` calls the route **before** clearing the local state, runs it against a 3000 ms timeout and always clears token and query cache (success, network error, 401, 5xx or a request that never responds), so logout cannot be blocked by the network. Limit declared in docs: revocation takes effect **only** where Redis is configured; without Redis the token stays valid until `exp` and the response says so. Verification: `tokenRevocation.test.ts` + `auth.test.ts` (56/56, with the redis-present/absent/error/no-jti legs and the remaining TTL pinned), `use-auth.test.tsx` (6/6, with call order, rejection and timeout), server and frontend typecheck green.
- **The currency follows the interface language, not the machine locale (CI fix, 2026-11-07)**. `formatCurrencyAmount` used `Intl.NumberFormat(undefined, …)`, i.e. the runtime default locale: on an en-US runner an Italian UI rendered `€12.50` instead of `12,50`, and the three tests in `quota-panel.test.tsx` failed only in CI. The helper now accepts an optional `locale` and the two UI callers (`quota-panel.tsx`, `chat-cost-badge.tsx`) pass `i18n.language`, so amounts follow the language read by the user. Verification: full frontend suite green even with `LANG=en_US.UTF-8`, `tsc --noEmit` green and `quota-panel`/`currency` 13/13.
- **The frontend imports the plugin manifest parser from the source subpath, not from the CJS barrel (phase 243)**. `packages/frontend/src/lib/plugin-manifest.ts` used a value import from `@simmetric-chat/shared`; the barrel guard (phase 240 D-04a/D-08) flags it as a client graph violation. The value now comes from `@simmetric-chat/shared/schemas/plugin.schema`, while the types remain import-only from the barrel. Verification: `pnpm --filter @simmetric-chat/shared test -- loadEnv` (21/21) and `pnpm --filter @simmetric-chat/frontend typecheck` green.

### Security
- **The new production high on `effect` is closed by a same-major override and the production audit returns to zero high (phase 253, plan 253-02, 2026-11-23)**. `GHSA-7589-6fvf-x4pw` (ReDoS in `Schema.TemplateLiteral`, `effect <=3.22.0`, fixed `3.22.1`) entered through the production paths `prisma → @prisma/config → effect` and `@prisma/client → prisma → @prisma/config → effect`, because `@prisma/config@7.10.1` pins `effect` exactly to `3.20.0`. In `pnpm-workspace.yaml` the key `effect@3.20.0: 3.22.1` resolves that copy to the correct version — same major and same dependency shape (`fast-check ^3.23.1`, `@standard-schema/spec ^1.0.0`) — without touching `minimumReleaseAge`, its exclusions, the other overrides or the plugins' `link:`. The lockfile realigns a single resolution (`lockfileVersion: '9.0'` unchanged); the two legal artifacts stay at 973 production packages with only the version number updated. The same commit declares in `packages/frontend` the devDependency `@testing-library/dom` `^10.4.2` — a non-optional peer of `@testing-library/react` 16.3.3 and `@testing-library/jest-dom` 8.0.0, which with `autoInstallPeers: false` must be declared by the importer: without it, the lockfile re-resolution made all 301 frontend test files fail. It remains a devDependency, so the production tree does not change. Verification: `pnpm audit --prod --json` (1 high → 0) · `pnpm why effect` (a single 3.22.1 under `@prisma/config`) · `pnpm db:generate` · `pnpm --filter @simmetric-chat/server test:integration` (migrate deploy and seed with the override: 213 tests green; the only red is the pre-existing `wikiGraphStage` test on `searchVectorMulti`, unrelated and documented in `deferred-items.md`) · `node scripts/license-policy-check.cjs` and `node scripts/generate-notices.cjs` with no drift.
- **MCP probes resolve DNS only once and connect only to the validated IP: a record that changes between validation and connection can no longer hijack the request (quick 261117-smc, 2026-11-17)**. `createPinnedMcpProbeTarget` (`services/mcpProbe.ts`) replaces the old `assertSafeMcpProbeTarget`, which validated the URL and then discarded the result: `testMCPServerConnection` received the original name and the two transports resolved it again, so a resolver could answer with a public address during the check and with a private one at connect (DNS rebinding TOCTOU). Now validation goes through `assertSafeProbeUrl` once and its pinned IP feeds `createPinnedLookup` (`utils/ssrfGuard.ts`), a `lookup` for the `undici` Agent that ignores the received hostname and never consults `node:dns`: the second answer does not exist. The request keeps the original URL, so Host, SNI and certificate verification stay on the real name and the origin check of the SSE endpoint keeps working; only name resolution changes. The pinned fetch forces `redirect: "error"` **after** the spread of the caller's init, so neither the SDK's `same-origin` wrapper nor a transport can re-enable following: any 3xx fails closed before a second host is contacted. Each probe creates its own Agent and destroys it in `finally` (success, error and the 10-second branch, where `destroy()` aborts the request still in flight); a close error is only logged and cannot replace an already-sent response. Both routes (`POST /api/mcp-connections/:connectionId/test` and `POST /api/mcp-marketplace/:entryId/test`) pass the same fetch as the fourth argument of `testMCPServerConnection`, which forwards it to `connectWithFallback` and to `buildTransport` — the live path (`connectMCPServer`) and the `allowLoopback`/`allowPrivate` policy remain unchanged. In the same round, `urlFetcher` uses the same helper: its three-argument `lookup` produced `Invalid IP address: undefined` on Node 24+, so URL ingestion failed closed; no dependency, schema or migration changes. Verification: `mcpProbe.test.ts` (22 cases: single resolution with a private answer queued and never consulted, original URL and `redirect: "error"`, redirect that rejects, `destroy` called, unbracketed IPv6, legacy branch), `mcpClient.test.ts` (40), `mcpRoutes.test.ts` + `marketplace.test.ts` (122, including the pinned fourth argument and the closure), `urlFetcher.test.ts`, server typecheck and lint, `pnpm check:docs` and `pnpm changelog:check` green.
- **The two MCP probes share the same SSRF guard, and catalog reads authorize the workspace before revealing its installation state (quick 261117-s7p, 2026-11-17)**. `assertSafeMcpProbeTarget` (`services/mcpProbe.ts`) validates the URL before every outbound connection both for `POST /api/mcp-marketplace/:entryId/test` and for the pre-existing `POST /api/mcp-connections/:connectionId/test`: non-http(s) protocols, loopback, RFC1918, link-local, IPv6 ULA and cloud-metadata hosts are rejected with a generic 400, with no outbound call and without echoing the resolved address (which stays in the server log). `lastHealthError` is readable by every authenticated user through the two catalog reads, so the probe persists a generic reason there and leaves the transport detail in the logs only; every probe also records an `mcp_catalog.probe` audit event. Finally the reads' `workspaceId` is validated and authorized (see the entry under Fixed). Verification: `mcpProbe.test.ts` (loopback/RFC1918/metadata/protocol and redaction), the 400/403 cases in `marketplace.test.ts` and `mcpRoutes.test.ts`, full server suite (410 suites, 6202 tests) green.
- **PDF export can no longer inject markup through page titles, nor kill the process or leave an orphaned browser (2026-11-17)**. The title and slug of a wiki page were concatenated into the HTML **after** DOMPurify — which sees only the body — so a page titled `<img src=x onerror=…>` injected live markup into the document Chromium renders, i.e. into the only place where the service runs a browser without a sandbox. Both now go through a text and attribute escape. The page body is also sanitized with a profile that forbids `<style>` and the `style` attribute — markdown-it runs with `html: true` and DOMPurify's default allowlist keeps them, so a page could restyle or hide the entire exported document — and the generated document carries a `default-src 'none'` CSP as defense in depth behind the interception. In the same place: every `continue()`/`abort()` is awaited with a `.catch`, because a late rejection (request already resolved, page closed) would be an unhandled rejection and, with Node's default policy, would bring down the process; and the browser lifecycle lives in a `try/finally`, so an error in `setContent` or in `pdf` does not leave an orphaned Chromium on every failed export. The providers' `baseUrl` meanwhile gains a schema constraint: only `http`/`https`, because `z.string().url()` alone also accepts `ftp:`, `file:` and `javascript:` while the provider service passes that URL to an outbound HTTP client; the host, instead, stays trusted by choice (air-gap). Verification: `archiveExportService.test.ts` (12 cases, including hostile title, sanitizer profile, CSP and browser closure on failure), `providerSchema.test.ts` (5 cases), full server and shared suites green, typecheck and lint without errors.
- **URL ingestion and archive PDF export can no longer leave the network: the fetch goes through the pinned-IP SSRF guard and Chromium no longer loads any external subresource (quick 261117-h1p, 2026-11-17)**. `fetchUrlToMarkdown` keeps the HTTPS-only constraint and validates the URL once with `assertSafeProbeUrl({ allowLoopback: false })` before the retry loop: a rejection is final and the client receives a single generic message, because the raw reason — blocked range, metadata host, resolved IP or DNS error — would end up in `OcrJob.error` and be returned by the job routes. The request keeps pointing at the original URL and connects to the validated IP through an `https.Agent` whose `lookup` returns it: Host, SNI and certificate verification stay on the real name, so pinning does not degrade TLS nor leave a DNS record with TTL 0 the chance to change destination; the 30 s timeout, 10 MB cap, `maxRedirects: 0` and 2 retries are unchanged, and `proxy: false` closes the escape route of an environment proxy. PDF export enables request interception before `setContent` and lets only `data:` and `about:` through, aborting every other scheme: an `<img src>` of a wiki page can no longer make the server download an internal URL, external images disappear from the PDF while the text continues to be rendered. The providers' `baseUrl` instead stays trusted because it is admin-only (`provider:write`) and legitimately pointed at a LAN model server in an air-gap deployment; it is now documented on the schema field and in `docs/CONFIGURATION.md`. Verification: the ingestion, SSRF guard and export suites are green, server typecheck and lint, `pnpm changelog:check` and `pnpm check:docs` green.

### Breaking changes — operator action required
- **The two legacy inbound MCP routes disappear and `POST /api/mcp/mcp` remains the only transport: MCP clients must point at that route (phase 250, 2026-11-20)**. `GET /api/mcp/sse` and `POST /api/mcp/message` no longer exist — they respond 404 on the real router — and with them disappear the `sseSessions` kept in process memory, the session affinity that transport required from the load balancer and the `@modelcontextprotocol/server-legacy` dependency it needed (removed from the manifest and the lockfile, with its private versions `@modelcontextprotocol/core@2.4.0` and `content-type@1.0.5`). The inbound transport is now only `POST /api/mcp/mcp`, stateless Streamable HTTP: no `initialize` handshake, no `Mcp-Session-Id`, no server-side session state, JSON responses, and it must be addressed with `Accept: application/json, text/event-stream`. The operational action is to update the configuration of the MCP clients (IDEs and agents) that pointed at the removed routes; authentication remains unchanged (`MCP_API_KEY` Bearer, or a loopback-only fallback with a boot warning when it is absent), and the name and semantics of the key do not change. Verification: `node scripts/generate-notices.cjs` run twice with identical checksum and `docs/LICENSE_AUDIT.md` regenerated at 973 packages, `pnpm changelog:check` and `pnpm check:docs` green.

## [v0.33.2] — 2026-11-12

### Fixed
- **The `simmetric-chat-frontend` image builds again: the WASM binary is produced inside the build**. The `docker-images` job failed in `pnpm --filter frontend build` with «no .wasm found in packages/wasm-core/pkg — run `pnpm --filter @simmetric-chat/wasm-core wasm:build` first». `copy-wasm.mjs` is a hard gate by project choice (the loader has no fallback, Q6=b), but the `@simmetric-chat/wasm-core#build` cascade lives in `packages/frontend/turbo.json` while the Dockerfile builds with `pnpm --filter`, not with turbo: no stage produced the artifact. A dedicated stage builds it in the image and the builder copies it exactly where `copy-wasm.mjs` looks for it; `.dockerignore` keeps excluding `**/wasm-core/pkg`, so a host artifact cannot mask a broken build. Verification: `docker build -f docker/Dockerfile.frontend` green locally (1.5 MB artifact in `.output/public/wasm/`) and Release run 43222338122 green across all seven jobs.

## [v0.32.0] — 2026-11-07

### Added
- **The `ctx.registerSkill` seam exposes the core's builtin skill registry to a v3 plugin, and the `webstudio-` prefix is reserved (phase 18, D-277, 2026-11-06)**. `WebStudioPluginContext` gains `registerSkill(skill)` with the structural types `PluginSkillParams` / `PluginSkillResult` / `PluginSkillDefinition` (shared does not import the server types); `buildWebStudioPluginContext` forwards the definition to the module-level registry that `resolveSkillsForChat` reads, rejecting **before** touching it any name that does not start with `webstudio-`. `getSkillsForWorkspace` appends the reserved skills not already enabled, so a `webstudio-*` guide is visible to every workspace without modifying `enabledSkills`, which remains the gate for community builtins. `RESERVED_SLUG_PREFIXES = ["webstudio-"]` is the single shared constant and `createSkillSchema` applies it on custom skill creation, so a `webstudio-animation` slug cannot shadow the builtin; `RESERVED_SLUGS` stays at twelve values. Verification: shared build, server `tsc --noEmit`, `pluginSkillsSeam.test.ts` (5 cases), `webstudioLoader.test.ts` (ctx parity with the two v3 members) and `skillSchemas.test.ts` green.

### Changed
- **The native `TanStack Start + Nitro` frontend closes milestone v0.32: replaced tree, shared contract, plugin boundary, production SSR runtime and E2E/docs/Tauri closeout (phases 238-243)**. Phase 238 brings `packages/frontend` into the monorepo as `@simmetric-chat/frontend`; phase 240 makes `@simmetric-chat/shared` the only cross-package import, with a source alias guarded on the client graph; phase 241 delivers the TB-11 plugin boundary (catch-all, manifest registry, chunked surfaces); phase 242 ships the Nitro `node-server` SSR runtime behind non-root nginx with `/healthz`, a generated PWA manifest, base `/` and a `/sw.js` tombstone; phase 243 brings the Playwright specs back onto the new DOM with the shared origins, the `simmetric-language` key and the tracer as a contract guard, rewrites the docs on the topology actually shipped, freezes Tauri fail-loud and closes version **0.32.0**. Verification: repo gates green (lint, typecheck, knip, i18n, changelog, `check:docs`, boundary/tier, migration-safety, license-policy, air-gap), unit/component suites and the E2E specs green in Community CI, and build/SSR smoke tests that prove the served artifact.
- **The `@simmetric-chat/frontend` frontend is no longer skipped by the repo gates: the ten gates of phase 239 apply to it and pass on it (phase 239)**. ESLint loads a local flat config without Prettier (no `eslint-plugin-prettier`), `typecheck` is a package script (`tsc --noEmit`) and a turbo task, so `pnpm typecheck` actually orchestrates the frontend instead of silently skipping it; the i18n gate is plural-aware (base keys after stripping suffixes, `Intl.PluralRules` categories, literal and dynamic use) with a negative self-test `--self-test`; the SPDX `AGPL-3.0-or-later` sweep covers the `src/**` sources with the single exemption `routeTree.gen.ts`, is idempotent and records the SHA in `.git-blame-ignore-revs`; the tier boundary is classified per file with written rationale and a `pending-move.json` manifest consumable by phase 241 (never a blanket allowlist, zero stale entries); knip uses the new tree's real entries and declares the ui-only dependencies one by name; the anti-bloat tripwire counts the new test path with a dated recalibration, and the number lives **only** in `.github/workflows/ci.yml`, never repeated in the docs; the license artifacts are regenerated after the new dependencies and the Geist/Geist Mono fonts are self-hosted with an air-gap gate in two places (package suite and CI step). Verification: `pnpm lint`, `pnpm typecheck`, `pnpm knip`, `pnpm i18n:check`, `pnpm changelog:check` and `pnpm version:check` green, idempotent headers, tier and repo gates at zero violations, air-gap suite green.
- **`packages/frontend` is now the first-class package `@simmetric-chat/frontend` (phase 238)**: the nested git repository, `bun.lock`/`bunfig.toml` and the Prettier leftovers are archived/removed, the manifest carries identity, version and license consistent with the root, and the monorepo has a single lockfile. In the same replacement commit arrive the three authentication lifecycle surfaces (`/setup`, `/register`, `/reset-password`), `window.__APP_VERSION__` exposed by the client, the Nitro-for-preview configuration with the API/widget proxy registered before Nitro, the `@tanstack/react-router` anti-duplication gate (`scripts/check-router-dedup.mjs`, run in CI) and the `minimumReleaseAge: 1440` policy with justified exclusions. Verification: frontend typecheck, build and the entire vitest battery green, plus the license and version self-checks.

### Fixed
- **A failed document without chunks no longer disables the vector leg of the entire workspace (server functional audit, 2026-11-05)**. The query-time guard of `hybridSearch` compared the configured model with the `embeddingModel` of **every** non-deleted document, including failed ingests: a `status=failed` row without any `document_chunks` keeps the upload's default model and never produced vectors, but on its own it was enough to trigger `[hybrid] embedding model mismatch … vector leg skipped` and degrade search to FTS only for the whole workspace, permanently. The stored-model set is now built only on documents with at least one chunk (`chunks: { some: {} }`): the criterion is the presence of chunks, not `status`, because a failed ingest that still wrote chunks may also have written vectors and must keep counting. Verification: regression in `hybridSearch.test.ts` on the query filter (RED on the pre-fix code, GREEN after), full server suite 387/387 and typecheck green; on the live stack the affected workspace returns `source: "both"` results again (vectors + FTS) and the live archive wiki page was reindexed (33 vectors, query 200 with a relevant result).
- **The unconfigured cost tier catalog no longer makes the quota routes return 500 (server functional audit, 2026-11-05)**. `QUOTA_COST_TIERS` has the empty string as its **default**, which the shared `quotaTierCatalogSchema` accepts as the "nessun catalogo" sentinel; `getCostTierCatalog()` however ran `JSON.parse("")` without short-circuiting, so `GET /api/quota/tiers` and the tier branch of `PUT /api/quota/:userId` responded 500 (`Unexpected end of JSON input`) on **every** install that had never configured the catalog. The service now returns `{}` **before** the parse when the value is empty or whitespace-only, leaving unchanged the D-08 fail-open semantics of the rest of the function; the configured catalog continues to be validated by the schema as before. Verification: regression in `quotaRoutes.test.ts` (catalog unset → 200 `{tiers: []}`), RED on the pre-fix code and GREEN after, plus full server suite and live check on the docker stack (`GET /api/quota/tiers` → 200).
- **A malformed JSON body responds 400 `invalid_json`, no longer 500 `internal_error` (server functional audit, 2026-11-05)**. The error catch-all in `mountCatchAlls` had no branch for body-parser client errors: a truncated body (e.g. `POST /api/auth/login` with `{"username":`) fell into the 500 branch, logged "Unhandled error" with a stack and presented a caller error as a server fault. Now `entity.parse.failed` maps to the canonical 400 `{ error: { code: "invalid_json", message: "Invalid JSON body" } }` and `entity.too.large` to the 413 `payload_too_large`, without exposing internal messages; no other error class changes behavior. Verification: new `malformedJsonBody.test.ts` suite (RED pre-fix, GREEN post-fix) and a 400 response confirmed on the live stack as well.

## [v0.31.2] — 2026-10-31

### Added
- **Plugin navigation slot `admin.nav`: the plugin-owned page can have a menu entry without the core learning about SSO again (TB-11 follow-up step 6, quick 261026-shg, 2026-10-26)**. `FRONTEND_SLOTS` gains the **additive** member `admin.nav`, appended **after** `chat.message.below` so the six pre-existing members keep their position and neither `API_VERSION` (**stays 2**) nor any `acceptedApiVersions` list moves; `FrontendSlotProps["admin.nav"]` is `Record<string, never>` because the entry is **navigation only** — `PluginFrontendEntry` never mounts a nav slot's chunk, so there is nothing to pass it. The `routePath` `superRefine` rule becomes a single condition for the **two** slots that carry a route (`app.route` and `admin.nav`): the path is **mandatory and root-relative**, and the message names the actual slot (`slot "admin.nav" requires a root-relative routePath`) — react-router consumes it as a path, never as an origin. No new i18n key (the label comes from the plugin's `labels`), no server change: `pluginLoaderCore` derives its known slots from `FRONTEND_SLOTS`, so rebuilding `shared` is enough, and an old core discards only the nav entry while keeping the independent `app.route`. Verification: shared build + `pluginFrontendSchema` with the seven-slot order, the empty props record, the rejection of a missing/relative `routePath` and the lenient read that keeps the `admin.nav` entry alongside the others.
- **The plugin menu entry arrives in the rail and in the overlay without a core i18n key (quick 261026-shg, 2026-10-26)**. `useFrontendModules` exposes the **`adminNav`** partition — only the entries on the literal `admin.nav` slot, ordered with the same `bySlot` (increasing `order`, tie-break on `id`) — and without a manifest returns the **same** frozen empty list as the other partitions, so a Community build draws no plugin row and attempts no import. `buildNavGroups` mounts those entries in the **`system`** group, **between `eventLog` and `settings`**: namespaced id `plugin:<entry.id>` (never colliding with a core id), label resolved by **`resolvePluginLabel`**, icon from **`PLUGIN_ICONS`** (`Puzzle` fallback for an unknown id), keywords `labels.en` → resolved label, `path` = `routePath`; **no `locked` flag**, because the server has already filtered the entry by `permission`/`feature` and the client must not re-authorize. The two symbols are now exported from `PluginFrontendEntry` (single source, no duplicated map or chain). `NavEntry.labelKey` becomes **optional** and a resolved `label` is added: both surfaces render `entry.label ?? t(entry.labelKey ?? "")`, so a plugin entry **never goes through `t()`**, and in the overlay `navValue` receives the already-resolved label (the palette actions keep resolving their own key). `App` passes `adminNav` to both surfaces and `i18n` to the sidebar. **Zero core i18n keys** and **zero SSO knowledge** in the core: no string, no route, no dedicated branch — the eighth locale lives in the plugin's `labels`. Verification: frontend `PluginFrontendModules` (empty parity + ordered partition without leakage) · `AppSidebarNav` (rendered `SSO` label and click on `/sso`) · `AppNavOverlay` (rail + pane, click on `/sso`) · full frontend suite · typecheck · lint · knip · `i18n:check` · `changelog:check` · tier gate repo and assembled tree.
- **Two plugin slots with typed props: a unit can now live inside the widget form and below a chat message (step 1 of the TB-11 relocation / SaaS panels, quick 261026-q86, 2026-10-26)**. `FRONTEND_SLOTS` gains the two **additive** members `widget.form.section` and `chat.message.below`, and `FrontendSlotProps` becomes the per-slot contract: the four pre-existing slots stay on `Record<string, never>` (so the existing entries compile and render byte-identical, without props), while the two new ones name `FrontendWidgetFormSectionProps` (`{ widgetId, enabled? }` — widget identity and form editability) and `FrontendChatMessageProps` (`{ cost: FrontendChatCost | null }`). The chat payload carries **also `billedCost`** alongside `totalCost` and `currency`, because without it a panel would show the list price instead of the billed one when the SaaS markup froze a different amount; a `null` amount or currency stays `null` (N/A, never an invented zero), and `ChatMessage` normalizes `msg.metadata?.cost` — whose fields are optional — into exactly that shape before passing it. `PluginFrontendEntry` becomes generic over `slot` and receives `slotProps`: the props live **at render**, never in the `componentCache`, which is keyed by `moduleUrl` and shared, so two entries on the same chunk cannot inherit each other's props; `useFrontendModules` exposes `widgetFormSections` and `chatMessageSections` as groups typed on the literal slot, and without a manifest both are the **same** frozen empty list, so the Community build mounts nothing and attempts no import. The core panels `WidgetCostSection` and `ChatCostBadge` **stay mounted in this phase**: their removal is step 4. `API_VERSION` stays **2**, no `acceptedApiVersions` list moves, no new i18n key (the plugin provides the label), no new dependency/schema/migration/permission and no server change — the server-side manifest filter derives its known slots from the shared `FRONTEND_SLOTS`, so rebuilding `shared` is enough. Verification: shared build + `pluginFrontendSchema` 20/20 · frontend `PluginFrontendModules` with the empty-path parity, the partitioning of the two new groups and the four props cases (widget identity, cost slice, legacy entry without props, distinct props on a single cached component) · typecheck · lint · `changelog:check`.
- **Host-served ESM runtime for plugins (TB-05 host part, quick 261026-pbe, 2026-10-26)**. The frontend now exposes **four stable same-origin ESM modules** that a plugin build can point at in place of `react`, `react/jsx-runtime`, `react-dom` and `react-dom/client`: `/plugin-runtime/react.js` (the entire React named surface plus the default binding with the namespace and the `RUNTIME_VERSION` constant in the form `react@MAJOR.MINOR.PATCH`), `/plugin-runtime/jsx-runtime.js` (`jsx`, `jsxs`, `Fragment`), `/plugin-runtime/react-dom.js` (`createPortal`, `flushSync`) and `/plugin-runtime/react-dom-client.js` (`createRoot`, `hydrateRoot`). The property that matters is the **single React copy**: the four sources are **additional entry points of the same build** that produces `index.html`, not a second build, so Rolldown hoists React into the single shared chunk the application already imports; the browser module registry deduplicates by identical same-origin URL, so a plugin chunk loaded with a native `import()` receives the host instance — a second React bundle would produce `Invalid hook call` and a divergent reconciler. A separate library-mode build, two copies, `window` globals and an import map are rejected with the concrete failure in the private design note. In **dev** the same parity is a `configureServer` middleware registered before Vite's transform: `/plugin-runtime/<name>.js` is rewritten to `/src/plugin-runtime/<name>.ts` (query string preserved) and every other URL stays intact, so plugins and the app share the same optimized React dep; for `vite build` the middleware does not exist. **Versioning** is explicit and at zero cost: stable, unhashed paths because a plugin hardcodes them, `RUNTIME_VERSION` as a machine-readable pin, the plugin build declares the compiled React major and a mismatch is rejected in the plugin-side task with the existing rule of degrading to absence; the facades live **outside `/assets/`**, so the one-year nginx `public, immutable` rule does not freeze them and they revalidate like `index.html`. **Community** parity is constructive: the app does not import the runtime anywhere, so `index.html`, the entry graph, the preload list and the rail/route table stay identical — the build gains only four output files. No new dependency, no change to schema/migrations/permissions, `API_VERSION` stays **2**, `acceptedApiVersions` does not move, no CDN and no external origin. Verification: shared build · frontend typecheck · `vite build` with the four artifacts · ESM import under Node with the expected surface and `RUNTIME_VERSION` `react@19.2.8` · **a single** React core sourcemap in `dist/assets` and `plugin-runtime/react.js` pointing at that chunk · lint · knip · tier gate (932 files, no entry added).
- **Plugin cache invalidation seam (TB-03 part 2a): a pricing change no longer stays invisible for up to five minutes (2026-10-26)**. `PluginContext` gains the **optional and additive** member `registerBilledMarkupInvalidator(fn: () => void)`: a plugin registers a zero-argument callback that the core invokes **after a successful admin PUT**, alongside the invalidation the service already performs itself. The new registry (`billedMarkupInvalidatorRegistry.ts`) is a **`Set` of function identities**, not a slot: several loaders can own their own cache, a last-wins registration would silently lose one, and a loader's teardown deletes **exactly** the function it registered — the identity-based `delete` IS the ownership guard, so a stopped loader cannot remove a more recent registration and a double shutdown is a no-op. On an **empty** set the invalidator returns **immediately**: zero calls and zero log lines, which is what makes Community parity a constructive property — the PUT's response, status (including the 402 behind the license gate) and side effects stay byte-identical. With at least one callback registered the core cache is cleared as always **and** the plugin cache (currently a 5-minute TTL) sees the new configuration on the next stamp; a callback that **throws** is contained one at a time with **a single warn** (the message only, never config values, principal, path or stack) while the others continue, so the PUT stays 200 with the row saved. The call sits strictly **after** the save: zod 400, license 402 and non-admin 403 never invoke a registered callback. `API_VERSION` stays **2**, no `acceptedApiVersions` moves, no new dependency/schema/migration/permission and **no** allowlist entry added to the tier gate (the new file is clean by both path and token). Verification: shared build · registry 9/9 + loader 5/5 + `saasPricingRoutes` 13/13 (the seven existing arms unchanged, plus Community parity, fan-out with core cache re-read, contained throw and 400/402/403) + `billedCostStamperLoader` 6/6 and `saasMarkup` 15/15 (no regression in the TB-02 slot) · typecheck · lint (0 errors) · knip · `changelog:check` · tier gate (932 files, 98 allowlist) · repo gate (1744 files) · 15/15 script self-tests.
- **Billing stamp IoC slot (TB-02): the core stops owning the markup call point and delegates it to a plugin, without losing a cent in the meantime (2026-10-26)**. `PluginContext` gains the **optional and additive** member `registerBilledCostStamper(fn)` with its `BilledCostStamper` interface, whose signature is deliberately **structural** (`cost: { toString(): string } | null` → `{ billedCost?: … }`, synchronous or asynchronous) because `shared` cannot import `@prisma/client` (zero-dependency rule): the private implementation types its own stamper on its own `Decimal` and the core seam bridges the boundary. The **six** ledger write points — the orchestrator's two finalizers (normal and streaming run) and the four settles of `costQuotaService` — no longer import the markup engine: they resolve `resolveBilledCostStamper()` **per run/write**, never a reference captured at load, so a registration or a teardown takes effect from the next run. On an **empty** slot the resolver returns **the `stampBilledOnUsageData` function itself** (identity pinned by a test), so parity is by construction: in Community `billedCost` stays absent, no read of `saasMarkupConfig` starts and no log line is emitted; on a **licensed install without plugins** the fallback stamps exactly the same `Decimal`s as before (0.02125 at 50% + 0.01 on 0.0075 — the value already pinned in `saasMarkup.test.ts`). With a **registered** stamper its value is what ends up both on the ledger row and on the result's `cost.billedCost` (including in the streaming payload), and the core config is not even consulted; a stamper that **throws** (or resolves `nullish`) is contained in the resolver with **a single warn** — the error message only, never the amount, the principal or a stack — and degrades to the core fallback, so the finalizers' unguarded `finally` never skips the settle block. The loader's teardown clears the slot **only if it still owns it** (`getBilledCostStamper() === registries.billedCostStamper`), so a stopped loader cannot delete a more recent registration nor leave a stale closure; the `billedCostStamper` field of `PluginRegistries` is **optional**, so the partial literals of the existing tests stay valid. `API_VERSION` stays **2**, `acceptedApiVersions` does not move, no new dependency/schema/migration/permission. The tier gate **tightens**: the two allowlist entries of `orchestrator.ts` and `costQuotaService.ts` disappear (those files no longer carry any `saas` token) and **a single one** enters, with rationale, for `billedCostStamperRegistry.ts` (the slot that owns the fallback until TB-03). Verification: shared build · registry 9/9 + loader 6/6 + `orchestrator.billedCost` 7/7 (the two licensed-today arms unchanged, plus precedence and run-level fail-open) + `costQuotaService` 32/32 + `pluginFrontendRegistry`/`bootOrder`/`saasLoader`/`enterpriseLoader` green (**194/194**) · typecheck · lint (0 errors) · knip · `changelog:check` · tier gate (931 files, 98 allowlist) · repo gate (1740 files) · 15/15 script self-tests.
- **Plugin UI delivery seam (TB-05): a plugin can declare panels, routes and toolbar without code in the AGPL tree (2026-10-26)**. `PluginContext` gains two **optional and additive** members — `registerFrontendModule(entry)` (registers a UI unit in the owner loader's registry and returns a disposer; a duplicate id in the same plugin replaces, across plugins the first wins with a warn; ascending `order` order with a tie-break on `id`) and `mountPluginAssets(prefix, dir)` (only `/api/plugin-assets/<namespace>`, existing directory) — so `acceptedApiVersions` stays `[3]` and `API_VERSION` stays `2`: a plugin that does not use them compiles and loads unchanged. The existing modules response gains an **optional** `frontend` block (`seamVersion: 1`, `assetsBase`, `modules`) filtered **per request server-side** by permission and feature, absent when nothing survives or no plugin has registered UI: the Community response stays byte-identical (no key, no route, no extra request). Assets are same-origin and authenticated by a signed HttpOnly cookie with path `/api/plugin-assets` issued together with the authenticated manifest response (the Bearer remains the fallback; never a token in the query string); the route rejects `..`/percent-encoded traversal and NUL with 404, serves only inside the registered directory and uses only private headers (`private, max-age=300`, `nosniff`). The frontend consumes the single existing fetch, inserts the sections after `slotParent` (or at the end), imports each lazy module once with an error boundary (rejected import → entry removed), resolves the label with i18n key → `labels[locale]` → `labels.en` → id, and introduces no new core strings. Verification: shared build + pluginFrontendSchema 16/16 · server pluginFrontendRegistry 11/11 + pluginFrontendManifest/pluginAssetRoute 12/12 + pluginAuthBoundary/interactionMatrix + enterpriseModulesGuard/pluginPublicRoutesRegression green · frontend PluginFrontendModules 11/11 + EnterpriseModules green · typecheck/knip/i18n/changelog and tier/repo gates green. Delivery is now proven **end-to-end**: a fake plugin injected into the real boot via a `tsx -r` preload serves the filtered manifest with the two entries, the signed cookie and the chunk (200 with the cookie alone, 401 without a credential), a plugin that mounts the modules route but registers no UI keeps the exact original body without the `frontend` key or an asset route, and a boot without plugins exposes neither; in Chromium (Vite preview proxied to the injected server) the rail lists the declared label, the imported module runs both on the group page and on the section page, and the `app.route` route renders the same same-origin chunk, while the build without the plugin has exactly one menu entry fewer, does not name the plugin and redirects its route without executing the module. The render defect found during planning — `subShow(id)` resolves on the server payload `settingsSubSections`, which cannot contain a plugin id, so the section was discarded by menu, group page and section page — is closed by the `pluginOwned` flag (set ONLY by `makePluginSection`, never by core descriptors) because the manifest is already filtered per caller server-side and the client must not re-authorize: the permission gate remains the server. Three component tests (rail, group, section) fail without the bypass and stay green with it, and the existing SettingsPage suite keeps pinning that a denied core section stays invisible.
- **Web Studio has an explicit tier gate, no longer just the presence of the package (2026-10-26)**. The Web Studio fragment stays on `main` by documented decision, but so far the only thing preventing its loading in Community was the loader's `MODULE_NOT_FOUND`: the tier was implicit and not reviewable. Now `FEATURE_FLAGS` has **16** entries with `web_studio_enabled` (Community `false`, Enterprise `true`; licenses issued without the flag inherit the tier default through the `tierFeatures` overlay, like `saas_pricing_markup` and `max_users`). `loadWebStudioPlugin()` reads the flag with the canonical helper `isFeatureEnabled` — that is, the cached verified license, never `process.env` — **before** touching the resolver: with the flag off it logs an informational tier message (distinct from the shared loader's no-op «Community build — no …») and returns, without resolve, load, register or `process.exit(1)`. With the flag on the shared machine is byte-identical: Community no-op on `MODULE_NOT_FOUND`, fail-loud on a broken install / `apiVersion` different from 3 / register that throws, and the upgrade route stays in the owner loader's bundle. The read cannot throw at boot because `initLicense()` precedes the loader (pinned by `bootOrder.test.ts`). At the same time `docs/REPO_BOUNDARIES.md` fills the two missing rows (SaaS pricing markup and Web Studio surface) and records the by-design decision, with the line count aligned to the live table. Verification: shared build + featureFlags 6/6 · webstudioLoader 10/10 + bootOrder 98/98 · tier-boundary gate green.

### Changed
- **The user menu opened from the name/avatar at the bottom of the sidebar is a SINGLE column at every width (quick 261030-i96, 2026-10-30)**. `UserMenuDialog` loses the `isMobile` branch with the Sheet drawer and the two-panel desktop row: what remains is a single `div` with `role="menu"` and accessible name `topbar.userMenu`, which scrolls top to bottom through account (avatar/initials, name, username, role badge) → divider → Language → Theme → Settings → divider → license/version footer → Log out. Language and Theme become disclosure rows: the click opens the list **directly below its own row**, rendered as a sibling `div` with `role="group"` and `aria-label` because a `button` cannot contain block content; `aria-expanded` flips on the row, `aria-controls` points to the list's stable id and the arrow rotates 90°. The state is a single `openSection` (`"language" | "theme" | null`), so opening one section closes the other and the menu does not grow without bound. The window shrinks from 560 to 400 px — the second panel no longer exists — and the column scrolls internally with `max-h-[min(80vh,640px)]`, so the list of eight languages does not push «Esci» off screen. The behaviors remain those of before: `i18n.changeLanguage`, `setTheme`, `goSettings()` (closes and navigates to `/settings`), `signOut()` (closes and calls `onLogout`), the section reset on open, `APP_VERSION` and the license/version footer; `user-dropdown.openMenu`, `user-dropdown.closeMenu` and `common.back` are no longer referenced but stay in the eight locales, because the checker only requires that the keys used exist in `en`. **No i18n key added, removed or renamed and no new dependency**: only CSS and classes that already exist. Verification: `UserMenuDialog` 8/8 (single-column order, inline expansion with active marker, language selection, theme expansion and application, accordion exclusivity, settings navigation, sign out, license/version footer) · typecheck · lint · `i18n:check` · `knip` · `changelog:check` · `check:docs`.
- **On mobile a click or a tap on the right area closes the expanded sidebar (quick 261030-fast, 2026-10-30)**. `App` mounts a catcher (`<button>` with `absolute inset-0 z-30 bg-black/20`) above the main content **only** when `useIsMobile()` is true and `sidebarOpen` is active: click or tap call `setSidebarOpen(false)`. The scrim lives INSIDE the content container — which is now `relative` — so it never covers the sidebar (on the left, `relative z-10`) and does not intercept its buttons; the desktop is intact because `isMobile` is false above 768 px. The `aria-label` reuses `nav.closeMenu`, already present in the eight locales and so far unreferenced: **no new i18n key** and strict parity unchanged. Verification: `AppSidebar` + `AppNavOverlay` 33/33 · typecheck · lint.
- **The project/workspace selectors of the navigation dialog sit on a single row (follow-up quick 261030-hoc, 2026-10-30)**. The container of the two `SidebarDropdown`s is no longer a column (`flex flex-col`) but `grid grid-cols-1 sm:grid-cols-2`: above 640 px project and workspace are side by side, below they stack again. Each `SidebarDropdown` already draws its own `border-b border-input/60`, so the grid stretches the two cells to the same height and the two borders form a single hairline above the list; the component shared with the sidebar was not touched. No i18n key, no change to the mobile body (`commandBody`) or to the dialog width. Verification: `AppNavOverlay` 22/22 · typecheck · lint.
- **The navigation dialog is a SINGLE full-width area, with the entries scrolling in columns (quick 261030-hoc, 2026-10-30)**. `AppNavOverlay` — the surface that opens from the Menu in the sidebar footer and from Cmd/Ctrl+/ — loses the right panel that duplicated the active group: what remains is the two project/workspace selectors stacked full width, the divider rule `mx-2 h-px bg-border` and **a single** `CommandList` (`max-h-[min(45vh,440px)]!`, because the primitive carries `max-h-72`). Each group keeps its own `heading`: cmdk renders it as a full-width row **before** its `div[cmdk-group-items]`, and inside that a simple wrapper `grid grid-cols-2 gap-0.5 lg:grid-cols-3` makes the entries scroll in **2 columns** below 1024 px and **3** from there up — including for the group of primary actions. The entries stay `CommandItem` (role option) with `min-w-0` and `truncate` label, so the native type-to-filter filter keeps hiding individual entries and the grid is only layout; `value`, `onSelect`, `onMouseEnter`/`onFocus` (chunk preload) and the active path highlight, the icons and the `LockBadge`s are unchanged. `paneGroup`/`defaultPane`/`activeGroup`, the `ChevronRight` import and the entire pane (including the `<button>` rows) disappear, while the mobile body of the bottom sheet (`commandBody`) is **byte-identical**: same single-column list, same groups, same force-mounted selectors. The `CommandDialog` width stays 880 px (the grid is what justifies it), `command.tsx` is not touched, **no i18n key** is added and the eight locales remain at parity. Verification: full frontend suite (`AppNavOverlay` rewritten: single occurrences per entry, one heading per group, the grid wrapper on the items container, exactly 3 locks) · typecheck · lint · `i18n:check` · `knip` · `changelog:check` · `check:docs`.
- **The Menu button at the bottom of the sidebar opens the navigation dialog, no longer an inline menu (quick 261030-h6s, 2026-10-30)**. The control just above the user block — at every breakpoint — now calls `onOpenMenu`, which `App` wires to `setNavOverlayOpen(true)`: it opens **the same** surface as Cmd/Ctrl+/ (`AppNavOverlay`), so navigation has a single source of content and a single dialog. `AppSidebarProps` loses the `onMenuOpenChange`/`menuOpen`/`nav` trio and gains the **one-way action** `onOpenMenu`: the button no longer has an open/closed state, always renders the `Menu` icon (never `X`), uses `nav.openMenu` for `aria-label` and `title` and `nav.menu` as the visible label, and no longer emits `aria-expanded`. With it disappear the inline region `{menuOpen && nav}`, the R-7 effect that forced the rail to expand and the menu cleanup in the header collapse toggle: pressing Menu with the rail at 60 px opens the overlay **without** changing `sidebarOpen`, which remains governed only by the header toggle. `components/sidebar/AppSidebarNav.tsx` and its suite **no longer exist** — they were imported only by `App.tsx` and by the test itself, and the repo's dead-code gate demands deletion, not an allowlist entry; `navModel`, `SidebarDropdown` and `AppNavOverlay` stay intact. `App.tsx` no longer holds `sidebarMenuOpen`, the three inline menu callbacks, the now-unused `i18n` binding or the component import, while `effectiveMenuSections`, `sidebarProjects`, `sidebarWorkspaces`, `workspaceSelectDisabled` and `pluginAdminNav` stay alive because the overlay consumes them. No i18n key added or removed: `nav.closeMenu` stays in the eight locales even though it is no longer referenced, because `i18n-usage-check.cjs` checks only the existence of the keys used in the code (removing it from eight files would be churn with no effect for the user). Verification: full frontend suite with the four test files updated to `onOpenMenu` and the button's four arms (single click, `nav.openMenu`/`nav.menu` label, icon-only rail without expansion, no force-expand at mount) · typecheck · lint · `i18n:check` · `knip` (proof that the deleted pair leaves no orphans) · `changelog:check` · `check:docs`.
- **The AGPL core also loses the SSO page: `/sso` is no longer a core route, so the plugin panel is no longer shadowed (TB-11 step 6, quick 261026-s7b, 2026-10-26)**. `SsoSettingsPanel.tsx` and its suite **no longer exist**, together with the module `lazy()`, the `<Route path="/sso">` block with its double gate (`isAdmin` + `enterpriseInstalled && tier === "enterprise"`), the `sso` entry of `buildNavGroups` and the `/sso` branch of the mobile breadcrumb. The client layer drops to only the two hooks the login page needs — `useSsoStatus` and `useLdapLogin` — while `useSsoConfig`, `useSaveSsoConfig`, `useScimBearerToken`, `useTestScim`, `useTestLdapConnection`, `useLdapMap`, `usePutLdapMap` and their types go with the panel; `queryKeys.sso` keeps only `status`. **Consequence in Community**: the page does not exist, `/sso` falls on the already-present catch-all (`<Route path="*" element={<Navigate to="/" />} />`) and **no `UpgradePrompt` survives** for that path. **With the plugin installed** its single `app.route` entry `/sso` wins (concrete path above the catch-all, no core route preceding it), filtered server-side by `admin:settings` and `sso_enabled` — **no file of the sibling repo was touched**. The panel today declares only `app.route` and no rail entry, so for an enterprise admin the page is reachable via URL: registering a plugin-owned rail entry is a **named follow-up of the sibling repo**, outside this step. The eight locales lose the five orphaned families (the entire `sso.*` at 33 leaves, `breadcrumb.sso`, `sidebar.sso`, the entire `settings.sso.ldap`, `upgrade.featureLabels.sso_enabled`) with strict parity preserved, and `settings.sso.ldap` leaves the `--namespaces=` list of `i18n:check`; the SSO/LDAP arms of the login page, the plugin's `/api/sso/*` server routes and the `/logs` route with its `UpgradePrompt` stay intact. The tier gate **tightens**: the stale entry of the deleted panel disappears and the rationale in `App.tsx` names only the surviving `audit_log_immutable` arm. The shared types `SsoConfigResponse`/`SaveSsoConfigInput` stay in the contract (the plugin's `services/ssoService.ts` imports them) and are only tagged `@enterpriseConsumed` for knip — **no contract change**. `docs/REPO_BOUNDARIES.md` closes the TB-11 row as complete. No new permission/schema/migration/dependency and **no** `git push`. Verification: `db:generate` · shared build · `i18n:check` on the 8 locales · full frontend suite · typecheck · lint · knip · `changelog:check` · repo gate · tier gate + self-test (zero stale entries) · the server's `pluginFrontendManifest` (the two manifest filters).
- **The AGPL core loses the SaaS pricing panel: the tier is decided on the real gate, not on proximity to SaaS (TB-11 step 4, quick 261026-rgt, 2026-10-26)**. `SaasPricingPanel.tsx` and its suite **no longer exist**: it was the only one of the three cost surfaces truly licensed (`useFeature("saas_pricing_markup")` + `UpgradePrompt`), hence the only real tier boundary, and now it is provided by the plugin's `saas-pricing-markup` unit — which already declares `labels` for all eight locales, so the rail entry stays translated without the core key. The registry drops to **39 sections** and the entry disappears from `SECTION_ORDER`; with it go the keys left orphaned in all eight locales (the entire `saasPricing.*` object, the seven `settings.quotaRollup.*` and `settings.subSections.saasPricing`) and `settings.quotaRollup` leaves the `--namespaces=` list of `i18n:check`. **`WidgetCostPanel`/`WidgetCostSection` and `ChatCostBadge` stay in core**: they have no gate (admin for the first, every assistant message for the second) and show real ledger costs, so removing them would have been removing AGPL functionality; the two additive mounts `widget.form.section` / `chat.message.below` from step 1 also stay, serving the plugin's dormant units. The plugin entry that still names `saasPricing` as `slotParent` is not lost: `mergePluginSections` appends it at the end of advanced when the parent does not exist, and a core test pins that fallback. `docs/REPO_BOUNDARIES.md` closes the TB-04 row. No new dependency/schema/migration/permission, zero i18n keys added and **no** `git push`. Verification: `settingsMenuParity` (39 sections) · `apiPathDoublePrefix` (two call sites) · `PluginFrontendModules` (fallback on the vanished parent) · `i18n:check` green on the 8 locales · tier gate (937 files, 93 allowlist, no stale entry) · typecheck · lint · knip.
- **The SaaS pricing surface belongs to the plugin, and the core keeps only the fallback: a license without the plugin receives an explicit 501 instead of a silent 404 (TB-04 part 2, 2026-10-26)**. The core router `routes/saasPricing.ts`, the service `services/saasMarkupService.ts` and the seam `services/billedMarkupInvalidatorRegistry.ts` **no longer exist**: with part 1 already delivered in the sibling repo, the plugin's mount on the same `/api/system/saas-pricing` prefix (same paths, same payloads) is now the one that answers, because `createApp()` no longer registers anything there. The fallback lives **inside `mountCatchAlls`**, which the boot sequence calls **after every loader**: a plugin that mounts at the prefix registers first and **shadows** it — the registration order IS the entire mechanism, and a test proves it by registering a sentinel route before `mountCatchAlls` and verifying that it wins (200 with its own body). Without the plugin the prefix still answers: in **Community** the 402 is **byte-identical** to before, because the fallback reuses the same `requireFeature` middleware and the same historical chain `auth → tenant → requireFeature("saas_pricing_markup") → requireAdmin` (the test asserts the entire three-key body with `toEqual`, so any drift in text, feature or tier fails); with the feature **licensed but without the plugin** every method and every sub-path receives **HTTP 501** `{ error: "SaaS pricing is provided by the plugin", feature: "saas_pricing_markup", code: "plugin_required" }`, and only after auth, tenant, license and admin have all passed. The **intended** consequence is stated: a licensed deployment without the plugin **loses the admin pricing surface**; Community and licensed-with-plugin are unchanged, and the frontend panel `SaasPricingPanel` keeps calling the same paths showing its generic copy of failed loading when the license is active and the plugin is missing (no frontend change here). The contract **withdraws coherently**: the `PluginContext.registerBilledMarkupInvalidator` member leaves the shared schema and with it the loader's forward, the field on `PluginRegistries`, the four default bundles and the teardown drain; the member was **optional** and the SaaS plugin guards the registration call, so **no plugin build breaks** — cleaning up one line in the sibling remains a **named follow-up outside this repo** (otherwise the plugin keeps logging its "seam unavailable" line at every boot). The tier gate **tightens** by two entries, those of the two deleted files: 95 allowlist on 932 files, no other entry or pattern touched, and the self-test stays green (stale-entry included). `API_VERSION` stays **2**, no `acceptedApiVersions` moves, no new dependency/schema/migration/permission and **no** `git push`. Verification: shared build · `saasPricingSurfaceStub` 4/4 (402 parity on GET/PUT/summary, 501 on the three plus an unknown sub-path, plugin shadowing) · plugin contract suite **201/201 on 9 unit suites** (`e2eHelpersGate`, `enterpriseLoader`, `saasLoader`, `webstudioLoader`, `managedLoader`, `bootOrder`, `billedCostStamperRegistry`, `billedCostStamperLoader`, `pluginRoutes`) · typecheck · lint (0 errors) · knip · `changelog:check` · tier gate + self-test · repo gate (1738 files).
- **The billed cost stamp is now the plugin's, and the core stops owning its formula (TB-03 part 3): a license without the plugin no longer stamps `billedCost` — this is the deliberate behavior change of the chain (2026-10-26)**. `stampBilledOnUsageData` leaves `saasMarkupService.ts` and the `billing-stamp` slot no longer has a core fallback: with the slot empty `resolveBilledCostStamper()` returns a single **module-level no-op** that resolves `{}`, so the six ledger write sites and the run result carry **no** `billedCost` (the row has exactly the Community shape: no read of `saasMarkupConfig`, no log line). The intended consequence is that a **licensed deployment without the plugin** stops stamping, because the formula now comes from the plugin; **Community is unchanged** (the flag is off and it never stamped) and **licensed-with-plugin is unchanged** (the registered value wins both on the row and on `cost.billedCost`, even in the streaming payload, and the core config is not even consulted). A stamper that **throws** or resolves `undefined`/`null` stays contained with **a single warn** — only the error message, never the amount or a stack — and now degrades to **no stamp** instead of a core formula, while the finalizer's unguarded `finally` still writes the row. Stay in core, because the admin route still uses them, the configuration CRUD (`getSaasMarkupConfig`, `updateSaasMarkupConfig`, `invalidateMarkupCache`), the pure formula `applyBilledMarkup` and the aggregate `summarizeSaasPricing` (move in TB-04). The tier gate **tightens** again: the allowlist entry of `billedCostStamperRegistry.ts` disappears (the file no longer imports the markup service and carries no tier token) while `saasMarkupService.ts` stays allowlisted by path with a rewritten rationale — config + pure math + summary, not a stamp engine. `API_VERSION` stays **2**, no `acceptedApiVersions` moves, no new dependency/schema/migration/permission. Verification: shared build · 7 targeted suites **85/85** (`saasMarkup` 12, `billedCostStamperRegistry` 9, `billedCostStamperLoader` 6, `orchestrator.billedCost` 7, `costQuotaService` 32, `saasPricingRoutes` 13, `costRoutes` 6) · server typecheck · lint (0 errors) · knip · `changelog:check` · tier gate (933 files, 97 allowlist) · repo gate (1744 files) · 15/15 self-test of the scripts.

### Security
- **The production surface goes from 2 critical and 28 high to zero critical and zero high (quick 261031-rvn, 2026-10-31)**. The eight families of bumps already written by hand in the manifests — `zod` ^4.6.7, `multer` ^2.5.0, `dompurify` ^3.4.17, `markdown-it` ^14.3.3, `vite` ^8.3.5, `sharp` ^0.35.5, `undici` ^7.30.1, `ollama` ^0.6.4 (with the server realigned to the collector) — had never been installed: `pnpm-lock.yaml` had not been regenerated, so the tree in use still contained the vulnerable versions and the manifest told a story the lockfile did not confirm. The first step was `pnpm install` with `--frozen-lockfile` verification, then the transitive remediation that the direct bumps did not reach: `express` ^5.3.0 (closes the critical `proxy-addr` 1241210) with `body-parser` forced to 2.4.0 (1243074), Prisma 7.10.1 (`deepmerge-ts` 8.x, 1145093; `mysql2` 3.22+, 1153173), `puppeteer` 25.16.0 (`chromium-bidi` on zod 4, 1243066), `@huggingface/transformers` 4.3.2 (`onnxruntime-node` 1.30 → `adm-zip` 0.6.1, 1123686/1239030/1240032/1240034/1240066), `@modelcontextprotocol/node` 2.1.2 (`hono` 4.13.11, 1240640/1242595; `@hono/node-server` 2.1.3, 1243661), `pdfjs-dist` 6.3.289 (1138116), `follow-redirects` 1.16.2 (1242604/1242605/1244003), `fast-uri` 3.1.9 (1239943/1239946), `source-map-js` 1.2.2 (1241209), `brace-expansion` 5.0.12 and 2.1.7 (1240107/1240111), `ip-address` 10.7.4 (1240097/1240098/1242883) and `qs` 6.16.1 (1243687); every `override` in `pnpm-workspace.yaml` is anchored to the **exact version required by the parent** and carries the advisory comment, because a key that does not match matches nothing and silently leaves the vulnerable copy in place. `sharp` went from a scoped override to a **global** `0.35.5`: three distinct advisories (1124066, 1193725, 1241331) impose that floor on every copy, including those nested in `@lancedb/lancedb`. The routine policy sweep (same major: patch everywhere, minor only on production dependencies and `@types/*`, no major, no `--latest` without a name) also closes the round, having brought among others `react`/`react-dom` 19.3.1, `radix-ui` 1.8.1, `axios` 1.21.0, `i18next` 26.5.12, `@aws-sdk` 3.1161.0 and `mammoth` 1.13.0. Two moderate ones remain alone, `glob` and `minimatch` under `swagger-jsdoc`/`archiver`, where the fix requires majors 14 and 11 respectively. **`pdf-parse` deliberately stays on ^1.1.1** (1.1.4 installed, no advisory): 2.x is a breaking class-based rewrite (`new PDFParse(...).getText()` instead of the callable `pdf(buffer)` that the collector declares and uses), so the bump would force rewriting `parser.ts`, the ambient declaration and three mocks with no security benefit. Verification: `pnpm audit --prod` (2 critical / 28 high → 0 / 0) · `pnpm install --frozen-lockfile` · server 385 suites / 5481 tests · collector 20 suites / 213 tests · widget 28 suites / 444 tests · `pnpm check` · `pnpm build` · `build:widget` · `pnpm test` · `license-policy-check.cjs` · notices regenerated after the last commit that touches the lockfile.
- **The collector's three read routes are no longer anonymous: `X-Collector-Secret` applies to the whole router except `/health` (quick 261027-kfn, 2026-10-27)**. `POST /api/ingest/query`, `GET /api/ingest/chunks/:documentId` and `POST /api/ingest/rerank` accepted requests without a credential while every mutating route required it: anyone on the same Docker network could read the vectors of any `workspaceId` they named, even though they received a 401 at the first write attempt. The secret now guards all three (constant-time `secretEquals` comparison unchanged, no `===`), and the 401 arrives **before** any embedding, model load or vector store call. `GET /api/health` deliberately stays open: a liveness probe with a credential would break the orchestrator's probes and any Compose `healthcheck`, and the response exposes nothing but the status. All seven server call sites send the header (four added — `services/hybridSearchService.ts`, `services/rerankService.ts`, `agent/mcpServer.ts`, `routes/system.ts` — and three that already did) together with the two maintenance scripts `inspect-rag.ts` and `inspect-embeddings.ts`; the best-effort paths stay fail-open, so a secret rotated on only one side degrades rerank to the RRF order and memory recall to the intact system message, without a throw, and both arms are pinned by the tests. No new dependency, environment variable or schema. Verification: `pnpm --filter collector test` (36 tests on the two touched suites) · `pnpm --filter collector typecheck` · `pnpm --filter server test` on `rerankCandidates` and `memoryRetrieval` · `pnpm --filter server typecheck` · `pnpm check:docs` · `pnpm changelog:check`.
- **Three moderate `nodemailer` advisories closed: the `addressparser` delivered to recipients the header does not name (2026-10-25)**. `nodemailer@10.0.10` was inside all three ranges `>= 3.0.0, < 10.1.4` (severity **medium**, all on the address parser): a **nested comment** that ends early and releases the rest of the comment as a recipient (`GHSA-8c8m-p3m8-cjg8`); a **`;` inside a quoted string or a comment** that closes the address group early and turns the display text into a recipient (`GHSA-m943-m63m-w62w`); a **`>` inside the quoted local part** that closes the angle-addr early and delivers to a domain the header does not name (`GHSA-85x2-q946-cp5h`). They are relevant because the server composes the headers of the messages it sends, so parsing a hostile address is reachable from the mail-sending surface. `pnpm audit --prod` reported all three before the bump and **none** after (`nodemailer@10.1.4`, MIT-0 license unchanged, already in the allowlist). The bump is of the manifest alone on the Dependabot branch, so `pnpm-lock.yaml` was regenerated with pnpm (`--lockfile-only`, diff limited to nodemailer's importer/packages/snapshots entries) together with `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md`, so manifest, lockfile and disclosure stay in sync in the same commit. Verification: `pnpm install --frozen-lockfile` · nodemailer audit 3 → 0 · license policy PASS · mailService 8/8 · server typecheck.

### Fixed
- **The «Web Studio» menu entry opens the IDE instead of bouncing back to the home page (2026-10-31)**. `AppNavOverlay` ignored the `external` flag already declared on `NavEntry` (`components/sidebar/navModel.tsx`): every entry went through React Router with `navigate(path)`, so `/webstudio` — which is not an SPA route but the Express mount that serves the IDE shell with its own bundle and its own SSE stream — was pushed client-side, found no route and fell on the catch-all `<Route path="*" element={<Navigate to="/" />} />`, landing on the home page. Now `navigateTo(path, external)` does a document navigation (`utils/navigation.ts`, that is `window.location.href`) for external entries and keeps the router push for SPA routes, so the same-origin session token stays available to the IDE, which reads it from `localStorage["token"]`. The dev/e2e branch closes the same hole at the source: `vite.config.ts` proxies `/webstudio` to the backend in **both** the `server.proxy` and `preview.proxy` blocks, as nginx's `location /webstudio` already does in production — without it, `pnpm dev` and `vite preview` answered with the SPA index and reproduced the bounce identically. No i18n key added or removed and no new dependency. Verification: `AppNavOverlay` 26/26 (the click on Web Studio calls the full-page navigation and **never** push; SPA entries stay on the router, including the negative case) · `vite build` · typecheck · lint · real proof in Chromium (login → Menu → Web Studio): final URL `/webstudio/`, title `Web Studio` and the IDE shell, while the pre-fix bundle of the container lands on `/`; a direct `curl` on nginx and through the preview proxy returns the IDE shell.
- **A vector table built with a different embedding dimension now fails with an actionable message instead of returning empty results or silently corrupting the index (2026-10-30)**. The shared table `wiki_pages` had been created when the deployment embedded at 768 dimensions and was never rebuilt after the move to `Xenova/all-MiniLM-L6-v2` (384): every search died with LanceDB's raw message «No vector column found to match with the query vector dimension: 384», and — verified with a probe on `@lancedb/lancedb@0.31.0` — a write at a different dimension is **not** rejected: the vector is zero-padded to the width of the column and `add()` resolves, so the index would have been silently corrupted while every write reported success. `LanceDBProvider` now reads the width of the `vector` column from the schema (`FixedSizeList.listSize`): on `search` it translates the dimension error into «vector index was built with a different embedding dimension; reindex required after embedding-model change (expected 768, observed 384)»; on `addDocuments` it compares the dimension of the records with that of the table **before** writing and fails with the same message, instead of letting LanceDB zero them; if the schema is unreadable it keeps the original error, without inventing an expected dimension.
- **The «Table "wiki_pages" not found» warning no longer repeats on every search: a table that does not yet exist is an ordinary condition, not a fault (2026-10-30)**. The message was emitted on every `search`/`delete`/`getByDocumentId` against a table never written — it is `ensureTable` that creates it at the first `addDocuments` — and the burst of identical lines buried the real faults in the collector logs. `LanceDBProvider` now remembers per table that it has already reported the absence: the **first** line stays a `warn` with the notice that the table is created at the first write, subsequent ones drop to `debug`, and the flag re-arms as soon as the table is observed to exist (successful `createTable` or `openTable`), so a table deleted later makes itself heard again. An opening error **not** due to absence (permissions, corrupted dataset) keeps emitting the `warn` on every call.
- **The wiki's hourly cycle no longer trusts only the DB bookkeeping: if a page is recorded as indexed but its vectors are gone, it is now drift and gets reindexed (2026-10-30)**. `runWikiConsistencyCheck` compared only `vectorContentHash` and `vectorProvider`: a page could stay «indicizzata» forever with zero chunks in the vector store (volume recreated, table emptied or rebuilt at another dimension) and the healer reported 0 drift without ever recreating anything — the same mechanism as the 2026-08-10 session. For the pages the bookkeeping considers clean and with a non-empty body, the check now queries the **already existing** endpoint `GET /api/ingest/chunks/:documentId` (the one the reindex from vector DB already uses) with the pseudo-workspace `archive:<id>`: zero chunks means drift (the result exposes `vectorsPresent: false` and the cycle aggregates one warn per archive). Collector unreachable ⇒ **unknown** state: it falls back to the bookkeeping-only verdict (no reindex storm), with a single aggregated warn per cycle. No new cross-service channel: the server still does not read LanceDB.
- **On mobile the settings rows no longer push the controls off screen (quick 261030-io8, 2026-10-30)**. Below 768 px a row pairing a label and a control (Button, Checkbox, Switch, Select, Input) wrapped only when the content forced it: with `justify-between` the control group stayed on the same row as the label and, if it did not fit, left the viewport. Now the rule is **a single one**, scoped and without `!important`: `flex-wrap: wrap` plus `row-gap: 0.5rem` (the same step as `gap-2`) on the `.flex.justify-between` rows inside `[data-settings-root]` — the attribute added to the single `div` that wraps header, desktop rail/detail, group page, every section page and the mobile detail block — and on their direct `.flex`/`.inline-flex` children, so even a cluster of several buttons wraps internally instead of overflowing as a single block. A second arm `body:has([data-settings-root]) [data-slot="dialog-content"]` covers the Radix dialogs, which are portalled outside the page subtree: it activates **only** while the settings page is mounted. The breakpoint is `max-width: 767px` to coincide with `useIsMobile` (`innerWidth < 768`), so the 640–767 px band that still uses the mobile layout is covered. The rows that fit are **visually unchanged** (both declarations are inert until there is overflow) and the desktop is intact: the rule lives inside the media query and cannot match outside that scope. **No i18n key, no locale and no dependency touched.** Verification: `SettingsPage` 23/23 (the mobile root carries `data-settings-root`; the 767 px block of the real `src/index.css` ties the row to `flex-wrap: wrap` with the direct arm and the dialog arm, read from disk because jest maps CSS) · `pnpm --filter @simmetric-chat/frontend typecheck` · `lint` · `knip` · `i18n:check` · `changelog:check` · `check:docs`. Manual proof deferred to the live stack: at ~375 px and ~700 px the controls drop below the label, at ≥768 px nothing moves.
- **`generate-apikey` creates keys again: it still wrote bcrypt into a removed column and built a Prisma client that 7.10.0 rejects (quick 261027-k1a, 2026-10-27)**. The script had fallen behind by an entire schema generation, with two independent blocks: it computed `bcrypt.hash(rawKey, 12)` and wrote it to `hashedKey` — a column the `ApiKey` model no longer has (`prefix` and `key_hash` are needed, both `@unique`) — and it instantiated `new PrismaClient()` without options, which on Prisma 7 fails already at construction («A driver adapter is required»), so `pnpm --filter server generate-apikey` could not create a key for either reason. Now the digest comes from a zero-dependency CommonJS helper (`scripts/lib/apiKeyDigest.js`) that uses exactly `Buffer.from(secret, "base64")` and SHA-256 hex like `hmacSha256()` in `apiKeyService`, and a test imports **both** implementations and compares the digests: the drift that survived an entire schema generation cannot repeat silently. The written row contains `prefix` (first 8 characters of the clear text, not the digest-derived prefix the seeder uses) and a 64-hex `key_hash`, never `hashedKey`; a missing `API_KEY_HMAC_SECRET` or one that does not decode to 32 bytes fails the creation path with the instruction `openssl rand -base64 32` **before** any query, with no placeholder rows. The client uses `@prisma/adapter-pg` with the connection string (owned pool, closed by `$disconnect()`, like the app singleton), so the command terminates instead of hanging; `--list`/`--revoke` are unchanged and do not select any digest. The same factory repairs `scripts/fix-ollama-baseurl.js`. The documentation stops calling the legacy CLI and keeps the widget runtime key (`WIDGET_API_KEY` + `seedWidgetApiKey()`) distinct from the generic user-scoped keys (`docs/CONFIGURATION.md`, `packages/server/README.md`, `packages/widget/README.md`, `packages/widget/AGENTS.md`, `scripts/istruzioni-widget-apikey.txt`). Verification: `generateWidgetApiKey` 15/15 (digest parity, secret contract, shape of the created row, fail-fast, list/revoke) · server typecheck · `check:docs` · `changelog:check`.
- **The widget's chatId survives a reload: the handshake storage key map listed five out of six, and `chat` vanished in both directions (quick 261027-jsr, 2026-10-27)**. The iframe already wrote `{ token, chatId }` under the logical key `chat` (SSE case `chat` in `useWidgetChat.ts`) and already validated the pair at restore, but `storageKey()` in `src/routes/loader.ts` mapped only `session`, `messages`, `consent`, `leadSubmitted` and `contactBannerDismissed`: a key not listed returns `null` and is skipped **by both** call sites, so the write never reached the parent page and the read at reload did not see it — every reload silently abandoned the conversation row assigned by the server. Now `chatKey()` builds `sc-widget-<widgetId>-chat` and the `chat` entry joins the map. The pair is treated as a single credential: at restore the chatId is adopted **only** if the registered token matches that of the restored session, otherwise it is discarded **and deleted** from the parent (D-03), because on a shared/kiosk browser it must not resume another visitor's conversation — the chat UUID is anyway less sensitive than the session JWT and the transcript that 261020-jaf made durable by choice. `createVisitorSession` is the only creation path (fallback at mount **and** rotation on 401) and now deletes the persisted `chat` record: a new or rotated session cannot inherit a stale chatId, while the current conversation's `chatId` stays in state and the retry re-arms it with the fresh token. The `simmetric:storage-set` branch interprets a `null` value as a **delete** form and deletes the key from **both** stores (`localStorage` and the `sessionStorage` fallback) — a fallback copy would make the chatId resurface at the next reload (D-04). The map comment now states the real guarantee: an absent logical key is silently discarded by read and write, so every iframe key must be listed there (D-05). The new `storageKeyRoundTrip.test.ts` discovers the inventory **from the iframe sources** (`postStorageToLoader`, `requestStorageFromLoader`, `readStoredValue`/`writeStoredValue`), demands equality with the six expected keys (no empty extraction) and round-trips each one through the actually served `storageKey()`, besides pinning the hook's three seams: delete on creation, purge of the mismatched pair, and `rotateAndRetry` not clearing the in-flight chatId (D-06). Documentation aligned in `packages/widget/README.md`, `packages/widget/AGENTS.md` and `docs/WIDGET.md`. Verification: `pnpm --filter widget test` on `storageKeyRoundTrip` + `loader` (83 tests) and on the four seam suites `chatPanel.seam`/`chatIdReuse`/`useWidgetChat.dedup`/`widgetPrivacyContract` (77 tests) · widget typecheck · `build:widget` (IIFE bundle still `app.js` + `favicon.svg`) · `pnpm check:docs` · `pnpm changelog:check`.
- **`<html lang>` finally follows the active language (TB-11 step 4, quick 261026-rgt, 2026-10-26)**. No point in the repo wrote `document.documentElement.lang`: the attribute stayed at the one from `index.html` whatever the resolved locale was, so screen readers, spell checkers and hyphenation worked on the wrong language — and the second rung of the plugin chunk language chain had nothing to read. `src/i18n/index.ts` now has a local helper `syncDocumentLang`, guarded for a non-browser evaluation, called **at init** with `resolvedLanguage ?? language` (a saved unknown or disabled language lands on the `en` fallback, not on the raw value) and inside the existing `languageChanged` listener, next to the localStorage persist. Verification: `i18nDocumentLang` 3/3 (init from localStorage, `changeLanguage`, fallback) · `settingsMenuParity` · typecheck · lint · `changelog:check`.
- **The two ingest routes read the clock only once (2026-10-25)**. `POST /ingest` and `POST /ingest/youtube` derived the pair `documentCreatedAt` (ISO string) / `documentCreatedAtMs` (the epoch-ms mirror that vector indexing uses in the DSL range) from **two independent clock reads** (`new Date().toISOString()` and `Date.now()`). When the two calls fall across a millisecond, the two fields describe different instants: the ingest suite caught it as a 1 ms mismatch (`Expected …084, Received …085`, run 40126418522), hence an intermittent flake that made CI fail without any real defect. Now both routes read the clock **once** (`documentCreatedNow`) and derive from that single instant the ISO and its epoch-ms, so the pair can no longer describe two different moments. Verification: collector typecheck · ingest suite 23/23.

## [v0.31.1] — 2026-10-25

### Security
- **Four Dependabot advisories closed, and two of them were in the uploaded-file path (2026-10-25)**. The push surfaced what the local state could not tell: `@modelcontextprotocol/server-legacy` (medium, accepted tokens issued for another service) → **^2.4.0**; `simple-git` (critical, the guard on operations did not block trailer configuration) → **^4.0.2**. On `simple-git` the suite was not enough — the archives **mock** it almost everywhere — so the verification is a smoke against the real v4 with the app's sequence (`init` → `addConfig` → `add` → `commit` → `log({n:1})` → `raw(["reset","--hard","HEAD"])`): green, and v4's breaking changes (default export, abbreviated options, environment variable filtering) do not touch our usage. The two `xlsx` ones (high, ReDoS and prototype pollution, **in the collector that reads untrusted uploads**) had no fixed version on npm — SheetJS publishes only on its own CDN from 0.18.5 — so the library was **replaced** with `read-excel-file` (MIT, read-only, clean npm tree): the tarball from the CDN would have closed the advisories by breaking the air-gap installation, which is a product feature. The first choice was `exceljs`, discarded because it drags in `unzipper → binary → buffers@0.1.1`, a 2011 package without a license field that the license gate — correctly — rejects. The xlsx parser **had no tests at all**, while it reads untrusted input: it now has three (binary fixture of two sheets with rich text, hyperlink and formula; a corrupted file must reject). `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` regenerated (785 packages, they were 789). Verification: typecheck 6/6 · collector 20 suites / 199 · server 371 / 5371 · license policy PASS on 5 packages · knip 0.

### Changed
- **The suite's anti-bloat cap recalibrated, and a 13 MB generated artifact out of the repo (2026-10-25)**. The `Test-count guard` gate was red: **7,413** tests counted with the exact CI command against a cap of 7,070, that is +407 on the 7,006 baseline of 2026-09-28, carrying growth from the v0.31 features and not padding. New cap **7,636 = ceil(7413 × 1.03)**, with the dated calibration line inside `ci.yml` (measurement, server 6,011 + frontend 1,402 breakdown, rationale) and the four documents that cited the old number aligned. At the same time: removed `packages/server/src/generated/prisma` — **13 MB, 21 tracked files, zero references**, a committed copy of a client that the generator now writes to `node_modules` and that `.gitignore` already listed from the rule; and added `coverage/` to `.gitignore`, which did not cover it (**879** untracked report files that a `git add -A` would have dragged in).

- **The widget block finally has an owner (2026-10-25)**. The block that the loader embeds in the served HTML and that the client reads back from the DOM existed in **three forms at three seams** — the raw server→loader line, the resolved loader→browser block, and the client's normalized interface — and none of them was owned: `widgetConfigResponseSchema` was parsed **only by its own test** (`widget-schema.test.ts`), the loader→browser block had no schema and was defended by ~130 lines of `typeof` guards, and `types/index.ts` declared `autoOpenUrlPatterns: string[] | null` while schema, route and parser all treated it as a JSON string. Now `packages/shared/src/schemas/widgetBlock.schema.ts` owns the resolved block (`widgetBlockSchema`, `parseWidgetBlock`, `toWidgetClientPosition`) and the three consumers go through it: the **loader** annotates its own literal `: WidgetBlock`, the `internalWidget` **route** annotates the payload `: WidgetConfigResponseInput`, the **client** validates with `parseWidgetBlock` and maps the position in a single named place. The schema is deliberately **permissive** — every field has a default and `.catch`, so a block emitted by an old loader keeps rendering on third-party sites instead of making the default widget appear, and the tri-state of `suggestedQuestions` (absent/null = not configured, `[]` = disabled) is preserved. The annotations surfaced six discrepancies nobody had seen: the route does not emit `locale` while the schema demanded it (solved with the *input* type for producers), `suggestedQuestions` is a localized record and not `string[]`, `workspaceId` was derived nullable before a guard that already returns 404, `localizedTexts` was `unknown` behind the index signature, `exitIntentEnabled`/`exitIntentCooldownMs` are nullable in the DB but the schema said they were merely optional, and the row interface declared about twenty columns leaving all the others `unknown`. Verification: typecheck 6/6 · shared 29 suites / 896 · server 371 / 5371 · widget 27 / 434 · frontend 186 / 1640 · lint 0 error · knip 0 · repo-boundary 0.
- **The Settings page: forty sections behind a single list (2026-10-25, waves 1-2)**. `SettingsPage.tsx` (1298 lines) kept the same information in **four tables** — the union of the 40 ids, the label record, the menu `switch` and the render one — plus 38 hand-written `<SubSection>`s: a new section cost six edits, and the duplication had already drifted (the profile order was `personalInfo → languages → customInstructions` in the rail and `→ customInstructions → languages` in the page; `llmEmbedding` mounted `SettingsOcr` even though OCR has its own `ocrEngine` entry). Now there is a registry (`components/settings/sections.tsx`) with one entry per section — `id`, `labelKey`, `render`, plus the `selfService`/`standalone`/`visibleWhen` flags — and **the array order IS the order**, shared by rail and page. Two facts stay out on purpose: **the tab** is read from `SETTINGS_SUBSECTION_PARENT` (the server consumes it too in `visibilityService`, so it is the single owner — that is how `providerKeys` was derived under "profile" while the UI showed it in "llm": fixed in shared) and **permissions/visibility** stay in `shared`. The `SubSection` wrapper and the two resolvers moved out of the page into `components/settings/settingsSubSection.tsx`, so no section depends on the hub for its own wrapper anymore. The `settingsMenuParity` gate no longer parses the source text: it asserts on the registry (40 unique ids, derived tab, order per tab, every `labelKey` existing in `en`, the only two `standalone`), and the pin of `SettingsHtmlSnippets` became an assertion on the entry. Two defects closed as a consequence: `appearance` was missing from the parent map (added) and the `notifications` label was the Italian literal "Notifiche Push" instead of the i18n key. Drive-by: `MarketplaceDetail` navigated to `/settings?tab=mcpConnections`, a deep link that Phase 233 removed (now `/settings/advanced`). Verification: typecheck 6/6 · frontend 186 suites / 1640 tests · server 371 suites / 5371 tests · i18n ×8 · knip 0 · repo-boundary 0. **Wave 2**: the descriptor is now **co-located** with the body it renders — every `Settings*.tsx` exports its own `settingsSections`, and `sections.tsx` remains just the ORDER plus the type; the six sections without a single owning component (the three `llmEmbedding`/`ocrEngine`/`dlp` compositions, the two enterprise-gated bodies `connectors`/`backups`, and `agencyUsers` with its `visibleWhen`) live in `components/settings/composedSections.tsx`. Side effect: 18 components that only their own descriptor uses lost their `export` (knip proved it), and the mocks of `SettingsPage.test.tsx` expose the descriptor next to the stub — a mock that omitted the descriptor made the section disappear from the registry.

### Fixed
- **The documentation verified claim-by-claim against the code: 4,543 claims, 214 false (2026-10-25)**. Full sweep over 56 documents (9 canonical + 5 package READMEs + 47 hand-written) with adversarial verification and surgical correction. Not typos: **behaviors documented as the opposite of the code**, in the places an operator actually uses. The embed snippet in `WIDGET.md` (`/widget/loader.js?widgetId=…`) **did not start the widget** — the loader reads `data-widget-id` from the container and requires `data-target` on the script; the SSO runbook declared «SLO non supportato» (it is implemented) and «restart obbligatorio dopo il PUT» (there is the in-process re-init); `LDAP.md` explained `groupsFound` as «ho trovato gruppi» when it means «la ricerca è riuscita», so a wrong filter stays green with `groupCount: 0` not rendered, and described as active a pool-reaper that is never started in production; `WORKSPACE_ACCESS.md` denied an `editor` the workspace deletion that the API allows them; `SCALING`/`SERVICES`/`PRIVACY_LEDGER` sent the OCR and synthesis pollers «al collector» while they run in-process; `LICENSE_EE.md` had four invented flag names out of five and a JWT `modules` array that does not exist; the license key rotation procedure ignored the **two-key key ring** and the encryption key one ignored that `SMTP_PASS` is encrypted at the write seam; `API_KEY_MIGRATION`/`MIGRATION_SAFETY` instructed to run a migration that no longer exists (squashed into the additive baseline, which is schema-only and does not contain the backfill). Eliminated the ghost name `usersTokensLedger`, cited in three documents and present in no source. **Three fixes outside the documentation scope**, all found by the check: the error message of `docker-compose.coolify.yml` suggested `openssl rand -base64 32` for `POSTGRES_PASSWORD` while the same file enforces hex because `/+=` breaks the `DATABASE_URL` (Prisma P1013); `packages/frontend/index.html` declared the charset with malformed markup (`<meta"UTF-8" />`); `widgetAccessService.ts` contained **three NUL bytes** in as many comments, which made the file «binario» to `file`/`grep`/`diff` — and `grep -r` skips binary files, so the security grep gates could ignore it. Finally `WINDOWS #36` brought back to `open`: a bookkeeping commit had marked it `fixed` contradicting its own note and the explicit rule of phase 235 («MAI flippare senza la run owner fresh-stack»), and no run had ever been pasted. Verification: typecheck 6/6 · lint 0 error · knip 0 · secret scan no match.
- **The breach family has a single closed set, and now the compiler enforces it (2026-10-25)**. `quotaBreachPayloadSchema` admitted `tokens|storage|cost|users` while the widget cap emitted `quota: "widgets"`: the shared contract rejected a payload that the server legitimately produces (no production call site parses it, so no crash — a contract that lies remains, however, a trap for the next one who uses it). Closed on three fronts: **(a)** `QUOTA_BREACH_KINDS` as the single set and `quotaBreach()` as the blessed constructor, with the seven emission sites migrated (four `QuotaError`, two `AgencyError`, the verdict of `assertWidgetCreateQuota`) and the three carriers typed on the family; **(b)** the `payload` of `QuotaError` and `AgencyError` is now `{ error } & Partial<QuotaBreachPayload>`, so a kind outside the set no longer compiles — it is the pin that replaces the test that should have read the sources; **(c)** the cost subtype narrows to `quota: z.literal("cost")`, now that the parent also carries the ceilings. Typecheck discovered two further lies: the token breach emitted `limitTokens`/`usedTokens` and the cost breach `limitCents: null`, neither declared by the schema → the advisories live in the parent and are `nullish`. On the client the two SSE branches of `useChatStreaming` recognize the family with `isQuotaBreachPayload` (predicate derived from the schema, not a second list) instead of the literal transcription that omitted `cost`; the cost kind has its own copy (`chat.quotaCostReached`, ×8 locale) and every future kind without a branch falls back to the server message. Two mocks that built `QuotaError` without the `quota` field are now faithful to the family they claimed to simulate. Verification: typecheck 6/6 · shared 889 · server 5371 (371 suites) · frontend 1637 (186 suites) · i18n ×8 in parity · knip exit 0.
- **E2E: the harness is environment-independent again and the EE seams self-skip (2026-10-24, `/ci-fix`)**. With `test-e2e` running again, 22 failures emerged in 4 classes. **(1) Model resolution**: `resolveProviderConfigStrict()` rejects any model without a `ProviderModel` row (`MODEL_NOT_AVAILABLE`), but the specs pinned coordinates that existed only in the owner's live DB (`workspace-access` → provider `f0e5783e-…` + `deepseek-v4.1-flash:cloud`; MCP/gmail → `deepseek-v4-flash:cloud`; the default of the `Chat.model` column is `qwen2.5:3b`) → on a fresh CI DB every chat turn was 500. `e2e/globalSetup.ts` now seeds a deterministic E2E provider (`isDefault`, baseUrl HARDCODED to the in-spec fake ollama `127.0.0.1:45915` — reading `OLLAMA_BASE_URL` took the owner's `.env` and the seeded row beat the fake, sending the request to the real daemon). **(2) EE seam**: commit `d74e9c01b` (quick 260930-l4q) moved the connector adapters and the Discord gateway into the private enterprise plugin; on Community the gateway client is never armed and `gateway-inject` responds 404 "Connector not found or disabled" — the connector suites (discord/slack/telegram) now self-skip via the new `e2e/lib/licenseGate.ts` on the `connectors_enabled` flag, the same doctrine already used by `widget-ownership`/`marketplace-lifecycle`. Local verification with an environment identical to CI: 26 connector tests skipped with exit 0; the full MCP spec passes 7/7.
- **Frontend suite stable under load: the mock was lying and the timeouts were tuned for the laptop (2026-10-24, `/ci-fix`)**. With `test-unit` finally running, the frontend suite emerged with 2 red suites: **(a)** `ChatPanel.newChat.test.tsx` crashed with `TypeError: list.custom is not iterable` — the `apiGet` mock fell back to `[]` for every non-`agent-config` URL, so `useSkills` (which the test does not mock) resolved an ARRAY where the `GET /api/skills` contract is `{custom, accessible, builtin?}`; locally the race hid it, on CI the query landed before the assertions — the mock now respects the endpoint's shape; **(b)** two `WidgetForm.test.tsx` tests exceeded the default 5000 ms under contention (locally they run in ~1 s, but the only two suites take 29 s on this host) → `testTimeout: 15000` in the frontend jest config, with the same 30× margin and the same rationale already documented for the server. Verification: frontend 186/186 suites · 1637 tests green.
- **The downstream jobs become runnable again: 4 latent failures surfaced by the first green run of `lint-and-typecheck` (2026-10-24, `/ci-fix`)**. With knip unblocked, the PR finally ran the jobs that had been stuck for 7 weeks and four independent failures came out of it, all pre-existing: **(1) `test-unit` — dead MinIO service container**: the MinIO purge also reached `quay.io` (`quay.io/minio/minio` and `docker.io/minio/minio` answer `unauthorized` for every tag — verified with `docker manifest inspect` on 4 candidates), so the service pull failed before any test; pinned `milvusdb/minio:RELEASE.2024-12-18T13-15-44Z`, the only pullable one and already the copy used by the milvus thread, with `command: server /data` + `mc ready local` (the idiom verified live on the compose's app-minio service); the step that creates the conformance bucket used a **second** container `quay.io/minio/mc:latest` — dead from the same purge (`unauthorized` on pull, run 40092913385) — now uses the `mc` that lives INSIDE the server image, in a single invocation (`--rm` + `MC_CONFIG_DIR=/tmp/.mc` make the alias ephemeral, and the image carries a baked-in config with a `local` alias that made the old two-command form look working). **(2) `test-airgap` — a test depended on the runner's env**: `connectors.test.ts` pins `X-Collector-Secret: test-collector-secret-for-unit-tests` (the default of `.env.test`), but the job exports `COLLECTOR_SECRET=ci-test-collector-secret` and `setupEnv` keeps the ambient value (`?? default`) → green locally, red only there; the secret is now pinned in the suite's `getEnv` mock (same idiom as `MAX_UPLOAD_SIZE_MB`). **(3) `compose-config` — the Coolify template was not valid YAML**: the `DATABASE_URL` entry contained `URL-SAFE: base64` and a second `:` inside `${POSTGRES_PASSWORD:?…}` — a colon + space in an unquoted scalar make the entry read as a MAP (`environment.[9]: unexpected type map[string]interface {}`), and the `:` in the message also breaks interpolation (`invalid interpolation format`); line quoted + message cleaned up, with the URL-SAFE rationale moved into the comment. **(4) `repo-boundary-check` — 3 violations in `docs/COOLIFY.md`**: the deploy runbook names by contract the two plugin packages and the license tool → added to `ALLOWLIST_FILES` with rationale (rule 5 doctrine), as the gate itself prescribes. Local verification: `repo-boundary-check` 0 violations over 1719 files · both compose `config -q` exit 0 · `connectors.test.ts` 100/100 with `NETWORK_EGRESS_BLOCKED=1` and the job's exact envs · typecheck/lint green.
- **CI goes green: the `knip` gate at zero after 7 weeks of red (2026-10-24, `/ci-fix`)**. The `lint-and-typecheck` job failed at the *Dead-code gate (knip)* step since 2026-09-09 (last green run `118f9d2b2`, **72 consecutive red runs**) and made **all downstream jobs skip** (`test-unit`, `build`, `test-e2e`, `security`…), so CI no longer verified anything. The comment in `ci.yml` declares the gate as *"only blocks NEW dead code"*: with the drifted baseline, every feature kept adding surfaces without a consumer. Full sweep: **10 dead files removed** (`CredibilityBadge`, `OcrPromptPreview`, `QuickCreateWorkspace`, `SynthesisBadge`, the `queries/index.ts` barrel, `useOcrDefaults`, `useOcrPreferences`, `useQuota`, `schemas/entity.schema.ts`, `ui/resizable.tsx`) + the **orphan root `jest.config.cjs`** (since `test:all` is `turbo run test` and `jest` is no longer a root dependency, nobody could execute the file); **45 exports + 55 types** unused removed (`knip --fix`, with the test-only ones converted to local declarations); **4 dependencies** eliminated (`@xenova/transformers`, `ws`, `@types/ws`, `react-resizable-panels` — the latter with its only consumer `ui/resizable.tsx`). Positive side effect: via `@xenova/transformers`, `onnxruntime-web@1.14.0`, `onnx-proto` and `flatbuffers@1.12` disappear from the graph (the surfaces of the `onnxruntime-node` security invariant). **False positives documented instead of ignored wholesale**: `@fontsource-variable/inter` is consumed via CSS `url()` (knip does not follow CSS) → `ignoreDependencies` with rationale; the 3 `eventLog` symbols (`EVENT_LOG_SORT_KEYS`/`_DIRECTIONS`, `eventLogQuerySchema` + types) are consumed ONLY by the private enterprise repo → `@enterpriseConsumed` tag (verified against all 3 siblings: `simmetric-enterprise`, `simmetric-saas`, `simmetric-console`); the 12 stale `@latentByDesign`/`@enterpriseConsumed` tags (consumers landed) removed. `THIRD_PARTY_NOTICES.md` + `docs/LICENSE_AUDIT.md` regenerated (789 packages). Verification: `knip` exit 0 · typecheck 6/6 · lint 0 error · full battery 5/5 · changelog/version/notices gate.

## [v0.31.0] — 2026-10-17

### Changed
- **The skin is COMPLETE: the extended cmdk palette + the ring/border sweep + AA on primary (Phase 234 — SKIN-02/03/04, v0.31)**. **The cmdk palette** (the nav overlay): the per-surface PRIMARY ACTIONS enter a "Azioni" group above the entries — `paletteActions.tsx` (the D-01 registry: New chat → `/`, Create workspace → `/create-workspace` (the arm already used by the selector), Choose model → the EXISTING `open-palette` event (the workspace gate inside App unchanged), Model comparison → the EXISTING `toggle-comparison` event) with the **226 contract VERBATIM**: `buildPaletteActions` filters with the SAME `menuSections`+`isAdmin` as the nav entries — zero parallel logic, zero capability (the Wave-0 pins: the entry without its section is not visible; the event-seams fire/close; the revocation of the section = the disappearance). **The ring/border sweep (D-02)**: the 15 palette-color sites × 12 files → the bare semantic tokens (`border-warning`/`border-success`/`border-destructive`/`border-primary` + the uniform focus-ring `ring-ring`; the COUPLED text/bg pairs of every touched site) — **ONLY the color, width/position/style intact**; the info HUE now exists: `--info-text` (oklch 0.54/0.78 light/dark, the R-1 construction) + `--color-info` in `@theme inline` → border-info/bg-info/text-info; the static pin `sweepTokenGate` (zero palette-class in the 12 files + the token-existence). **AA on primary light (D-03, THEME-EXTEND)**: measured FIRST with the existing WCAG helpers (primary/fg-on-primary **3.82 FAIL**, card 3.93) → the minimum pass **`--primary` light 0.62→0.57 oklch** (bg 4.69 · fg-on-primary 4.69 · card 4.82) → the ALIAS-level wave: `--ring`/`--brand` = `var(--primary)` (the canon tracked automatically) — the **chart-1 LADDER remains the FIXED product scale** (non-alias, byte-invariant), dark (0.75) + hacker (neon) BYTE-UNCHANGED; the ChatThemes pins 36/36 (7 new: the light pairs ≥4.5 + the aliases + the invariants). Batteries: **frontend 185 suites, 1618 tests green** (the 183 base + paletteActions + sweepTokenGate) · widget/server/shared/collector INTACT · tsc · lint · knip delta-0 (the 3 @latentByDesign = the baseline, no new entry) · i18n ×8 (`palette.*` + the namespace-gate) · license/changelog PASS.
- **Settings = ROUTED PAGES (Phase 233 — SKIN-01, v0.31)**. The full-viewport dialog (R-5) retired: Settings navigates AS FULL-URL PAGES (`/settings` + `/settings/:tab` — the same routed pattern as Widgets/Archives) with in-page master-detail; the entries (nav-overlay/dashboard/user-menu) NAVIGATE; **non-Permitted ones = the redirect to the FIRST granted tab** (D-03: the SAME menu registry/visibleTabs — zero double permission-logic). D-02 HARD-CUT owner: the legacy `?tab=` deep links die (mapLegacyTab + LEGACY_TAB_MAP + localStorage-desktop REMOVED — the URL = the state); D-04: the mobile SettingsSlide INTACT (zero-movement pin); D-06 AFFINITY: the per-tab entries reordered into blocks (advanced: integrations→infra→keys→spend→dlp→maintenance; security: accesses→levers→communications) + **providerKeys MOVED into the LLM tab** (the true-function — lattice/anchors/show intact); D-07 OWNER PILLAR (total invisibility of the deny: menu/Page/Section/deep-link — null-render verified + the anti-regression pin: the denied deep-link = redirect-first-granted + zero content). Batteries: frontend 183/183 (1584) + the lattice/parity without assertions-edit + knip delta-0 + i18n/license/changelog PASS.
- **Cost visibility COMPLETE on all surfaces (Phase 232 — COST-01/02, v0.31)**. The panel's per-conversation tokens now derive from the **LEDGER** (the `chatId` column of quick 261015-p1d — 1 row per 1 run = 1 message, the response shape UNCHANGED; NO metadata fallback — the 203 honesty: messages without a row = absence, never invented) and "Spese di oggi" shows **all the workspace consumption for the day** (the per-user filter removed — owner decision: chat+widget+connector+OCR/ingest). **The widget→chat chain lands in the schema**: the "colpevole nascosto" exposed by the phase — `WidgetSession` had NO link to its chats → `Chat.widgetSessionId` (nullable FK SetNull + index) STAMPED in the shared core in both arms (the X-Widget-Session-Id header = the session ID; create+continuation, idempotent; the JWT path byte-identical) + the DETERMINISTIC backfill of the history (the `[nome-day-ora]` title pattern of 20261014-wtc + the twin widget_event.query with coherent TZ-Δt IN JAVASCRIPT — the NTZ lesson; the ambiguous = SKIP, no guessing). **The operator surfaces** (D-01/D-04=B): a SINGLE pure summarizer (`widgetCostService` — original per-currency always present + Billed `billed??original`, Decimal sum at the ledger's 6dp boundary, N/A rows reported as null) exposed via `GET /api/widgets/cost` + `GET /api/connectors/:id/cost` (connector:view — the connector SESSIONS already read the chatId since 198) with the 214 visibility scoping (the foreign widget → empty payload, never enumerating); the FE: the **"Spese" ADMIN-ONLY** tab in the widget page (the credits idiom + the deep-link clamp + the 7/30/90 range shape) + the silent strip in the connector card + the key hooks. **The cost chip = ZERO new code**: ChatCostBadge (261015-ojr) already renders in every in-app bubble — widget/connector-chat included for members; the VISITOR stays without amounts (P5). Migration 42/42 additive + audit doc; batteries: server 3× stable green (5344/5361) · frontend 183/183 (1583) · widget 27/27 (417) · knip delta-0 · i18n ×8 (14 keys) · license/changelog PASS.
- **The ledger gets the CHAT dimension — the per-chat cost endpoint REALLY works (261015-p1d, quick)**. Completed the contract that `chatCost.ts` already assumed: `WorkspaceTokenUsage.chatId String?` (nullable, additive — `20261015160301_add_chat_id_to_workspace_token_usage`, client regenerated + pnpm patch re-run, `audit:migrations` 41/41 additive) + index `[chatId, createdAt]` (the endpoint's query-shape). The 2 orchestrator seams stamp the chatId at ledger-write (runAgent + streaming twins — the value is already in scope); the chat-less settles of costQuotaService (OCR/embed/ingest) stay NULL by nature (that consumption belongs to no conversation) and the pre-migration rows stay NULL (never heuristic backfill — D-4; pre-pilot). RESULT: `GET /:workspaces/:w/chats/:c/cost` returns **200** with original/**billed** per-currency totals + per-row breakdown (the `billedCost` field that useCost already types) — BEFORE, the query on a nonexistent column died in PrismaClientValidationError → 500 at runtime WHILE the mock-based suite stayed green (latent bug caught and documented in quick 261015-ojr, A/B-proven); the WHERE pin is now in the suite, the row-level chatId pinned in the billedCost suite, and the per-chat query is PROVEN against the real DB (postgres container up — the battery's canonical posture stays DB-down, the containers stopped after verification). Zero-code on the route/z hook/panel: the "Spese conversazione" line of the token panel reactivates on its own.
- **The turn cost is shown in chats — the amount BILLED to the user who creates the message (261015-ojr, quick)**. Every assistant response in the app carries a discreet chip in the header (next to the privacy badge) with the turn cost: the amount actually applied to the run's user — the `billedCost` stamped freeze-at-sale by the SaaS markup (261015-gou) or, without markup, the frozen original (rows without a stamp are billed at the original, the same rule as the chatCost totals); pricing N/A → no chip (never "free", 203 semantics). A single SEAM (D-2): the orchestrator awaits `stampBilledOnUsageData` ONCE in the finally and the same frozen value feeds the ledger row AND `result.cost.billedCost` (number|null, additive, doneReason convention) — the 4 chat.ts arms (assistant metadata + done non-streaming/streaming) propagate without changes, so ledger and chip are by construction the SAME number; historical messages show the original from the 203 metadata (zero migration, zero backfill — D-4). Frontend: `ChatCostBadge` (native tooltip with original/billed when the markup differentiates them, CostLine convention; sub-cent format at 6 decimals mirroring the Decimal(18,6) columns — `utils/currency.ts`), typed metadata.cost, duplicate `cost` spreads in the done-handler deduplicated, i18n ×8 (3 keys). Batteries: server jest (full battery + dedicated orchestrator.billedCost suite — 3 tests: markup active result==ledger, flag-off original-only, N/A null) + frontend 10 chat suites (67) + typecheck/lint/knip(delta-0)/i18n ×8/changelog/license.
- **server jest goes GREEN — 31 "ambientali" failures fixed at the ROOT (20261015-jest-triage, debug)**. The 31 STABLE failing tests across 10 suites (the "baseline ambientale" of quick 261015) were 3 real causes, not environment. **(1) incomplete Ollama mocks — 4 suites, 13 tests**: the Phase 221 privacy-ledger wrapper (ollamaClient.ts:168-170) binds `client.generate/embed` — the `Ollama: jest.fn(() => ({ chat }))` or `({ list })` mocks crash inside getOllamaClient ("reading 'bind'") and the suite dies captured as "Ollama error" by streamOllama's try since the wrapper landed; mocks now complete (chat/generate/embed/list per instance). **(2) stale post-feature tests + operator-env leakage — 18 tests**: filtersRoute pins PERMISSION_NAMES 45 (the 46th privacy:ledger:read grant of Phase 221 was outside the pin), widgetCrud pins the systemPrompt cap 4000 (raised to 16000 by quick 261014-ut1), ssrfProbeGrepGate line drift 562→574 (the history is already in the test), ollamaVisionClient now attests the 3rd ledgerCtx argument; THE OPERATOR'S ENV leaked into the non-isolated suites — this machine's `.env` (MAX_UPLOAD_SIZE_MB=200) made the CONNECTOR_INGEST_MAX_BYTES cap 200MB (a 101MB fixture passed the cap and died at fetch with "fetch failed") and auth-config served 209715200 instead of the expected default: targeted passthrough override `MAX_UPLOAD_SIZE_MB: 100` in the getEnv mocks of connectors/forgotPassword (the TEST contract pins to the default). **(3) load flake — timeout + pending-run mock-consumption**: the orchestration tests (streaming/agent loops) pass standalone in <0.5s but a loaded worker pushes past jest's DEFAULT 5000ms — the kill does NOT stop the pending run that then consumes the mockOnce of the FOLLOWING tests ("queue exhausted"/"usage undefined" cascade): global `testTimeout: 15000` in packages/server/jest.config.js (30× margin; the integration suites keep their explicit timeouts) + stale .map jest-cache of forwardToCollectorCleanup (parse-fail at load, SIGABRT interrupt already documented) — cleanup. VERIFICATION: 3 consecutive full runs 368/368 suites · 5331 tests · ZERO failed (never green before); the other batteries unchanged (shared 879 · frontend 181 · widget 417 · collector 196).
- **SaaS pricing markup + spend/earnings dashboard (20261015-gou, quick)**. The admin can apply to model prices for their customers an **additional percentage** (0–1000%) and/or a **fixed per-request fee** (0–999999, applied in the currency of the individual consumption row): the plan lives in `saas_markup_config` (singleton) and the stamp happens at ledger WRITE — freeze-at-sale (D-2: changes apply prospectively, rows never retroactive derivations) — on ALL 6 `WorkspaceTokenUsage` creation seams (orchestrator streaming/runAgent + costQuotaService OCR/embed×2/ingest, SC-4 arms included D-5); the ORIGINAL PRICE stays intact in the 203 columns (D-3: the new nullable `billedCost` column carries the amount billed to the customer; earnings = billed − original; walls/budget unchanged D-4). The FEATURE is LICENSE-GATED (D-1, new flag `saas_pricing_markup`: community false → 402 frozen + UpgradePrompt arm + zero stamp; enterprise true, licenses without the flag inherit the default tier via overlay — the license-tool untouched D-8): implemented in the admin console (Settings → Advanced → "Prezzi SaaS") NOT in the community-tier surface, as requested. API: `GET/PUT /api/system/saas-pricing` + `GET /api/system/saas-pricing/summary?days=7|30|90` (requireFeature+requireAdmin, mount on full prefix — a mount on /api/system 402-poisoned the sibling routes, bug caught by the dlpBackfill battery); the per-chat/today cost endpoints finally MOUNTED on `/api/workspaces` with `billedByCurrency` (the CUSTOMER dashboard: the spend rows in TokenStatsDetail — original cost always visible + "addebitato" when the markup makes it different). Admin UI: `SaasPricingPanel` (markup form + per-currency original/billed/earnings card + per-model table, always the original column) + SETTINGS_SUBSECTION registries (parent/permissions/modify "advanced") + menu/page parity. Batteries: server jest +1 suite (15+7 tests green, PRE-EXISTING 10-suite-fail baseline unchanged), shared 879/879 (guard 14→15), frontend 181/181 + i18n ×8 (26 keys), typecheck/lint/knip(delta-0 CurrencySummary un-export)/turbo build 6/6 green.
- **Widget: the welcome screen icon no longer "schiaccia" on short panels (20261015-icon-squash)**. Reproduced in headless: on low-height panels (admin preview ~430px, phones, or the PII prompt on open that takes up space) the WelcomeScreen column was `h-full` with overflowing content — the default flex-col compressed the children and the circular avatar collapsed to **0px height** (geometry dump: `welcomeIcon [48,0]`). Two-screw fix: root `min-h-full` (grows to contain the content — the message area scrolls instead of clipping; centering unchanged when there is space) + `shrink-0` on the `w-12 h-12` avatar circle (exempt from flex compression in every layout). Post-fix geometric verification: `welcomeIcon [48,48]` at 400×430 / 420×500 / 900×900; desktop byte-invariant (same position/size). Updated seam pins: +1 pin in `welcomeScreen.seam.test.ts` (min-h-full + shrink-0, collapsed form forbidden) and canonical avatar class updated in `widgetEmbedLayout.seam.test.ts`; IIFE bundle `dist-widget/app.js` rebuilt.
- **Widget: the PII consent appears on panel OPEN (20261015-pii-open)**. `PIIWarningPrompt` no longer waits for the first focus of the input field: an opening effect shows it as soon as the restore of the saved consent (postMessage handshake `sc-widget-{id}-consent`) resolves WITHOUT consent — the visitor sees the notice ("Your conversation may be processed by AI. Do not share personal information.") with the "I understand" button right away, without having to click in the box first. The gate stays unchanged: until sending is accepted (textarea + welcome chip via `handleSend`) it is blocked and the input signals the prompt; after acceptance you write/send as before and the consent stays sticky for the session (those who already accepted see neither the prompt nor a flash — the `consentRestored` flag waits for the restore result before showing the prompt; the reveals on focus/send remain as pre-restore fallback). IIFE bundle `dist-widget/app.js` rebuilt; widget-embed/dlp e2e updated (removed the reveal via `dispatchEvent("focus")` — the button is now visible with the panel open) +1 seam pin in `chatPanel.seam.test.ts`.

## [v0.30.0] — 2026-10-12

### Added
- **Motion battery v0.30 — MOT-01/MOT-02 (Phase 230)**. The per-surface table `230-MOTION-BATTERY.md` (audit: implemented-226/227/229 + added-230 + invariants with evidence — the site is THE source; nothing invented where the site is static: doc-table rows, dialog/dock non-scroller). **Real fill**: `components/motion.tsx` = verbatim PORT of MotionSection-Stagger (staggerChildren 0.08/item 0.5s y20 bezier(0.22,1,0.36,1)/once -80px, typed Variants, reduced→0 timing-only D-14-02) applied to the scrolling CARD-GRIDs (Archives + Widgets ×2); widget Welcome chips = pure CSS stagger (scRevealItem + delay calc(--sc-i×80ms)); jsdom IntersectionObserver stub for whileInView. **Presentation-only review**: the framer consumers (3: empty-state mounts/MotionConfig/motion-port) carry ONLY constant timing — no application state in the motion (grep/knip-proven); widget = zero framer. Battery 1561/1580 + widget 377/377 + build smoke; runtime e2e (scroll/once/reduced browser) = UAT owner operator-gated (Windows #28).
- **Widget Preact at the site's canon within the iframe constraints (Phase 229, WID-01)**. **site-derived default tokens**: the widget's @theme/--root forked on the site's values at pin `65314746519c` (card/muted/border/primary/destructive oklch — indigo primary-50..900 scale removed, zero consumers) with **NEW --widget-border/-destructive/-warn/-cursor** site-derived and `--widget-primary` default = site; **the customer's OVERRIDE CHAIN INTACT** (`useWidgetConfig` inline setProperty — the customer's overrides ALWAYS WIN over the defaults, seam pin). **Inter font vendored in the IIFE**: `@fontsource-variable/inter` (OFL, license gate PASS + notices regenerated) + `@font-face` latin/latin-ext + vite `assetsInlineLimit` (woff2 inline data-URI — cross-origin fetches impossible in opaque/air-gap iframes) + body font-family. **Token skin surfaces**: Fab/Panel/Header/Area/Bubble/Input/Welcome/Error/RateLimit/Fallback/PII/Lead/Contact — shadow-lift idiom, bg-card/bg-muted/token borders, destructive/warn banner var-driven: **23 hex remediated**; **INVARIANTS**: ProductMark (favicon-matched fill #FDFAF4 + brand fidelity #4c6ef5→#973C00 stale-indigo fix) and boolean privacy badge (hard-never) ZERO diff; 7 updated skin seam-pins (strength unchanged). **Pure CSS motion** (FND-04: no framer in the IIFE bundle): FAB scFabIn 0.25s ease-out + panel/banner entrances tw-animate `animate-in duration-200` (real use of the 225 D-10 wiring; removed the DEAD keyframe `panelOpen` never defined) + `prefers-reduced-motion` 0.01ms site form. **Flows UNCHANGED**: loader/session/redis/rate-limit/PII, two-step embed/CORS, storage postMessage handshake, helmet posture — diff-quiet proven. Gates: widget build (tsc) + **build:widget smoke** (IIFE single-file self-contained, font inline) + suites 377/377 + i18n ×8 + knip delta 0 + changelog; widget-embed e2e operator-gated (Windows #28 + enterprise JWT → UAT owner).
- **Secondary surfaces restyling v0.30 — forms/tables/prose/empty-states as site pages (Phase 228, UIF-03)**. Form primitives ×**7** at the site's verbatim at pin `65314746519c` (input h-9/rounded-md/px-3/ring-1 · textarea min-h-[60px] · label peer-disabled:opacity-70 · checkbox rounded-sm border-primary/checked:bg-primary · select h-9/rounded-md · switch h-5 w-9 border-2/ring-1 · radio ring-1) — **app a11y arms KEPT** as documented THEME-EXTEND (aria-invalid/dark/disabled/hit-area/size-variants — absent in the site); the MULTIPLIER: every form in the app follows with the touch of the 7 primitives. **ui/table** = doc-table idiom (thead band bg-muted/foreground/w600 + padder py .6rem/px .75rem) → 12+ consumers inherit (EventLogPanel already via base = scan-first INVARIANCE). **Prose markdown**: `.md-prose` block = verbatim fork of the site's `@utility prose-doc` (h1/h2/h3 font-display tracking, a-primary/underline-offset-3, code/pre/blockquote/thead values) adopted on DocumentViewerPage/ArchivePageFullView/WikiPageModal/OcrPreviewModal/SynthesisDiffView — `utils/markdown.ts`/hljs barrel **BYTE-UNTOUCHED** (FND-05 skin-only), `.chat-ai-body` 227 ZERO diff. **Empty states** site idiom (DocumentsPage foreground title; widget-archive/html-snippets already canon = invariants) + **24 headings** h2/h3/h4 of the Settings*/admin sections with `font-heading tracking-tight` (card-Title idiom §CVA) — master menu/lattice/parity ZERO diff (226 contract). Gates: typecheck 6/6 + lint + knip delta 0 + i18n ×8 (zero strings) + changelog + battery 179/179 + WCAG-AA re-run (muted 5.84/7.45/7.62 + thead bands — no skin degradation) + e2e operator-gated (Windows #28 → UAT owner).
- **Chat skin v0.30 — the SPA chat surfaces as site pages (Phase 227, UIF-02)**. Empty state = site hero (ChatEmptyState/ChatWordmark): hero-badge outline `border-primary/30 bg-primary/5` + Sparkles (carries the existing READY string — zero new i18n keys), 2×2 board = hero-visual card `rounded-2xl border bg-card shadow-lift`, quick-cards card idiom (`rounded-xl` + shadow); motion mount §Motion VERBATIM via **framer-motion — the FIRST real consumption in the SPA** (App root `MotionConfig reducedMotion="user"`, FND-04; knip D-12 entry removed in the same plan — comment prescription REMOVE-on-consumer). Message shells: user bubble `rounded-2xl` + ai-shell `rounded-xl` + `shadow-soft` §CVA (border var-driven UNCHANGED — R-1 contrasts 5.30/7.64/14.49); message entrance already at site-timing (150/200ms + reduced-motion arm) — zero double animations; canon remediation: hacker cyan and model-dot `#00d4ff` → `@theme` token `var(--color-hacker-neon-cyan)` (byte-parity), legacy chat alias (text-muted/text/surface-hover UNDEFINED) → canonical token classes (stage-2). Composer: dock `rounded-t-2xl` on `chat-input-panel` (glass idiom 4.3.1 + focus glow UNCHANGED; send/stop/more already CVA-shaped — byte-parity pipeline); streaming cursor `.chat-cursor` pure CSS UNCHANGED (4.7.1: the cursor = the only streaming motion). Citations: entry `rounded-lg` + number glow from `var(--chat-citation-glow)` var-driven; `.chat-citation-count` hacker hex → var (same value). RightPanel restyle-in-place: SectionTitle/header → `font-heading` tracking-tight site card-title idiom, StatCell → card `rounded-lg border-border bg-card shadow-soft`, tw-animate entrance `slide-in-from-right-4 fade-in duration-200` — non-blocking click-through CONTRACT INTACT (privacy suites green). Toaster (sonner already in use): site `toastOptions.classNames` VERBATIM (bg-background/text-foreground/border-border/shadow-lg + description/actionButton/cancelButton) with documented THEME-EXTEND (hacker→dark mapping, custom lucide icons, radius var); dead classNames hook removed (zero repo-wide refs). Chat badges (model/privacy) and menus = §CVA verbatim — server-truth/Online-Air-gapped badges UNCHANGED. Gates: typecheck/lint/knip(i18n:check ×8 (zero strings touched)/changelog/frontend battery 179 suites (1580 total = baseline) ALL GREEN; knip delta-vs-baseline = 0; WCAG accents re-run on light/dark/hacker = the L438 perimeter values not degraded (5.30/7.64/14.49 to-the-hundredth, transient 225-method script); e2e chat-flow/chat-edit-regenerate/upload-chat-rag OPERATOR-GATED (Windows #28 family: host stack down post-restart — testid/role selectors INTACT by construction, zero edits to the specs).
- **Shell & navigation restyling v0.30 — rail/cmdk/user-dialog/settings as the site's internal pages (Phase 226, UIF-01)**. Rail (AppSidebar): appName in `font-heading` Space Grotesk tracking-tight (site card-Title pattern), skin token-only (sidebar-map 225 — zero hex, zero per-theme branch, w-64/w-15 and R-7 invariants UNCHANGED); ChatSidebar rows already at canon. Cmdk overlay (AppNavOverlay): desktop CommandDialog override `rounded-2xl! ring-0 border-input shadow-lift duration-200` (entrance/exit = the base dialog's `data-open:animate-in` idiom — zero double-anim) + mobile sheet arm `rounded-t-2xl shadow-lift`; **navModel/RBAC diff-empty** (EXACT filter unchanged, contract). User dialog: desktop + mobile <768 Sheet arms at overlay canon (zero vaul — rejected by the 224 audit). Settings master-detail: panel headings `font-heading` + menu `ui/settings-menu.tsx` sent for INVARIANCE (contract selectors `.settings-menu-item`/`data-active`/`?tab=` intact — pinned by settings-menu.test + hacker-invariants; active = color-mix oklab primary-tint ALREADY canon). Motion: the §Motion mandate follows the site's EVIDENCE — the shell = static + tw-animate (like the site's navbar); the first real framer consumption lands with the surfaces the site actually animates (227 empty-state) — knip D-12 exemption remains documented (zero consumption, zero placeholder). E2E navigation selectors intact (Playwright operator-gated: host stack down post-restart — WINDOWS #28 family).
- **Restyling foundations v0.30 — the site's tokens/fonts/themes land on the frontend (Phase 225, FND-01..06)**. The 26 shared semantic tokens (`:root`/`.dark` of `packages/frontend/src/index.css`) carry the site's **VERBATIM** oklch values at the audit pin `65314746519c` (UI_AUDIT §Token) — value-only swap, classes/consumers intact (stage-1 non-breaking); legacy alias (`--text`/`--text-muted`/`--text-subtle`/`--surface`/`--surface-alt`) become `var()` on the canonicals (final sweep = 231); NEW-canonical brand family (`--brand*`/`--gradient-brand`/`--gradient-hero`/`--shadow-soft`/`--shadow-lift` with `@theme inline` mapping), Font vendored self-hosted: **Inter** (sans) / **Space Grotesk** (display + heading, site pattern) / **JetBrains Mono variable** via `@fontsource-variable` imported in `main.tsx` (geist/source-serif-4/JBM static removed). Hacker theme re-derived from the site's dark hue with neon family **PRESERVED** (all ≥4.5:1 re-proven on the new base); mechanical derivations documented in head-comment (`derivazioni v0.30`): chat surfaces → token map, chart ladder oklch hue 45 (L .62–.95 × C .20–.04), sidebar → card/foreground/muted/primary, status re-tuned only where the gate required (error-text/warning-border light). **Deterministic WCAG-AA** gate on the critical pairs × light/dark/hacker: 40/40 PASS (37 automatic + 3 site-parity exemption §Decision — primary 3.82:1 parity wins). Adoptions through the gates: **framer-motion ^12.43.0** (SPA-only, documented knip exemption — the use is 226-230), **lucide-react 1.45.0**, **tailwind-merge ^3.7.0**, **tw-animate-css ^1.4.0** in the widget (+ CSS wiring `src/widget/index.css`, the USE is 229); notices regenerated (792 deps) with license-policy/self-check green; `AGENTS.md` §Theme & CSS rewritten to the new canon (stale primary-50..900 claim removed). No i18n string touched; widget src intact (widget font/motion = 229).
- **Runtime-configurable upload wall — `MAX_UPLOAD_SIZE_MB` (env)**. The hardcoded 100 MB cap (multer D-04/D-02, `express.json` D-09, Zod cap `createUploadDraftSchema`, `CONNECTOR_INGEST_MAX_BYTES`, nginx `client_max_body_size` and the frontend client wall) becomes ONE env key (default `100`, range 1–2048 — ENV-only infra key, never DB/UI, restart re-seeded) that moves ALL the multer instances simultaneously: server multer (documents + upload drafts + plugin .zip), collector multer (ingest), `express.json` body limit, shared Zod cap (sync to the shared `uploadSizePolicy` via `setUploadSizeLimit` inside `getEnv()`), connector pre-dispatch wall, nginx (compose derives `NGINX_MAX_UPLOAD_SIZE=${MAX_UPLOAD_SIZE_MB:-100}m` for the new envsubst template `docker/templates/*.template` — the nginx image applies it at runtime, no rebuild) and the frontend, which reads the value LIVE from the bootstrap payload `GET /api/auth/auth-config` (`maxUploadBytes`, historical fallback 100 MB pre-fetch). i18n copy with `{{limit}}` placeholder (5 keys × 8 locales, parity verified). Consumption convention documented in `config/env.ts` (fallback `?? DEFAULT_UPLOAD_SIZE_MB` from shared — unreachable in prod thanks to the Zod default, tolerant of the 154 partial env mocks; multer 2.4 validates the limits at construction). Parity sentinels 120→121 (server) / 16→17 (collector) + `.env.example` + `docs/CONFIGURATION.md` + `docs/API.md` + `docs/PLUGINS.md` updated.
- **Milvus provider + docker services + docs (Phase 223, VDB-01..04)**. Milvus is selectable as the **4th vector DB provider**: `VECTOR_DB_PROVIDERS` enum additively widened (default `lancedb` unchanged), runtime config via Settings (URL/token on `VECTOR_DB_URL`/`VECTOR_DB_API_KEY`, env alias `MILVUS_URL`), **explicit connection test** via `POST /api/system/settings/vector-db-test` (requireAdmin, test-before-save) + milvus arm in the probe wizard — real and clear error when unreachable (never fail-silent, never tokens in messages/logs). `MilvusProvider` in the collector with the Qdrant-parity contract (per-workspace collections, PK = logical chunk-id, idempotent upsert, filters exclusively narrow with MANDATORY workspaceId arm, `consistency_level: Strong` for read-after-write, on-demand collection load, idempotent delete-by-expression on the missing collection) — SDK `@zilliz/milvus2-sdk-node` **^2.6.17** ↔ Milvus 2.6 LTS, pure-JS gRPC, SDK telemetry absent/disabled on the client (air-gap posture, unit pin). **DEDICATED milvus+etcd+minio services** in the compose (`docker/docker-compose.yml` + `infra`) as an opt-in `--profile milvus` profile with official healthchecks (curl healthz 9091 / etcdctl / mc ready local), pinned tags (v2.6.22 / etcd v3.5.25 / minio RELEASE.2024-12-18T13-15-44Z), dedicated volumes (never the app's MinIO); `.env.example` documented. Battery: SDK-mock unit (telemetry/trace pins, parity matrix) + skip-guarded integration twin (`MILVUS_AVAILABLE=true`) + envExampleParity (16/120 keys) + operator docs (CONFIGURATION/SCALING/API.md).
- **Online/Air-gapped indicator + click-through panel (Phase 222, PRIVIND-01..03)**. Every message (user and assistant) shows the **Online**/Air-gapped badge derived server-truth from the `privacy` aggregate of the done event (221 contract); messages without the datum (old/pre-done) show nothing invented; the aggregate is also additively persisted in the user row's metadata (reload-symmetric). The click opens the **request panel** in the RightPanel: `privacy_ledger` rows of that request (chat/by-document/by-OCR-job/by-synthesis-run) via the NEW SCOPED endpoints (`GET /api/workspaces/:wid/chats/:cid/privacy-ledger`, `GET /api/documents/:did/privacy-ledger`, `GET /api/ocr-jobs/:jid/privacy-ledger`, `GET /api/synthesis-runs/:rid/privacy-ledger`) with access guards IDENTICAL to the underlying surface (404 non-oracle) — the admin permission `privacy:ledger:read` remains only for the admin panel. Opening/closing during streaming does NOT block or glue the token flow (dedicated e2e). The non-chat surfaces (upload draft, OCR card + preview, synthesis run) expose the recorded outcome (chip + inline detail); the synthesis rows now declare `pipeline:"synthesis"`. Visitor widget: **BOOLEAN ONLY** — badge with verdict and card-only copy, NEVER the payload (hard-never P5 extended). +1 scoped server suite (11 tests) + synthesis-tag pins (2) + widget contract (7) + e2e.
- **Privacy Ledger — online/local log of LLM requests (Phase 221, PRIVLOG-01..04)**. Every call to an external LLM/provider — chat (ReAct/streaming, JWT + widget), automatic titles/tags, synthesis, OCR vision, DLP NER, topic classification, plan runner, cloud embeddings (via collector receipt) — produces ONE `privacy_ledger` row with the **online** distinction (data sent to a remote endpoint — the ollama `:cloud` models ⇒ online EVEN IF the daemon is local: the daemon relays the payload) vs **local** (metadata only: pipeline/provider/model/bytes). The online entries record the transmitted payload in **DLP-masked canonical** form ([REDACTED]) with a 64KB cap — the ledger is never a second channel of sensitive data, independent of the DLP_ENABLED switch. Client-level wrapper (method-wrapper in `getOllamaClient` + `streamLLM`/`callNonStreamingLLM` dispatch for the non-ollama arms) — default coverage of every consumer. Admin panel (Settings → Advanced → Privacy log) on its own endpoint `GET /api/privacy-ledger` with direction/origin/chat/user filters + pagination; append-only permission **`privacy:ledger:read`** (46th); hourly pg-boss retention cron (`PRIVACY_LEDGER_RETENTION_DAYS`, default 30, 0=never); fire-and-forget write (never blocking the stream). +7 server suites (21+ tests), +8 UI arms (empty/loading/error/populated/long-text/overflow).
- MCP OAuth configured-providers visibility signal (2026-10-07 quick
  20261007-mcp-oauth-providers — closes the UX half of pending todo
  `quick-mcp-oauth-start-400-auth-cascade`). `GET /api/mcp-connections/oauth/providers`
  (mcp:oauth:manage) returns `providers: [{ id, configured }]` for the three
  registry keys — boolean surface ONLY, no client IDs/redirect URIs/secret
  material (T-200-13 posture, connectors Phase-200 precedent). The MCP
  settings surface pre-gates Connect/Reauthorize: `configured=false` renders
  a disabled "Client OAuth non configurato sul server (env)" hint instead of
  a live button that would 400 (`.env`: GOOGLE_CLIENT_* were commented),
  while an unavailable signal keeps the button live (fail-open; the server
  400 arm stays the backstop). +1 key × 8 locales, +3 route pins, +3 UI arms.
  The 401-cascade half of the todo is closed as not-reproducible (stateless
  HS256 sessions, the 400 never navigates; the return-link handler toasts +
  refetches, no auth decision) with the resolved file documenting the
  diagnosis in `.planning/todos/completed/`.
- OCR and wiki-archive embeds enter the usage LEDGER with real-or-fallback
  pricing (2026-10-06 quick 20261006-ocr-pricing, FT-2). The vision OCR
  pipeline now captures the usage SPLIT (ollama's prompt_eval_count = the
  image+prompt side — before: only the completion-side eval_count was
  counted) and settles the run through the LEDGER: one WorkspaceTokenUsage
  row either priced (the 203/209 per-user pricing for the vision model) or
  SC-4 fallback-priced (never free — a settled estimate with no priced row
  would otherwise EVAPORATE at the next balance reconcile, self-refunding
  the walls); the token wall true-ups EXACTLY on the prompt+completion sum.
  Same treatment for the wiki/archive-page embeds: the collector's wiki-page
  response now carries the usage (per-call capture, additive) and the server
  settles through the archive-namespaced ledger row — local embeds stay
  never-row ($0 real). CPU tesseract runs settle 0 with no row.
- The draft legs' ingest wall (2026-10-06 quick 20261006-draft-leg-holds,
  FT-1 — the quick-7-track's remaining metering follow-up). The draft
  assign/retry commit doors NOW reserve the DUAL ingest wall (€ + tokens) on
  the DRAFT OWNER's budget (draft.uploadedBy — owner-fair metering: a
  collaborator assigning the attachment stages the spend on the uploader's
  credit, the same principal the OCR KB leg uses); breach = the 409 quota
  family BEFORE any leg dispatch (partial-free). dispatchRagLeg attaches BOTH
  holds to the document it mints — the collector callback settles them with
  the QT-4 machinery (zero new settle plumbing); the retry re-reserves (the
  failed attempts refund through the callbacks/reaper).
- The TOKEN-COUNT wall is live (2026-10-06 quick 20261006-token-wall, QT-4).
  The legacy token quota (207/216-retired fields) came back as an ACTIVE
  counter-cap beside the € budget — no migration: the kind-extension idiom
  (unit-per-kind: the balance/hold rows of kind "tokens" carry TOKEN counts
  in the integer columns; the reset ledger already sweeps kind "tokens")
  applies. Resolution: tokenQuotaUnlimited → per-user override
  (tokenQuotaLimit, admin-only keys) → the QUOTA_TOKEN_DEFAULT preset → unset
  (fail-open). `reserveUsageHold` = ONE transaction carrying BOTH walls (a
  turn starts only if the € AND the token-count pass; breach → 409
  quota:"cost" / 409 quota:"tokens" + limit/used advisories); the settle is
  kind-aware — the token hold TRUE-UPS EXACTLY from the run's real
  prompt/completion counts (both-ways refund window per 216). Covered:
  every turn entry point (chat/widget/connector), the document upload +
  edit re-ingest, the manual archive-reindex embed, the OCR vision jobs
  (exact from the reported totalTokens). The quota read/dialog expose the
  tokens block (additive-optional). +19 pins; all batteries green.
- Named-plan tier catalog for the per-user credit (2026-10-06 quick
  20261006-quota-tiers, QT-3). The cost quota now resolves THROUGH a named
  plan: the admin authors the catalog in the quota presets (JSON setting
  `QUOTA_COST_TIERS`, shared-schema validated, 1..50 tiers), assigns a plan
  per user (admin-only, like the raw € override — the two are mutually
  exclusive on the wire with a single-body tier→custom switch), and the
  resolution chain reads override > TIER > preset (a broken catalog or an
  unknown tier falls through to the preset — fail-open, D-08). The quota
  read/dialog carry the assigned tier (`cost.tier`, `source: "tier"`); the
  dialog renders the native tier selector (the € arm disables while a plan
  is selected); `users.costQuotaTier` = the additive migration
  `20261006171237_add_user_cost_quota_tier` (migration audit all-additive).
  +17 pins across shared/s/routes/UI; +7 i18n keys × 8 locales.
- The ingest-hold now covers the un-metered embed channels (2026-10-06 quick
  20261006-ingest-hold-channels, QT-2). Manual archive reindex (archive:write)
  meters each page's cloud-embed cost on the acting user's hold-and-settle
  budget (reserve pre-dispatch per page, estimate-grade settle, refund on
  failure) and the loop HALTS on breach — no paid embeds past the plan;
  the hourly consistency healer stays un-metered (owner-neutral system
  maintenance). OCR jobs meter their VISION token spend the same way
  (estimate = fallback rates × conservative 2000 input tokens/page, hold id
  persisted in the job result JSON — no migration): a breach flips the job
  FAILED with the quota message; complete settles estimate-grade; fail and
  cancel refund. No-charge by design (annotated): the parse-only archive-page
  dispatch and the admin DLP masked-reembed. Registered follow-up: the
  chat-attachment draft RAG leg needs a hold-job keying (schema work, own
  task). +10 pins; server battery 358/358 (5188) runInBand.
- Plan-at-birth for sponsored sub-users (2026-10-06 quick 20261006-plan-at-birth, QT-1).
  A BOUNDED sponsor (its own cost plan set, unlimited flag false) births each
  sub-user with the SAME costQuotaLimitCents — every user keeps an own
  balance, the lattice invariant is "sub plan ≤ sponsor plan" (mirror of the
  quick-7 born-in-surface), never infinity delegation. Unlimited/plan-less
  sponsors birth the bare default (the resolve chain governs at read time —
  system preset or unset until the admin assigns the plan; never a fabricated
  limit); admin-side creation stays bare (D-12). The plan CHANGE stays
  admin-only. +3 pins (agencyRoutes 19/19).
- Attachment notice for the attached-file-before-ingest race (quick from the
  storage gap-close session — the implementation file of the already-committed
  test + consumers). When a chat message's attachedDocumentId resolves a
  document with ZERO chunks at ask time, the handlers inject an honest
  "attachment not ready" notice chunk instead of a silent empty ragContext:
  the model used to answer the canned "no information found in the workspace
  documents" sentence — a FALSE empty-KB report when only the fresh
  attachment was not indexed yet. Still-processing/failed/cancelled arms +
  collector-fed progress suffix + the anti-rule-3 instruction.
- deriveDocumentName arm 4b — the fileName fallback inside the content chain
  (quick 261006-s8v). A file ingest whose content yields NO structured name
  (no extractedTitle/H1/sentence, no llmTitle) still shows the file that
  generated it (toSingleLine + placeholder rejection + 255 cap preserving the
  extension); it loses ONLY to the structured arms, and the kind+date
  terminal now fires strictly when NO usable fileName exists either. Applies
  to the archive-import and OCR-import seam arms.
- Read-only quota band mode for `QuotaUsageCell` (2026-10-06 quick
  quota-band-readonly — the colquota task's declared out-of-scope executed).
  `onManage` is now OPTIONAL: absent renders the same bands as INERT spans
  (same band classes, same unset tooltip, same text, same
  `data-testid="quota-cell"` wrapper) with no Manage affordance — fetch and
  error arms byte-identical in both modes. The users-table READ arm now
  shows LIVE quota bands to the Phase 213 read-only audience (agencies,
  `agency:users:manage`) without the dialog click-through: its save always
  carries admin-only fields (guaranteed 403) and sponsor quota management
  stays the Team tab storage-only editor (920b subset rule). +2 real-battery
  arms (inert-band identity, unset tooltip on both spans) + `data-manageable`
  pin flip. Frontend 174/174 (1514).
- Sponsor-scoped model/provider enablement for sub-users (2026-10-06 quick 7,
  CLOUD-02 extension). The models and providers a sponsored sub-user can VIEW
  and USE are now decided by its parent (sponsor), not only by an admin:
  - The enablement route family (PUT `:userId/cloud-model-mode`, PUT/DELETE/GET
    `:userId/model-access`) moved from admin-only to
    `agency:users:manage` + sponsor-scope (admin OR the target's ACTIVE
    sponsor; self-service refused — a sub-user never widens its own surface;
    cross-scope/nonexistent target → 404 scoped-miss, never a leaky 403;
    the permission is non-delegable, D-03 — reads and writes share ONE trust
    model). Audit events now carry `actorIsAdmin`.
  - Picker visibility: in custom mode a provider with ZERO visible models
    (no local + no allowlisted) is hidden entirely — the sponsor's enablement
    governs provider rows, not just model rows. Mode "all" users keep the
    byte-identical surface; local models are never filtered (D-02). Usage is
    still gated by the orchestrator (`isModelEnabledForUser`).
  - Sponsor UI: the agency Team tab gains per-row "Cloud Models" action
    reusing the admin `UserCloudModelsEditor` (existing i18n keys — no new
    locale strings).
  - quick-7 FOLLOW-UP (2026-10-06, same quick — run on request): the
    sponsor's enablement WRITES are now server-side surface-ceilinged ⊆ its
    own visible surface (`actorModelSurfaceOrAdminNull`: grant of a key
    outside the sponsor's allowlist → 403 BEFORE the provider probe — no
    exists-enumeration of foreign surfaces; mode "all" on a sub-user → 403
    for a custom-mode sponsor; revocations and mode "custom" never blocked;
    admins terminal — no ceiling, own mode irrelevant). Sub-users are BORN
    inside the surface: `createSubUser` inherits the sponsor's
    `cloudModelMode` (custom+empty for bounded sponsors — never the default
    'all' bypassing its own limits from birth; admin-side keeps the default,
    D-12). Quota idiom ("Sub-user storage quota cannot exceed your own
    limit") + D-09 submit-time invariant; residual: NO cascade clamp on a
    later sponsor-mode change (same submit-time property of the D-09
    permission lattice). Admin reachability quirk fixed: the Models action
    renders in the READ arm too (SettingsUsers actions cell, admin-gated —
    agencies keep the Team tab entry; Phase 213 read-only pins intact).
    Also fixed: quotaRoutes TS2532 (920b89ea5 left the typecheck gate red)
    as a separate attributed commit.
- Widget ownership model (2026-10-05 "wown", quick 261005-scn). Widgets now
  have **owners** (their creator) and **users** (per-widget grants):
  - `widget_users` join (additive migration) + `users.widgetQuotaLimit`
    per-owner ceiling; NULL/fail-closed 0 — untouched installs see zero
    behavior change (the `maxSponsoredUsers` Phase-206 lattice idiom).
  - Widget CRUD re-armed for non-admin OWNERS: `POST /api/widgets` rides the
    new `widget:manage` permission + the admin-assigned ceiling
    (breach → 409 `{ error, quota: "widgets" }`); the install-level license
    gates (`widget_enabled` / `max_widgets`) ride unchanged. GET list/detail,
    PUT settings + workspace bindings reach creator | widget-user | admin
    (foreign ids stay non-enumerating 404); DELETE stays creator | admin.
  - New admin section in the widget area (`/widgets?tab=quotas`, Quota
    tab): per-user rows — user | owned | max-widgets — with assign / clear
    (null) writes, paged search, audit-logged (`user.widget_quota.updated`).
  - New per-widget "Utenti" tab (WidgetDetail, edit mode): the OWNER selects
    the widget's users (replace-set PUT, grant directory probe
    `/widgets/owner-user-search` — identity-pick surface, no emails); granted
    users get the read-only arm.
  - Tests: 30-pin server matrix (widgetOwnership.test.ts), frontend arms
    (WidgetUsersTab/WidgetQuotasTab), e2e journey (widget-ownership.spec.ts).

### Fixed
- **pgpass stack-up jest worker crash at a live Postgres (Phase 235 — HARD-01, v0.31)**: with the DB
  reachable, the three toolCalls suites (openai/anthropic/ollama — plus llmStreaming) died with
  `ERR_UNHANDLED_ERROR` because their env-mock replaced `getEnv()` WHOLESALE without `DATABASE_URL` →
  `utils/prisma createAdapter()` built a passwordless pool → pg consulted pgpass at SASL → after the
  jest teardown the sandboxed require returned undefined → `pgPass is not a function` → unhandled
  Client `error` → worker death (zero test results). Root-fix: the env-mocks move to the
  connectors-canon requireActual-partial (deterministic literal overrides preserved byte-faithfully)
  WITH the `DATABASE_URL` param, plus `jest.mock("../utils/prisma")` via `createMockPrisma` — unit
  tests never open real pools again, per the AGENTS canon. Declared belt: `src/__mocks__/pgpass.js`
  no-op stub (plain CJS — pg is untransformed and calls the module itself, pgpass's real
  `module.exports = function` surface) mapped for `^pgpass$` in the server jest config; any residual
  consult degrades to a clean DB-down connection failure instead of a crash. Static regression gate:
  `pgpassStackUpGate.test.ts` (stub surface pg-native, mapper entry, DATABASE_URL in every gated
  env-mock block, self-test). Proven A/B bifase (`postgres:16` up/down): the full turbo battery
  (6/6 tasks, 371/371 server suites, 5348 tests) is green in BOTH postures. Companion:
  `docs/E2E_TELEGRAM_FRESH_STACK_RUNBOOK.md` (operator-ready runbook for the WINDOWS #36 evidence
  tier — the run itself stays owner-gated, never auto-flipped).
- Coolify DATABASE_URL interpolation P1013 crash-loop (deploy incident 2026-10-07): the compose
  interpolated POSTGRES_PASSWORD straight into the DSN and the runbook taught `openssl rand
  -base64 32` — base64's `/ + =` characters are URL-hostile and Prisma died with `P1013: invalid
  port number` BEFORE migrate, per-restart (crash-loop; the entrypoint's provisioning/client-generate
  are fine with the v0.29 boot-tool bake). Fix: the coolify compose accepts a full `DATABASE_URL`
  passthrough (verbatim when set) and documents the URL-SAFE password rule (`openssl rand -hex 32`);
  COOLIFY.md/DEPLOYMENT.md updated. Deploy-side remedy: set a hex value in the Coolify env UI and
  sync the running pg (ALTER USER, or a fresh volume if the DB is disposable) — the pg image ignores
  POSTGRES_PASSWORD on an already-initialized volume.
- Milvus "Test connection" posture (UAT F6-A, owner decision 2026-10-07): the SSRF guard gains
  `allowPrivate` (RFC1918 10/8 + 172.16/12 + 192.168/16 and ULA fc::/7 — ONLY with an explicit opt-in;
  loopback/link-local/cloud-metadata stay under their own keys) and `probeMilvusConnection`
  exposes the two postures NEVER mixed: the WIZARD probe-vector arm (unauthenticated window) stays STRICT
  T-223-01 (allowLoopback:false, no allowPrivate — the helper's default), the SETTINGS test
  (requireAdmin + test-before-save, mail-test idiom) opts IN (`allowLoopback:true + allowPrivate:true`)
  so the local compose/bridge/LAN topologies — the documented self-hosted scenario — can
  verify the connection (systemic false negative before: the guard blocked EVERY local endpoint;
  previous allowLoopback:true = the Ollama arm). Pins: ssrfGuard.test ×4 F6-A arms + vectorDbProbe
  (strict default vs settings loose, 3-ary route-pin args) + SCALING/API docs updated.
  Verified LIVE: `http://127.0.0.1:19530` (Milvus compose) → `{ok:true}` from the settings test.
- MilvusProvider: the defects found BY the live twin during UAT (2026-10-07, `/gsd-verify-work 223`). The
  unit suite was green with mocks that encoded the WRONG shape of the SDK status: search/query
  (SearchResults/QueryResults) NEST the status (`{status:{error_code,reason},...}`) while the provider
  read `error_code` top-level → EVERY successful search was discarded as "failed: undefined" and the
  mutations (upsert/delete on MutationResult) did not check the status at all (gRPC resolves without
  throwing → silent server-side failures). Fix: `statusOf`/`statusSuccess` (normalizes nested+flat),
  fail-loud check on upsert/delete (idempotent not-exist arm), `hasCollectionSafe` pre-arm for
  search/getByDocumentId (the SDK search on a missing collection THREW a raw TypeError on a null
  describeCollection), explicit PK `id` in the search `output_fields` (the SDK omits the PK with explicit
  output_fields — the query includes it). Live twin on Milvus v2.6.22: 6/6 green + 44/44 unit re-run +
  `transformIgnorePatterns` allowlist for uuid@13 (ESM-only via SDK→parquetjs→thrift, double-boundary
  pnpm) that made the twin unrunnable (never run live in the phase: skip-arm only). D-03
  ("the integration twin proves it on a real container") was the only defense against the entire class.
- i18n catch-up ×8 for the Milvus keys (UAT F1 of phase 223): the provider commit (96dc5bbcf) had
  committed ONLY `en` — the 7 locale mirrors (it/ru/de/es/fr/zh/pt) were left uncommitted (verified:
  worktree at HEAD = 7×10 missing `settings.vectordb.*` keys, en fallback). Committed the mirrors +
  `settings.vectordb` added to the `i18n:check` namespaces (packages/frontend/package.json) — the group
  is now CI-enforced for future drift. (2026-10-07 `/gsd-verify-work 223`)
- MCP connection hard-delete 500 on PINNED connections (2026-10-07 quick
  20261007-mcp-pin-fk — closes pending todo `quick-mcp-delete-500`). The
  `ChatMCPPin.connection` FK is `onDelete: NoAction` and NEITHER delete path
  cleared the pins first: the generic DELETE route (and the marketplace
  uninstall) tripped P2003 (FK violation) on every pinned connection —
  surfaced as a blind 500 and the card stayed (mutation invalidation sat
  behind the error). The initial todo hypothesis (oauth cleanup cascade) was
  wrong: the revoke+wipe is best-effort fail-open by contract. Runtime fix
  (no migration): `chatMCPPin.deleteMany({ where: { connectionId } })` BEFORE
  the row delete in BOTH `routes/mcp.ts` Route 5 and `mcpUninstallService`
  — pins die WITH the connection (chats keep messages, lose only the pin
  rows of the removed tool source). +2 order-pinned server arms; the old
  "D-12 pins survive" test claim (which conflicted with the FK itself) is
  replaced by the cleanup pin.
- DLP audit history: the matched-text viewer on REQUEST-phase occurrences
  (2026-10-07 quick 20261007-dlp-history-shape — closes the v0.28 todo
  `quick-dlp-show-detected-text`). The dlpPlugin inlet/outlet wrote the raw
  scan shape (`{type, index, length, matchedText}`) into `dlp.input_match`
  and non-streaming `dlp.output_match` audit rows while DlpAuditPanel
  rendered only `match.text` — clicking "Mostra testo rilevato" on a blocked
  request occurrence showed an empty code box. The plugin now logs the
  UNIFORM `{type, text}` shape (the same shape the streaming-route
  `dlp.output_match`, the done-payload `dlp_matches` and the assistant
  `metadata.dlpMatches` already carry) and the panel falls back to
  `matchedText` for the immutable legacy rows; match items carrying no value
  under either key route to the type-only arm (never an empty snippet, never
  the silent no-details fallback). +2 server shape pins (inlet + outlet) and
  +2 panel pins (legacy-`matchedText` reveal, textless-item arm).
- Session-lock chain-tail re-arm fix — the connectors' `withSessionLock` and
  the MCP `withConnectionLock` now arm the NEW gate BEFORE awaiting the prior
  tail, and the finally deletes only an entry still holding the finisher's
  own gate (Broken Windows #36/#37, the 198 D-09 root cause). The old
  await-then-set order left a hole between the head's release+delete and the
  waiters' re-arms: with N piled-up burst bodies every waiter resumed from
  the same released gate and re-armed in FIFO microtask order — bodies ran
  CONCURRENTLY (4-body probe: peak concurrency 3) and the per-session D-10
  fresh-count trip was skipped (~2/3 of the telegram burst E2E runs). The
  minimal repair keeps the contract byte-compatible (same ordering, same
  error-doesn't-poison semantics, no new deps) and closes the concurrency
  hole deterministically; the gates' leak probe pins the self-heal. Pins:
  messageRouter.test withSessionLock (peak 1 + strict start/end alternation,
  4 overlapping same-key bodies) + mcpClient.test (same pin + map self-heal).
  The telegram burst E2E re-run on a fresh operator stack stays tracked on
  the still-open WINDOWS #36 row (the E2E-sprint residual batch).
- Uploads-list retries guarded against the running-leg double-dispatch
  (2026-10-06 quick 20261006-retry-inflight-guard). The user's ask's audit
  (per-file per-leg retry on failed AND non-failed items = present by
  design, D-01; the bulk retry strictly sequential — for-of awaits per
  file) found the ONE gap: a retry on an ALREADY-RUNNING leg was ungated
  both server-side (two collectors racing one source file: double holds,
  duplicated vectors) and in the UI (the buttons active during the run).
  Per-leg gate: the requested leg with a non-terminal derived status → 409
  {leg: "rag"|"kb"}; the other legs of the same body stay retryable (the
  mixed granularity); the gate precedes the MIME arms; the list's retry
  buttons disable while THEIR leg runs. +5 pins (uploads 121/121,
  PendingDocsPanel 24/24).
- OCR job preview: image|text correspondence broken across jobs (user
  report "il documento e il testo estratto non corrispondono" — the archive
  Lavori tab's preview shows the document on the left and the extracted
  text on the right). WITHIN one job the side-by-side is correct by
  construction (both panes bind to the SAME pageResults entry; the page
  image endpoint resolves that entry's imagePath; repair re-OCRs the
  stored PNG). ACROSS jobs the raw page files were FLAT and shared:
  raw_sources/page-NNNN.png|.md + concatenated.md keyed per-ARCHIVE only —
  a later job (another document of the same archive) overwrote an earlier
  job's page files, so the earlier job's preview rendered ANOTHER
  document's image beside its own (correct) text; the repair flow could
  re-OCR a foreign PNG and write that wrong text into the job's page
  result. Fix (forward-scoped, legacy paths stay readable): the OCR
  pipeline writes page files + the concatenated summary under the job's
  OWN dir (raw_sources/<jobId>/) — PDF loop, image branch, finalize and
  the repair rewrite — and the repair reads the STORED relative imagePath
  verbatim (basename-rebuild only for pre-fileorg entries); the orphan
  cleanup scans job-scoped dirs too (rm-recursive when the job row is
  gone). URL ingestion unaffected (content-hash-unique names). Pin: the
  image route serves REAL job-scoped bytes (ocr.test.ts).
- UserQuotaDialog reopen-hydration fix (user-reported: the unlimited/exempt
  switches and the recurring-reset anchor "don't survive" a reopen —
  SettingsUsers unmounts the dialog per open, and the open-effect hydrates
  arms): the effect re-loaded ONLY the token arm — the cost/storage
  unlimited switches reset to false and any re-save (the write is a
  FULL-BODY) silently CLEARED the stored cost/storage settings, and
  `resetAnchorDate: null` rode every blank re-save clearing the
  recurring-reset anchor. Now the read exposes the stored anchor (additive
  optional `resetAnchorDate` on QuotaUsage; `buildQuotaRead` emits it) and
  the dialog hydrates EVERY arm — switches (`source === "unlimited"`), the
  stored per-user overrides (€/GB; preset/tier sources stay blank per the
  "blank = inherit" copy) and the anchor (yyyy-mm-dd) — a reopen + save is
  IDEMPOTENT. Adjacent closed in the same dialog: the € arm was validated
  with the INTEGER token parser (parseLimit) with the token error copy —
  a stored 45.5€ override (which the new preselect surfaces) was
  client-rejected as "not a whole number of tokens"; the € arm rides its
  DECIMAL parser now (`parseEur` + `invalidCostEur` in the 8 locales), and
  the token-wall preselect honors its own comment (override-absent →
  blank — a preset-governed read no longer pins the resolved preset as a
  per-user override on re-save). Tests: quota routes anchor-read pin;
  quotaTiersUI reopen-hydration arms (flags + override + anchor preselect,
  idempotent re-save, decimal-€ round-trip, no preset pinning).
- Community widget freeze closed (server-side license gap over the 260826-ikk
  read-only list): the widgets router is now STRICTLY read-only on Community
  tier. `PUT /api/widgets/:id`, `DELETE /api/widgets/:id`, `PUT
  /:id/workspaces`, `PUT /:id/users` and `PUT /quotas` are license-gated
  (`requireFeature("widget_enabled")` → 402; `POST /` and the
  `/api/internal/widget` serving surface were already gated) — widgets
  created under an Enterprise license that then expired remain a historical
  READ-ONLY LIST (every GET stays open) with no management path; reactive
  revocation (SC-1) closes the writes the instant the license expires, no
  restart needed. The inline `widget_credits_editing` gate keeps covering
  license payloads where `widget_enabled=true` but credits editing is off.
  UI mirror: `/widgets/:id` and `/widgets/new` deep links bounce to the
  read-only list once the license info is LOADED with `widget_enabled` off
  (the gate reads `useLicenseInfo`, not `useFeature` — no redirect flash for
  an Enterprise hard-reload while the query is in flight).
  Tests: widgetCrud Community-freeze matrix (6 arms), the three
  migration/cache-bust widget suites flip the flag ON, WidgetDetailPage
  deep-link freeze (4 arms).
### Added
- Per-role visibility/modify lattice descends to EVERY settings sub-section
  (2026-10-06 quick "subsection-visibility-lattice" — owner request: "visible /
  not-visible and modifiable / not-modifiable per ALL sub-sections"). The
  219 tab-level lattice (rows visible + canModify on the 6 canonical keys,
  deny-wins, subtract-only modify) now covers the 36 SETTINGS_SUBSECTION keys
  (34 <SubSection> mounts + the team/appearance voices):
  - SHARED: `SETTINGS_SUBSECTION_PERMISSIONS` (the per-sub permission-OR
    fallback mirroring verbatim the hard-coded show={has(...)} gates it
    replaces — zero behavior change without rows) +
    `SETTINGS_SUBSECTION_PARENT` (the 34→tab grouping) +
    `SETTINGS_SUBSECTION_MODIFY_DOMAIN` (the readOnly mount's argument
    verbatim — llmEmbedding sits on the llm tab but its write-gate is the
    ADVANCED resolution; no-domain subs = self-service always-modifiable
    when shown) + `SETTINGS_SUBSECTION_KEYS`.
  - RESOLVER: resolveRoleSections (the role editor view: row wins,
    default=true, per-sub modify = row ∩ the DOMAIN's write-fallback,
    parentTab tagged per entry; unknown keys stay inert, the canonical loop
    iterates) + resolveUserSections (the enforcement: three-layer subs —
    row-true REVEALS, row-false hides, no-row = the permission fallback; the
    parent tab gating (a hidden tab hides all its subs); deny-wins
    per-sub modify (the SHARED sectionVisibilities ledger) ∩ the domain's
    modify truth + the admin bypass; the fail-closed identity miss covers
    the new arrays) → the response widens additively with
    settingsSubSections + settingsSubSectionModify (GET /me/menu-sections
    rides it free).
  - ROUTES: PUT /api/roles/:roleId/visibility rejects unknown section keys
    with 400 { unknownKeys } (a typo'd key would land silent-inert — the
    resolvers iterate the canonical lists only).
  - FRONTEND: the ONE seam (useSettingsSubsectionResolver — subShow +
    subModify) resolves everything: the 34 SubSection mounts (show= the
    resolved; readOnly= the resolved modify where the mount carried
    readOnly — the no-readOnly self-service arm unchanged), the settings
    menu voices (menu/page PARITY — including the stale users-voice fix:
    it was admin:users-only while the mount carried the agency arm), the
    SectionPage deep-link arm (a hidden sub-section renders nothing), and
    the SettingsRoles visibility editor: the 36 sub-rows GROUPED under
    their parent tab (indented, same toggles, the override badge) — the
    save rides the existing all-rows contract.
  - TEST ISOLATION fixes found by the battery: useArchives.test +
    EventLogPanel.test leaked `global.fetch` into the worker (never
    restored) — the ChatPanel.newChat suite broke only when jest's
    size-heuristic reordering put those files before it (two consecutive
    full batteries stable after the save/restore idiom).
  - No migration (the section_keys table accepted free 1-100 keys — the
    unknown-key rows stay inert); no i18n keys (the editor reuses the
    section keys + the existing labels). Full batteries: frontend 174/174
    (1514) ×2 consecutive; server 356/356 (5175); shared 28/28 (867);
    types + eslint + the changelog/version checks green.
- PDF magic-byte sniff in the collector parser — text-like files (.txt/.md/
  .csv) whose first 1024 bytes carry the PDF header are re-routed to parsePdf
  (AI-ACT.txt incident, 2026-10-01): a PDF saved as .txt used to be read as
  raw UTF-8 — the FlateDecode body degraded to U+FFFD garbage while only the
  uncompressed PDF internals survived, and the vector index ended up with
  3321 metadata/structure chunks and ZERO extractable text. False positives
  degrade gracefully (the PDF parse failure falls back to the text parser,
  never a failed ingest); parsed.metadata.routedAsPdf surfaces the reroute.
- Widget credits editing is ADMIN-ONLY end-to-end (quick 261006-scn) —
  WOWN-01's owner-grant PUT would have written the credits field through the
  Phase-212 lead-access sub-gate (a field the owner UI never renders):
  server CREATE/PUT now 403 for non-admin credits writes (fail-loud before
  the 402 license arm; a credits:null PUT is an un-edit, not a write), the
  credits tab/panel render for admins only and the deep-link clamps to
  settings. + WIDGET-03 desync: shouldShowContactOptions counts a WARNING-only
  blob as configured (schema/predicate parity).
- The users-table READ arm no longer renders a duplicated Created date under
  the Quota column (2026-10-06 quick colquota-doppia-created). The read-only
  arm rendered its `createdAt` cell twice (colQuota + colCreated position) —
  the QuotaUsageCell existed only in the edit arm, so every non-editing view
  was misaligned with its headers (invisible to the pins: no test exercised
  the read-arm columns). The colQuota cell now mirrors the edit arm for
  ADMINS (quota cell + Manage dialog) and renders a muted dash for the
  Phase 213 read-only audience (agencies — the dialog's payload always
  carries admin-only fields, guaranteed 403 on save; sponsor quota
  management stays in the Team tab editor, storage-only subset rule).
  +2 locale-agnostic pins (admin: 2 quota-cells, Created ×1 per row;
  agency: 0 quota-cells, 2 dashes). Frontend 174/174 (1512).
- Storage quota GAPS closed — the per-user GB cap became REAL end-to-end
  (2026-10-06 quick "users-badge storage gap-close", GAP-1+GAP-2 owner-confirmed).
  The audit found the D-13 machinery sound (resolve chain per-user > install
  preset > unlimited; drafts-uploader byte accounting; in-tx race guard on the
  staging path; the 409 family + bands) but DE-FANGED:
  - GAP-1 — the DIRECT upload seam (`POST /api/documents/upload`: chat-attach
    + direct uploads) consulted ONLY the SaaS enforcer and created NO draft
    row: quota-limited users bypassed the cap by attaching in chat, and the
    bytes fell to the org bucket (uncounted per-user forever). Fix: the route
    now runs the pre-check fail-early (before the cost hold — a breach never
    opens a hold) AND the IN-TX re-check inside the create transaction
    (T-207-07 race-guard parity: parallel direct uploads cannot double-spend
    the same remaining bytes), and CREATES the durable attribution draft
    (parseStatus done + ragJobId=doc + horizon expiry — reaper-invisible,
    pending-list-invisible, D-13 chain wired for the document's lifetime).
  - The accounting DROPPED every document after the stage retention
    (QUOTA_STORAGE_GB_DEFAULT-era `upload_draft_retention_days`, 30d default):
    the done drafts kept the stage expiry and the D-13 filter (`expiresAt > now`)
    evicted them from the user's usage — the cap was a rolling ~30-day window.
    Fix: `STORAGE_ATTRIBUTION_HORIZON_DAYS` (quotaService, 100y) + the
    done-persist branch (uploadDraftService) renews `expiresAt` — durable
    attribution for staging uploads too; abandoned/failed drafts still reaped
    (their bytes honestly leave the gauge).
  - GAP-2 — the agency can now set the STORAGE quota of its OWN sponsored
    sub-users: `PUT /api/quota/:userId` gains the SPONSOR arm
    (requirePermission "agency:users:manage" keeps the admin bypass; the 219
    team section-modify gate applies in-handler on the non-admin arm) with
    the SUBSET RULE (validateGrantSet philosophy): the sub's cap never
    exceeds the SPONSOR's own effective limit, unlimited only for an
    unlimited sponsor (no infinity delegation), clearing (→ preset) rejected
    for a bounded sponsor (the admin's lever), cost/token/anchor fields
    admin-only (key-presence enforced, fields named on 403); foreign ids →
    the non-enumerating 404. Schema: `updateQuotaInputSchema` fields relaxed
    to OPTIONAL (storage-only payloads legal; the refine requires at least
    one quota field) + the route write arms are KEY-PRESENCE-aware (the
    admin dialog always sends the full body — byte-identical; a
    storage-only save never clears the cost columns implicitly).
  - UI: the agency team panel (SettingsAgencyUsers) gains a per-row storage
    quota editor (used/limit line, GB input, unlimited checkbox disabled for
    a bounded sponsor, self-limit hint via GET /api/quota/me); i18n ×8.
  - The user-delete ownership transfer now ALSO moves the drafts' uploadedBy
    (the transferred artifacts keep their storage COST attributed to the
    inheriting admin — otherwise the cascade dropped them into the org
    bucket).
  Tests: shared quotaSchema +2 (storage-only accepted / all-blank rejected);
  quotaRoutes +4 sponsor pins (admin-only-fields 403 / foreign 404 /
  own-sub 200 storage-only write / exceeding + bounded-sponsor 403s) and the
  admin 200 write pin updated to the presence-aware arms;
  documentIdor +50 (attachment-status IDOR suite);
  uploads.test done-persist pins carry the horizon;
  mockPrisma: uploadDraft safe defaults (findMany [] + aggregate sum-null),
  the transfer arms + $transaction executes interactive/arrays forms
  (suites with specific $transaction pins override). Full batteries: frontend
  174/174 (1509), server 356 suites / 5161 tests (the naming-suite failures
  belong to the PARALLEL quick 261006-s8v naming WIP — unowned here) · tsc ×3
  · i18n parity ×8 · changelog + version checks green.
- The system service account no longer pollutes the user-management surfaces
  (2026-10-06 quick "widget-service badge"). `widget-service` (the seed's
  api-key seam identity — ZERO roles, no interactive login) showed as a plain
  "user"-badged row in the users list: the getPrimaryRole fallback (`roles[0]?.name
  || "user"`) LIED about the role, and interactive grant pickers offered the
  seam identity for workspace access. Two-layer fix: `GET /api/auth/users`
  EXCLUDES the seeded account (single where literal — the Phase 213 D-10
  scope arm NOT-split: never two where keys, a duplicate key would silently
  overwrite the scoped arm = a visibility leak); the display policy only —
  the row/data stay untouched (the widget path resolves the account via
  apiKeyMiddleware, never this endpoint). The roleless-badge arm is now
  honest regardless: rows with zero roles render the muted italic
  `settings.users.noRole` badge (8 locales) instead of the fabricated "user".
  Pin updates: usersVisibilityRoutes admin/agency/self arg pins now carry the
  merged where; SettingsUsers +1 row-scoped pin (within()). Frontend 174/174
  (1509); server 356/356; changelog + version checks green.
- Users management badge drift + role-permission audit (2026-10-06 quick
  "user-role-badge-drift"). The `user` user displayed the ADMIN badge: the live
  install's `user` role carried 3 `admin:*` permission links OUTSIDE its
  `DEFAULT_USER_ROLE` set (19 vs 16 — manual drift, unattributable: the Roles
  CRUD permission-replace was the only role mutation with NO event-log row).
  With `admin:settings` in the effective set, `isAdmin()` (the T-206-02
  landmine: keyed on admin:settings) graded EVERY user of that role as admin —
  every future registration would have been an admin. Data fix executed on the
  live DB (the 3 links deleted → role = 16, byte-identical to the constant;
  post-fix audit: admin 45 / user 16 / Utente Cloud 10 / Web Agency 20 — all ≡
  DEFAULT_ROLES). Guard: `PUT /api/roles/:roleId` now emits the
  `role.permissions.updated` audit event (actor + count + the granted
  `adminPermissionNames[]` — drift attribution for exactly this class of
  accidental grant); 2 pins in roles.test.ts (audit call shape + the
  admin:*-names metadata contract). User inventory verified: 4/4 users =
  the frontend list; nothing to delete. NOTE for the running docker stack: the
  DB fix is LIVE (data-side); the audit-log guard needs a server-image rebuild
  (`docker compose build server`).
- User management can DELETE users now, with an AlertDialog confirmation
  (2026-10-06 "users-delete"). The user-management panel had NO delete arm:
  the API existed (`DELETE /api/users/:id`, admin-only, self-delete 400,
  personal-chain cleanup WR-02) but was unreachable from the UI and — worse —
  hard-failed (FK restrict 500) for any NON-pristine target: whoever authored
  projects/archives/archive-pages/widgets/html-snippets/chat-connectors/OCR-
  import-synthesis-wikiedit jobs/backup destinations got `prisma.user.delete`
  blocked by the restrict FKs (exactly the e2e agency test users that needed
  cleanup). Two-layer fix:
  - Server (`routes/users.ts`): the delete route now runs an OWNERSHIP-TRANSFER
    phase — the acting admin INHERITS authorship of every non-personal work
    artifact (11 `updateMany` arms; personal projects remain delete-only per
    D-08; roles/accesses/keys/quotas/sponsorships cascade; event_logs keeps
    its SET-NULL actor). A `user.deleted` audit event rides the event log
    (user + transferredTo). MIGRATION_SAFETY.md contract honored: never wipe,
    transfer + audit. New `usersDelete.test.ts` (3 pins: self-400 /
    transfer-arms-200+audit / P2025-404) + the WR-02 order suite updated with
    the transfer delegates (order-relative pins unchanged).
  - Frontend (`SettingsUsers.tsx`): an "Elimina" destructive action per row
    (admin-only column, HIDDEN on the current admin's own row) opening the
    standard AlertDialog confirmation (WorkspaceRow D-01 idiom) whose body
    states the username, the transfer semantics and the irreversible cleanup;
    confirm → `apiDelete` → row dropped + success toast; failure → error
    toast and the row stays. Full i18n (8 locales): deleteButton /
    deleteTitle / deleteBody ({{username}}) / deleteConfirm / deleteSuccess /
    deleteFailed. `SettingsUsers.test.tsx` +4 pins (confirm flow + row drop ±
    cancel-no-call ± me.id self-guard ± failure-keeps-row).
- The "Web Agency" role is now SEEDED (Phase 206 seed contract fix, 2026-10-06
  "agency-seed"). Audit request: verify web-agency users can manage their
  sub-users autonomously and can only delegate permissions ⊆ their own
  effective set. Verdict: the lattice was COMPLETE and heavily pinned —
  `/api/agency` CRUD rides `requirePermission("agency:users:manage")`
  (deliberately NOT requireAdmin — autonomy by design), `validateGrantSet`
  enforces grants ⊆ (sponsor effective ∖ DELEGATION_DENYLIST) with a
  non-enumerating 403, `GET /api/agency/delegatable-permissions` is the
  server-derived picker source (client never computes the lattice), and the
  escalation matrix (subset ok / admin:* denied even-if-possessed /
  agency:users:manage denied even-if-possessed / non-possessed denied /
  foreign sub-user 404 / ceiling fail-closed / D-03 no third level
  / section-modify gate) is pinned in agencyLattice+agencyRoutes
  (35 tests green). THE GAP: `seed_rbac()` created only `admin` + `user` —
  a fresh install had NO "Web Agency" role to assign (and no "Utente Cloud"
  landing role), violating the DEFAULT_ROLES constants' contract line
  ("These are seeded on first boot via prisma/seed.ts") and making the whole
  delegation machinery unreachable out of the box (manual role build via the
  Roles CRUD was required). seed.ts now creates both roles idempotently
  (ON CONFLICT DO NOTHING) + links their permission sets (mirrored inline per
  the KEEP-IN-SYNC discipline, index-checked against PERMISSION_NAMES) —
  `seedMenuSections` then picks up their DEFAULT_ROLE_MENU_SECTIONS entries
  for free (the keys already existed; the sections were skipped with a
  warning while the roles were absent). Existing installs re-run the seed
  harmlessly (idempotent); roles/links backfill without touching
  user_role assignments.
- Sharing a workspace defaults the role to **editor**, not viewer (2026-10-05
  "viewer-default"). The reported symptom — "as a granted user I cannot create
  new chats or write in existing chats of the granted workspace" — traced (via
  a new 4-pin integration probe, `granteeChatWriteAccess.test.ts`) to the grant
  ROLE, not the gates: with `WORKSPACE_ROLE_ENFORCEMENT=true` an editor
  WorkspaceAccess row passes GET /chats (200) AND POST /chat (200) server-side;
  a VIEWER row passes the read arm and is graded 403 on the write arm BY DESIGN,
  and a revoker-no-row grantee gets the non-enumerating 404 (SC-4). BOTH grant
  surfaces (the owner share dialog `WorkspaceAccessDialog` and the Settings
  panel `SettingsWorkspaceAccess`) preselected **viewer** for the single AND
  bulk role selects — an admin who granted without switching the dropdown
  produced read-only grants. The UI default also contradicted the schema-layer
  intent: the Phase 189 D-12 migration comment pins legacy-row backfill to
  editor ("NOT the spec's viewer suggestion"). Both surfaces now default to
  editor (single + bulk); the role WIRING pins (a test that explicitly picks
  viewer then asserts viewer flows through) are untouched. Note: users granted
  BEFORE this fix keep their persisted role — re-grant (upsert role) re-grades.
- "Summarize the attached file" no longer lies with the canned no-results
  sentence (attached-file-before-ingest gap-close, 2026-10-05). Attaching a
  file in chat uploads it through the ASYNC ingest pipeline; the message asks
  a beat later, the document still has ZERO chunks, so the per-route
  `attachedDocumentId` resolution (both chat arms in chat.ts) injected
  NOTHING: the agent fell back to `rag_search`, the fresh document was not in
  the vector store yet, and buildSystemPrompt's rule 3 answered with the canned
  "Non ho trovato informazioni su questo argomento nei documenti del workspace.
  Verifica che i file pertinenti siano stati caricati e indicizzati." — a false
  claim (the workspace may be full; only the fresh attachment is not ready).
  Both resolution sites now detect the zero-chunk arm and inject a truthful
  notice instead (`buildAttachmentNoticeChunk(new utils/attachmentNotice.ts)`):
  the orchestrator's non-empty-ragContext arm strips `rag_search`, so the
  model answers from the notice — "still processing, try again in a few
  moments" (pending/processing) or "processing failed/cancelled, re-upload"
  — and the notice explicitly forbids the canned no-results sentence. Status-
  and progress-aware (0-100 collector progress surfaces only when > 0);
  DLP rag-context scan rides the notice unchanged. 5 unit pins on the helper
  (pending/processing/failed/cancelled arms + anti-rule-3 instruction).
  Frontend follow-up — the attachment-chip **ingest waiter**: the chip polls
  the new `GET /api/documents/:id/attachment-status` endpoint (metadata IDOR
  tri-check, `{ name, status, progress }` projection, no chunks) every 1.5s,
  shows a spinner + `%` progress while ingesting, HOLDS the send gate (`canSend`
  + Enter path via `attachmentPending`) until "completed", and drops the
  attachment with a toast on `failed`/`cancelled` (404 → silent drop;
  transient network errors keep polling — a server hiccup must not nuke a
  healthy ingest). The gate is client-side politeness: the server notice
  stays the honest backstop for stale tabs. 4 endpoint pins in
  documentIdor.test.ts (access-user projection + D-04 admin arms);
  2 ChatInputArea pins (pending disables send + progress chip; completed
  re-enables).
- Settings → "Accesso ai workspace" grant rows show the user's name again
  (Q6-fast settings parity, 2026-10-05). The workspace-access dialog fixed this
  exact defect (username → id fallback chain) but the Settings panel kept the
  PRE-Q6 chain `user ? displayName(user) : userId` — and the D-15 wire never
  sends an embedded `user` object (T-189-11), so every expanded panel row fell
  back to the raw UUID. The panel now mirrors the dialog chain (embedded user
  legacy shape → `grant.username` → id) and its suite pins the real wire shape:
  the static mock dropped the never-sent `user` field, a new test asserts the
  username renders and the UUID never does (+1 test).
- Shared-workspace entry point: the Workspaces page rows now OPEN (2026-10-05
  "open-row"). A workspace-level grantee (viewer/editor WITHOUT project access)
  could never reach the granted workspace in the chat UI: the sidebar selectors
  are project-first — the project dropdown rides `GET /api/projects` (lists only
  creator-owned / ProjectAccess projects, no workspace-grant arm) and the
  workspace dropdown is `disabled` until a project is selected, filtered by
  `projectId === selectedProjectId` — while the Workspaces page listed the
  shared workspace (the `GET /api/workspaces` OR-filter includes the grant arm
  `accessGrants.some(userId)`) but its rows were manage-only, with no way to
  enter. `WorkspaceRow` gains an "Open" action (first in the actions column,
  rendered for EVERY listed row — list membership implies at least viewer per
  the server OR-filter; the client gate is UX-only, chat routes re-gate
  server-side per request) that mounts the workspace through ChatContext
  (`setWorkspaceId(id)` + navigate("/") — persists `lastWorkspaceId`, so the
  boot restore re-enters the context on reload without the selectors). A
  mirror effect in App keeps the sidebar dropdowns coherent when the active
  workspace changes outside the selectors — ONLY when the parent project is in
  the user's project list; the chat surface is driven by `currentWorkspaceId`
  alone. The sidebar selectors gain a static **"Shared with me"** entry
  (sentinel `__shared__` in the PROJECT dropdown, rendered only when the share
  set is non-empty): with a selected project the workspace list scopes to that
  project as before; picking the sentinel (or an empty selection at boot) has
  the workspace dropdown list the project-invisible set (all OR-filter-
  reachable workspaces whose parent project is missing from `GET /api/projects`)
  — the workspace-only grantee's share list, previously unreachable because the
  control required a project first AND Radix Select cannot clear a concrete
  project id once picked (one-way dead-end; the named entry is the
  always-clickable path back). The placeholder is content-driven via the shared
  `workspaceSelectPlaceholderKey` helper in `sidebar/navModel.tsx` (stale
  empty sentinel from a revoked share degrades to the generic wording instead
  of an enabled-empty shared scope; `workspaceSelectDisabled` gates the
  `AppNavOverlay` mounts — the inline `AppSidebarNav` renders on host items
  alone). i18n keys `workspace.open` + `sidebar.selectSharedWorkspace` +
  `sidebar.sharedProjects` added to all 8 locales — parity green. New pins:
  viewer rows show Open and never delete/edit, absent `onOpen` renders no
  control, the page-level ride-along pin asserts the `lastWorkspaceId`
  localStorage write via the real ChatProvider (WorkspacesPage), the shared
  arm renders from host items without a project and hides when empty
  (AppSidebarNav), sentinel selection shows the shared placeholder while a
  stale sentinel degrades, and the overlay gating matrix pins
  enabled/disabled per arm + placeholder on desktop and mobile (AppNavOverlay).
- Workspace "Accesso" dialog (the sidebar top button) no longer overflows
  its own border (2026-10-05). Every full-width block escaped past the
  rounded dialog border: ui-kit `DialogContent` is `grid` with NO explicit
  `grid-template-columns`, so children sat on ONE implicit `auto` track that
  grows to the largest item's min-content contribution — a grant row whose
  name is an unbreakable 36-char UUID username contributed 503–549px against
  the 488px content box (`sm:max-w-[520px]`), widening the track and
  STRETCHING every full-width item (title, selects row, checkbox list,
  grant `<li>`s) past the border. Two-layered fix: the ui-kit base now pins
  one explicit zero-min column (`grid-cols-[minmax(0,1fr)]` — the whole
  Dialog family shrinks items to the capped content box instead of pushing
  the track out, app-wide) and the dialog site adds `break-words` to the
  interpolated title + `flex-wrap` to the grant/bulk rows and each grant
  `<li>` (nowrap ui Buttons wrap to their own line under ~360px viewports).
  Playwright-verified: zero overflow 380→1280px (grant names truncate with
  ellipsis as designed, nothing crosses the border); new
  `WorkspaceAccessDialog.test.tsx` pins both layers — 174 suites / 1487
  frontend tests green (+1 suite, +4 tests).
- "Accesso" grant rows show the user's NAME again (Q6 fast follow-up,
  2026-10-05). The D-15 server response carries `{userId, username}` but NOT
  an embedded user object (dropped with T-189-11 to stop leaking
  emails/roles metadata), while the dialog rendered the name ONLY from that
  dead optional `user` field — every assigned-user row fell back to the raw
  UUID id. Grant rows now resolve embedded user (legacy shape) →
  `username` → id; `WorkspaceAccessGrant` gains the `username` the wire
  actually sends. New pin: username rendered / id never leaked / legacy
  username-null rows keep the id fallback (+1 test).
- Settings deep link restored (2026-10-05). A full page load of
  `/settings` (bookmark, sidebar entry, legacy nav items) had stopped
  opening the settings dialog since the R-5 "settings as dialog" revision:
  at first commit the auth queries were still in flight (`user = null`) and
  the close-on-logout effect — declared after the opener in the same
  component — re-closed it in the same batch (open-then-cancel), and the
  post-load pathname was already normalized so nothing re-opened. Soft
  navigation (user menu) was unaffected. The opener now trips only on a
  LOADED session and the normalize preserves the query string, so `?tab=`
  deep links survive the dialog mount; `?tab=` bookmarks also ENTER the
  target section now (the same arm a rail click gives: the group page opens
  and the voice marks `data-active`). `e2e/settings-left-menu-nav.spec.ts`
  is green again.
- Also verified not-a-bug: `POST/DELETE /api/system/settings/branding/icon`
  are the ENTERPRISE plugin's routes (`simmetric-enterprise/brandingRoutes`,
  Phase 145, `mountProtected` + `adminLicense("white_label")`) — the
  community build answers 404 and the UI degrades with the documented
  upgrade toast by design (D-12 grep guard `whiteLabelExtractionGuard`); EE
  battery 37 suites / 737 tests green, community guard green.
- Settings panel no longer logs out non-admin users who open it. The
  settings router was gated end-to-end with `requireAdmin` (the
  `admin:settings` permission) while the per-role settings **visibility**
  lattice (`SETTINGS_TAB_PERMISSIONS` / `RoleSectionVisibility`) still
  rendered sections — Profile, Appearance, LLM Providers, Advanced — to
  ordinary users. Opening the panel (or a section) made `SettingsPage`'s
  shell fetch `GET /api/system/settings`, receive **403**, and the page
  conflated 403 with 401: it showed "Session expired. Please log in
  again.", then wiped the token and redirected to /login 3 seconds later —
  destroying an entirely valid session on a mere permission gap.
  Two-part fix (2026-10-04 "settings-panel logout"):
  - Server: `GET /api/system/settings` is now **permission-aware**. Admins
    (`admin:settings` holders) keep the full console payload byte-identical
    to before; every other authenticated user receives only the
    `NON_ADMIN_SETTINGS_READ_KEYS` subset (shared) — the non-sensitive keys
    consumed by non-admin-reachable surfaces (BRANDING_* for the
    Appearance tab / app header, `ALLOW_NON_ADMIN_UPLOAD` for the uploads
    page) — each entry `readOnly: true` (anti-mismatch rule: never render a
    form the server would 403). Secrets (`SMTP_PASS`, `LLM_API_KEY`,
    `JWT_SECRET`, `DATABASE_URL`, `VECTOR_DB_API_KEY`, ...) can never reach
    a non-admin response. The org-scoped view (`?organizationId=`) and all
    write routes (`PUT /`, `POST /mail-test`) stay admin-only
    (fail-closed).
  - Frontend: only a **401** (authentication failure) destroys the session
    — in `SettingsPage`'s 3-second redirect arm and in `App.tsx`'s
    `useMe` error arm. A **403** now renders a distinct "You don't have
    permission to view these settings." banner (`settings.errorNoPermission`,
    all 8 locales) and the session survives.
- Collector ingestion: files uploaded with a text-like extension (`.txt`
  `.md` `.csv`) but carrying PDF magic bytes are no longer indexed as raw
  UTF-8 (2026-10-01 AI-ACT.txt incident). Reading a renames-PDF as text
  fed the vector index only with uncompressed PDF internals (Info
  dictionary, XMP metadata, object dictionaries, structure elements) —
  3321 chunks, zero of normative text — while the body inside
  FlateDecode-compressed streams degraded to U+FFFD garbage. `parseFile`
  now sniffs the `%PDF-` header (first 1024 bytes, ISO 32000-leading-junk
  window) on text-declared files and routes to the PDF parser; the chunk
  metadata gains a `routedAsPdf` stamp and a false-positive sniff (a text
  file merely mentioning "%PDF-" early) falls back to the text parser
  instead of failing the ingest.

## [v0.28.1] — 2026-10-02

### Added
- Connectors: existing connectors can now be EDITED from the admin UI
  (Q1-quick) — the pre-existing `PUT /api/connectors/:id` arm is finally
  surfaced: the card overflow menu gains **Edit** (first item), opening a
  pre-filled dialog for the mutable surface (name, knowledge-archive binding,
  welcome/fallback messages, fallback locale, rate limit + daily session
  limit — empty clears to null, `0` = the router's UNLIMITED sentinel).
  `isEnabled` stays on the card Switch, Telegram `pollMode` on the webhook
  buttons, and platform/botToken/workspace remain immutable by schema. The
  PUT arm also gains the `chat_connector.updated` audit event (parity with
  the DELETE arm, D-21).
- **Phase 221 (INSTLIC)** — the instance-license paste slot (no-.env
  enterprise upgrade): a new admin surface `GET/PUT/DELETE
  /api/license/instance` (requireAdmin + tenant middleware; per-route
  stacking keeps GET /info and /diagnose untouched) plus the Settings →
  Security → **License** panel. The paste verifies an unclaimed
  ENTERPRISE-tier RS256 JWT probe-first (a rejected key never persists:
  closed-enum `{ error, reason }` — invalid / expired / plugin_bound /
  community_tier), stores ONLY AES-256-GCM ciphertext in SystemConfig (key
  `INSTANCE_LICENSE` — the SMTP_PASS write-seam discipline), invalidates the
  D-07 Redis config cache, and applies to the RUNNING instance via the SAME
  resolver the boot step runs (setCachedLicense — the loader-injected limit
  overrides survive; boolean flags go live immediately; clearing the paste
  reverts to the next-boot state with boot parity). Precedence, boot and
  runtime identical: slot → verified plugin row → ENV `LICENSE_KEY` →
  Community. Bulk `PUT /api/system/settings` rejects the key (the
  chat-retention dedicated-write-route doctrine) and the settings listing
  never exposes the ciphertext.
- **Phase 219 (SETP-01/02)** — per-role *view + modify* flags for every
  Settings section: additive `RoleSectionVisibility.canModify` (subtracts from
  the `SETTINGS_SECTION_MODIFY_PERMISSIONS` fallback — never grants,
  `admin:settings` terminal), `settingsModify` in `GET /api/roles/me/menu-sections`,
  server gate on section mutations returning `403 { error, section }`
  (`/api/providers` mutations → `llm`; `POST /api/agency/users` → `team`),
  read-only client rendering of viewable-but-not-modifiable sections, and a
  **Modify** column in the role visibility editor (`PUT /api/roles/:id/visibility`
  accepts `canModify` per entry — leave-as-is when absent).

### Fixed
- Sidebar delete-confirmation dialogs no longer overflow (Q5-quick): the
  chat/folder delete confirms were `w-80` boxes whose ui-kit Button is
  `whitespace-nowrap shrink-0` BY DESIGN — the long localized folder-action
  labels ("Mantieni N chat…" / "Elimina N chat permanentemente") escaped the
  box horizontally, and long interpolated folder names overflowed the
  title. The boxes are now `w-[22rem] max-w-[calc(100vw_-_2rem)]` (wider +
  viewport-capped), the button rows `flex-wrap`, the two long action labels
  override the nowrap (`whitespace-normal text-left`), and interpolated
  titles/texts carry `break-words`. The chat-delete dialog's three missing
  i18n keys (`sidebar.deleteChat` / `.deleteChatConfirm` / `.deleteChatButton`)
  shipped in all 8 locales — the Italian UI no longer shows the English
  inline fallbacks there.
  Q5 follow-up: the first cap never compiled — `calc(100vw-2rem)` inside an
  arbitrary value is INVALID CSS (Tailwind requires the underscore idiom
  `calc(100vw_-_2rem)` for spaces around operators) and the rule was
  silently never emitted, leaving the 352px box uncapped on narrow viewports.
  The corrected utility ships in the built CSS (`max-width:calc(100vw - 2rem)`
  verified in the dist bundle).
- Model resolution: chat turns no longer land on the hardcoded `qwen2.5:3b`
  default when no explicit pin exists (Q4-quick — the four-chats incident's
  root cause: fresh chats served a small local model instead of the
  workspace default, taking 34-98s per turn). Two fixes:
  (1) the `Chat.model` and `WorkspaceAgentConfig.model` schema defaults
  changed from `"qwen2.5:3b"` to the `""` sentinel (additive migration —
  `ALTER COLUMN … SET DEFAULT`, existing rows untouched): the falsy chain
  (`model || chat.model || undefined`, orchestrator:388/1059) now falls
  through to the workspace agent-config chain exactly like the existing
  `"default"` sibling sentinel; (2) the per-workspace localStorage model
  preference is now EXPLICIT-ONLY — palette picks write `explicit: true`,
  the reseed auto-re-persist is gone (a chain-resolved default is not a user
  choice and must not become sticky), and legacy marker-less values are
  cleaned up once and never used as candidates. A stale pref (e.g.
  `qwen2.5:3b`, still valid-but-slow in the registry) can no longer shadow
  the workspace default on every new chat.
- Chat: "one message opens N chats" — the client adopted the server chatId
  only on the SSE `done` event (up to ~90s later on tool-heavy turns), so a
  user retry inside that window re-sent chatId-less and the server created a
  NEW chat per retry, while the in-flight turn completed in background as an
  orphan row (Q3-quick). The stream route now emits an additive `chat` event
  carrying the chatId at turn START (before any token); the client adopts it
  immediately (guarded + idempotent — a send that already carries a chatId
  never re-adopts) and refreshes the sidebar at once. Retries now land in
  the SAME chat. Byte-identical for pre-Q3 clients (unknown SSE events are
  ignored).
- Memory recall: a (user, workspace) pair with ZERO stored memories now
  skips the entire pre-LLM recall hook (Q2-quick) — one indexed Postgres
  count (`@@index([userId, workspaceId])`) gates the hook before any work:
  no query embedding, no collector round-trip, and no more per-turn
  `[vector-store] Table "ws_user_memory_…" not found` warn from a LanceDB
  table that legitimately doesn't exist until the FIRST memory write
  (vectorStore's `ensureTable` creates on first ingest; the search arm fails
  open to []). A DB hiccup in the count fails OPEN to the pre-gate recall
  (the hook's best-effort contract — never block chat).
- shared: the `FEATURE_FLAGS` regression guard was left behind by the
  connectors EE-move (quick 260930-l4q) — pin bumped 12 → 13 for
  `connectors_enabled`.

### Fixed
- Backup/restore: a dry-run or restore failing with "Unable to decrypt
  (no key in chain matched)" (destination credentials written under a
  previous `ENCRYPTION_KEY`) now returns a guided error naming the cause,
  the recovery levers (`LEGACY_PREVIOUS_ENCRYPTION_KEYS` / previous
  `ENCRYPTION_KEY`, then restart), the number of keys tried, and the
  `docs/ENCRYPTION_KEY_ROTATION.md` runbook — which gained a Docker
  "Backup restore dry-run fails" recovery section. Only the key-chain
  length is disclosed, never key material.

- **Phase 220 (SPLIT-01/02)** — repo-split coherence: `docs/REPO_BOUNDARIES.md`
  (4-repo module→repo audit matrix with the 7-criteria classification doctrine
  and by-design exceptions) + the **repo boundary gate**:
  `scripts/repo-boundary-check.cjs` (allowlist-enforced grep gate — the core
  must not reference the private plugin packages outside the two loader seams
  and documented contract sites) + self-test `scripts/repo-boundary-check.test.cjs`
  + CI job `repo-boundary-check` wired into `build.needs`

## [v0.28] — 2026-09-30 — Multi-User Visibility & Cost Quota

Milestone v0.28 (tags per .planning/MILESTONES.md) — phases 213–218,
21 requirements: the multi-user visibility lattice + the cost-based quota
engine. (The closing phases 219–220 are documented in [v0.28.1] above.)

### Added
- The `visibilityScopeService` primitive (VIS-07): a user's visible set = self ∪
  own sub-users for non-admins, whole-org for the admin (terminal) — exposed
  through the PluginContext IoC seam and adopted by the users list and detail
  routes, with foreign ids denied 404 non-enumerating.
- Event log per-user scoping (VIS-01..03): the new `eventlog:read` permission
  (43rd, Web Agency default, boot-additive seeding) opens the events surface and
  its Security-tab sub-sections to agencies via OR-gates (admin view
  byte-identical): events filtered by the generating user (server-fed
  generato-da picker + /visible-users autocomplete), whitelist-driven sortable
  columns (server-side ordering, never input interpolation), foreign-event and
  foreign-user reads denied 404 non-enumerating; EventLogPanel's sort/export and
  export-inherited filter params ride the server contract.
- Analytics scoping (VIS-04/05): `analytics:read` (44th permission) replaces the
  requireAdmin monolith on `/api/system/analytics` — every query on the five
  dashboard endpoints (findMany AND raw groupBy aggregates) AND-merges the
  explicit visibleSet arm; widget analytics follows the same scoping keyed on
  widget OWNERSHIP (createdBy ∈ visibleSet) through a single visibleWidgetIds
  projection; a reusable SC-3 grep-gate locks every analytics aggregate behind
  its visibleSet marker in CI.
- Documents, wiki, archives, workspaces, chats, projects, uploads and drafts
  join the lattice (VIS-06): all list/create/grant surfaces widen with a
  creator-in-visibleSet OR-arm (admin arms byte-invariant), every inline
  tri-check replica follows suit, and all foreign-resource denials flip from
  403 to the surfaces' own 404 non-enumerating shapes; archives gain their
  first per-user scope (list/detail through a service visibleUserIds param,
  mutations gated before the write) and the last un-scoped archive sub-routers
  (pages, export, import, search, index, graph, config, schema-templates)
  ride the lattice, with foreign-archive reads soft-emptying instead of
  leaking; the 214 grep-gate extends over the whole call-site set as the CI
  mechanical net (~90 per-role matrix cases pin the contracts through the real
  auth chain).
- Quota engine v2 — the per-user limit is COST (€), not tokens (COST-01..05):
  the hold-and-settle primitive (reserve/settle/void/reconcile over
  WorkspaceTokenUsage) charges real € per turn/ingestion = tokens × the
  per-model pricing (203/209), integer-cent math (no float), the €-limit
  resolution chain (per-user override → workspace/org → SC-4 fallback-priced
  estimate + warn-once); a breached limit gates the next turn AND the next
  ingestion atomically (409 quota {cost|tokens} + limit/used advisories BEFORE
  any spend — partial-free), with consumption/limit visible to the user and a
  rollup for the agency; manual admin reset + automatic 30-day reset from the
  configured start date (semantics 207).
- Air-gapped Tesseract OCR (OCR-01..03): the Tesseract engine lands beside
  Ollama-VLM in the 205 pipeline as the DEFAULT selection; language data ships
  bundled locally (zero CDN — the `NETWORK_EGRESS_BLOCKED` gate runs green;
  Apache-2.0 allowlisted); the engine is admin-selectable (tesseract default,
  ollama opt-in for quality).
- LM Studio provider (PROV-01/02): the optional `lmstudio/llmster-preview`
  compose profile (beside Ollama) + a "LM Studio" provider preset in the
  registry (OpenAI-compatible `:1234/v1`, JIT model listing); the container is
  documented as a CPU-only preview (GPU via the host-native llmster).
- Phases 219–220 closed the milestone inside this window; their detailed
  entries (per-role Settings *view + modify* flags — SETP-01/02 — and the
  repo-split coherence boundary gate — SPLIT-01/02) are in the [v0.28.1]
  section above.

## [v0.27] — 2026-09-28 — SaaS Cloud Users & Web-Agency Hierarchy

Milestone v0.27 (phases 206–212, 28 requirements).

### Added
- The "Web Agency" role (AGENCY-01..04, Phase 206): agency users manage their
  own sub-user pool end-to-end — create, disable, password reset, per-user
  quotas and cloud-model enablement — with zero admin touchpoints, every
  surface scoped server-side to their sponsorship (foreign ids = 404
  non-enumerating); the permission-subset lattice guarantees a sponsor can
  grant a sub-user only permissions ≤ its own (admin stays terminal); per-user
  ceilings cap how many sub-users (and nested sub-users) each account may
  create, enforced at every creation site.
- The "Utente Cloud" role (CLOUD-01/02, Phase 206): a cloud-usable surface set
  (widget + knowledge/RAG) with admin-configurable per-permission enables, and
  model access limited to exactly the cloud models the admin shares.
- Per-user quotas (CLOUD-03/04/06, Phase 207): token quota resolved from the
  plan basis + per-user overrides, and a presettable storage-GB limit per user
  (modifiable per user and sub-user); both enforced across chat generation AND
  ingestion with a clear terminal error, and resettable manually by admins and
  automatically every 30 days from a start date.
- Self-registration (CLOUD-05, Phase 208): open-or-closed policy per org with a
  least-privilege default role; register commits user + role + membership in
  one transaction.
- Password reset via email (AUTH-01/02, Phase 208): POST /api/auth/forgot-password
  answers a non-enumerating uniform response while the service mints a
  single-use token (256-bit random, only the sha256 hash stored, ~1h expiry,
  latest-wins invalidation of pending tokens, atomic consume-on-read — two
  concurrent clicks cannot both succeed) and delivers the link
  (/reset-password?token=…) by SMTP or, when SMTP is unconfigured, by the
  operator WARN-log carrier (air-gap recovery); POST /api/auth/reset-password
  consumes the token and sets the new password with no auto-login and the
  token scrubbed from the URL; both endpoints sit behind per-IP and per-account
  rate limits and uniform invalid-link verdicts (timing-equalized). The
  surface is admin-toggleable (`AUTH_RESET_VIA_EMAIL` in Settings → Security —
  Mail & Registration) and, when off, is ABSENT server-side (404, not 403 — no
  account-state leak) with the login-page link hidden (public
  GET /api/auth/auth-config bootstrap, fail-closed); the pre-existing admin
  reset (`/admin-reset-password`) and the forced first-login change are the
  unchanged companion methods.
- Per-user model API keys & costs (COSTS-01..03, Phase 209): users store their
  own provider API keys (AES-256-GCM at rest, never readable cross-user),
  configure per-user model pricing that takes priority over provider/org-level
  pricing, and authorized users can copy one user's cost configuration to
  another (pricing cache invalidated, historical snapshots immutable).
- Per-user file organization (FILEORG-01/02, Phase 210): every generated file
  (uploads, drafts, avatars ×3 sizes, OCR persistent copies, exports) lands in
  the per-user layout `{org}/users/{username}-{code6}/{purpose}/…` minted
  through a single central key builder every write seam shares; cleanup
  consumers (reaper, DELETE, terminal-status callbacks, retry/assign probes)
  inherit the new classification; legacy path bytes untouched (new writes
  only); per-user storage usage measured and surfaced.
- Meaningful document names (DOCS-01/02, Phase 211): all Document mint arms
  converge on the `deriveDocumentName` seam — direct uploads exact-name, draft
  commits raw-name, and a content-derived chain (extracted title → first H1 →
  abbreviation-safe first sentence → caller title → truncation →
  kind+timestamp) with OCR/archive-import/YouTube arms — eliminating the
  generic "OCR import" / "Untitled" / "YouTube: <id>" literals; names also
  ride collector citation metadata.
- Widget commercial UX (WIDGET-01..06, Phase 212): widget leads (and their
  export) visible only to users with access to the corresponding widget; the
  credits section visible/hidden server-side by license tier + user
  permissions (the settings control gated too); the message-limit notice is a
  compact block placed BEFORE the contact choices; final responses can carry a
  configurable custom warning text (e.g. "telefono non disponibile 22-7") and
  admin-authored sanitized HTML (booking widgets) — allowed HTML tags
  sanitized server-side, rendered in a client-side sandbox; a new admin area
  hosts the reusable org-scoped HTML snippets for widget editors.
- Settings section visibility (VIS-01, Phase 206): each Settings section is
  visible to users holding at least one of its permissions (OR semantics), and
  admins can flip every section visible/hidden per role (DB-driven,
  server-enforced, default = previous behavior).

## [v0.26] — 2026-09-24 — MCP OAuth, Connectors, Plugin Manager & Cost Control

Milestone v0.26 (phases 195–205, 11 phases, 29 requirements, 49 plans,
372 commits).

### Added
- MCP OAuth 2.0 (MCPO-01..05, Phases 195–197): per-connection
  authorization-code flow on `MCPConnection` (additive `authType`; token JSON
  blob AES-256-GCM at rest, automatic refresh riding the existing
  health-check/reaper/mutex infrastructure); the MCP settings UI gains OAuth
  status + reauthorize/revoke; the marketplace declares OAuth-capable entries
  for Google Workspace and Microsoft 365 with their Drive/Docs and Graph tool
  sets; the Gmail connector ships its search/read tools + collector ingest
  bridge (read-only v1 — draft/send deferred per spec).
- External chat connectors (ECCO-01..07, Phases 198–200): the
  ChatConnector/Session/Message schema models external channels; Telegram
  (webhook + polling adapters), Discord (raw `ws` gateway client —
  identify/heartbeat/resume, boot-init + reconnect backoff, REST sendMessage,
  no `discord.js` dependency), Slack (Events API webhook with `X-Slack-Signature`
  HMAC-SHA256 + anti-replay and `url_verification`, optional "Add to Slack"
  OAuth install riding the MCP registry, static-token fallback) and WhatsApp
  Cloud API (GET verify + `X-Hub-Signature-256`, inbound-reply-only inside the
  24h window) all relay external messages through the WIDGET SEAM — connector
  chats inherit the embed's masking/audit/logging guarantees with no direct
  LLM path. The admin "Connettori" page lists platform cards (create wizard:
  platform → token → validate → workspace → archive → texts, polling/webhook
  toggle, test-message, enable/disable) and connector conversations are visible
  in the admin list with platform badges; operator docs (docs/CONNECTORS.md)
  include the air-gap matrix (Telegram/Discord OK, Slack/WhatsApp
  cloud-dependent) and proxy overrides.
- Plugin manager (PLGM-01..05, Phase 202): admins upload a plugin ZIP →
  atomic install into the managed registry (`storage/plugins/<slug>/`;
  six-step install + mutex/replace-swap, dual-source resolver
  `native`|`managed` with native winning); enable/disable/uninstall with
  managed plugins fail-soft (status=failed + lastError, boot continues) versus
  fail-loud natives; per-plugin license JWT paste (RS256 verified,
  AES-256-GCM at rest) with the platform tier overriding the env fallback
  (`licenseMode=none` third-party plugins need none); one-click server restart
  (POST /api/plugins/restart → 202 + graceful shutdown, supervisor restarts);
  admin-only `plugins:manage` with the UI i18n'd ×8 and an E2E journey.
- Model cost control (MCC-01..03, Phase 203): the admin sets per-provider +
  model pricing (input/output cost per token) in a `ModelPricing` admin UI;
  every `workspaceTokenUsage.create` now settles a REAL € cost (integer-cent
  math, a named fail-open seam when no pricing row exists) and
  GET /api/workspaces/:id/chats/:chatId/cost exposes the live per-chat cost;
  the chat UI shows the running per-iteration cost and dashboard analytics
  aggregate it for admins.
- Reliable OCR pipeline (OCR-01..05, Phase 205): Modelfile `num_ctx` tuning,
  image preprocessing + a standardized prompt, and a regression suite for the
  VLM pipeline.
- Tech-debt closure (Phases 201/204): the DLP-05 enable-arm server gate,
  FEAT-01 document text edit + re-index, the WINDOWS ledger disposition, CI
  test-count guard recalibration and the stale test-suite realignment.

## [v0.25] — 2026-09-21 — DLP, Skills & Workspace Security

Milestone v0.25 (phases 187–194, 8 phases, 25 requirements).

### Added
- DLP document PII pipeline (Phase 192): server-side PII scan-and-mask on
  documents — regex + stdnum checksum validators (CF/PIVA/IBAN with omocodia
  decode) + LLM-NER extraction into document-wide numbered placeholder maps,
  AES-256-GCM-encrypted originals, masked chunk rewrite + timeout-exempt
  masked reembed (first one-shot pg-boss consumers; upload-path enqueue); the
  streaming pipeline recomposes masked placeholders exactly-once at stream end
  (dlp:unmask permission + workspace toggle gated, citation-scoped, widget
  hard-never) with masked-canonical persistence; document text views are
  masked-by-default across widget/MCP/citations/exports (18-row read-path
  matrix pinning the inheritance), admins get a repeatable detection-quality
  eval (Italian-PII corpus + eval endpoints) and the eval gate hard-blocks the
  workspace DLP enable arm (DLP-01).
- Workspace security & isolation (Phases 189): the single graded resolver
  `resolveWorkspaceRole()` (admin → implicit owner → row owner → row role →
  ProjectAccess-implied editor → null) replaces the binary access model —
  additive role/provenance columns, operable grant/revoke/list/bulk endpoints,
  a documented kill-switch (`WORKSPACE_ROLE_ENFORCEMENT`) and the graded
  middlewares mounted byte-identically in shadow mode until the evidence-gated
  flip; lazy personal workspaces (idempotent creation service, the two-state
  onboarding wizard, the admin per-workspace access panel and the role+
  bulk-extended share dialog); the workspace-access E2E spec green in BOTH
  flag modes with the operator doc.
- Custom skills (Phase 190): DB-backed skills invocable as /slug
  (positional + key=value with quoted values + defaultParams fill) via the
  SkillsPalette; parameters are DLP-masked BEFORE template compilation,
  compiled prompts injected as spotlighted USER-level data (never the system
  prompt) through both chat handlers and ReAct loops; per-org max_skills cap,
  no-LLM test-preview, scope arbitration riding the graded resolver, plus the
  operator doc docs/CUSTOM_SKILLS.md and a real-browser Playwright battery.
- Per-chat archive-knowledge attachment (Phase 191): chats can pin knowledge
  archives (`attachedArchiveIds`, widget structurally stripped) — org-scoped
  silent-filter resolution, rag_search retrieval union with archive
  provenance, composer picker + persisting chips, i18n ×8.
- Wiki schema layer (Phase 187) + widget workspace archive (Phase 188): the
  schema layer over wiki archives; three read-only admin endpoints (grouped /
  flat / stats) + the Widgets "Archivio workspace" tab (grouped-by-project,
  filters, CSV export, attribution row) over the WidgetWorkspace join;
  shouldShowLinks white-labeling rides the existing chain with the ProductMark
  fallback + iframe favicon.
- Enterprise LDAP (Phase 193): bounded connection pool, direct-bind login with
  the defer-then-serve fallback-to-local contract (uniform 401s, no path
  disclosure, provider signal on /sso/status), strict-TLS grep gate + first
  enterprise CI workflows, admin structured diagnostics + transactional
  group→role map CRUD, JIT provisioning into personal workspaces via the new
  PluginContext seams; the community LoginPage form retargets to
  /api/auth/ldap/login and the SSO settings panel gains the LDAP tab.
- Non-regression gate (Phase 194): six cross-feature interaction pairs pinned
  behaviorally (DLP×RAG, DLP×skills, isolation×skills, isolation×DLP,
  LDAP×workspace, widget×DLP), the deferred E2E specs ran first-class (DLP
  5/5, widget-embed 6/6, custom-skills 6/6) and the milestone battery closed
  with zero regressions vs the D-03 baseline.

Release-identity note: the package version read `0.25.0` continuously from
the 2026-09-09 bump until the 2026-10-02 bump; the four milestone releases
shipped as tags (`v0.25`, `v0.26`, untagged `v0.27`, `v0.28`) while the
interim section below and [v0.28.1] carry the version-bump identities. This
section (backfilled from .planning/MILESTONES.md at its tag) covers the gap.

## [v0.25.0] — 2026-09-09

### Added
- **Retroactive addendum — milestone v0.24 "SaaS Foundation"** (shipped the
  same day; its core phase work 182–186 missed the section at the time):
  the multi-tenant data model (Organization + OrganizationMember, organizationId
  across 26 entities, additive M1–M5 migration chain with in-migration
  default-org seeding and the composite SystemConfig unique swap); the
  per-tenant config cascade (`getSetting(key, orgId?)` = tenant > global >
  ENV > default, membership-set Redis invalidation, org-scoped admin API); the
  StorageProvider strategy (provider-first storage keys, LocalFS
  byte-identical default, S3Provider proven against MinIO 18/18 including a
  100MB multipart, drafts/avatars/branding riding the provider end-to-end);
  the TenantContext runtime isolation (ALS carrier + scoped Prisma `$extends`,
  51-router sweep, cross-tenant access = 404 never 403, per-org license
  counters); and PluginContext v2 + the SaaS loader seam (fail-loud on a
  broken install, community = graceful MODULE_NOT_FOUND).
- UI: complete shell revision (R-2 → R-5). The chat empty state shows an
  elegant monochrome wordmark (the glitch cyan/magenta animation is now
  confined to the hacker theme); the sidebar becomes a minimal Claude-style
  rail (new chat + chat list + footer menu) with the full navigation living
  in a keyboard-friendly cmdk overlay (Cmd/Ctrl+/) that keeps the exact RBAC
  filtering; the user menu moved from the top bar into a dedicated dialog
  (account, language, theme, settings, sign out) with a left drawer on
  mobile; Settings opens as a large master-detail dialog (left menu + full-
  area detail with rail toggle and breadcrumb) instead of a routed page —
  the main area is now the chat alone on every page. Themes (light "Pearl",
  dark, hacker, system) received a coherence pass with WCAG-AA contrast
  fixes for muted text and chat accents, `prefers-reduced-motion` guards for
  all overlays, and white-label-aware branding on the wordmark.
- Docker: optional searXNG metasearch service added to the compose stack
  (pure infrastructure — nothing depends on it yet; pinned release tag,
  wget-based healthcheck, settings auto-provisioned by the image entrypoint).
- Docker: the private `@simmetric-chat/saas` plugin now mounts into the
  compose server like the enterprise plugin (whole-sibling-repo bind mount;
  the saasLoader no-ops on `MODULE_NOT_FOUND` in community mode).

### Fixed
- Seed: a boot crash during user seeding could wipe user roles and lock out
  the admin; seeds now self-heal — the idempotent grant re-applies the admin
  role to the surviving `admin` user on every boot (ledgered in STATE.md
  deferred items).
- Tenancy: `POST /api/auth/register` now commits user creation, default-role
  grant, and default-org membership in a single transaction, and every
  seed/boot path re-runs the idempotent membership helper on its "user already
  exists" branch — a mid-boot/mid-request crash can no longer leave a
  membership-less user (Phase 182 review WR-01); tombstone-resurrect now
  applies the caller's `roleInOrg` so removal downgrades privileges (WR-02).
- Enterprise builds: the Settings → Advanced → Backup section (and the `/sso`
 and `/logs` routes) no longer stay locked behind the "requires Enterprise"
 card after an in-app login or SSO sign-in. The enterprise-modules manifest
 query (`GET /api/enterprise/modules`) is now auth-gated and session-reactive:
 previously it was fetched once, unauthenticated, at app boot and cached for
 the whole session (`retry: false` + `staleTime: Infinity`), so on the login
 screen it 401'd and Enterprise features stayed hidden until a full page
 reload WITH the stored token. The hook now subscribes to `useMe()` and
 refetches the manifest when a session appears (password login, SSO `?token=`
 handoff), and never probes the endpoint without a session at all.
- Docker: the production secret provisioning helper
 (`docker/provision-encryption-key.sh`) no longer crash-loops the server when
 the root `.env` is deployed with an unfilled `.env.example` template
 placeholder (`<sostituire-con-valore-generato>`) as the
 `API_KEY_HMAC_SECRET`/`ENCRYPTION_KEY` value — a placeholder is now
 recognized as "unset" (loud warning) and provisioning falls through to the
 restore/generate paths. Any other non-empty invalid value still fails loud
 at the boot gate.
- Security: the E2E helper router (`/api/__tests__`, unauthenticated
 start/stop echo MCP server) is no longer mounted when the server runs with
 `NODE_ENV=production` — production boots now 404 there, enforcing the
 router's own documented dev/test-only contract (no unauthenticated
 process-spawn endpoint in production).
- Security: the archive import collector-secret callback check
 (`PUT /api/archives/import/:jobId/callback`) now compares the
 `X-Collector-Secret` header in constant time (`crypto.timingSafeEqual` with
 a length guard), matching the timing-safe discipline already used by the
 documents status callback and the collector's own secret gate — closing the
 last plaintext secret comparison on the server.
- Auth: `POST /api/auth/login` now validates its body at the route level with
 the shared `loginSchema` (`safeParse`) — an invalid or empty body returns
 `400 { error, details }` consistent with every other auth route, instead of
 a `401` carrying a raw Zod message. Valid-but-wrong credentials still
 return `401 "Invalid credentials"`.
- Auth: `login` now runs a dummy `bcrypt.compare` against a fixed throwaway
 hash when the user is not found, so response timing no longer distinguishes
 existing from non-existing usernames (enumeration hardening). Both paths
 still return the same `401 "Invalid credentials"`.
- Auth: `POST /api/auth/admin-reset-password` now validates its body with the
 new shared `adminResetPasswordSchema` (`userId` UUID + `newPassword`
 8-128 chars, `safeParse` → `400 { error, details }`) — the last auth route
 moves off ad-hoc destructured body validation.
- Auth: the closed-registration branch of `POST /api/auth/register` no
 longer duplicates auth logic inline — it uses the statically imported
 `verifyToken` / `isTokenRevoked` / `isAdmin` / `getCachedUserWithRoles`
 (no dynamic `await import`, no dead header re-check, cached user lookup)
 while preserving every response shape and the revocation-before-lookup
 order.
- Security: the widget cache-bust endpoint (`POST /api/config/:widgetId/cache-bust`)
  now compares the `X-Api-Key` header in constant time
  (`crypto.timingSafeEqual` with a length guard) and fails closed if the
  expected key is unset, instead of the previous plaintext compare with a
  fail-open `expected &&` shape — the widget's key check now matches the
  timing-safe discipline used by the server and collector secret gates.
- Release pipeline: all five Docker images are now built **amd64-only**. The
 QEMU-emulated `linux/arm64` builds hung up to ~5h (widget first, then the
 all-in-one pgvector source compile) and exhausted the runner disk on a
 private repo's paid minutes; `setup-qemu` is removed, every matrix entry
 publishes `linux/amd64`, and the build matrix is un-serialized to
 `max-parallel: 2`. arm64 users can self-build locally (the Dockerfiles are
 cross-build-safe) or attach a self-hosted arm64 runner — see
 `docs/DEPLOYMENT.md`'s arm64 note.

### Changed
- Tooling: a dead-code gate now runs in CI (knip) and fails on unused files,
 dependencies, or exports outside the documented allowlists; a repo-wide
 sweep removed ~3,400 lines of dead code, the widget API key generation now
 lives behind the standard admin flow, and both i18n scripts report
 defined-but-never-used translation keys as a non-blocking cleanup hint.
- Widgets: per-widget response model pin — each widget's admin configuration
 can now select the LLM provider + model that serves that widget's chat
 responses (`responseProviderId`/`responseModel`, additive migration
 `add_widget_response_model`). The pin is resolved server-side from the
 widget DB row on every chat request (never client-supplied — the widget
 proxy and visitor UI are untouched), takes priority over the workspace
 default, and unset widgets keep the existing workspace/global resolution
 chain. Widget chats now record the model that actually serves them.

## [v0.22.0] — 2026-08-30

### Added
- RAG: metadata filtering for `rag_search` — the agent can now scope retrieval
 to document types (`documentTypes`: pdf/md/txt/csv/docx/xlsx) and ingest
 dates (`dateFrom`/`dateTo`, ISO; a date-only upper bound includes the whole
 day), fixing the "2023 docs for 2025 questions" failure mode. Filters thread
 through hybrid search into both retrieval legs: the vector leg reaches the
 collector as true pre-filters on stamped ingest metadata (pgvector JSONB
 predicates + Qdrant payload must-clauses; LanceDB and Chroma ignore the new
 keys with a logged warn), and the FTS leg gains parameterized SQL predicates
 on the documents table. A server-side post-retrieval backstop against the
 authoritative documents table guarantees filtered correctness on every
 provider. Documents ingested from now on are always filterable; legacy
 vectors (pre-stamping) are excluded while a filter is active and regain
 filterability via admin re-embed — no schema change, no re-embedding of
 existing documents, and behavior without filters is unchanged.
- DLP: four new built-in patterns for common European (esp. Italian)
 identifiers, seeded idempotently by a data-only migration and mirrored into
 the DB-down fallback set — `it_vat_iva` (Partita IVA; label-anchored, so a
 bare 11-digit number never matches), `it_codice_fiscale` (16-char codice
 fiscale; uppercase-only, prose words like "foschi" can never match), `iban`
 (country prefix + length ≥ 15; compact and space-grouped forms,
 linear-time/ReDoS-safe), and `eu_phone` (phone IT/EU; seeded DISABLED for
 admin review since any structured phone regex flags order/reference digit
 runs). Built-ins are now 10 in total; existing deployments get the new rows
 on `migrate deploy` with `ON CONFLICT DO NOTHING` replay safety.
- Chat: admins can now reveal or re-hide the DLP-redacted matched texts across
 the whole conversation at once, via a new "Show DLP texts" / "Hide DLP texts"
 item in the chat input's more-actions (+) menu (Eye/EyeOff icon, shown only
 to admins since only they can expand a DLP notice). The preference is
 session-scoped, defaults to hidden, and applies to every notice including
 newly arrived messages; the per-notice eye button still works for manual
 per-message overrides between global toggles.
- DLP pattern configuration: the six DLP patterns are now database-backed
 (`dlp_patterns` table, seeded idempotently by the migration so existing
 deployments get the built-ins) instead of hardcoded. Admins manage them in
 Settings → Advanced → DLP Patterns: enable/disable any pattern by row,
 rename built-ins (their regex is frozen — modify attempts return 400),
 and add up to 50 custom patterns (snake_case name, regex source with
 compile validation at save, flags, replacement) with a live test preview
 showing matched segments and the redacted text. Scans that can load the
 DB set — the filter plugin inlet/outlet and the end-of-response final
 flush — use the configured patterns through a 5-minute TTL cache with
 per-pattern compiled-regex caching, falling back to the built-in set when
 the database is unreachable; the token-by-token streaming flush keeps the
 built-in patterns (documented v1 limitation). The whole panel is localized
 in all 8 locales.
- DLP role bypass: a new `DLP_BYPASS_ROLES` system setting (JSON array of
 role names, default `[]`) lets admins exempt selected roles from ALL DLP
 scanning and redaction — the filter plugin inlet/outlet and the streaming
 progressive-flush core (including the RAG-context scan and thinking
 redaction, for both JWT chat and the widget service account) all honor
 the same gate. Every bypassed run fires one fire-and-forget `dlp.bypassed`
 audit event recording WHO bypassed (the intersected role names) and the
 origin surface — never the scanned content. Admin UI: a roles multi-select
 with an exposure warning in Settings → Advanced → DLP, and a "Bypassed"
 action label in the DLP Match History panel, localized in all 8 locales.
- DLP audit source tagging and filtering: every `dlp.*` event log carries
 `source: "chat" | "widget"` in its metadata — the shared SSE stream core
 derives the tag from the widget `X-Widget-Id` header so widget
 conversations are redacted the same as chat ones but now distinguishable
 in the DLP Match History panel (Settings → Advanced). The panel gains
 client-side filters for source (All/Chat/Widget), chat ID and user.
- Admin settings UI for the upload-draft reaper: a new section in
 Settings → Maintenance exposes the enabled toggle
 (`upload_draft_reaper_enabled`) and the cadence cron expression
 (`upload_draft_reaper_cron`) via `PUT /api/system/settings`, with a
 client-side five-field cron shape pre-check (the server keeps its
 warn-and-fallback behavior for invalid values), localized success/error
 toasts, and descriptions in all 8 locales. `.env.example` documents the
 reaper keys as env-var overrides (`upload_draft_reaper_enabled`,
 `upload_draft_reaper_cron`, `upload_draft_retention_days`).

- Config: the environment configuration is now defined once in a shared Zod
 schema (`@simmetric-chat/shared`), the effective precedence is documented and
 test-pinned as **DB > ENV > default** (settings UI edits win immediately; 8-case
 matrix), and keys that would be ignored because an env var overrides them are
 shown with an `envOverridden` badge in the settings UI.
- Config: the repository-root `.env` is now the single runtime config for the
 server, collector and widget — a new zero-dependency loader (`loadRootEnv()`)
 merges it under per-package `.env` overrides (legacy), with a once-per-boot
 deprecation warning listing affected key names (never values); Docker and Tauri
 aligned (compose `env_file` points at the root file, no image bakes secrets).
- Config: all three package `.env.example` files are regenerated from their Zod
 schemas (83/15/6 keys, grouped, defaults synced) with Jest tripwires that fail
 when a future schema key goes undocumented; raw `process.env` reads kept outside
 the schema (HF/openai-quirks, encryption/HMAC keys, LOG_LEVEL, test gates) are
 pinned by 44 behavioral guard probes.
- UX: deleting a workspace now asks a standard confirm dialog (was an inline
 mini-confirm), workspaces support multi-select bulk delete with a confirmation
 dialog and a results toast counting skipped rows (no-permission rows are skipped,
 never a silent failure), the OCR preview side-by-side keeps the extracted text
 bound to the same page slice as the image pane, and the synthesis run detail
 shows the approve button disabled with the explicit reason on runs that cannot
 be approved yet.
- UX: workspace selection checkboxes and bulk delete are localized in all 8
 languages.
### Changed
- The upload-draft reaper is fully configurable via system settings: an
 enabled/disabled toggle (`upload_draft_reaper_enabled`, default "true") and
 a cadence override (`upload_draft_reaper_cron`, default daily 03:00 UTC),
 both managed through `PUT /api/system/settings`. Invalid cron values log a
 warning and fall back to the default cadence instead of failing boot;
 default behavior is unchanged.

### Fixed
- Fixed a Docker production boot crash-loop where server start died with a
 unique-constraint failure on `api_keys.prefix`: the widget API key seeder
 now derives the display prefix from the HMAC digest and tolerates prefix
 collisions (re-check by key hash, warn instead of crash), and API key
 generation retries with a fresh key on a prefix collision (max 3 attempts).
- Chat citations now reflect the sources an answer actually grounds on
 instead of everything the search tools retrieved: after citation
 deduplication, a grounding filter caps citations per document at the top-2
 by relevance score and drops chunk citations whose text shares no
 meaningful lexical overlap with the final answer (conservative gate —
 wiki/archive pages, web/memory results, citations without chunk text, and
 very short answers are always kept). "No further info" replies no longer
 show "Fonti (5)" of one document at ~1.5% relevance; the "No supporting
 evidence" disclaimer is likewise judged on the filtered set (both the
 streaming and non-streaming paths). Citation pipeline only — no UI, i18n,
 or schema change.
- Docker: ollama service healthcheck replaced the `curl` probe (the
 `ollama/ollama` image ships no curl/wget/node — the container reported
 "unhealthy" forever) with an `ollama ls` probe; qdrant healthcheck replaced
 the `wget` probe (image ships no wget/busybox) with a bash `/dev/tcp`
 socket check — both services now report `healthy`. The single-container
 `docker/entrypoint.sh` now sources `provision-encryption-key.sh` (parity
 with the split image): production standalone boots auto-provision
 `ENCRYPTION_KEY` + `API_KEY_HMAC_SECRET` instead of failing the gate. All five Dockerfiles lint clean under hadolint (documented
 unpinned-deps policy + placeholder-ENV waivers).
- DLP audit chronology events no longer show "no match details" when the
 matched content arrived in an early stream chunk: the streaming
 `dlp.output_match` event now derives its match types AND matched-text list
 from the matches accumulated across the whole run (all progressive flushes
 plus the final tail scan) instead of the last chunk scan alone — historical
 rows could store an empty `matchTypes` array while the row still showed a
 match-type badge. Matched text is stored per the DLP filter-plugin
 precedent (`dlp.input_match` / non-streaming `dlp.output_match` already
 carry it); the audit panel is admin-only and Enterprise-gated. The audit
 panel's expanded view now renders the detected type list with a
 "type-only" hint for events that record match types without matches
 (localized in all 8 languages), keeping the "no details" fallback only for
 truly empty metadata.
- Uploaded files remain available for retry: collector terminal status
 callbacks no longer delete staged draft files from
 `storage/uploads/drafts/` (any sibling document's callback could erase the
 file every retry depends on), and `/retry`/`/assign` self-heal by
 restoring the staged file from the persistent OCR copy
 (`storage/ocr-sources/`) when present instead of failing with
 "no longer exists on disk".
- Deleting a failed stale upload draft no longer returns blocked (409) —
 `DELETE /api/uploads/:id` now treats terminal (completed or failed) leg
 states as deletable and only rejects drafts with a genuinely in-flight
 (non-terminal enabled) leg, and the frontend bulk delete uses the same
 in-flight predicate as the filter chips so what the UI offers to delete is
 exactly what the server accepts.
- RAG/KB retry of an upload whose staged draft file is missing now returns a
 clear re-upload error (400) instead of a false success toast, failed
 collector legs no longer delete the draft's staged file from
 `storage/uploads/drafts/` (future retries stay possible — the 24h reaper
 and the DELETE route remain the only draft-file deleters), and retry
 toasts now reflect the per-leg outcome: a rejected leg on HTTP 200 shows
 a localized error toast and bulk retry tallies it as failed.
- Docker production deployments auto-provision a persistent `ENCRYPTION_KEY`
 (server-storage volume, `/app/storage/.encryption-key`) instead of
 crash-looping on the hard default. The server entrypoint
 generates the key once before any Prisma step, restores it on every
 restart/rebuild, prefers an operator-supplied value, and fails loud on a
 corrupt persisted key. `.env.example` and `docs/DEPLOYMENT.md` updated to
 mark the variable Required-in-production. See
 `docs/ENCRYPTION_KEY_ROTATION.md` for the Docker notes.
- KB OCR pages no longer fail when the Ollama vision stream is closed by the
 model engine without the final `done` marker after complete transcription
 (observed with the glm-ocr custom engine): `ocrPage` now salvages the
 accumulated non-empty output as the page result with a `truncated` flag
 and a warning log, instead of discarding a real transcription behind
 "Did not receive done or success response in stream." A done-less stream
 with no content still fails the page.
- OCR job summaries are truthful about page health: pages that end with a
 `[FAILED:` marker are counted and stored as `failedPages` in the job
 result JSON, and completion logs emit a
 `[ocr] Job completed with failed pages` warning, so a COMPLETED job with
 some failed pages is no longer indistinguishable from a clean success
 (zero tokens + floor quality score alone were ambiguous).
- Documented + fixed failure mode for Enterprise deployments: when
 `@simmetric-chat/shared` gains NEW source files, an out-of-date enterprise
 `file:` dependency snapshot can crash the server at boot with
 "Cannot find module './env.schema'" — pnpm snapshots the `file:` package
 into `node_modules/.pnpm` and files created after the last `pnpm install`
 never reach that snapshot (hardlinks only update already-existing files),
 so the snapshot's `schemas/index.js` requires a module that does not exist
 on the enterprise side, and the loader's fail-loud policy turns the plugin
 registration failure into a boot crash loop. The fix ships as
 documentation: the enterprise repo's rebuild runbook now covers the
 reinstall-not-rebuild distinction (refresh the snapshot with
 `pnpm install`, then `pnpm build`), and the air-gap install runbook in
 `docs/ENTERPRISE_PLUGIN.md` gains the matching troubleshooting subsection
 (symptom, cause, fix, sanity check) so operators without the private repo
 still find the remedy.

## [v0.21.0] — 2026-08-28 — Debt Sweep & Release Hygiene (was: v1.5.0)

### Added
- `docs/LICENSE_DECISION.md` — license-model analysis for the dual distribution
 (community + enterprise). **Decision: AGPL-3.0 (community) + proprietary
 commercial (enterprise).**
- `LICENSE` replaced Apache-2.0 → GNU AGPL-3.0 (community repo).
- `LICENSE_EE.md` — proprietary commercial license for the enterprise plugin
 (`@simmetric-chat/enterprise`).
- `NOTICE` — dual-license explanation at repo root.
- `CLA.md` — Contributor License Agreement (v1.0) — copyright + patent grant,
 dual-license-aware. Required for all external contributions.
- AGPL-3.0 copyright headers added to all 981 source files across 5 packages
 (`.ts`/`.tsx`). Applied via `scripts/add-headers.cjs` (idempotent).
- `docs/ENTERPRISE_LICENSE_TERMS.md` — operator-facing commercial/SLA terms for
 enterprise customers.
- `.github/workflows/release.yml` — GitHub Release + GHCR image publish on tag
 push.
- `CHANGELOG.md` (this file) — Keep-a-Changelog format, seeded from milestone
 history.
- `.planning/milestones/v1.5-debt-sweep-ROADMAP.md` — debt-evaluation milestone
 scope (E2E carry-forward, debug sessions, quick-task triage, version-stamp
 sync discipline).

### Changed
- `package.json` version bumped `0.17.0` → `1.4.0` (synced with the latest git
 tag `v1.4`). Per-package versions remain at `0.22.0`/`0.23.0` (private
 packages, not published to any registry).
- `package.json` + all `packages/*/package.json` `license` field set to
 `AGPL-3.0-or-later`.
- `README.md` license badge updated Apache-2.0 → AGPL-3.0; license section
 updated to describe the dual-license model; Contributing section added with
 CLA requirement.
- `CONTRIBUTING.md` updated with CLA signing instructions.

---

## [v0.20.1] — 2026-08-27 — Horizontal Scale (Redis Layer Completion) (was: v1.4)

**Goal:** Close the 4 SCALE deferred items (CSW-19 + SCALE-02/03/04) and prove
horizontal scaling with a real multi-instance integration test — enabling
safe multi-instance server deployment behind a load balancer.

**Shipped:** 7 phases (161–167), 13 plans, 29 tasks. All 22/22 requirements
satisfied. Git tag: `v1.4`.

### Added
- **SCALE-01 (CSW-19):** 3 remaining schedulers lock-wrapped →
 then all 8 migrated to pg-boss cron jobs; `setInterval` +
 `isRunning` + `withDistributedLock` removed from all 8 migrated schedulers.
- **SCALE-02:** `scryptSync` ENCRYPTION_KEY fallback removed in production —
 fail-loud boot (`logger.error` + `process.exit(1)`) + defense-in-depth
 service throw; dev/test preserves scrypt; rotation runbook updated.
- **SCALE-03:** bcrypt-loop API-key verification → keyed-HMAC O(1)
 `findUnique({key_hash})` digest lookup; breaking `DROP COLUMN hashedKey` +
 `ADD COLUMN key_hash` migration; `API_KEY_HMAC_SECRET` env var; operator
 migration runbook `docs/API_KEY_MIGRATION.md`.
- **SCALE-04:** 8 `setInterval` schedulers migrated to **pg-boss**
 (Postgres-backed job queue, air-gap friendly); 2 latency-sensitive 10s
 pollers (OCR + synthesis) stay as `setInterval`; pg-boss singleton
 (`jobQueue.ts`) with graceful degradation.
- **SSE fan-out verification:** cross-instance deferral closed — 4
 mock-based cross-instance tests proving the Redis pub/sub SSE relay
 (A publishes → B relays, origin-skip, teardown, degradation).
- **Operator docs:** `docs/SCALING.md` (377 lines) — multi-instance deployment
 topology, REDIS_URL requirement, pg-boss Postgres dependency, SCALE-02/03
 cross-references, 10s pollers, graceful degradation.

### Breaking changes — operator action required
- **`ENCRYPTION_KEY`** must be set in production `.env` (base64, 32 bytes) or
 the server refuses to boot. See `docs/ENCRYPTION_KEY_ROTATION.md`.
- **API keys** switched from bcrypt (`apiKeyHash`) → HMAC-SHA256 (`key_hash`).
 Operators must re-issue widget/collector API keys. See
 `docs/API_KEY_MIGRATION.md`.

### Infrastructure
- New dependency: `pg-boss` v12.28.0 (server). New env var:
 `API_KEY_HMAC_SECRET`. Boot order changed — pg-boss init is now the 8th
 async init step with a shutdown teardown.

---

## [v0.20.0] — 2026-08-26 — Concerns Sweep (was: v1.3)

**Goal:** Sweep the 2026-08-26 CONCERNS.md audit — fix all easy wins directly,
tackle the medium-effort items in focused phases, and evaluate (defer or
document) the blocking/large-effort points.

**Shipped:** 7 phases (154–160), 14 plans. Brownfield hardening milestone;
no new user-facing features.

### Added
- docs gitignore fix, chat.ts file map, lint rule flips.
- code hardening easy wins (apiKeyMiddleware take:10 cap, etc.).
- frontend lint debt reduction (3 plans, warn→error flips).
- ENCRYPTION_KEY production boot warning (CSW-11) + batched
 title+tags+followUps generation.
- module splits (provider parser extraction, capability
 registries).
- test coverage (chatImportService, chatExportService,
 apiKeyService, 5 remaining services; collector + widget wired into root
 jest config).
- evaluate & document (.env license JWT entitlements, license
 signing key rotation runbook, stale AGENTS.md claim fix).

---

## [v0.19.1] — 2026-08-25 — Refinements (was: v1.2)

**Goal:** Branding, AI disclaimer, TypeScript reimplementation of the wiki
graph algorithm, RAG search fixes, MCP hardening, Setup Wizard first-run.

**Shipped:** 6 phases (149–153 + 153.1).

### Added
- **BRAND-01/02:** SVG S-monogram favicon, reusable Monogram component,
 muted localized AI disclaimer below every assistant message (7 locales).
- **MCP-01/02/03:** MCP hardening — per-session SSE transport Map,
 MCP_API_KEY Bearer auth gate, list_workspaces IDOR closed,
 getMCPToolsForWorkspace wired into resolveSkillsForChat.
- **RAG-01/02/03:** FTS locale fix (multi-locale tokenisation for
 it/ru/de/es/fr/zh), deduplication of fallback results rag_search↔wiki_query,
 LLM affordance prompt for rag_search vs wiki_query.
- **WIKI-01:** TypeScript reimplementation of the Graphify wiki algorithm
 (community detection + wiki markdown generation, Apache-2.0 clean
 reimplementation, ~280 LOC Python → TS).
- **WIZ-01/02:** Setup Wizard first-run UI (multi-step: admin account +
 provider config + vector DB, consume /api/system/initialize);
 SEED_BOOTSTRAP_ADMIN disabled when the wizard is active.
- .1: v1.2 tech debt cleanup (React Compiler warn→error flip).

---

## [v0.19.0] — 2026-08-19 — Enterprise Plugin Architecture (was: v1.1)

**Goal:** Refactor the licensing model from "runtime feature flags in the
public source" to a "separate private enterprise plugin": enterprise features
(SSO, audit log, white-label, backup) live in a private package delivered
only to paying customers; the community repo contains no enterprise feature
code. Commodity features become always-ON in community.

**Shipped:** 9 phases (140–148), 19 plans, 26 tasks.

### Added
- **EPA-01:** `PluginContext`/`EnterprisePlugin` types in shared; loader seam
 `loadEnterprisePlugin(app)` / `shutdownEnterprisePlugin()` with two-step
 `require.resolve`→`require` (MODULE_NOT_FOUND = community no-op, other
 errors = `process.exit(1)` fail-loud).
- **EPA-02:** 9 commodity flags removed from `FEATURE_FLAGS` (20→10):
 web_search, webhooks, push_notifications, memory, lead_export,
 widget_analytics, auto_title, synthesis_rate_limit. Commodity routes
 always-ON.
- **EPA-03:** SSO (SAML + OIDC + SCIM 2.0) extracted to enterprise plugin.
- **EPA-04:** Audit log (immutable `event_log` table + INSERT-only DB role)
 extracted to enterprise plugin.
- **EPA-05:** White-label branding (config-key validator IoC hook) extracted
 to enterprise plugin.
- **EPA-06:** Backup (~1400 LOC: backupService, provider registry, Bree
 scheduler, restore, routes, UI) extracted to enterprise plugin.
- **EPA-07:** `overrideFeatureLimit` resolver with reactive revocation;
 `GET /api/enterprise/modules` manifest; `React.lazy` conditional loading
 of 4 enterprise panels.
- **EPA-08/09/10:** `priority_support` removed; `custom_agents` = numeric
 limit (community 3, enterprise Infinity); `licensePayloadSchema`
 byte-identical (RS256).
- **EPA-12:** docs/env alignment (`docs/ENTERPRISE_PLUGIN.md`, docker-compose
 volume mount, `.env.example` split), air-gap CI profile (grep gate on
 license service for HTTP primitives).

---

## [v0.18.0] — 2026-08-12 — Public Release candidate (simmetric-chat) (was: v1.0)

**Goal:** Prepare and publish the project as a clean public repo, renamed to
**simmetric-chat**, without secrets/personal data/local paths, with dependency
license verification, enterprise keygen tool (separate, not published), and
complete documentation.

**Shipped:** 8 phases (132–139), 12 plans, 16 tasks. Public repo published,
rename complete, license audit, enterprise keygen (HS256 → migrated to RS256
post-v1.0), canonical docs, CI GitHub Actions, fresh repo.

---

## [v0.20] — 2026-08-11 — Widget UX, i18n & Reliability

**Shipped:** 7 phases (125–131), 32 plans, 75 tasks, 16/16 requirements
satisfied.

### Added
- **WID-ADMIN:** Widget create/edit tabbed subpage (`/widgets/:id` +
 `/widgets/new`), live preview pane, dirty-guard, leads tab.
- **WID-I18N:** JSON-block transport (kills `%20` bug), visitor→widget-default→en
 fallback chain, 7-locale chrome + content localization, locale threading
 widget→proxy→server→orchestrator.
- **WID-QUEST:** Tri-state suggested questions (Default/None/Custom), 7 locale
 groups, line-clamp overflow fix.
- **WID-CREDITS:** Footer credits + AI badge, white-label gated removal,
 real-embed popup relay verified.
- **WID-BUGS:** 44px input buttons, host-FAB round-trip, SVG-only icon
 contract, contact banner, wiki loop, lead persistence, RAG-degraded i18n.

---

## [v0.19] — 2026-08-08 — Diagnostics & Debt

**Shipped:** 5 phases (120–124). License diagnostics (boot logs, admin-only
diagnose endpoint, `pnpm license:check` script), test debt (ESM drift,
LoginPage QueryClientProvider, fixture shape spec), tech debt evaluation
(Redis scale layer spike — deferred to v1.4).

---

## [v0.18] — 2026-08-04 — Stabilization

**Shipped:** 4 phases (116–119).

---

## [v0.17] — 2026-08-02 — Enterprise & Polish

**Shipped:** 8 phases (108–115).

---

Earlier milestones (v0.1–v0.16) are documented in `.planning/PROJECT.md`
(Milestone History section). The full phase-level history lives in
`.planning/MILESTONES.md`.