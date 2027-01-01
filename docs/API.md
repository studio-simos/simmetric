<!-- generated-by: gsd-doc-writer -->
# API Reference

Simmetric Chat exposes an Express 5 REST API from `packages/server` on port 3000 (configurable via `SERVER_PORT`; the bind host is set by the optional `SERVER_HOST`, undefined meaning all interfaces). Most application endpoints live under the `/api` prefix; a few are mounted at the root — `GET /` (unauthenticated liveness probe), `GET /healthz` (cheap readiness probe with no DB/collector/disk work), `GET /avatars/:size/:file` and `GET /branding/:file` (static asset reads). A live OpenAPI/Swagger UI is served at `/api-docs`, and the raw spec at `/api-docs/json` (see `packages/server/src/config/swagger.ts`).

This page documents the authentication mechanisms, the standard request/response and error shapes, rate limiting, and the endpoint surface grouped by domain. For per-endpoint details (schemas, examples), the route files in `packages/server/src/routes/` are the authoritative source — each handler carries an OpenAPI JSDoc block.

## Authentication

Four credential mechanisms exist. The vast majority of endpoints use JWT Bearer auth.

### JWT Bearer (primary)

Middleware: `authMiddleware` (`packages/server/src/middleware/auth.ts`).

```
Authorization: Bearer <jwt>
```

- Tokens are issued by `POST /api/auth/login`, `POST /api/auth/register`, `POST /api/auth/mfa/verify` and the token-flow `POST /api/auth/mfa/enroll/confirm`; the response body contains a `token` field.
- Tokens carry a `jti` claim; revoked `jti`s are checked against a blacklist (optionally Redis-backed) and rejected with `401 { "error": "Token revoked" }`.
- `POST /api/auth/logout` writes the caller's own `jti` with the token's **remaining lifetime**, so the entry expires with the token. Its response is honest about the write: `200 { "revoked": true }` when it landed, `200 { "revoked": false, "reason": "redis-unavailable" | "redis-error" | "no-jti" }` otherwise (a pre-`jti` token has nothing to revoke). Only a missing, expired, revoked or otherwise invalid token answers `401`.
- **Server-side revocation is effective only where Redis is configured (`REDIS_URL`).** Without Redis the token stays valid until its JWT `exp`, and the logout response says so instead of reporting a success that did not happen.
- Expired or invalid tokens return `401 { "error": "Invalid or expired token" }`; a missing header returns `401 { "error": "Missing or invalid authorization header" }`; a token whose user no longer exists returns `401 { "error": "User not found" }`.
- Disabled accounts fail closed with `401 { "error": "Account is disabled" }`.
- Credential-epoch gate: every password write stamps `User.tokensValidAfter` in the same update, so a token whose `iat` predates it returns `401 { "error": "Token issued before credential rotation" }` (the direct `verifyToken` callers — the auth routes and the OCR `?token=` route — enforce the same semantics).
- Forced first-login rotation: while `mustChangePassword` is set, every authenticated route except `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/change-password` and `POST /api/auth/set-initial-password` returns `403 { "error": { "code": "password_rotation_required", "message": "A password change is required before continuing", "requestId": "…" } }`.
- The middleware resolves the user together with roles and permissions (with a cache) and attaches `req.userId` / `req.user`.

### MFA and the login guard (core TOTP + plugin composition)

Core-owned TOTP two-factor authentication runs inside `POST /api/auth/login` **after** the password and disabled-account checks and **before** any token is minted. The pipeline order is: password → `disabledAt` gate → core TOTP factor (an enrolled user must provide a code; a policy-covered unenrolled user must enroll) → optional plugin `LoginGuard` single slot → session (`composeSession` / `generateToken`). A core challenge stops the login before the plugin guard is consulted; the plugin challenge is created only after the core factor has passed.

The core arms on `POST /api/auth/login` answer flat JSON (no token, no `uiUrl` and no `plugin_assets` cookie):

| Arm | Response |
|---|---|
| TOTP challenge | `200 { "mfaRequired": true, "factor": "totp", "challengeId", "expiresAt" }` — password accepted, no token |
| Enrollment required | `200 { "mfaRequired": true, "factor": "enroll", "enrollmentToken", "expiresAt" }` — password accepted, no session token; `enrollmentToken` is a 10-minute signed, single-use, purpose-scoped token accepted only by enroll start/confirm |
| Core lockout | `403 { "code": "mfa_locked", "retryAfterSeconds" }` |
| Core unavailable | `503 { "code": "mfa_unavailable" }` |

The plugin `LoginGuard` remains the unchanged single-slot registry (`registerLoginGuard`, verdicts `allow`/`challenge`/`deny`, fail-closed `mfa_unavailable`). When a plugin guard is registered and the core factor (when present) has passed, its verdict replaces the normal `{ user, token }` response with the byte-compatible plugin envelope:

| Verdict | Response |
|---|---|
| challenge | `200 { "mfaRequired": true, "challengeId", "expiresAt", "uiUrl" }` — password accepted, no token; a 10-minute signed, HttpOnly `plugin_assets` cookie is minted so the plugin's gate chunk can load |
| deny / locked | `403 { "code": "mfa_locked", "retryAfterSeconds", "uiUrl" }` |
| guard threw | `503 { "code": "mfa_unavailable", "uiUrl": "/login" }` (fail-closed — an absent verdict is never `allow`) |

These arms use a flat `{ code, ... }` shape rather than the canonical error envelope. `POST /api/auth/ldap/login` cannot complete a core TOTP challenge or an enrollment requirement: both are refused with `403 { "error": ..., "code": "mfa_sso_deferred" }` (audited as `ldap.login.mfa_blocked`); lockout answers `403` with `mfa_locked` and unavailable `503` with `mfa_unavailable`. SSO/LDAP cannot complete the challenge — recovery codes are accepted only on the native login challenge. Source: `packages/server/src/routes/auth.ts`, `packages/server/src/services/authService.ts`, `packages/server/src/services/mfaService.ts`, `packages/server/src/services/mfaChallengeService.ts`, `packages/server/src/services/mfaPolicyService.ts`, `packages/server/src/routes/authLdapComposite.ts`.

### API key (widget service account)

Middleware: `apiKeyMiddleware` (`packages/server/src/middleware/auth.ts`). Used exclusively by the internal widget surface.

```
X-Api-Key: <api-key>
```

- Keys are HMAC-SHA256 hashed at rest (`API_KEY_HMAC_SECRET`) and looked up in the `api_keys` table; the key maps to the widget service account, which becomes the acting user.
- A missing key returns `401 { "error": "Missing API key" }`; an invalid key returns `401 { "error": "Invalid API key" }`; a server-side HMAC misconfiguration returns `500 { "error": "Internal server error" }` (fail-loud by design, so misconfiguration is never masked as an auth failure).
- API keys for end users are managed via `/api/api-keys` (see below).

### Collector shared secret (service-to-service)

The collector calls back into the server with a timing-safe compared header:

```
X-Collector-Secret: <COLLECTOR_SECRET>
```

Used by the collector-facing routes: `PUT /api/documents/:documentId/status` (ingest status callback), `GET /api/documents/:documentId/status` (cancellation poll — response is limited to `{ status, progress }`), `PUT /api/archives/import/:jobId/callback` (archive import callback), and the internal config reads `GET /api/system/settings/embedding-config` / `GET /api/system/settings/vector-db-config` (they return decrypted provider credentials, so they cannot stay open). These routes intentionally have no JWT auth; the document/archive callbacks run with the tenant-bypass sentinel.

### Query-token auth (image serving)

Middleware: `queryTokenAuth` (`packages/server/src/routes/ocr.ts`). A `?token=<jwt>` query-parameter variant of JWT auth, used only for `<img>` tag asset serving:

```
GET /api/archives/:id/jobs/:jobId/pages/:pageNumber/image?token=<jwt>
```

Applies the same org assertion as workspace access (the job's `organizationId` must match the requester's membership org; platform admins keep global visibility).

### RBAC permission middleware

Middleware: `packages/server/src/middleware/rbac.ts`. Permission names are defined in `@simmetric-chat/shared` (`PermissionName`).

| Guard | Behavior |
|---|---|
| `requirePermission(p)` | Admins always pass; others must hold every listed permission. `401 { "error": "Authentication required" }` if unauthenticated, `403 { "error": "Insufficient permissions" }` otherwise. |
| `requireAdmin` | `403 { "error": "Admin access required" }` for non-admins. |
| `requireProjectAccess` | IDOR check against project ownership / access grants. |
| `requireWorkspaceAccess` | IDOR check against workspace ownership, parent project ownership, or explicit access rows. |

The v0.41 route audit (new endpoints, guards, negative-test evidence) is in [RBAC_AUDIT.md](RBAC_AUDIT.md).

### License gating

Middleware: `packages/server/src/middleware/license.ts`.

- `requireFeature(flag)` blocks the request when the feature flag is off (Community tier or flag disabled):

  ```json
  402 { "error": "This feature requires an Enterprise license", "feature": "widget_enabled", "tier": "community" }
  ```

- `requireFeatureLimit(flag, model)` enforces numeric limits (`max_workspaces`, `max_projects`, `max_widgets`, `max_skills`, ...). When the count reaches the limit:

  ```json
  402 { "error": "workspace limit reached. Your plan allows up to 3 workspaces.", "feature": "max_workspaces", "limit": 3, "current": 3, "tier": "community" }
  ```

- An `Infinity` limit passes the core gate when no quota enforcer is registered. When a SaaS plugin registers one (`setQuotaEnforcer`), the enforcer is consulted for every numeric limit and owns the per-tenant deny — the core 402 applies only to finite limits. An enforcer denial returns the same five-key 402 body; an enforcer that throws returns `500 { "error": "Quota check failed" }` (a quota fault never fails open).
- `requireStorageQuota` on `POST /api/documents/upload` consults the plugin's storage verdict (`feature: "storageGb"`) from the latest usage snapshot before the write: no enforcer = pass, a denied verdict = the same five-key 402, an unresolvable org = 404, and a transient snapshot-read failure fails open.

The public license tier is readable without auth via `GET /api/license/info`.

## Conventions and error shapes

- **Canonical error envelope**: errors return `{ "error": { "code", "message", "details"?, "requestId" } }` — `code` is machine-readable, stable, snake_case; `message` is human-readable and may change; `details` carries structured context (Zod field errors, ids); `requestId` is the per-request correlation id (also echoed as the `X-Request-Id` response header — pass it when reporting bugs). New and migrated endpoints use the envelope via `utils/httpError.ts sendError()`:

  ```json
  { "error": { "code": "document_not_found", "message": "Document not found", "requestId": "b1c2…" } }
  ```

  Legacy endpoints may still answer `{ "error": "<prose>" }` (optionally with Zod `details`); the frontend reader accepts both shapes while the migration completes. Legacy sites flip to the envelope as they are touched. The DLP model routes (`GET`/`PUT /api/system/settings/dlp-model`) keep the legacy flat shape for their domain refusals: `{ "error": "<prose>", "code": "cloud_opt_in_required" | "dlp_model_unresolvable" }` (strict-body validation answers `{ "error": "Invalid DLP model setting", "details": ... }` without a code). The frontend `ApiError` reader extracts the machine-readable `code` from a top-level string `code` on such legacy flat responses as well as from the canonical nested envelope; a prose `error` with no top-level string `code` leaves `code` undefined.
