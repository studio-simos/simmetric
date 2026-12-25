# RBAC Audit (v0.41 milestone)

**Audited:** 2026-12-25
**Range:** v0.40.0..HEAD
**New endpoints:** 19 · **Open findings:** 0

## 2. New endpoints

| # | Method | Full path | File | Guard class | Middleware / marker | License | Expected denial | Evidence |
|---|--------|-----------|------|-------------|---------------------|---------|-----------------|----------|
| 1 | GET | `/api/workspaces/:workspaceId/chats/search` | `routes/chatSearch.ts` | `handler-access` | router `authMiddleware` + `tenantContextMiddleware`; handler `resolveAccessContext` + `resolveChatWorkspaceRole` + `chatAccessWhere` | `none` | 404 `Workspace not found` (non-enumerating); 401 unauthenticated | `chatSearch.routes.test.ts` — `returns the non-enumerating 404 when role is null and visible chat count is 0` [404]; `returns 401 without an Authorization header` [401] |
