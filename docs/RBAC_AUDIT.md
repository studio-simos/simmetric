# RBAC Audit (v0.41 milestone)

**Audited:** 2026-12-25
**Range:** v0.40.0..HEAD
**New endpoints:** 19 · **Open findings:** 0

## 1. Scope and method

Audited range: `v0.40.0..v0.41.0`, the v0.41 milestone. The audit is frozen at the `v0.41.0` tag; later development commits on `HEAD` (the v0.42 line) are outside its scope.

The new-endpoint set was derived from `git diff v0.40.0..v0.41.0` over every Express `Router` registration (`<router>.<method>`, including `all`/`options`/`head` and `router.route(...).<method>`) in `packages/server/src/routes/*.ts`: 19 registrations were added and 0 removed. Each added registration was mapped to its mount in `packages/server/src/index.ts`, its effective middleware chain (route-level middleware plus preceding same-router `use` calls, with path-scoped uses applied only to matching route prefixes), its handler markers for handler-level guard classes and its license class. The resulting 19-entry set is frozen as the static manifest in `packages/server/src/__tests__/rbacRouteInventory.test.ts`; the gate does not depend on `git diff` at runtime.

This audit covers only the 19 new endpoints. Pre-v0.41 routes are not re-audited. Existing routes whose middleware chain or RBAC handler-level access check changed during the milestone are recorded in section 3 with their existing domain test evidence, without re-auditing them. Changes confined to non-RBAC authentication policy (such as the LDAP login core-MFA refusal arms in `routes/authLdapComposite.ts`) are out of scope for this RBAC audit. The guard-class taxonomy, the license-none rationale and the lockout/mode-gate note follow the section 2 matrix.

## 2. New endpoints