- **Chat diagnostic error fields (Phase 290, DIAG-01)**: when the global admin setting `SHOW_SERVER_ERRORS` is on **and** the request is not a widget request, chat SSE `error` events and pre-SSE chat HTTP error bodies add top-level `code` and `detail` in addition to the legacy `error` string (the legacy string and the structured `QuotaError` payload stay unchanged; see [`docs/CONFIGURATION.md`](CONFIGURATION.md)). `detail` is a fixed sanitized phrase and never carries raw exception text, provider prose, URLs, tokens or upstream bodies; it is live-only for the session and is never persisted in chat history, exports, search or audit. With the setting off (default) the payload is byte-identical to the pre-290 contract; widget requests always receive the generic message. The closed chat error code set is `provider_unreachable`, `provider_auth_failed`, `model_not_found`, `quota`, `timeout`, `tool_loop`, `dlp_blocked`, `attachment_not_ready`, `skill_not_found`, `invalid_request`, `internal_error`. The closed MCP connection error code set is `dns`, `connect_refused`, `timeout`, `tls`, `http_401`, `http_403`, `http_404`, `http_429`, `http_5xx`, `protocol`, `oauth_refresh_failed`, `empty_tools`, `unknown` (401 and 403 stay distinct; `http_5xx` covers every 5xx; a numeric status is preserved when present).
- **DLP and edit-route error contract (Phase 291, DLP-02)**: `dlp_blocked` is reachable for residual DLP-stage failures (inlet, scanner, vault or recompose) after safe degradation — it is emitted only when `SHOW_SERVER_ERRORS` is on and the request is non-widget, under the same additive gate as the other chat codes; widget responses stay generic. The edit-message route (`PUT /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId`) follows the same additive code/fixed-detail gate for its pre-SSE `400`/`404`/`500` responses, with closed codes `invalid_request` (validation and not-found/user-message validation), `internal_error` and `dlp_blocked` (a tagged DLP-stage throw). The shared `requireWorkspaceWriteAccess` middleware denials (`401`/`403`/`404`) keep the legacy `{ "error": "<prose>" }` shape and carry no `code`/`detail` — an explicit boundary: only handler-level chat/edit errors are enriched. The legacy `error` string and the structured `QuotaError` payload remain unchanged, and `detail` is live-only, never persisted.
- **Error codes** (stable, machine-readable): `admin_only_uploads`, `chat_not_found`, `chat_secret_not_found`, `cloud_opt_in_required`, `dlp_model_unresolvable`, `dlp_placeholder_edit`, `document_not_completed`, `document_not_found`, `document_not_processing`, `document_scanning`, `embedding_not_configured`, `env_duplicate_key`, `env_editor_unavailable`, `env_key_not_editable`, `env_value_invalid`, `file_too_large`, `image.cancelled`, `image.egress_blocked`, `image.engine_unreachable`, `image.invalid_parameters`, `image.moderation_blocked`, `image.not_found`, `image.provider_unavailable`, `image.quota_exceeded`, `image.request_not_found`, `image.storage_failed`, `image_ocr_disabled`, `image_ocr_unavailable`, `internal_error`, `invalid_body`, `invalid_cursor`, `invalid_json`, `invalid_query`, `lock_busy`, `lock_unavailable`, `no_file`, `not_found`, `password_rotation_required`, `payload_too_large`, `restart_in_progress`, `secret_reveal_forbidden`, `stale_version`, `unauthorized`, `upload_rejected`, `workspace_not_found`, `workspace_required` — extended as endpoints migrate; a code must be added here before it ships. (`workspace_not_found` is the documents-upload route's non-enumerating workspace denial shape — a missing workspace and a no-access workspace collapse onto the same code; `chat_not_found` is the analogous non-enumerating 404 for an absent, soft-deleted, foreign or inaccessible chat.) `cloud_opt_in_required` and `dlp_model_unresolvable` are emitted by the DLP model routes in the legacy flat `{ "error": "<prose>", "code": "<code>" }` shape described above rather than the nested envelope; `plugin_required` (the 501 cost-enforcement gate on quota writes and the `/api/system/saas-pricing` fallback) and `provider_unavailable` (the MCP marketplace availability refusal) also use that flat shape. The env/restart routes (`GET`/`PUT /api/system/env`, `POST /api/system/restart`) use the canonical nested envelope (`utils/httpError.ts sendError()`). The MFA arms are the exception: they answer a flat `{ code, ... }` shape (`invalid_challenge`, `challenge_used`, `challenge_expired`, `invalid_code`, `invalid_recovery`, `setup_expired`, `invalid_password`, `invalid_enrollment_token`, `mfa_locked`, `mfa_unavailable`, `mfa_sso_deferred`) rather than this envelope — those are transport-level auth outcomes, not `sendError()` domain codes.
- **Image error family** (`IMAGE_ERROR_CODES` in `packages/shared/src/constants/image.ts`): every code the image domain can emit, route-level not-found included, uses the canonical envelope. `image.engine_unreachable` — the engine could not be reached (A1111 down, connection refused). `image.egress_blocked` — the fail-closed air-gap guard refused a remote call (or an SSRF-refused target). `image.moderation_blocked` — the remote provider refused the prompt (the v1 moderation seam). `image.invalid_parameters` — the engine rejected the request parameters. `image.provider_unavailable` — the provider answered with a transient/unusable error. `image.storage_failed` — the generated bytes could not be persisted. `image.cancelled` — the request was cancelled and released. `image.request_not_found` — no request belongs to this actor/workspace (also the non-enumerating answer for a foreign id). `image.not_found` — no servable succeeded image belongs to this actor/workspace. `image.quota_exceeded` — the workspace is at its generated-image byte cap (D-25): emitted at submit (the workspace was already full) and at persist (this image did not fit), and the client renders two distinct copies for the two seams. Adapter and engine text is never forwarded; only these codes are.
- **Lock coordination**: `409 lock_busy` means another instance demonstrably holds the write lock (proven contention) and `503 lock_unavailable` means the distributed lock service is configured but no lease could be built (no peer proven). Both answers carry `Retry-After` as **integer seconds**, bounded **1–30**, derived from the call site's wait budget (`ceil(waitMs / 1000)`, floor 1, ceiling 30); clients retry after that delay. Neither is ever reported as the generic `internal_error`, and both use the canonical envelope above (the status/header mapping lives only in the catch-all error handler). The wiki write boundaries that can hit the page lock — page create/update/delete (`archivePages.ts`), approve/distill (`wikiChat.ts`), and merge (`wikilinks.ts`) — rethrow the coordination error so it reaches that one mapping; no route sets a status, a code, or `Retry-After` locally.
- **Request id**: every response carries `X-Request-Id`; clients may send their own `X-Request-Id` (≤128 chars) for end-to-end correlation.
- **Partial success**: `PUT /api/system/settings` returns `200 { "updated": [...], "rejected": [...] }` — rejected keys are listed, the rest apply. Refetch settings after saving.
- **404**: unknown routes return the `not_found` envelope; missing resources return domain codes (e.g. `document_not_found`).
- **500**: unhandled errors are logged server-side (with the requestId) and return the generic `internal_error` envelope — internal error text never reaches clients.
- **Optimistic concurrency**: state-changing PUTs MAY accept `If-Match: "<updatedAt>"` (the validator every serialized row carries). Absent header = check skipped (non-breaking); mismatch = `409 { error: { code: "stale_version", …, "details": { "currentUpdatedAt": "…" } } }` so the caller can re-read and retry. `GET /api/documents` rows carry `updatedAt` (additive).
- **Request validation**: bodies are validated with shared Zod schemas (`packages/shared/src/schemas/`) using `safeParse`.
- **Body size limits**: JSON bodies and multipart uploads follow `MAX_UPLOAD_SIZE_MB` (env, default **100 MB**): `express.json` uses it for JSON bodies, multer for multipart; the frontend reads the live value from `GET /api/auth/auth-config` (`maxUploadBytes`) — see [`docs/CONFIGURATION.md`](CONFIGURATION.md).
- **CORS**: origins are restricted to the `ALLOWED_ORIGINS` allowlist (no origin echo); requests without an `Origin` header (curl, server-to-server) are allowed. Widget embed routes under `/api/internal/widget` use a dedicated dynamic CORS middleware (`widgetCors`) that validates the `Origin` against the active widgets' origin allowlists (never a wildcard; preflight OPTIONS answered with 204).
- **Tenant scoping**: every authenticated router runs `authMiddleware → tenantContextMiddleware → permission gates`. `tenantContextMiddleware` resolves the requester's `organizationId` — a plugin-registered tenant resolver is consulted first (a non-null answer wins; a null return or a throw falls through) — otherwise from their live `OrganizationMember` row, then opens the tenant context; unresolvable membership 404s. Documented exceptions (health, `/api/auth` login/register/`/me`, wizard routes, collector callbacks, MCP server, the OCR image route) run outside tenant scoping — see the exception inventory in `packages/server/src/index.ts`.
- **Soft deletes**: delete endpoints are soft by default (hard deletes exist only for specific rows, e.g. MCP connection uninstall). The `deletedAt: null` filter is NOT applied by a Prisma extension: `withSoftDelete()` (`packages/server/src/utils/prisma.ts`) is a type-preserving no-op where-clause helper (`return where`), so each list/detail handler must include `deletedAt: null` in its own `where` clause.

## Pagination

Cursor-based, opt-in, additive:

- Collection endpoints that support it accept `?limit=<1..100>` and `?cursor=<opaque>` (default limit 50; hard cap 100 — there is no "return everything" mode once a page size is requested).
- **Cursor mode**: passing `limit` or `cursor` switches the response to `{ "items": [...], "nextCursor": "<opaque>|null" }`. `nextCursor` is `null` on the last page; feed it back as `?cursor=` to get the next page.
- **Legacy mode**: omitting both params keeps the historical bare-array response byte-identical — existing consumers keep working until they migrate.
- Cursors are opaque base64url strings; treat them as opaque, never parse them client-side. Keyset ordering is `(timestamp DESC, id DESC)` with an id tiebreaker, so pages are stable under concurrent writes.
- Live today: `GET /api/documents` (ordered by `createdAt`), `GET /api/workspaces/:workspaceId/chats` (ordered by `updatedAt`), and `GET /api/workspaces/:workspaceId/chats/:chatId/messages`.
- The messages endpoint uses the same opt-in envelope but names its cursor parameter `before` (opaque base64url of `createdAt` + id): `?limit` is capped at 200 (default 50), the page is the newest `limit` messages at or before `before`, returned ascending; the parameterless legacy response stays a bare array capped at 5,000 messages.
- New collection endpoints MUST ship cursor pagination from day one (offset pagination is acceptable only for small, admin-facing tables with explicit jump-to-page needs).

## Evolution and versioning

**Stance: additive-only.** New optional request fields, new response fields, new endpoints, and new optional query parameters are non-breaking and ship without version bumps (precedents: `dlpEntityCount` on the document list rows, `connectorPlatform` on chat rows, `updatedAt` on document rows).

- **Breaking changes** (removing/renaming fields, changing types or semantics, tightening validation) will introduce a path version (`/api/v2/`) with the previous version kept under a documented sunset window — never in-place.
- **Deprecations** are announced in this page and via a `Sunset`/`Deprecation` response header on the affected routes.
- **The contract lives in the repo**: route-file OpenAPI annotations (surfaced at `/api-docs`) plus this page. A PR that changes an endpoint updates both.
- **Namespace note**: the widget embed service (port 3211) owns `/api/sessions`, `/api/config`, `/api/chat`, `/api/lead`; the main API owns the rest of `/api`. The two are disambiguated by port/proxy routing, not by version — keep it that way until a public third-party contract forces a version prefix.

## Rate limits

Defined in `packages/server/src/middleware/rateLimit.ts` (`express-rate-limit`). When `REDIS_URL` is set, counters use a shared Redis store; otherwise each instance keeps an in-process store.

| Limiter | Applies to | Production | Development |
|---|---|---|---|
| `apiRateLimiter` (global) | Every route, per IP | 200 req/min | 2000 req/min |
| `authRateLimiter` | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/ldap/login` | 10 req/min | 100 req/min |
| `resetLimiter` | `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` | 5 req/15 min | 5 req/15 min |
| `mfaRateLimiter` | All `/api/auth/mfa/*` routes (`status`, `verify`, `enroll/start`, `enroll/confirm`, `disable`, `recovery-codes/regenerate`) | 10 req/min | 100 req/min |
| `widgetLeadLimiter` | `POST /api/internal/widget/lead` | 3 req/hour | 30 req/hour |
| `probeRateLimiter` | `POST /api/system/probe-llm`, `POST /api/system/probe-vector` | 10 req/min | 100 req/min |

Notes:

- Requests carrying an `X-Widget-Id` header skip the global limiter — widget traffic is throttled upstream by the widget service's per-widget `widgetChatLimiter` (default 30 req/min prod per widget, 200 in dev; overridable per-widget via the widget's `rateLimitPerMinute` config with a 0 = unlimited tri-state; `packages/widget/src/middleware/rateLimit.ts`). Two further widget-service caps exist on the send path: `widgetDailyMessageLimiter` caps each visitor/widget pair at 5 messages per 24 h in production (50 in dev) via `sessionLimitPerDay` (same 0 = unlimited tri-state), and `widgetSessionLimiter` caps session creations at 50 per IP per 24 h in production (500 in dev).
- In dev the auth limiter skips GET requests; auth, reset, MFA and global limiters skip entirely under the E2E harness (`E2E_RUN=1`, set only by `playwright.config.ts`, and the MFA skip is additionally gated on dev so a leaked harness flag cannot relax production limits). The reset limiter has no development multiplier — it stays at 5 requests per 15 minutes in every environment. The MFA limiter uses the Redis prefix `rl:mfa:` when `REDIS_URL` is set and degrades to an in-process store otherwise.
- Standard `RateLimit-*` headers are emitted on limited routes.
- There is no dedicated chat rate limiter; the ReAct agent enforces per-user concurrency, token budgets, and wallclock timeouts internally (`services/agentBudgetService.ts`).

## Endpoint overview

Mount wiring lives in `createApp()` in `packages/server/src/index.ts`. Several routers share a mount prefix (chat and archive sub-routers), so paths below are the **effective full paths**.

### System, health, and meta

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | Public | Root uptime probe (`{ status, uptime }`) |
| GET | `/healthz` | Public | Cheap liveness/readiness handshake for the desktop shell — no DB, collector or disk work; `Cache-Control: no-store`. Answers `{ status: "ok", service: "server" }`; a loopback caller additionally gets `instanceNonce` when `SIM_INSTANCE_NONCE` is set (the nonce is never echoed to a non-loopback caller). Mounted before every auth router, so it needs no principal |
| GET | `/api/health` | Public | DB, collector, disk, and pg-boss queue state — always `200` with `{ status: "ok" \| "degraded", checks, details? }`; `checks.queue.state` is `not-started` \| `started` \| `failed` (`failed` degrades the response) |
| GET | `/api/health/rag` | Public | RAG pipeline health |
| GET | `/api/license/info` | Public | Current license tier and feature flags |
| GET | `/api/license/diagnose` | Admin | License diagnostics |
| GET | `/api/license/instance` | Admin | Instance-license slot status (source/tier/licensee/expiry metadata — no key material) |
| PUT | `/api/license/instance` | Admin | Paste + verify + persist + apply the instance license WITHOUT restart (`{ licenseKey }` body; rejected keys never persist — `400 { error, reason }` closed enum: `invalid` / `expired` / `plugin_bound` / `community_tier`) |
| DELETE | `/api/license/instance` | Admin | Clear the stored paste — the instance reverts to the next-boot state (ENV / plugin rows / Community) |
| GET | `/api/system/is-initialized` | Public | Setup wizard state plus the per-process identity `{ bootId, startedAt }` (random UUID and epoch ms at process start) used by the restart UI to distinguish a restarted process from the draining old one or an untouched older replica |
| POST | `/api/system/initialize` | Public (wizard-gated) | First-run initialization; also seeds the LLM Provider row for the wizard's choice (best-effort — visible in Settings → Providers, and a seed failure never undoes the committed setup). Reachable only while `setup_wizard_mode` is `active` (an empty/unset row counts as the pre-derivation `active` state on a fresh install); after completion the route returns a uniform `404 { error: "Not found" }`. When `SIM_SETUP_TOKEN` is set (desktop shell), the caller must also send it as the `x-sim-instance-nonce` header or receive the same 404; Docker leaves it unset, so it is a no-op there |
| POST | `/api/system/probe-llm` | Public (wizard-gated, rate limited) | Wizard LLM discovery — `{ ok, models?, error? }`, model names only (no internal topology); `404` once the wizard is completed. The Ollama arm's loopback opens only for the configured `OLLAMA_BASE_URL` host or the `localhost:11434` default; RFC1918/private targets open only when `LLM_PROBE_ALLOW_PRIVATE=true` **and** the host matches the configured Ollama host. Other providers stay remote-only |
| POST | `/api/system/probe-vector` | Public (wizard-gated, rate limited) | Test vector DB connectivity |
| GET | `/api/system/env` | Admin | Masked root `.env` view — `{ deployment: { mode, supervision }, editor: { writable, reason?, fileName? }, entries }`; `entries` is `[]` outside host-native (or on a symlink) and each entry is `{ key, class, configured, masked? }` with the fixed `********` mask only when configured. Values are never sent: no value, length, prefix or suffix leaves the server |
| PUT | `/api/system/env` | Admin | Strict partial root `.env` update — body `{ updates: Record<string, string> }` with at least one editable key. `400 invalid_body` on a malformed body, `400 env_key_not_editable` with `details.keys` for unknown/non-editable keys, `400 env_value_invalid` with `details.keys` for invalid values, `400 env_duplicate_key` for duplicated active keys, `403 env_editor_unavailable` when the deployment/editor is not writable. Atomic 0600 backup plus temp/fsync/rename, backup retention 5, key-name-only `config.env_updated` audit; `200 { updated, backupCreated, restartRequired: true }` |
| POST | `/api/system/restart` | Admin | Content-free `config.restart_requested` audit awaited, then `202 { restarting: true, bootId, startedAt, requestedAt }` first (old process identity + server request timestamp, epoch ms), then the single `gracefulShutdown("restart")` path. A concurrent second POST is rejected with `409 restart_in_progress` (single-flight guard; one audit, one teardown). No request parameters; per-deployment supervision warnings are exposed by `GET /api/system/env` and rendered by the Maintenance UI |
| POST | `/api/system/reset-db` | Admin | Reset database |
| POST | `/api/system/reindex-documents` | Admin | Re-run indexing |
| POST | `/api/system/reembed-documents` | Admin | Re-run embedding |
| POST | `/api/system/ocr/prewarm` | Admin | Warm OCR engines |
| POST | `/api/system/dlp/eval/run` | Admin | Run the DLP pattern evaluation suite |
| GET | `/api/system/dlp/eval/result` | Admin | Fetch the last DLP evaluation result |
| POST | `/api/system/dlp/backfill` | Admin | Legacy document DLP backfill scan |
| GET | `/api/system/settings` | Auth | System settings — admins get the full global view; non-admins get only the non-sensitive whitelist subset (`readOnly: true`, no secrets) |
| GET | `/api/system/settings?organizationId=` | Admin | Org-resolved settings view (cascade tenant > global > ENV > default, per-entry `source` flag) |
| PUT | `/api/system/settings` | Admin | Partial-success settings update (`{ updated, rejected }`); items may carry `organizationId` for tenant-scoped rows. Keys with a dedicated write route are rejected at the schema boundary (`400 { "error": "Invalid request body", "details": … }`, legacy flat shape): `UI_LANGUAGES_ENABLED`, `UI_DEFAULT_LANGUAGE`, `AVATAR_MAX_SIZE_KB`, `image_retention_days`, `image_quota_mb`, `ADMIN_PRIVACY_MODE`, `MFA_POLICY`, `SHOW_SERVER_ERRORS`, `DLP_MODEL`; `chat_message_retention_days` and `INSTANCE_LICENSE` are rejected per-item in `rejected[]`. Duplicate keys in one request are a `400` |
| PUT | `/api/system/settings/avatar-cap` | Admin | Dedicated global-only write for the profile-image size cap. Body `{ maxSizeKb: number \| null }` (`null` = reset to ENV/default); the server clamps into `[64, 5120]` KB before persisting and invalidates the config cache. `400` on a body or query `organizationId`. Echo `200 { maxSizeKb, maxAvatarBytes }` — the stored value (or `null`) and the effective byte cap |
| PUT | `/api/system/settings/languages` | Admin (`requireAdmin`) | Dedicated global-only write for the instance UI-language policy. Strict body `{ enabledLanguages: UiLanguageCode[], defaultUiLanguage: UiLanguageCode }` (at least one language, no duplicates, default inside the enabled set); an `organizationId` query param or body key is rejected with `400`. Persists `UI_LANGUAGES_ENABLED` (CSV) and `UI_DEFAULT_LANGUAGE`, invalidates the config cache, audits `config.updated` with the key names only (never the value) and echoes the resolved `{ enabledLanguages, defaultUiLanguage }` (the same shape `GET /api/auth/auth-config` exposes). The generic `PUT /api/system/settings` rejects both keys at the schema boundary |
| PUT | `/api/system/settings/two-factor-policy` | Admin (`requireAdmin`) | Global-only 2FA policy write. Strict body `{ requirement: "optional" \| "instance" \| "roles", roleIds: uuid[] }`; an `organizationId` query param (or body key) is rejected with `400`. Persists `MFA_POLICY`, invalidates the config cache, audits `config.updated` with the key name only (never the value) and echoes the resolved policy with sorted, deduped `roleIds`. Also exposed by `GET /api/system/settings`; the generic `PUT /api/system/settings` rejects the key |
| PUT | `/api/system/settings/server-errors` | Admin (`requireAdmin`) | Global-only write for the chat diagnostics flag `SHOW_SERVER_ERRORS`. Strict body `{ enabled: boolean }` (unknown keys rejected); an `organizationId` query param or body key is rejected with `400`. Persists `"true"`/`"false"`, invalidates the config cache, audits `config.updated` with the key name only (never the value) and echoes `200 { enabled }`. The generic `PUT /api/system/settings` rejects the key at the schema boundary and again in the service |
| PUT | `/api/system/settings/admin-privacy` | Admin (`requireAdmin`) | Dedicated global-only write for the instance admin-privacy mode. Strict body `{ mode: "full" \| "explicit" \| "none" }`; an `organizationId` query param or body key is rejected with `400`. Persists `ADMIN_PRIVACY_MODE`, invalidates the config cache, audits `config.updated` with the key name only (never the value) and echoes `200 { mode }`. `full` keeps the legacy admin bypass; `explicit` makes workspace/project grants apply to admins with the audited break-glass path; `none` disables break-glass (`403`). The generic `PUT /api/system/settings` rejects the key at the schema boundary and again in the service |
| GET | `/api/system/settings/dlp-model` | Admin (`requireAdmin`) | Global-only read of the selectable DLP analysis model. Returns `{ setting, resolved, egressBlocked, models }`: `setting` is the normalized `{ providerId, model, allowCloud }` (the automatic sentinel is `{ providerId: "", model: "", allowCloud: false }`), `resolved` is `{ providerId, model, cloud }` or `null` from the dedicated DLP resolver, `egressBlocked` reflects the `NETWORK_EGRESS_BLOCKED` runtime guard, and `models` are the server-classified selectable options `{ providerId, providerName, providerType, model, displayName, cloud }`. An `organizationId` query param is rejected with `400` |
| PUT | `/api/system/settings/dlp-model` | Admin (`requireAdmin`) | Global-only write of the selectable DLP analysis model. Strict body `{ providerId, model, allowCloud }` (both identifiers empty = automatic; both set = explicit; mixed pairs, unknown keys and a body `organizationId` are `400`) and an `organizationId` query param is rejected with `400`. The requested target is resolved before writing: an unresolvable explicit provider/model answers `400 { error, code: "dlp_model_unresolvable" }` and a cloud target with `allowCloud: false` answers `400 { error, code: "cloud_opt_in_required" }`, both with no write. Local selections normalize `allowCloud` to `false`; automatic persists the empty-string sentinel and explicit selections persist JSON. On success persists the global `DLP_MODEL` row, invalidates the config cache, audits `config.updated` with the key name only (never the value) and echoes `200 { setting, resolved, egressBlocked }` with no provider URL or API key. The generic `PUT /api/system/settings` rejects the key at the schema boundary and again in the service |
| GET | `/api/system/settings/embedding-config` | Collector secret (`X-Collector-Secret`) | Embedding provider configuration for the collector (returns decrypted credentials — never public) |
| GET | `/api/system/settings/vector-db-config` | Collector secret (`X-Collector-Secret`) | Vector DB configuration for the collector (returns decrypted credentials — never public) |
| POST | `/api/system/settings/mail-test` | Admin | Send one best-effort SMTP test message (`{ to: <email> }`); surfaces the SMTP error class, never credentials |
| POST | `/api/system/settings/vector-db-test` | Admin | Explicit vector-DB connection test with the PENDING form values (test-before-save). Serves `milvus` (SDK `checkHealth` over gRPC); other providers → `400 { error: "Connection test not supported for this provider" }` — never a fake-green. Response `200 { ok, error? }`: failures carry the REAL sanitized cause; the token is never echoed (secret-echo-back forbidden). Admin-gated local topology: accepts loopback/LAN endpoints (`allowLoopback` + `allowPrivate`) so documented compose/LAN self-hosted setups can test-connect; the unauthenticated wizard `probe-vector` milvus arm stays remote-only (strict guard). |
| POST | `/api/system/settings/web-search-test` | Admin | Explicit web-search connectivity test with the PENDING form value (test-before-save). Body `{ url?: string }` validated by the shared `webSearchTestSchema`; `400` only on body-shape errors. Always `200 { ok, code, status?, detail? }` with the closed code taxonomy (`ok`, `json_disabled`, `unauthorized`, `not_found`, `rate_limited`, `timeout`, `dns`, `connection_refused`, `tls`, `invalid_url`, `http_error`, `unexpected_response`); `detail` is a fixed short phrase and never echoes an upstream body, key, header or query. Resolves an absent/empty url through SystemConfig `searxng_url` then `SEARXNG_URL`; SSRF guard allows loopback/private targets (cloud metadata and credentials stay blocked); 10s timeout; no config write, cache write or audit. Not gated by `ALLOW_WEB_SEARCH`. |
| PUT | `/api/system/chat-retention` | Admin (`admin:settings`, audited) | Chat message retention days (confirm-data-loss contract) |
| GET | `/api/system/dlp/patterns` | Auth (`admin:settings`) | List DLP patterns |
| POST/PUT/DELETE | `/api/system/dlp/patterns[...]` | Auth (`admin:settings`) | DLP pattern CRUD |
| POST | `/api/system/dlp/patterns/:id/test` | Auth (`admin:settings`) | Test a pattern against sample text |
| GET | `/api/system/analytics/tokens` | Auth (`analytics:read`) | Token usage analytics |
| GET | `/api/system/analytics/models` | Auth (`analytics:read`) | Per-model usage |
| GET | `/api/system/analytics/top-users` | Auth (`analytics:read`) | Top users by usage |
| GET | `/api/system/push/vapid-key` | Auth | Web push VAPID public key |
| POST/DELETE | `/api/system/push/subscribe` | Auth | Push subscription management |
| POST | `/api/system/push/test` | Admin | Send a test push |
| GET | `/api/filters` | Auth (`filters:manage`) | Registered filter plugins |
| PATCH | `/api/filters/:name` | Auth (`filters:manage`) | Enable/disable a filter plugin |

### Auth and users

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/register` | Public (rate limited; 403 when registration is closed) | Self-registration — resolved by the shared `ALLOW_REGISTRATION` resolver (ENV presence > DB > default `false`, `envBoolean` semantics for the env value); when closed the route returns the unchanged 403 body and requires admin Bearer auth |
| POST | `/api/auth/admin-register` | Admin | Create a user |
| POST | `/api/auth/login` | Public (rate limited) | Returns `{ user, token }`; `user` embeds roles + permissions. Core TOTP arms (`200` with `factor: "totp"` / `"enroll"`, `403 mfa_locked`, `503 mfa_unavailable`) or the plugin login-guard MFA arms above may answer instead (never a token) |
| POST | `/api/auth/mfa/verify` | Public (MFA limiter) | Core TOTP challenge verification. Strict body `{ challengeId, code }`; accepts a 6-digit TOTP code or an unused recovery code. Returns `{ user, token }` after the core factor (and the plugin `LoginGuard`, when registered) passes, or the plugin challenge envelope. Flat refusals: `400 invalid_challenge` / `challenge_used` / `challenge_expired` / `invalid_code` / `invalid_recovery`; `403 mfa_locked` with `retryAfterSeconds`; `503 mfa_unavailable`; `429` rate limited |
| GET | `/api/auth/mfa/status` | Auth (MFA limiter) | Current user's MFA state — `{ enabled, enabledAt, pendingEnrollment, recoveryCodesRemaining, lockedUntil }` (no secrets); `503 mfa_unavailable` when the state read fails |
| POST | `/api/auth/mfa/enroll/start` | Auth or `enrollmentToken` (MFA limiter) | Begin/renew TOTP enrollment. Strict body `{ password, enrollmentToken?, code? }`; password re-authentication is always required and a current TOTP/recovery code is required when already enrolled. Returns `{ otpauthUri, manualKey, expiresAt }` once (5-minute setup TTL; only the encrypted pending secret is stored). `400 invalid_password` / `invalid_code` / `invalid_recovery` / `invalid_enrollment_token`; `403 mfa_locked` |
| POST | `/api/auth/mfa/enroll/confirm` | Auth or `enrollmentToken` (MFA limiter) | Confirm enrollment with a 6-digit code. Strict body `{ code, enrollmentToken? }`. The session flow returns `{ recoveryCodes }`; the token flow consumes the single-use token, continues the normal login pipeline and returns `{ recoveryCodes, user, token }` (or the plugin challenge envelope carrying `recoveryCodes`). `400 invalid_code` / `setup_expired` / `invalid_enrollment_token`; `403 mfa_locked` |
| POST | `/api/auth/mfa/disable` | Auth (MFA limiter) | Disable TOTP, clearing secrets, replay/lockout counters and recovery codes. Strict body `{ password, code }`; returns `{ ok: true }`. `400 invalid_password` / `invalid_code` / `invalid_recovery`; `403 mfa_locked` |
| POST | `/api/auth/mfa/recovery-codes/regenerate` | Auth (MFA limiter) | Replace all recovery codes with exactly 10 new ones (shown once). Strict body `{ password, code }`; returns `{ recoveryCodes }`. Same refusals as disable: `400 invalid_password` / `invalid_code` / `invalid_recovery`; `403 mfa_locked` |
| POST | `/api/auth/logout` | Auth | Revokes the caller's own `jti` with its remaining lifetime — `{ revoked: true }`, or `{ revoked: false, reason }` (`redis-unavailable` / `redis-error` / `no-jti`); effective only where `REDIS_URL` is set |
| GET | `/api/auth/sso/status` | Public | Whether SSO login is available (Enterprise) |
| GET | `/api/auth/auth-config` | Public | Bootstrap contract: `resetViaEmail`, `allowSelfRegistration` (the same resolved `ALLOW_REGISTRATION` policy: ENV presence > DB > default `false`; a config-read failure fails closed to `false`), `maxUploadBytes` (the live upload cap; config-read failure fails closed to defaults), `maxAvatarBytes` (the effective profile-image cap resolved DB > ENV > 512 KB default; config-read failure fails closed to the default), plus the UI language policy `enabledLanguages` (`UiLanguageCode[]`) and `defaultUiLanguage` (both fail open to all eight codes / `"it"` when the policy cannot be read) |
| GET | `/api/auth/me` | Auth | Current user profile |
| GET | `/api/auth/users` | Auth | User listing — visibility-scoped (admin = whole install; agency = self + sub-users; regular user = self only; the widget service account is hidden) |
| POST | `/api/auth/change-password` | Auth | Change own password |
| POST | `/api/auth/set-initial-password` | Auth | First-login password rotation |
| POST | `/api/auth/forgot-password` | Public (reset limiter; 404 when `AUTH_RESET_VIA_EMAIL` is off) | Request a reset link — uniform response for known and unknown accounts |
| POST | `/api/auth/reset-password` | Public (reset limiter) | Consume a reset token and set the new password; one uniform 400 for expired/used/unknown tokens |
| POST | `/api/auth/admin-reset-password` | Admin | Reset a user's password |
| POST | `/api/auth/ldap/login` | Public (rate limited) | Composite LDAP login (mounted after the plugin loaders; serves the local-auth fallback when the `SsoConfig` row reports provider `ldap`, or when an env-only LDAP deployment sets any `LDAP_*` key with `LDAP_FALLBACK_TO_LOCAL` not false; 404 otherwise). Core TOTP and the admin 2FA policy are enforced on this path: a core challenge or enrollment requirement is refused with `403 { code: "mfa_sso_deferred" }` (audit `ldap.login.mfa_blocked`); lockout answers `403 mfa_locked` with `retryAfterSeconds`, unavailable `503 mfa_unavailable`; no token, cookie or challenge body is returned |
| GET | `/api/users` | Auth | List users — visibility-scoped (admin = whole install; others = self plus sponsored sub-users) |
| POST | `/api/users/me/personal-workspace` | Auth | Create the onboarding personal workspace (community core — no license gate) |
| GET/PUT/PATCH | `/api/users/:id` | Auth | User profile read/update |
| POST/DELETE | `/api/users/:id/avatar` | Auth | Avatar upload/removal. The upload wall is the instance `AVATAR_MAX_SIZE_KB` cap; exceeding it returns `413 file_too_large` with `details.maxBytes` (the effective cap in bytes — multer `LIMIT_FILE_SIZE`) |
| DELETE | `/api/users/:id` | Admin | Delete a user (self-delete 400; ownership-transfer behavior: the acting admin inherits authorship of the target's non-personal work artifacts — projects/archives/widgets/connectors/jobs/backup destinations; personal chain deleted; roles/keys/quotas/sponsorships cascade; `user.deleted` audit event) |
| GET | `/api/roles/me/menu-sections` | Auth | Menu sections for current user |
| GET/POST/PUT/DELETE | `/api/roles[...]` | Admin | Role CRUD (incl. `GET /api/roles/:roleId`), assign/revoke (`POST /api/roles/assign`, `POST /api/roles/revoke`), menu sections (`PUT /api/roles/:roleId/menu-sections`), resolved section visibility (`GET/PUT /api/roles/:roleId/visibility`) |
| GET | `/api/api-keys` | Auth | List own API keys |
| POST | `/api/api-keys` | Auth | Create an API key |
| DELETE | `/api/api-keys/:keyId` | Auth | Revoke an API key |

### Agency (sponsored sub-users)

Web-agency sub-user management. Every route is gated by `agency:users:manage` (admins pass; the permission is deliberately narrower than `requireAdmin`) and scoped to the actor's own sponsorships — a foreign id returns `404 User not found`, never a 403 existence leak.

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/agency/users` | `agency:users:manage` (`team` section) | Create a sub-user (sponsor-scoped, `maxSponsoredUsers` ceiling → `409` when reached) |
| GET | `/api/agency/users` | `agency:users:manage` | List the actor's own sub-users |
| GET | `/api/agency/users/:id` | `agency:users:manage` | Sub-user detail (sponsorship-scoped; foreign id 404) |
| GET | `/api/agency/ceiling` | `agency:users:manage` | Remaining sub-user allowance (`maxSponsoredUsers` / `active` / `remaining`) |
| GET | `/api/agency/delegatable-permissions` | `agency:users:manage` | Permissions the agency may delegate (effective minus denylist) |
| PUT | `/api/agency/users/:id/permissions` | `agency:users:manage` | Replace a sub-user's delegated permission set (lattice-validated, full replace) |
| POST | `/api/agency/users/:id/disable` | `agency:users:manage` | Disable a sub-user (fail-closed) |
| POST | `/api/agency/users/:id/enable` | `agency:users:manage` | Re-enable a disabled sub-user |
| POST | `/api/agency/users/:id/reset-password` | `agency:users:manage` | Reset a sub-user's password — the temporary password is returned exactly once and never logged |
| DELETE | `/api/agency/users/:id` | `agency:users:manage` | Soft-remove a sub-user — tombstones the sponsorship (frees the seat) and disables the account; deletes no data |

### Workspaces, projects, uploads, and documents

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/projects` | Auth | List accessible projects |
| POST | `/api/projects` | Auth (`project:create`, `max_projects` limit) | Create project |
| GET/PUT/DELETE | `/api/projects/:projectId` | Auth (`requireProjectAccess`) | Project detail, update, delete |
| GET | `/api/projects/:projectId/usage` | Auth (`requireProjectAccess`) | Pre-delete usage counts of related resources |
| GET | `/api/projects/:projectId/export` | Auth (`requireProjectAccess`) | Full project history export (JSON download) |
| POST/DELETE | `/api/projects/:projectId/access` | Auth (`requireProjectAccess` + owner-or-admin manager gate) | Grant/revoke project access for a user |
| GET | `/api/workspaces` | Auth | List accessible workspaces |
| POST | `/api/workspaces` | Auth (`workspace:create`, `max_workspaces` limit) | Create workspace |
| GET/PUT/DELETE | `/api/workspaces/:workspaceId` | Auth (`requireWorkspaceAccess` / write gate) | Workspace CRUD + restore (`PUT /api/workspaces/:workspaceId/restore`) |
| DELETE | `/api/workspaces/permanent` | Admin | Hard-delete a soft-deleted workspace |
| POST/GET/DELETE | `/api/workspaces/:workspaceId/access[...]` | Auth (`requireWorkspaceAccess`, owner-or-admin) | Workspace access grants (incl. bulk grant via `/access/bulk`) |
| POST | `/api/workspaces/:workspaceId/break-glass` | Admin (`requireAdmin`) | Audited admin self-grant, active only in `explicit` admin-privacy mode (`none` → `403 Break-glass is disabled`, `full` → `400 Admin bypass is already active`). Strict body `{ reason: string }` (trimmed, 1..500 chars). Inserts a `viewer` `WorkspaceAccess` row for the caller (`grantedBy` = caller) and audits `break_glass.granted` with the reason, role and mode; `404 Workspace not found` for a missing/soft-deleted workspace, `409 Access already exists` when the caller already has access of any role (no downgrade). Returns `200 { message: "Break-glass granted", role: "viewer" }` |
| DELETE | `/api/workspaces/:workspaceId/break-glass` | Admin (`requireAdmin`) | Revoke the caller's own audited break-glass grant — deletes only the caller's self-granted `viewer` row (`grantedBy` = caller), leaving owner/externally granted rows untouched. Same mode gates (`none` → `403`, `full` → `400`); `404 Access grant not found` when there is nothing to revoke; audits `break_glass.revoked` and returns `200 { message: "Break-glass revoked" }` |
| GET/POST/PUT/DELETE | `/api/workspaces/:workspaceId/folders[...]` | Auth (`requireWorkspaceAccess`) | Folder CRUD + restore |
| POST | `/api/uploads` | Auth (`document:write` + workspace write gate) | Stage an upload — multipart file, or a URL source (`sourceType: "url"`) |
| POST | `/api/uploads/:id/assign` | Auth (`document:write` + `archive:write`) | Assign staged upload to a target |
| POST | `/api/uploads/:id/retry` | Auth (`document:write` + `archive:write`) | Retry a failed upload |
| POST | `/api/uploads/:id/cancel` | Auth (`document:write`) | Cancel a staged upload |
| GET | `/api/uploads/pending` | Auth (`document:read`) | List pending staged uploads (`?workspaceId=`), with derived per-leg status |
| PATCH/DELETE | `/api/uploads/:id` | Auth (`document:write`) | Update/remove staged upload |
| GET | `/api/documents` | Auth | List documents |
| POST | `/api/documents/upload` | Auth (`document:write` + workspace write, no admin bypass) | Multipart document upload |
| GET | `/api/documents/:documentId` | Auth | Document metadata |
| GET | `/api/documents/:documentId/privacy-ledger` | Auth | Scoped ledger rows for the document (upload/OCR/synthesis chip + inline detail): the `GET /:documentId` visibleSet tri-check byte-aligned (admin does not bypass; non-enumerating `document_not_found` 404). Rows served as stored. Source: `chatPrivacyLedger.ts` |
| GET | `/api/documents/:documentId/attachment-status` | Auth | Lightweight chat-attachment ingest poll `{ name, status, progress }` — the metadata IDOR tri-check (incl. admin-does-not-bypass, non-enumerating 404) WITHOUT the chunk payload, for the attachment-chip ingest waiter |
| GET | `/api/documents/:documentId/text` | Auth | Extracted text (DLP-masked by default; `?unmask=true` opt-in behind the DLP access gate + `dlp:unmask`) |
| PUT | `/api/documents/:documentId/text` | Auth (`document:write` + workspace access triple-check, no admin bypass) | Body-only text edit: `{ body: string }` (min 1) → `202 { documentId, status: "reindexing" }`; the stored source is rewritten through the storage provider (text types overwrite in place, binary types swap to a `.txt` source) and the document is re-dispatched to the collector for a full re-index (async completion via the status callback). A DLP-scanned document clears its scan markers on edit so the edited text is re-scanned/re-masked on completion. Optimistic concurrency: optional `If-Match: "<updatedAt>"` — mismatch → `409 stale_version` with `details.currentUpdatedAt`. Errors: 400 invalid body / DLP placeholder edit, 403, 404, 409 (not completed / stale version / in-flight scan) |
| GET | `/api/documents/:documentId/acl` | Auth (`document:read` + document access) | Read the document's ACL contract `{ mode: "workspace" \| "roles", roles: ["viewer" \| "editor" \| "owner"] }` with roles in canonical order (`viewer`, `editor`, `owner`). In `workspace` mode stored role rows are ignored and `roles` is returned as `[]`. A missing, soft-deleted or inaccessible document answers the same non-enumerating `404 document_not_found` |
| PUT | `/api/documents/:documentId/acl` | Auth (`document:write` + document access) | Transactionally replace the document's ACL. Strict body `{ mode: "workspace" \| "roles", roles: ["viewer" \| "editor" \| "owner"] }` (`additionalProperties: false`; unknown keys, modes or roles → `400 invalid_body`; duplicates deduped and echoed in canonical order). `{ mode: "roles", roles: [] }` is a valid explicit fail-closed state: only the creator and full-privacy-mode administrators keep access. In `workspace` mode stored role rows are cleared. Writes `document.acl_updated` audit metadata with mode and role names only (never document content). Echoes `200 { mode, roles }`; errors `400 invalid_body`, `403` missing `document:write`, `404` non-enumerating `document_not_found` |
| GET | `/api/documents/:documentId/status` | Collector secret (`X-Collector-Secret`) | Cancellation poll for the collector (returns `{ status, progress }` only) |
| PUT | `/api/documents/:documentId/status` | Collector secret (`X-Collector-Secret`) | Ingest status callback |
| POST | `/api/documents/:documentId/cancel` | Auth (`document:write`) | Cancel in-flight document processing |
| POST | `/api/documents/bulk-delete` | Auth (`document:delete`) | Bulk delete |
| DELETE | `/api/documents/:documentId` | Auth (`document:delete`) | Delete document |

**Document ACL retrieval enforcement:** a document in `workspace` mode (the default) is readable by anyone who passes the existing document access predicate; in `roles` mode it is readable only by its creator, by full-privacy-mode administrators, or by a workspace member whose role is at least one of the listed roles (`viewer` admits all workspace roles, `editor` admits editor and owner, `owner` admits owners only; project access counts as `editor`). ACL-restricted documents are omitted from the documents list, search results and attachment pickers because the server omits them; they are excluded from FTS (joined against `documents`) and from every vector retrieval leg (LanceDB, Qdrant, Chroma, Milvus, pgvector), with widget and connector retrieval evaluated as the resolved owner principal (an anonymous widget session sees only `workspace`-mode documents). Direct reads of a restricted document answer a non-enumerating `404 document_not_found`, and ACL changes take effect on the next request (no caching).

### Image generation

All four routes are mounted under `/api/workspaces` and are gated by `requireFeature("image_generation")` (D-12): a disabled or degraded licence answers `402`. Generation and cancel additionally require the `image:generate` permission; status and file reads are workspace-scoped, and a foreign id is indistinguishable from a missing one (the same non-enumerating `404`). `image_generation` is enabled by default in both Community and Enterprise, so the `402` arm is the operator-disabled or degraded-licence path, not the normal community path. Source: `routes/images.ts`, `services/images/`.

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/workspaces/:workspaceId/image-requests` | Workspace access + `image:generate` + `image_generation` | Submit 1–4 images for one chat (`{ chatId, modelId, prompt, negativePrompt?, count, width?, height? }`); ownership of the chat is checked before the DLP inlet; returns `202 { requestId }`. Errors: `400 invalid_body` / `image.invalid_parameters`, `402` (licence), `404 chat_not_found`, typed `4xx/5xx` image codes |
| GET | `/api/workspaces/:workspaceId/image-requests/:requestId` | Workspace read + `image_generation` | Poll the request's rows (`imageId`, `status`, `progress`, `errorCode`, dimensions, size, cost); `200` or a non-enumerating `404 image.request_not_found` |
| GET | `/api/workspaces/:workspaceId/images/:imageId/file` | Workspace read + `image_generation` | Stream a succeeded image's bytes through the tenant-aware `StorageProvider` (never a presigned URL, so localfs and S3 share one tenancy rule); `200` with `Content-Type` / `Content-Length`, or `404 image.not_found` |
| POST | `/api/workspaces/:workspaceId/image-requests/:requestId/cancel` | Workspace access + `image:generate` + `image_generation` | Request cancel (`{ requestId }`); writes `cancelRequestedAt` and the worker aborts a late response without a storage put or a charge; idempotent, `200` or `404 image.request_not_found` |

### Image gallery

Phase 264 adds the composer's model catalog and the `/images` gallery. All gallery routes keep the `image_generation` licence gate (`402` when disabled or degraded) and answer the canonical image envelope. The **dual scope** is load-bearing (D-21/D-22): `GET …/images?chatId=` is scoped on the **requesting actor** plus the workspace, so a shared chat's result card never leaks another user's request; `GET …/images` without `chatId` widens to the **whole workspace** and only lists `status: "succeeded"` + `deletedAt: null` rows. The Phase 263 `/image-requests/:requestId` and `/images/:imageId/file` routes remain **actor-scoped and unchanged** — they are not replaced by the gallery's workspace-scoped content route. Source: `routes/imageGallery.ts`, `routes/providers.ts`, `services/images/`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/providers/models/image` | `image:generate` + `image_generation` | Non-sensitive image-model catalog projection (`{ models }`, D-28) for the composer. A dedicated gate — whoever may generate an image may choose a model without `provider:read`; no endpoint, key or model secret is projected |
| GET | `/api/workspaces/:workspaceId/images` | Workspace read + `image:generate` + `image_generation` | With `?chatId=<uuid>`: the card's hydration read, **actor-scoped** to the requester + workspace (D-22), `200 { items, nextCursor: null, quota }`. Without `chatId`: the **workspace** gallery (D-09), succeeded-only, newest-first with an opaque `(createdAt, id)` keyset cursor (`?limit=` 1–100, default 24; `?cursor=`), `200 { items, nextCursor, quota }` (D-21 quota summary). Errors: `400 invalid_query` (bad `limit`) / `invalid_cursor` |
| GET | `/api/workspaces/:workspaceId/images/:imageId/content` | Workspace read + `image:generate` + `image_generation` | **Workspace-scoped** stream of any succeeded row's bytes through the tenant-aware `StorageProvider` (never a presigned URL); `200` with `Content-Type` / `Content-Length` / `Cache-Control: private`. A foreign workspace, a soft-deleted row, a non-succeeded row and a missing id all answer the same non-enumerating `404 image.not_found` |
| DELETE | `/api/workspaces/:workspaceId/images/:imageId` | Workspace write (editor+) + `image:generate` + `image_generation` | Soft delete + asynchronous byte purge (D-10/D-23): the row is tombstoned synchronously (quota excludes it at once) and the byte removal is enqueued, never unlinked on the request path. A member deletes only their own image; an admin or the workspace owner may delete any row. `204`, or the same non-enumerating `404 image.not_found` for a second delete / foreign / missing id |
| PUT | `/api/system/settings/images` | Admin | Dedicated **global-only** write for the generated-image retention and per-workspace quota. Body `{ retentionDays: number \| null, quotaMb: number \| null }` (`null` = OFF for retention / unlimited for quota); `400` on an `organizationId` body key or query param. Echo `200 { retentionDays, quotaMb }` — the effective values. The generic `PUT /api/system/settings` rejects both keys (see [`docs/CONFIGURATION.md`](CONFIGURATION.md)) |

### Chat

All chat routes are mounted under `/api/workspaces` (the chat routers and the workspace router share the prefix) and require workspace access (`requireWorkspaceAccess` / `requireWorkspaceWriteAccess()`) except where noted. Source: `chat.ts`, `chatList.ts`, `chatSearch.ts`, `chatCrud.ts`, `chatAgentConfig.ts`, `chatExport.ts`, `chatImport.ts`, `chatTokens.ts`, `chatCost.ts`, `chatPrivacyLedger.ts`.

| Method | Path | Description |
|---|---|---|
| POST | `/api/workspaces/:workspaceId/chat` | Non-streaming agent chat (response `content` is re-composed per-request for permitted DLP users; canonical persistence stays masked) |
| POST | `/api/workspaces/:workspaceId/chat/stream` | SSE streaming agent chat (see protocol below) |
| POST | `/api/workspaces/:workspaceId/chat/:chatId/stop` | Stop an in-flight generation (owner only; aborts the run, relaying over the Redis pub/sub bus in multi-instance deployments; `404` when no reachable run exists) |
| GET | `/api/workspaces/:workspaceId/chats` | List chats (with pin + message counts) |
| GET | `/api/workspaces/:workspaceId/chats/:chatId/messages` | List messages of a chat. When the owner + `dlp:unmask` + `DLP_ENABLED` + local non-`:cloud` destination gate passes, each message with vaulted secrets carries the response-only `metadata.revealableSecrets: [{ placeholder, patternType }]` field (token/type only, never values, never persisted) |
| GET | `/api/workspaces/:workspaceId/chats/search` | Workspace-scoped full-text chat search over titles and message content. Query: `q` (trimmed string, 2..500 chars) and `limit` (1..50, default 20). Returns `{ results: [{ chatId, chatTitle, messageId, role, snippet, createdAt, match }] }` with content matches first (`ts_rank` DESC, deterministic tiebreaker) followed by title-only matches; an inaccessible or missing workspace answers a non-enumerating `404 { "error": "Workspace not found" }`. Access, privacy, workspace, organization and soft-delete predicates (chat and message) are applied in SQL before ranking and `ts_headline`. Snippets are plain text (no HTML), capped at ~200 characters. Source: `chatSearch.ts` |
| PUT | `/api/workspaces/:workspaceId/chats/:chatId` | Rename chat |
| PATCH | `/api/workspaces/:workspaceId/chats/:chatId/model` | Change chat model |
| PATCH | `/api/workspaces/:workspaceId/chats/:chatId/archive` | Link/unlink an archive (adds `chat:write` permission; a foreign archive hides as `404 { "error": "Archive not found" }`) |
| PUT | `/api/workspaces/:workspaceId/chats/:chatId/move` | Move chat between folders |
| POST/DELETE | `/api/workspaces/:workspaceId/chats/:chatId/pin` | Pin/unpin chat |
| PUT/DELETE | `/api/workspaces/:workspaceId/chats/:chatId/messages/:messageId` | Edit/delete a message. Edits re-mask the content with the active DLP patterns; eligible local-owner edits transactionally replace `chat_secrets` vault rows, ineligible edits clear stale rows, and FTS is reindexed on the masked text. Pre-SSE `400`/`404`/`500` edit errors add top-level `code`/`detail` (`invalid_request`/`internal_error`/`dlp_blocked`) when `SHOW_SERVER_ERRORS` is on and the request is non-widget; middleware-level `requireWorkspaceWriteAccess` denials stay legacy |
| POST | `/api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal` | Reveal vaulted local-chat secrets on demand. Strict body `{ placeholders: string[] }` (unknown keys rejected), response `{ values: [{ placeholder, value }] }` with `Cache-Control: no-store`. Fail-closed gate ladder: `dlp:unmask` → chat access → explicit owner/author (`createdBy = NULL` fails closed, no admin bypass) → `DLP_ENABLED` → reveal-time local non-`:cloud` destination → exact message → all-or-nothing vault rows. Errors: `400 invalid_body`, one generic `403 secret_reveal_forbidden` for every permission/ownership/DLP/destination denial, and one byte-identical `404 chat_secret_not_found` for every not-found outcome. Each success writes a primitive-only `chat_reveal` row to `dlp_unmask_events` (fail-open) |
| DELETE | `/api/workspaces/:workspaceId/chats/:chatId` | Delete chat |
| GET | `/api/workspaces/:workspaceId/chats/export` | Export all chats as JSON |
| GET | `/api/workspaces/:workspaceId/chats/:chatId/export` | Export one chat as JSON |
| POST | `/api/workspaces/:workspaceId/chats/import/preview` | Validate a chat JSON import (multipart `file`) |
| POST | `/api/workspaces/:workspaceId/chats/import/confirm` | Apply a chat JSON import (multipart `file`) |
| GET | `/api/workspaces/:workspaceId/agent-config` | Workspace agent configuration |
| PUT | `/api/workspaces/:workspaceId/agent-config` | Update agent configuration + enabled skills |
| GET | `/api/workspaces/:workspaceId/chats/:chatId/tokens` | Per-message token usage for a chat — per-chat totals + per-message breakdown are LEDGER-derived (`workspaceTokenUsage` rows keyed by `chatId` — 1 row = 1 run = 1 assistant message, 1:1 with messages); NO metadata fallback: messages without a ledger row show nothing (never invented). `tokens/today` = the workspace's ENTIRE-day consumption (all principals: chat + widget + connector + pipeline), not per-user |
| GET | `/api/workspaces/:workspaceId/tokens/today` | Today's token usage for a workspace — ledger-derived, whole-workspace day scope |
| GET | `/api/widgets/cost?widgetId=<uuid>&days=N` | `analytics:read` + widget visible-scope (the analytics-family idiom; foreign widget = zero payload, no 403 oracle). Per-currency `{ original, billed }` totals + per-chat rows (7/30/90-day switch; ledger 6-dp precision — sub-cents survive to the cent boundary; N/A rows reported-null, billed-at-original in totals). Backed by `widgetCostService` (pure summarizer over the chat-linked ledger rows; the widget↔chat link = `Chat.widgetSessionId` stamped live + deterministic backfill) |
| GET | `/api/connectors/:id/cost?days=N` | `connector:view`; the connector's sessions' chats; same shape as the widget cost endpoint (the ConnectorSpendStrip + the ConnectorSpend dialog consume it) |
| GET | `/api/connectors/:id/sessions` | `connector:manage`; the connector's platform sessions list (the message-test dialog's recipient picker reads it; lazy per-card with `canManage`) |
| POST | `/api/connectors/:id/test` | `connector:manage`. Adapter/platform failures return **`502 { error }`** — the single `error` field embeds the upstream message (`"Platform message failed: <upstream message>"`), e.g. Telegram `400 Bad Request: chat not found` — bots can only write to chats that already messaged them); never the opaque 500 `Internal server error` |
| GET | `/api/workspaces/:workspaceId/chats/:chatId/privacy-ledger` | Scoped ledger rows for the request panel (chat arm): the SAME workspace-membership arm as the chat reads (byte-identical `Chat not found` 404) — NOT the admin `privacy:ledger:read` gate. Query `from`/`to`/`limit` (validated); rows served as stored (canonical DLP-masked). Source: `chatPrivacyLedger.ts` |

**Chat search locale limitation.** Chat full-text search reuses the shared 7-config FTS vocabulary (`english, italian, german, french, spanish, russian, simple`) from `ftsService.ts`. Portuguese (`pt`) is not a configured dictionary, so it falls back to `simple` with no Portuguese stemming (token matching is stemless). Chinese (`zh`) is not segmented by Postgres `simple` without spaces: spaceless CJK runs are treated as a single token, so substring searches may not match. No FTS extension (`zhparser`, `pg_trgm`) or additional dependency is added for chat search.

### Archives (wiki), OCR, and synthesis

Archive domain routes are spread over multiple routers all mounted at `/api/archives` (plus `/api/archive-schema-templates` and the `/api/ocr` catalog). Permissions use `archive:read` / `archive:write` / `archive:delete`; list/read routes are gated by workspace access (existence-hiding) rather than a flat permission.

| Method | Path | Description |
|---|---|---|
| GET/POST | `/api/archives` | List/create archives |
| GET/PUT/DELETE | `/api/archives/:archiveId` | Archive detail, update, delete |
| POST | `/api/archives/from-template` | Create archive from workspace template |
| POST | `/api/archives/:archiveId/reindex` | Re-index archive |
| GET/POST | `/api/archives/:archiveId/pages` | List/create wiki pages |
| GET/PUT/DELETE | `/api/archives/:archiveId/pages/:slug` | Page read/update/delete |
| GET/PUT/DELETE | `/api/archives/:archiveId/config` | Archive config (RAG settings, `localLLMOnly`, ...) |
| GET | `/api/archives/:archiveId/search` | Hybrid search within an archive |
| GET | `/api/archives/:archiveId/graph` | Wiki graph data |
| GET | `/api/archives/:archiveId/export` | Archive export bundle |
| POST | `/api/archives/:archiveId/index` | Incremental indexing |
| POST | `/api/archives/:archiveId/copy-from-doc` | Create pages from documents |
| GET | `/api/archives/import/:jobId` | Import job status |
| PUT | `/api/archives/import/:jobId/callback` | Collector import callback (no JWT auth — `X-Collector-Secret`) |
| GET | `/api/archive-schema-templates` | List schema templates |
| GET | `/api/archive-schema-templates/:id` | Schema template detail |
| POST | `/api/archive-schema-templates` | Create schema template (Admin) |
| POST | `/api/archive-schema-templates/:id/apply` | Apply template to an archive |
| GET | `/api/ocr/models` | OCR catalog — available models/engines (`archive:read`) |
| POST | `/api/ocr/preview` | Preview OCR output before ingest (`archive:read`) |
| GET/POST | `/api/ocr/preferences` | Per-user OCR defaults (`archive:read` / `archive:write`) |
| GET | `/api/ocr/defaults` | Default OCR engine settings (`archive:read`) |
| GET | `/api/archives/:id/jobs` | List OCR/URL jobs for an archive |
| GET | `/api/archives/:id/jobs/:jobId` | Job detail |
| GET | `/api/archives/:id/jobs/:jobId/pages/:pageNumber/image` | OCR page image for `<img>` tags — query-token auth (`?token=<jwt>`) with the workspace-org assertion |
| POST | `/api/archives/:id/jobs/:jobId/approve` | Approve OCR results |
| POST | `/api/archives/:id/jobs/:jobId/reject` | Reject OCR results |
| POST | `/api/archives/:id/jobs/:jobId/cancel` | Cancel a running job |
| POST | `/api/archives/:id/jobs/:jobId/pages/retry` | Retry failed OCR pages |
| DELETE | `/api/archives/:id/jobs/:jobId` | Delete a job |
| GET | `/api/ocr-jobs/:jobId/privacy-ledger` | Scoped ledger rows of an OCR job surface (rows scoped SERVER-side: pipeline `ocr` within the job's lifetime window; guard = the same `archive:read` gate as the job reads). Source: `chatPrivacyLedger.ts` |
| GET | `/api/synthesis-runs/:runId/privacy-ledger` | Scoped ledger rows for a synthesis run (pipeline `synthesis` within the run window; the `/api/synthesis/status` parity posture). Source: `chatPrivacyLedger.ts` |
| GET | `/api/synthesis/status` | Synthesis pipeline status |
| GET | `/api/synthesis/pending/count` | Pending synthesis runs |
| POST | `/api/synthesis/trigger` | Trigger synthesis for an archive |
| POST | `/api/synthesis/trigger-graph-wiki` | Trigger graph-wiki synthesis |
| GET | `/api/synthesis/:runId` | Synthesis run detail |
| POST | `/api/synthesis/:runId/approve` | Approve run output |
| POST | `/api/synthesis/:runId/reject` | Reject run output |
| PATCH | `/api/synthesis/:runId/rename` | Rename a run |
| DELETE | `/api/synthesis/:runId` | Delete a run |
| POST | `/api/wiki-write/preview` | Preview an AI wiki edit |
| POST | `/api/wiki-write/:runId/approve` | Approve wiki edit |
| POST | `/api/wiki-write/:runId/reject` | Reject wiki edit |
| POST | `/api/wiki-write/:runId/undo` | Undo an applied edit |
| GET | `/api/wiki-write/history/:archiveId` | Wiki edit history |
| POST | `/api/wiki-write/distill` | Distill pages into a summary |
| GET | `/api/wikilinks/maintenance/:archiveId` | Wikilink maintenance report |
| POST | `/api/wikilinks/maintenance/:archiveId/merge` | Merge duplicate pages |
| GET | `/api/wikilinks/:archiveId` | Wikilink index for an archive |
| GET | `/api/wikilinks/:archiveId/:pageSlug` | Backlinks for a page |
| POST | `/api/wikilinks/resolve` | Resolve `[[wikilink]]` slugs |

The `/api/wiki-edits` prefix is an alias of the same wikilinks router.

### AI configuration (providers, MCP, skills)

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/providers` | Auth (`provider:read`) | List LLM/embedding providers |
| GET/POST/PUT/DELETE | `/api/providers[...]` | Auth (`provider:read` for reads, `provider:write` for writes) | Provider CRUD (incl. detail via `GET /api/providers/:id`). `PUT`: a `type` **or** `endpointType` change is allowed only while the provider has no models (409 otherwise, nothing is deleted); `endpointType` is required when the resulting type is `generic` and is reset to `null` whenever the resulting type is not `generic`. `POST` fails closed with `404 { "error": "Not found" }` when no tenant org resolves (never writes into the default org) |
| POST | `/api/providers/probe` | Auth (`provider:write`) + llm section modify | Dry-run discovery: `{ endpointType, baseUrl, apiKey }` → `{ ok, models?, error? }`; the key is never persisted or returned |
| GET | `/api/providers/models/available` | Auth (`provider:read`) | Models available for configuration |
| GET | `/api/providers/:id/models` | Auth (`provider:read`) | Models of a provider |
| POST | `/api/providers/:id/models/refresh` | Auth (`provider:write`) | Refresh the provider's model list |
| POST | `/api/providers/:providerId/models/pull` | Auth (`provider:write`) | Pull a model (Ollama; streamed progress) |
| PUT | `/api/providers/:providerId/models/:modelId` | Auth (`provider:write`) | Update a model entry |
| PUT | `/api/providers/:providerId/models/:modelId/set-default` | Auth (`provider:read`) | Set the default model |
| DELETE | `/api/providers/:providerId/models/:modelId` | Auth (`provider:write`) | Remove a model |
| PUT | `/api/providers/:id/models/:modelId/pricing` | Auth (`provider:write`) | Set per-token rates + currency for a model |
| GET | `/api/providers/:id/models/:modelId/pricing` | Auth (`provider:read`) | Read a model's pricing |
| POST | `/api/providers/:id/models/:modelId/pricing/reset` | Auth (`provider:write`) | Nullify a model's rates (idempotent) |
| PUT | `/api/providers/:id/set-default` | Auth (`provider:read`) | Set default provider |
| POST | `/api/providers/:id/ollama-login` | Admin | Start Ollama Cloud login (Docker deployments only; 501 when Docker is unavailable) |
| GET | `/api/providers/:id/ollama-login/status` | Admin | Ollama Cloud login status (`{ status, connectUrl }`) |
| GET | `/api/provider-presets` | Auth (`provider:read`) | Curated provider presets |
| GET | `/api/provider-presets/:presetId` | Auth (`provider:read`) | Preset detail |
| POST | `/api/provider-presets/:presetId/install` | Auth (`provider:write`) | Install a preset |
| GET/POST/PUT/DELETE | `/api/mcp-connections[...]` | Admin | MCP server connections CRUD |
| GET | `/api/mcp-connections/oauth/providers` | Admin + `mcp:oauth:manage` (router-level `requireAdmin`) | Registry-derived OAuth-provider roster: `providers: [{ id, configured, requiresSecret }]` in registry order (currently `google`, `microsoft`, `slack`, `slack_mcp`, `dropbox`, `canva`, `zoom`, `higgsfield`, `lovable`), additive `scopeOptions: { [id]: string[] }` from each provider's `defaultScopes`, and `desktop: { redirectUriConfigured }`. `configured` is env-based (the per-connection state comes from the connection fields) and is `false` for a public-client provider (`requiresSecret: false`) with no secret needed; no client ids, redirect URIs or secrets are ever exposed |
| POST | `/api/mcp-connections/:connectionId/oauth/start` | Admin + `mcp:oauth:manage` (router-level `requireAdmin`) | Mint signed state + PKCE pair, flip the row to pending, return `{ authorizeUrl }`. Capacity refusals are retryable: **`503`** when the global PKCE store is saturated, **`429`** when this connection holds its quota of 5 outstanding pairings — both carry `Retry-After` |
| DELETE | `/api/mcp-connections/:connectionId/oauth` | Admin + `mcp:oauth:manage` (router-level `requireAdmin`) | Best-effort provider-side revoke where the provider exposes a compatible `?token=` revoke endpoint (Google, Zoom) + wipe stored credential columns, reverting to the static path |
| GET | `/api/mcp-connections/oauth/callback` | Public (signed-state validated) | Provider redirect target; always redirects to `/settings?tab=mcpConnections&oauth=authorized\|error` (failures are never distinguished) |
| GET | `/api/mcp-connections/statuses` | Admin | Live connection statuses; additively returns the sanitized persisted `lastError`, the closed-enum `lastErrorCode`, `lastErrorAt` (ISO timestamp or `null`) and the derived `hintKey` (localized-hint lookup derived only from a valid code), plus the non-secret per-connection OAuth client credential fields `oauthClientId`, `clientConfigured` and `hasOAuthClientSecret` (never the secret or ciphertext) |
| POST | `/api/mcp-connections/:connectionId/toggle` | Admin | Enable/disable a connection |
| POST | `/api/mcp-connections/:connectionId/test` | Admin | Probe a connection. Returns a classified result `{ success, toolCount, error (sanitized), code, hintKey }`; a zero-tool success reports `code: "empty_tools"` with its `hintKey`, a timeout reports `code: "timeout"`, and the raw `err.message` is never returned. Failures persist the sanitized `lastError*` fields; a success clears them |
| POST | `/api/mcp-connections/:connectionId/reconnect` | Admin (`requireAdmin`) | Explicit Reconnect action. Cross-organization or unknown connections answer `404`; a disabled connection or a non-authorized OAuth row answers `409`. Reconnects through the stored connection (`connectMCPServer`) and returns the same classified result `{ success, toolCount, error (sanitized), code, hintKey }` |
| GET | `/api/mcp-marketplace` | Auth | Marketplace catalog |
| GET | `/api/mcp-marketplace/:entryId` | Auth | Catalog entry detail |
| POST | `/api/mcp-marketplace/:entryId/install` | Admin | Install a marketplace entry (`credential` required for a `static` entry; rejected on any other). A non-`available` entry (`availabilityStatus !== "available"`) is refused before credential/duplicate checks with `409 { "error": "<availabilityNote or fallback>", "code": "provider_unavailable" }`. The `201` body strips `oauthClientSecretEncrypted` and exposes only the non-secret `hasOAuthClientSecret` and `clientConfigured` booleans |
| POST | `/api/mcp-marketplace/:entryId/test` | Admin | Probe a catalog entry (SSRF-pinned target, 10 s timeout) and persist the health result — `{ success, error?, toolCount?, tools? }`; an OAuth entry is refused with `200 { success: false, error }` |
| POST | `/api/mcp-marketplace/:entryId/uninstall` | Admin | Uninstall |
| POST | `/api/mcp-marketplace` | Admin | Create a catalog entry (admin panel / E2E) |
| DELETE | `/api/mcp-marketplace/:entryId` | Admin | Delete a catalog entry |
| GET | `/api/agent/skills` | Auth | Built-in agent skills (read-only) |
| GET/POST/PUT/DELETE | `/api/skills[...]` | Auth (`skill:read` / `skill:create` / `skill:write` / `skill:delete`; create adds a `max_skills` limit) | Custom-skill CRUD (personal/global/workspace scopes, server-side arbitration) |
| POST | `/api/skills/:id/test` | Auth (`skill:read`) | Compiled-prompt preview (no LLM call, no DLP masking) |
| GET/POST/DELETE | `/api/chats/:chatId/pins[...]` | Auth | MCP tool pins per chat (any workspace member) |

**MCP connection credentials.** `POST /api/mcp-connections` and `PUT /api/mcp-connections/:connectionId` accept `authType: "none" | "static" | "oauth"` (absent defaults to `none`). A `static` connection takes a write-only `credential` (encrypted at rest, never returned — responses expose only `hasCredential`), plus the non-secret injection shape `authHeaderName` (default `Authorization`) and `authValuePrefix` (default `Bearer `). Credential/header fields are rejected with `400` unless `authType` is `static`; the injected header name passes the same name regex and hop-by-hop blocklist as `headers`, CR/LF/NUL is rejected, and a case-insensitive collision with an explicit `headers` entry resolves in favor of the credential. `GET /api/mcp-connections/statuses` additively exposes `hasCredential`, `authHeaderName`, and `authValuePrefix`. `DELETE /api/mcp-connections/:connectionId/oauth` refuses a non-OAuth row with `400 { "error": "Connection is not configured for OAuth" }`, so "revoke OAuth" cannot wipe a static key. Transitions audit by header name only (`mcp.credential_set` / `mcp.credential_cleared`).

**Per-connection OAuth client credentials.** On an `oauth` connection, `POST`/`PUT` additionally accept the additive non-secret `oauthClientId` (bounded at 4096 characters) and write-only `oauthClientSecret` (stored AES-256-GCM encrypted as `oauthClientSecretEncrypted`, never returned) plus `clearOAuthClientCredentials: true` (update only; rejected `400` on create and rejected `400` when combined with a new id or secret). A new override for a secret-requiring provider (`tokenAuthMethod !== "none"`) must be a complete pair — a partial pair answers `400`; on a row that already has a saved secret an id-only edit is allowed, and a secret-only rotation is allowed when an id is saved. A public-client provider (`tokenAuthMethod: "none"`, `requiresSecret: false`, e.g. Higgsfield/Lovable) accepts a lone `oauthClientId` and rejects a secret (`400`). The OAuth fields are accepted only when the effective `authType` is `oauth`. Responses (GET, `/statuses`, create/update) expose `oauthClientId`, `clientConfigured` and `hasOAuthClientSecret` — never the secret or ciphertext. A single resolver (`row → env`, with no mixing and fail-closed on a partial row) feeds start, callback, refresh job, reactive refresh, `mcpClient` and uninstall. Changing or clearing the row credentials — or changing `oauthProvider`, `authType` or the URL — invalidates the grant in the same update (`credentialsEncrypted` cleared, `oauthStatus: "none"`, `oauthError`/`tokenExpiresAt` nulled); an `oauthProvider` change or leaving `authType: "oauth"` also wipes the stored per-connection client credentials (any fresh pair supplied in the same request is validated against itself and persisted after the wipe). The invalidation best-effort revokes the old token where the old provider exposes a compatible `?token=` revoke endpoint (Google, Zoom), and writes one metadata-only audit event `mcp.oauth_client_credentials_changed` (provider id + `hasClientId`/`hasClientSecret` booleans, never the values); the same audit event is written on create when client credentials are supplied.

**MCP marketplace reads.** Catalog entries are `authType: "none" | "static" | "oauth"`; a static entry carries the same `authHeaderName` / `authValuePrefix` injection shape for its install credential. `GET /api/mcp-marketplace` and `GET /api/mcp-marketplace/:entryId` are contract-unchanged apart from the additive `availabilityStatus` (closed enum `available | partner_gated | self_hosted | unavailable`), `availabilityNote` (English text or `null`) and `category` (optional canonical id from `MCP_CATEGORY_IDS` in `packages/shared/src/constants/mcpCategories.ts` — `productivity`, `communication`, `software-development`, `design`, `data-analytics`, `marketing`, `payments`, `project-management`, `storage-files`, `observability`, `database`, `search`, `documentation`, `security`, `ai-models`, `other`; non-canonical or legacy values normalize to `other` on the client). `POST /api/mcp-marketplace` accepts `category`. The list and detail reads accept an optional `?workspaceId=`: when present it is authorized (parent-project owner, `WorkspaceAccess`, or `ProjectAccess`; `403` otherwise) and drives `isInstalled` for that workspace — the boolean is workspace-scoped and `false` without one. A catalog row whose health was never measured reports `healthStatus: "unknown"` instead of asserting `healthy`. Install requires `credential` for a `static` entry and rejects a credential on any other entry (`400`); an unpermitted probe URL is `400`; a non-available entry is refused `409 { error, code: "provider_unavailable" }`.

An MCP server (for external MCP clients) is mounted at `POST /api/mcp/mcp` (v2 stateless Streamable HTTP, JSON responses) in `packages/server/src/agent/mcpServer.ts`. Auth is `MCP_API_KEY` Bearer when set; without it the endpoint is loopback-only (a warn is logged at mount).

### Plugin manager

Community plugin-manager admin surface, mounted at `/api/plugins`. Every route runs `auth → tenant → requirePermission("plugins:manage")`. Installed plugins are loaded at boot only — a toggle never loads code in-process; `restartMode` is server-owned (`supervisor` in production, `manual` otherwise).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/plugins` | `plugins:manage` | List managed installs (secrets stripped) merged with probe-only native detection |
| POST | `/api/plugins` | `plugins:manage` | Upload/install a plugin archive (multipart `file`, `.zip` ≤ `MAX_UPLOAD_SIZE_MB`) |
| PUT | `/api/plugins/:id` | `plugins:manage` | Enable/disable a plugin (restart-deferred; enabling a `licenseMode=platform` row without a verified license → 402) |
| DELETE | `/api/plugins/:id` | `plugins:manage` | Uninstall a plugin |
| PUT | `/api/plugins/:id/license` | `plugins:manage` | Paste + verify + persist a license (platform-mode rows only; non-platform → 400). Key material never echoes back |
| POST | `/api/plugins/:id/verify-license` | `plugins:manage` | Probe-only re-verification (never persists) |
| POST | `/api/plugins/restart` | `plugins:manage` | `202 { restarting: true }` then a graceful shutdown (supervisor or operator restarts the process) |

Install failures use the plugin-manager's own `{ error, code }` shape (not the canonical envelope): `INVALID_FORMAT`, `MISSING_PACKAGE_JSON`, `MISSING_REGISTER`, `INVALID_SLUG`, `INVALID_PACKAGE_NAME`, `UNSAFE_ENTRY`, `ENTRY_NOT_FOUND`, `ENTRY_NOT_LOADABLE`, `DUPLICATE_ENTRY` (400), and `DUPLICATE_SLUG` (409). Uninstall uses the same error type but maps `NOT_FOUND` → 404 and `PLUGIN_ENABLED` → 409 (both as a flat `{ error }`, no `code`); any other uninstall error is 400.

Plugins may also serve their own built assets: a plugin that registers an asset mount gets one same-origin, authenticated route per mount at the plugin-chosen prefix, installed by `installPluginAssetRoutes()` after every loader has run (`packages/server/src/routes/pluginAssets.ts`). Auth is either the signed, path-scoped `plugin_assets` HttpOnly cookie minted with the authenticated manifest response (so a native `import()` can authenticate) or a Bearer token; only `GET`/`HEAD` are allowed (405 otherwise), and `..`/NUL traversal is rejected with 404. A community build registers no mounts, so no such route exists.

### Privacy ledger

Instance-wide privacy-ledger read surface, mounted at `/api/privacy-ledger`. The router-level guard is `auth → tenant → requirePermission("privacy:ledger:read")`; a non-privileged caller gets a fail-closed 403 (never an enumeration oracle). These are the admin-facing aggregate reads — the per-document/chat/OCR-job/synthesis-run surfaces live next to their domains (see above).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/privacy-ledger` | `privacy:ledger:read` | Filterable ledger read: `?kind`, `?pipeline`, `?userId`, `?chatId`, `?from`, `?to`, `?limit`, `?offset` (limit capped at 100, default 20) |
| GET | `/api/privacy-ledger/summary` | `privacy:ledger:read` | `{ online, local }` counts for the panel header |

### Memories

Per-user, per-workspace memory CRUD with GDPR export/erase (`memory:read` / `memory:write` permissions; export/erase are self-service for any authenticated user).

| Method | Path | Description |
|---|---|---|
| GET | `/api/memories` | List memories for current user/workspace |
| POST | `/api/memories` | Create memory |
| GET/PATCH/DELETE | `/api/memories/:id` | Memory detail, update, delete |
| GET | `/api/memories/export` | GDPR export of own memories |
| DELETE | `/api/memories` | GDPR erase of own memories |

### Costs, quotas, and per-user model policy

Three cost-related families (detailed behavior in [MODEL_COSTS.md](MODEL_COSTS.md) and [QUOTAS.md](QUOTAS.md)):

**Cost accounting:**

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/workspaces/:workspaceId/chats/:chatId/cost` | Workspace access | Per-chat cost rows (per-currency; Decimal math server-side; aggregation keys on the ledger `chatId` column — rows without a ledger chat id are excluded; every row's breakdown carries `billedCost` — the client-billed amount, null = no markup, billed at original) |
| GET | `/api/workspaces/:workspaceId/cost/today` | Workspace access | Today's cost for a workspace (original + billed-by-currency totals) |
| GET | `/api/system/analytics/cost?days=N` | Auth (`analytics:read`) | Per-currency daily cost aggregates |
| GET | `/api/system/analytics/cost-by-model` | Auth (`analytics:read`) | Per-model per-currency cost rows (incl. `billedCost` where stamped) |
| GET | `/api/system/analytics/spend?days=N` | Auth (`analytics:read`) | Unified read-only spend view over the `workspace_token_usage` ledger: `{ days, currencies: [{ currency, original, billed, principals: [{ type: "widget" \| "connector" \| "user" \| "unattributed", id, name, runs, tokens, original, billed }] }], buckets: { unpriced, nullCurrency, orphans: { chatless, danglingChat, softDeletedChat } }, defaultOrg }`. `days` is clamped to 1..365 (default 30). Each row is attributed widget → connector → user → unattributed; visibility is bucket-aware (widget/connector rows by creator ownership, other rows by ledger principal; admin scope is org-wide, an empty restricted scope yields the empty payload). A null/blank currency is never coalesced or FX-converted (`nullCurrency` counter), and `softDeletedMessage` is never fabricated |
| GET | `/api/system/saas-pricing` | Admin + `saas_pricing_markup` | Current markup config (percent + fixed fee per request; `0`/`0` before the first save) |
| PUT | `/api/system/saas-pricing` | Admin + `saas_pricing_markup` | Validate + upsert the markup (`markupPercent` 0..1000, `fixedFeePerRequest` ≥ 0) |
| GET | `/api/system/saas-pricing/summary?days=N` | Admin + `saas_pricing_markup` | Instance-wide expense/earnings aggregate (original/billed/earnings per currency + per-model; `days` 1..365, default 30) |

The three `/api/system/saas-pricing` endpoints are **plugin-provided** at that same full prefix and with the same chain order — `auth → tenant → requireFeature("saas_pricing_markup") → requireAdmin` — so a Community install still receives the standard 402 license payload before any admin check. The core mounts only a catch-all fallback, registered after every plugin loader so a plugin mount at the prefix shadows it; with no plugin installed that fallback reproduces the Community 402 and, when the feature IS licensed, answers HTTP 501 with `{ error, feature: "saas_pricing_markup", code: "plugin_required" }` instead of a mute 404.

Run results also carry the cost to the client: the chat `done` SSE event and the assistant message `metadata.cost` hold the frozen snapshot `{ promptCost, completionCost, totalCost, currency, billedCost }` — `billedCost` null = no markup applied (billed at original); pricing N/A = null entirely (the UI renders no chip).

**Token quotas:** per-user/group token ceilings with an hourly reset sweep; per-user cost resolution rides the named-plan **tier catalog** (`users.costQuotaTier` — override > tier > preset) and the **kind-token metering wall** (unlimited flag > per-user override > preset, with reconciled balance incl. pending holds).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/quota/me` | Auth | Own quota state (window usage vs limit) |
| GET | `/api/quota/tiers` | Admin | Named-plan tier catalog (`{ tiers: [{ name, limitEur }] }`) — the quota dialog's tier selector consumes it |
| GET | `/api/quota/rollup` | Auth (`agency:users:manage`) | Usage rollup across managed users |
| GET | `/api/quota/:userId` | Auth (`agency:users:manage`) | A user's quota state (includes the cost tier name + the token-wall balance/holds) |
| PUT | `/api/quota/:userId` | Auth (`agency:users:manage`) | Set/edit a user's token quotas (cost credits + the named tier + the token-wall limit in the same body) |
| POST | `/api/quota/:userId/reset` | Auth (`agency:users:manage`) | Manual reset (the hourly `quotaResetJob` sweep also resets automatically) |

**Per-user model policy and own keys:**

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/me/provider-keys` | Auth | Own provider API keys (BYOK — encrypted at rest) |
| PUT/DELETE | `/api/me/provider-keys/:providerId` | Auth | Store/remove an own provider key |
| POST | `/api/me/provider-keys/:providerId/verify` | Auth | Verify a stored own key |
| GET | `/api/users/:userId/pricing` | Auth (`user:costs:manage`) | Per-user per-model price overrides |
| PUT/DELETE | `/api/users/:userId/models/:providerId/:modelName/pricing` | Auth (`user:costs:manage`) | Set/clear a per-user model price |
| POST | `/api/users/:userId/pricing/copy` | Auth (`user:costs:manage`) | Copy pricing config between users |
| GET/PUT/DELETE | `/api/users/:userId/model-access` | Auth (`agency:users:manage`) | Per-user model allow/deny list |
| PUT | `/api/users/:userId/cloud-model-mode` | Auth (`agency:users:manage`) | Per-user cloud-model gating mode |

### Html snippets

Admin-managed reusable HTML snippets injected into chat answers (`packages/server/src/routes/htmlSnippets.ts`, mounted at `/api/html-snippets`):

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/html-snippets` | Admin | List snippets |
| POST | `/api/html-snippets` | Admin | Create snippet |
| PUT/DELETE | `/api/html-snippets/:id` | Admin | Update/delete snippet |

### Widgets

Management (`/api/widgets`) and the widget-service-facing internal API (`/api/internal/widget`). Ownership is a first-class dimension here: admins retain terminal access, while creators and explicitly granted users reach their own widgets through the `settings-access` / `lead-access` resolvers (foreign or missing ids return a non-enumerating 404). Analytics routes gate on `analytics:read` and scope by widget ownership; the owner lifecycle routes use `widget:manage`. Every write on the widget surface additionally requires the `widget_enabled` license feature. The internal router uses API-key auth plus a router-level `widget_enabled` check — the whole router returns 402 when the feature is off. Every internal call also carries `X-Widget-Origin` (the visitor origin the widget service forwards); `widgetTenantContext` enforces the widget's own `allowedOrigins` allowlist before any session row is created, with a per-route policy: a `null`/blank/`[]` allowlist is unrestricted, the iframe render path (`GET /:id/config`) admits an undecidable origin, while session-creating and tenant-data routes deny a missing or undecidable origin — and a malformed allowlist — when the widget is restricted. A denial is `403 { "error": "Origin not allowed" }` (the flat `{ error }` shape this router uses throughout).

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/widgets` | Auth | List widgets — admins see all; other users see only their created or granted widgets |
| POST | `/api/widgets` | Auth (`widget:manage`, `widget_enabled`, `max_widgets` limit) | Create widget |
| GET/PUT/DELETE | `/api/widgets/:id` | Auth (creator/granted/admin; PUT/DELETE `widget_enabled`) | Widget detail, config update, delete (non-enumerating 404) |
| PUT/GET | `/api/widgets/:id/workspaces` | Auth (settings-access resolver; PUT `widget_enabled`) | Assign/list workspaces for a widget |
| GET | `/api/widgets/:id/leads` | Auth (lead-access: org admin, linked-workspace owner/editor, or project owner) | Leads captured by a widget |
| GET | `/api/widgets/:id/leads/export` | Auth (lead-access resolver) | Export leads (CSV) |
| GET | `/api/widgets/:id/leads/:leadId` | Auth (lead-access resolver) | Lead detail |
| GET | `/api/widgets/analytics/daily` | Auth (`analytics:read`) | Daily widget analytics |
| GET | `/api/widgets/analytics/topics` | Auth (`analytics:read`) | Topic analytics |
| GET | `/api/widgets/analytics/summary` | Auth (`analytics:read`) | Aggregate analytics |
| GET | `/api/widgets/analytics/widgets` | Auth (`analytics:read`) | Analytics picker feed scoped by widget ownership (`{ id, name }[]`; admins see the whole org) |
| GET | `/api/widgets/cost?widgetId=<uuid>&days=7\|30\|90` | Auth (`analytics:read`) | Per-widget spend aggregate: per-currency `{ original, billed }` totals + per-chat rows; a foreign widget returns the zero payload (no 403 oracle) |
| GET | `/api/widgets/quotas` | Admin | Paged per-user widget-ownership quota rows (`?q`, `?page`, `?limit`) |
| PUT | `/api/widgets/quotas` | Admin (`widget_enabled`) | Set or clear one user's widget ceiling (`{ userId, limit }`; `null` clears) |
| GET | `/api/widgets/owner-user-search` | Auth (`widget:manage`) | Grant-target identity directory (`?q`; cap 20 rows; no email) |
| GET/PUT | `/api/widgets/:id/users` | Auth (widget owner, granted user, or admin; PUT `widget_enabled`) | List/replace per-user widget grants (replace-set via `{ userIds }`) |
| GET | `/api/widgets/workspace-archive` | Admin | Widget↔workspace assignments grouped by project |
| GET | `/api/widgets/workspace-archive/flat` | Admin | One row per widgetId × workspaceId |
| GET | `/api/widgets/workspace-archive/stats` | Admin | Assignment totals + effective orphans |
| POST | `/api/internal/widget/chat/stream` | API key | SSE chat stream for the widget proxy |
| POST | `/api/internal/widget/search` | API key | RAG search for the widget |
| POST | `/api/internal/widget/lead` | API key (rate limited) | Lead capture |
| GET | `/api/internal/widget/:id/config` | API key | Widget embed configuration (has an inline feature check on the read path) |
| POST | `/api/internal/widget/session` | API key | Create a widget session |
| GET | `/api/internal/widget/session/:token` | API key | Read session |
| PATCH | `/api/internal/widget/session/:token/increment` | API key | Increment message counters |
| PATCH | `/api/internal/widget/session/:token/chat/archive` | API key | Link/unlink a chat to an archive |

### Connectors

Chat connectors (Telegram / Discord / Slack / WhatsApp Cloud API inbound channels) are a community feature with no licence gate: the four platform adapters are registered in-tree by `initConnectors()` at boot, and the Discord connector holds an outbound Gateway WS connection (REST + Gateway, reconciled every 10 seconds). TWO mount surfaces on `/api/connectors`: the PUBLIC platform-webhook router (mounted FIRST — secret-guarded per platform, no RBAC surface: the webhook secret IS the auth) and the admin router (RBAC permission-gated).

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/connectors` | `connector:manage` | Create connector (platform + bot-credentials; `hasBotToken: true` in the response, the token itself NOT returned) |
| GET | `/api/connectors` | `connector:view` | List connectors (+health) |
| GET/PUT/DELETE | `/api/connectors/:id` | `connector:view` / `connector:manage` | Detail / config update / delete (delete cascades the platform webhook cleanup) |
| POST | `/api/connectors/:platform/validate` | `connector:manage` | Platform-specific credential validation (pre-save test) |
| POST | `/api/connectors/:id/webhook-setup` | `connector:manage` | Register the platform webhook (Telegram `setWebhook` with the per-connector secret; Slack/WhatsApp equivalents) — returns the webhook secret to store; the platform-side call log is the response surface |
| POST | `/api/connectors/:id/webhook-remove` | `connector:manage` | Remove the platform webhook registration |
| POST | `/api/connectors/:id/test` | `connector:manage` | Send a test message to a session (recipient from `/sessions`). Adapter/platform failure → **`502 { error }`** whose `error` field embeds the upstream message as `"Platform message failed: <upstream message>"` (e.g. Telegram `400 Bad Request: chat not found` — a bot can only write to chats that already wrote to it) — never the opaque 500 |
| GET | `/api/connectors/:id/sessions` | `connector:manage` | The connector's platform sessions (the message-test dialog's recipient picker; lazy per-card with `canManage`) |
| GET | `/api/connectors/:id/cost?days=N` | `connector:view` | The per-connector spend summary (its sessions' chats; same shape as the widget cost endpoint) |
| GET | `/api/connectors/oauth/providers` | `connector:manage` | OAuth-provider visibility signal — currently the Slack entry only (`{ id, configured }`; boolean surface, no client ids or redirect URIs) |
| POST | `/api/connectors/:id/oauth/start` | `connector:manage` | Slack OAuth connect — full-page redirect to the provider consent (400 when no Slack client is configured); returns via the public callback with `?oauth=` state handling. Capacity refusals are retryable: **`503`** global PKCE-store saturation / **`429`** per-connection quota (5 outstanding pairings), both with `Retry-After` |
| GET | `/api/connectors/oauth/callback` | PUBLIC (state-validated; `connectorOAuthCallback.ts` — no RBAC) | The provider's redirect target: exchanges the code against the minted state, persists the org-scoped token, redirects back with the outcome |
| POST | `/api/connectors/telegram/:connectorId/webhook` | PUBLIC — `X-Telegram-Bot-Api-Secret-Token` header == the connector's webhook secret (403 otherwise) | Telegram update intake (fresh-count throttle: the 21st message in the window gets the limit reply exactly once) |
| POST | `/api/connectors/slack/:connectorId/webhook` | PUBLIC — Slack signed-request verification | Slack event intake (event_challenge hand-shake arm included) |
| GET/POST | `/api/connectors/whatsapp/:connectorId/webhook` | PUBLIC — Meta verification (GET hub.challenge) + payload validation | WhatsApp Cloud-API intake |

Notes: Telegram offers a polling mode alternative to webhooks (getUpdates with strictly-increasing offsets); every inbound connector message runs through the same messageRouter (the `withSessionLock` chain-tail gate), the resolved workspace chat rides the connector's principal (cost attribution per connector), and the platform identity (`connectorPlatform`) is additive on chat rows.

### Misc

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/templates` | Auth | Workspace templates |
| GET | `/api/templates/:templateId` | Auth | Template detail |
| POST | `/api/templates` | Auth | Create template |
| PUT/DELETE | `/api/templates/:templateId` | Admin | Update/delete template |
| GET | `/api/webhooks` | Admin | Outgoing webhooks (always-on feature — no license gate) |
| POST/PUT/DELETE | `/api/webhooks[...]` | Admin | Webhook CRUD |
| POST | `/api/webhooks/:webhookId/test` | Admin | Send a test event |
| GET/POST | `/api/__tests__/*` | None (dev/test only) | E2E helpers — mounted only with an explicit harness signal (`E2E_RUN=1` or `NODE_ENV=test`); production boots 404 |

Two public download endpoints live outside `/api`: `GET /avatars/:size/:file` and `GET /branding/:file` are public reads (URL-is-capability, byte-identical to the removed static mounts) served provider-first with a permanent filesystem fallback.

### Enterprise and SaaS plugin routes

When the `@simmetric-chat/enterprise` package is installed, `loadEnterprisePlugin()` (called unconditionally at `packages/server/src/index.ts`) mounts additional routers via the plugin loader (`packages/server/src/services/enterpriseLoader.ts`). The loader has no `licenseGate`, so mounting is governed by package presence alone — not by a `LICENSE_KEY` check at mount time; individual features are gated per-route. The routers are: `/api/enterprise` (protected), `/api/sso` (protected), SAML/OIDC callbacks under `/api/auth` (public), and SCIM under `/scim/v2` (public, Bearer token). In a community build these paths 404. Enterprise features are additionally gated per-route with the `402 { error, feature, tier }` shape. See `docs/ENTERPRISE_PLUGIN.md` for the plugin contract.

A `@simmetric-chat/saas` plugin package (`packages/server/src/services/saasLoader.ts`) can similarly mount routers via the same loader machinery; it also 404s in community builds. Both plugin loads precede the 404/error catch-alls so plugin routes stay reachable, and the community LDAP composite route (`POST /api/auth/ldap/login`) is mounted after both plugin loads.

## SSE chat streaming protocol

`POST /api/workspaces/:workspaceId/chat/stream` (and the widget proxy `POST /api/internal/widget/chat/stream`) respond with `text/event-stream`. Events use the standard `event: <type>\ndata: <json>\n\n` framing. Source of truth: `handleChatStream` in `packages/server/src/routes/chat.ts`; the widget service proxies the same event format.

| Event | Data | Purpose |
|---|---|---|
| `chat` | `{ "chatId": string }` | Chat id announced at turn START so the client adopts it immediately and any retry continues the same chat |
| `status` | `{ "message": string }` | Pipeline stage updates (retrieval, tools, ...) |
| `plan` | Agent plan object | ReAct plan announcement |
| `thinking` | `{ "content": string }` | Streaming model reasoning prefix |
| `token` | `string` | Incremental answer token |
| `wiki_edit` | Edit payload | Proposed wiki page edit (wiki-chat flows) |
| `citations` | `{ "sources": [...] }` | RAG citations for the final answer |
| `done` | Metadata object (below) | Terminal success event |
| `error` | `{ "error": string, "code"?: string, "detail"?: string }` | Terminal failure event; `code`/`detail` are added only when `SHOW_SERVER_ERRORS` is on and the request is not a widget request (Phase 290, DIAG-01) |

The `done` payload includes: `chatId`, `messageId`, `iterations`, `tokenUsage`, `model`, `providerType`, `mcpSources`, `resolvedWikilinks`, optional `dlp_matches` (only when DLP is enabled and matches were found), optional `content` (terminal re-composed text for permitted DLP users — omitted when byte-identical to the streamed tokens), optional `userMessage` (`{ id, content }` — the persisted masked canonical user row, absent on regeneration; never contains chat-secret plaintext), optional `doneReason` (per-provider normalized termination reason), `pipeline` (which tools were called and whether sources were found), **and the `privacy` run aggregate** (the server-truth online/air-gapped verdict of the request: what left the machine per provider/endpoint + the persisted row ids; the frontend renders it as the per-message badge and the click-through panel).

Scaling note: when `REDIS_URL` is configured, each SSE event is also published to `sse:chat:{chatId}` (Redis pub/sub) so clients connected to other server instances behind a load balancer receive the stream; without Redis, SSE is single-instance.

## Discovering the API live

- Swagger UI: `http://localhost:3000/api-docs`
- OpenAPI JSON: `http://localhost:3000/api-docs/json`

The Swagger spec is generated from JSDoc annotations in the route files (`packages/server/src/config/swagger.ts`). Note the mounting order: `createApp()` registers the core routers but intentionally omits the 404/error catch-alls — those are mounted by `mountCatchAlls()` in `packages/server/src/index.ts` AFTER the enterprise, SaaS, web-studio, and managed plugin loaders so plugin routes register before the catch-all and remain reachable. Route files are the authoritative reference when this page and the code disagree.
