# RBAC Audit (v0.41 milestone)

**Audited:** 2026-12-25
**Range:** v0.40.0..HEAD
**New endpoints:** 19 · **Open findings:** 0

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
| 9 | GET | `/api/documents/:documentId/acl` | `routes/documents.ts` | `permission-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requirePermission("document:read")` | `none` | 403 `Insufficient permissions`; 404 `document_not_found` | `documentAclRoutes.test.ts` — `requires authentication (401 without a token)` [401]; `rejects a caller without document:read with the legacy 403 body` [403] |
| 10 | PUT | `/api/documents/:documentId/acl` | `routes/documents.ts` | `permission-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requirePermission("document:write")` | `none` | 403 `Insufficient permissions`; 404 `document_not_found` | `documentAclRoutes.test.ts` — `requires authentication (401 without a token)` [401]; `rejects a caller without document:write with 403 and writes nothing` [403] |
| 11 | PUT | `/api/system/settings/admin-privacy` | `routes/settings.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `settings.test.ts` — `no token gets 401` [401]; `non-admin gets 403 and nothing is written` [403] |
| 12 | PUT | `/api/system/settings/two-factor-policy` | `routes/settings.ts` | `admin-middleware` | router `authMiddleware`, `tenantContextMiddleware`; `requireAdmin` | `none` | 403 `Admin access required` | `settings.test.ts` — `no token gets 401` [401]; `non-admin gets 403 and nothing is written` [403] |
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