| # | Method | Full path | File | Guard class | Middleware / marker | License | Expected denial | Evidence |
|---|--------|-----------|------|-------------|---------------------|---------|-----------------|----------|
| 1 | GET | `/api/auth/mfa/status` | `routes/auth.ts` | `self-service-auth` | `mfaRateLimiter`, `authMiddleware` | `none` | 401 `Missing or invalid authorization header` | `mfaRoutes.test.ts` — `returns 401 without a session on all three routes` [401] |
| 2 | POST | `/api/auth/mfa/enroll/start` | `routes/auth.ts` | `enrollment-auth` | `mfaRateLimiter`, `enrollmentTokenOrSessionAuth` | `none` | 401 `Missing or invalid authorization header` (invalid token → 400) | `mfaRoutes.test.ts` — `returns 401 without a session on all three routes` [401] |
| 3 | POST | `/api/auth/mfa/enroll/confirm` | `routes/auth.ts` | `enrollment-auth` | `mfaRateLimiter`, `enrollmentTokenOrSessionAuth` | `none` | 401 `Missing or invalid authorization header` | `mfaRoutes.test.ts` — `returns 401 without a session on all three routes` [401] |
| 4 | POST | `/api/auth/mfa/disable` | `routes/auth.ts` | `self-service-auth` | `mfaRateLimiter`, `authMiddleware` | `none` | 401 `Missing or invalid authorization header` | `mfaRoutes.test.ts` — `returns 401 without a session on both routes` [401] |
| 5 | POST | `/api/auth/mfa/recovery-codes/regenerate` | `routes/auth.ts` | `self-service-auth` | `mfaRateLimiter`, `authMiddleware` | `none` | 401 `Missing or invalid authorization header` | `mfaRoutes.test.ts` — `returns 401 without a session on both routes` [401] |
| 6 | POST | `/api/auth/mfa/verify` | `routes/auth.ts` | `public-challenge` | `mfaRateLimiter` (no auth by design) | `none` | 400 `Invalid request body` public probe (no RBAC denial) | `mfaRoutes.test.ts` — `is public and rejects malformed bodies with 400 { error, details }` [400] |
| 7 | GET | `/api/workspaces/:workspaceId/chats/search` | `routes/chatSearch.ts` | `handler-access` | router `authMiddleware`, `tenantContextMiddleware`; handler `resolveAccessContext`, `resolveChatWorkspaceRole`, `chatAccessWhere` | `none` | 404 `Workspace not found` (non-enumerating) | `chatSearch.routes.test.ts` — `returns the non-enumerating 404 when role is null and visible chat count is 0` [404]; `returns 401 without an Authorization header` [401] |
| 8 | POST | `/api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal` | `routes/chatSecrets.ts` | `handler-permission` | chain `authMiddleware`, `tenantContextMiddleware`; handler `hasDlpUnmaskPermission` | `none` | 403 `secret_reveal_forbidden`; 404 `chat_secret_not_found` | `chatSecretReveal.test.ts` — `permission, non-owner, admin non-owner, NULL owner, DLP off and non-local destination all match byte-for-byte` [403]; `all not-found outcomes return the same byte-identical 404 body with zero audit rows` [404]; `returns 401 without an Authorization header` [401] |
| 9 | GET | `/api/documents/:documentId/acl` | `routes/documents.ts` | `permission-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requirePermission("document:read")` | `none` | 403 `Insufficient permissions`; 404 `document_not_found` | `documentAclRoutes.test.ts` — `GET /api/documents/:documentId/acl requires authentication (401 without a token)` [401]; `rejects a caller without document:read with the legacy 403 body` [403] |
| 10 | PUT | `/api/documents/:documentId/acl` | `routes/documents.ts` | `permission-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requirePermission("document:write")` | `none` | 403 `Insufficient permissions`; 404 `document_not_found` | `documentAclRoutes.test.ts` — `PUT /api/documents/:documentId/acl requires authentication (401 without a token)` [401]; `rejects a caller without document:write with 403 and writes nothing` [403] |
| 11 | PUT | `/api/system/settings/admin-privacy` | `routes/settings.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `settings.test.ts` — `PUT /api/system/settings/admin-privacy: no token gets 401` [401]; `PUT /api/system/settings/admin-privacy: non-admin gets 403 and nothing is written` [403] |
| 12 | PUT | `/api/system/settings/two-factor-policy` | `routes/settings.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `settings.test.ts` — `PUT /api/system/settings/two-factor-policy: no token gets 401` [401]; `PUT /api/system/settings/two-factor-policy: non-admin gets 403 and nothing is written` [403] |
| 13 | GET | `/api/system/settings/dlp-model` | `routes/settings.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `settings.test.ts` — `GET no token gets 401` [401]; `GET non-admin gets 403` [403] |
| 14 | PUT | `/api/system/settings/dlp-model` | `routes/settings.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `settings.test.ts` — `no token PUT gets 401 and writes nothing` [401]; `non-admin PUT gets 403 and writes nothing` [403] |
| 15 | GET | `/api/system/env` | `routes/systemEnv.ts` | `admin-middleware` | `authMiddleware`, `tenantContextMiddleware`, `requireAdmin` (per route) | `none` | 403 `Admin access required` | `systemEnvRoutes.test.ts` — `401 without authentication — detection and read are not consulted` [401]; `403 for a non-admin — detection and read are not consulted` [403] |
| 16 | PUT | `/api/system/env` | `routes/systemEnv.ts` | `admin-middleware` | `authMiddleware`, `tenantContextMiddleware`, `requireAdmin` (per route) | `none` | 403 `Admin access required` (plus 403 `env_editor_unavailable` deployment gate) | `systemEnvRoutes.test.ts` — `401 without authentication — no write, no audit` [401]; `403 for a non-admin — no write, no audit` [403] |
| 17 | POST | `/api/system/restart` | `routes/systemEnv.ts` | `admin-middleware` | `authMiddleware`, `tenantContextMiddleware`, `requireAdmin` (per route) | `none` | 403 `Admin access required` | `systemRestartRoutes.test.ts` — `401 without authentication — no audit, no shutdown` [401]; `403 for a non-admin — no audit, no shutdown` [403] |
| 18 | POST | `/api/workspaces/:workspaceId/break-glass` | `routes/workspaces.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` (plus 403 `Break-glass is disabled` in `none` mode) | `workspaceAccess.routes.test.ts` — `no token → 401, no create and no audit` [401]; `non-admin token → 403, no create and no audit` [403] |
| 19 | DELETE | `/api/workspaces/:workspaceId/break-glass` | `routes/workspaces.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `workspaceAccess.routes.test.ts` — `no token → 401, no deleteMany and no audit` [401]; `non-admin → 403, no deleteMany and no audit` [403] |

### Guard-class legend

- `permission-middleware` — route-level `requirePermission("<permission>")`; unauthorized callers receive 403 `Insufficient permissions`.
- `admin-middleware` — route or router-level `requireAdmin`; non-admins receive 403 `Admin access required`.
- `handler-permission` — permission checked inside the handler so every denial collapses to a single generic 403 without an existence oracle; the gate verifies the handler symbol.
- `handler-access` — router-level auth and tenant context plus a shared access predicate in the handler; invisible resources return a non-enumerating 404.
- `self-service-auth` — `authMiddleware` on the caller's own account, with no RBAC permission middleware.
- `enrollment-auth` — `enrollmentTokenOrSessionAuth` accepts a purpose-scoped enrollment token or a session, with no RBAC permission middleware.
- `public-challenge` — public login challenge behind `mfaRateLimiter` only, with no auth or RBAC middleware by design.

`License: none` means the endpoint is a core feature, not license-gated; its registration chain carries no `requireFeature(...)` call.

Note: the MFA `403 mfa_locked` lockout responses and the break-glass `403 Break-glass is disabled` response in `none` mode are lockout/mode gates, not RBAC denials.

## 3. Existing endpoints with changed guards

These pre-v0.41 routes are recorded for completeness and are **not re-audited**. Each retains its existing domain test evidence; no new negative tests were added for them in this phase.

### 3.1 Middleware-chain changes (13 routes)

The effective middleware chain changed for 13 existing routes between `v0.40.0` and HEAD (verified against `git diff v0.40.0..HEAD -- packages/server/src/routes/`):

| File | Method | Route | Middleware chain change | Existing test evidence |
|------|--------|-------|-------------------------|------------------------|
| `routes/documents.ts` | GET | `GET /api/documents/` | gained `requirePermission("document:read")` | `documentsReadPermission.test.ts` (document:read gate on the four document GET routes) |
| `routes/documents.ts` | GET | `GET /api/documents/:documentId` | gained `requirePermission("document:read")` | `documentsReadPermission.test.ts` (document:read gate on the four document GET routes) |
| `routes/documents.ts` | GET | `GET /api/documents/:documentId/attachment-status` | gained `requirePermission("document:read")` | `documentsReadPermission.test.ts` (document:read gate on the four document GET routes) |
| `routes/documents.ts` | GET | `GET /api/documents/:documentId/text` | gained `requirePermission("document:read")` | `documentsReadPermission.test.ts` (document:read gate on the four document GET routes) |
| `routes/chatList.ts` | GET | `GET /api/workspaces/:workspaceId/chats` (chatList) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate (`resolveAccessContext`, `canAccessChat`) | `chatAccessRoutes.test.ts`, `chatList.test.ts` |
| `routes/chatList.ts` | GET | `GET /api/workspaces/:workspaceId/chats/:chatId/messages` (chatList) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `chatAccessRoutes.test.ts`, `chatList.test.ts` |
| `routes/chatExport.ts` | GET | `GET /api/workspaces/:workspaceId/chats/export` (chatExport) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `chatSecondaryAccess.test.ts` (chatExport), `chatExportRoutes.test.ts` |
| `routes/chatExport.ts` | GET | `GET /api/workspaces/:workspaceId/chats/:chatId/export` (chatExport) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `chatSecondaryAccess.test.ts` (chatExport), `chatExportRoutes.test.ts` |
| `routes/chatTokens.ts` | GET | `GET /api/workspaces/:workspaceId/chats/:chatId/tokens` (chatTokens) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `chatTokens.test.ts`, `adminPrivacyMatrix.test.ts` |
| `routes/chatTokens.ts` | GET | `GET /api/workspaces/:workspaceId/tokens/today` (chatTokens) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `chatTokens.test.ts`, `adminPrivacyMatrix.test.ts` |
| `routes/chatCost.ts` | GET | `GET /api/workspaces/:workspaceId/chats/:chatId/cost` (chatCost) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `costRoutes.test.ts`, `adminPrivacyMatrix.test.ts` |
| `routes/chatCost.ts` | GET | `GET /api/workspaces/:workspaceId/cost/today` (chatCost) | dropped `requireWorkspaceAccess`; the handler uses the `accessService` predicate | `costRoutes.test.ts`, `adminPrivacyMatrix.test.ts` |
| `routes/images.ts` | POST | `POST /api/workspaces/:workspaceId/image-requests` | dropped `requireWorkspaceAccess`; kept `requirePermission("image:generate")` and `requireFeature("image_generation")` | `images/imagesRoutes.test.ts`, `adminPrivacyMatrix.test.ts` |

One further existing route, `GET /api/workspaces/:workspaceId/chats/:chatId/privacy-ledger` (`routes/chatPrivacyLedger.ts`), also dropped `requireWorkspaceAccess` and moved the access check into its handler with `resolveAccessContext` / `canAccessChat`. It is listed with the handler-level adoption family in 3.2, so 14 existing routes in total changed their middleware chain during the milestone.

### 3.2 Handler-level adoption families (no middleware-chain change)

The following families and routes changed a handler-level access check or adopted the shared `accessService` predicate without changing their middleware chain:

| Family | File | Handler-level change | Existing test evidence |
|--------|------|----------------------|------------------------|
| chatCrud | `routes/chatCrud.ts` | `resolveAccessContext` / `canAccessChat` in handlers; the existing `requireWorkspaceWriteAccess()` middleware is retained | `chatSecondaryAccess.test.ts` (chatCrud) |
| chatPrivacyLedger | `routes/chatPrivacyLedger.ts` | `resolveAccessContext` / `canAccessChat` / `assertDocumentAccess`; its chat privacy-ledger GET also dropped `requireWorkspaceAccess` (see 3.1) | `chatPrivacyLedger.test.ts` |
| chatImport | `routes/chatImport.ts` | `resolveAccessContext` / `resolveChatWorkspaceRole`; preview and confirm **kept** `requireWorkspaceWriteAccess()` (handler-level only) | `chatAuxAccess.test.ts` (import confirm) |
| internalWidget | `routes/internalWidget.ts` | `resolveAccessContext` / `canAccessChat` | `internalWidget.test.ts` |
| wikiChat | `routes/wikiChat.ts` | `resolveAccessContext` / `canAccessChat` | `wikiDistillChatAccess.test.ts` |
| workspaces | `routes/workspaces.ts` | `resolveAccessContext` / `canAccessWorkspace` | `workspaces.test.ts` |
| images | `routes/images.ts` | `resolveAccessContext` / `canAccessChat` / `canAccessWorkspace` (the image request/read handlers) | `images/imagesRoutes.test.ts` |
| imageGallery | `routes/imageGallery.ts` | `resolveAccessContext` | `images/imageGalleryRoutes.test.ts` |
| chatAgentConfig GETs | `routes/chatAgentConfig.ts` | `resolveAccessContext` / `canAccessWorkspace`; the GET route kept its middleware | `adminPrivacyMatrix.test.ts` |
| archiveImport | `routes/archiveImport.ts` | `resolveAccessContext` | `archiveImportAcl.test.ts` |
| chat.ts | `routes/chat.ts` | `resolveAccessContext` / `canAccessChat`; `POST /api/workspaces/:workspaceId/chat/stream` already had `requireWorkspaceWriteAccess()` at `v0.40.0` (handler-level adoption only) | `chatAccessRoutes.test.ts`, `chatStreamPersistence.test.ts` |
| uploads | `routes/uploads.ts` | `GET /api/uploads/pending` switched its handler from `getVisibilityScope` to `resolveAccessContext` + `filterPendingDraftsByDocumentAccess` (Phase 278 D-07); draft documents whose ACL restricts the caller are silently omitted | `uploadsPendingAcl.test.ts` (ACL omission), `uploads.test.ts` |
| projects | `routes/projects.ts` | `POST /api/projects/:projectId/access` added an admin self-grant refusal (Phase 277 D-02): an admin granting access to themselves gets 403 before any lookup or write; non-admin owners are unaffected | `adminPrivacyMatrix.test.ts` (admin self-grant refusal) |

## 4. Static inventory gate

The gate is `packages/server/src/__tests__/rbacRouteInventory.test.ts`, a DB-free Jest static test built on Node built-ins (`fs`, `path`, `crypto`). It has three parts:

1. **Manifest ↔ source ↔ evidence ↔ doc parity** — the 19-entry `RBAC_MANIFEST` is checked against the route source: each declared route appears exactly once in its declared file, the effective middleware chain (route-level chain plus preceding same-router `use` calls, with path-scoped uses applied only to matching route prefixes; every `Router()` instance in the file is bound as a receiver) contains every declared middleware token as a code identifier, handler-level classes carry their declared handler-marker calls (not string occurrences), `license: "none"` routes carry no `requireFeature(...)` call, each evidence title resolves to a unique exact `it(...)`/`test(...)` declaration in its named test file whose body (or called helper) asserts the declared status, every authenticated guard class has a 401 evidence and the expected denial status is covered, the expected-denial error literal exists in the route or middleware source, and the section 2 table in this document lists exactly the same `METHOD full-path` rows as the manifest with matching expected-denial cells.
2. **Inventory drift pin** — a pinned per-file baseline snapshot (`{ count, sha256 }` over the sorted duplicate-preserving multiset of route registrations, excluding manifest routes) covers every `packages/server/src/routes/*.ts` file (68 files) and every `Router()` instance within them. An added, removed or renamed route outside the manifest fails with the current baseline list printed for diagnosis.
3. **Synthetic self-tests** — synthetic source strings prove the scanner flags an undeclared or unguarded route, accepts declared guarded routes (single-line and multi-line), accepts handler markers, strips comments and masks string/regex/template literals, binds every `Router()` receiver with per-router `use` calls, applies path-scoped uses only to matching prefixes, covers `all`/`options`/`head` and `router.route(...).<method>`, enforces enrollment-auth's no-RBAC-middleware rule, preserves duplicate registrations, detects baseline drift, resolves evidence titles exactly and parses section 2 expected-denial cells.

The gate runs inside `pnpm --filter @simmetric-chat/server test` and the CI `test-unit` job. It adds no new script under `scripts/`, no new CI job and no dependency.

It fails when: an undeclared new route is registered in a route file (baseline drift or manifest mismatch, including on non-`router` Router instances); a baseline route is removed or renamed; a middleware token or handler marker declared in the manifest is missing from the route source (or present only inside a comment, string, regex or template literal, or a handler marker is not invoked as a call); a `license: "none"` route calls `requireFeature(...)`; an evidence title is missing or ambiguous in its test file or its declared status is not asserted; or the section 2 matrix (including expected-denial cells) drifts from the manifest.

## 5. Default compatibility

No production route behavior, middleware chain or 403/404/402 error contract changed in Phase 283: the phase adds only tests and documentation. Default admin, agency, community and legacy-token flows therefore behave identically.

Observed evidence from the final tree (measured 2026-12-25):

- Full server suite (`pnpm --filter @simmetric-chat/server test`): **530/530 test suites passed**; **8957 passed, 3 skipped, 8960 total tests**.
- Named compatibility suites (11 suites, 422/422 tests passed with `--runInBand`):
  - `adminPrivacyMatrix.test.ts` — 87/87 passed
  - `workspaceAccess.routes.test.ts` — 71/71 passed
  - `chatAccessRoutes.test.ts` — 28/28 passed
  - `chatAuxAccess.test.ts` — 44/44 passed
  - `chatSecondaryAccess.test.ts` — 72/72 passed
  - `licenseConvergence.test.ts` — 5/5 passed
  - `license.test.ts` — 62/62 passed
  - `widgetCreditsService.test.ts` — 18/18 passed
  - `apiKeyService.test.ts` — 14/14 passed
  - `apiKeyMiddlewareCap.test.ts` — 6/6 passed
  - `rbac.test.ts` — 15/15 passed
- Community suite count (the CI command over `packages/server/src/__tests__/*.test.ts` and `packages/frontend/src/**/*.test.{ts,tsx}`): **13455** test declarations, under the CI cap **14241**.
- No Prisma migration was added in Phase 283, and `docs/MIGRATION_AUDIT.md` is unchanged by this phase.

`pnpm check:docs` is green after the final edit.

## 6. Open findings

None. All 19 v0.41 endpoints are inventoried with their guard class, middleware/handler marker, license class and negative-test evidence, and no enforcement gap is open.
