<!-- generated-by: gsd-doc-writer -->
# Admin Guide

This guide covers administration tasks in Simmetric Chat: user management, roles, permissions, license configuration, and feature gating. Most admin tasks are accessible from the Settings page, which is visible only to users with the appropriate menu section and permission set.

Before making changes to roles or licenses, ensure you have a backup of the database. Misconfigured permissions can lock legitimate users out of critical features.

---

## RBAC Overview

Simmetric Chat uses Role-Based Access Control with four built-in roles:

- **Admin** — all 49 permissions + all 16 menu sections
- **User** — limited permissions (`workspace:read`, `chat:read/write`, `document:read/write`, `archive:read`, `provider:read`, `project:create`, `workspace:create`, `memory:read/write`, `skill:create`, `skill:read`, `skill:write`, `skill:delete`, `widget:manage`, `webstudio:read`, `webstudio:write`, `image:generate`) + menu sections: `dashboard`, `chat`, `documents`, `knowledgeBase`, `workspaces`, `widget`, `uploads`, `skills`, `webStudio`
- **Utente Cloud** — least-privilege cloud landing role: `workspace:read`, `chat:read/write`, `document:read/write`, `archive:read`, `provider:read`, `memory:read/write`, `skill:read` + menu sections: `dashboard`, `chat`, `knowledgeBase`, `documents`, `widget`
- **Web Agency** — delegation-capable role for managing its own sub-users: `workspace:read/write`, `chat:read/write`, `document:read/write`, `archive:read/write`, `provider:read`, `project:create`, `workspace:create`, `memory:read/write`, `skill:create/read/write/delete`, `agency:users:manage`, `eventlog:read`, `analytics:read`, `webstudio:read/write`, `image:generate` + menu sections: `dashboard`, `chat`, `documents`, `knowledgeBase`, `workspaces`, `projects`, `widget`, `uploads`, `skills`, `settings`, `eventLog`, `analytics`, `webStudio`

The table below is a representative subset of the permission set; the canonical list of all 49 permissions is defined in `PERMISSION_NAMES` in `packages/shared/src/constants/permissions.ts` (it also covers chat, archive, backup, memory, filters, skills, DLP, MCP, connectors, plugins, agency, per-user costs, event log, analytics, widget, privacy ledger, Web Studio, and image generation):

| Category | Permissions |
|----------|-------------|
| Users | `admin:users` |
| Roles | `admin:roles` |
| Settings | `admin:settings` |
| Workspaces | `workspace:read`, `workspace:write`, `workspace:delete` |
| Projects | `project:create`, `project:read`, `project:write`, `project:delete` |
| Documents | `document:read`, `document:write`, `document:delete` |

IDOR prevention is enforced via `requireProjectAccess` and `requireWorkspaceAccess` middleware on every relevant route, ensuring users can only access resources they own or have been explicitly granted access to. The middleware checks the authenticated user's ID against project and workspace ownership or access grants before allowing the request to proceed.

---

## Role Management

Create custom roles in Settings → Roles & Permissions. Assign any subset of the 49 permissions and map menu sections (`dashboard`, `chat`, `documents`, `knowledgeBase`, `workspaces`, `projects`, `marketplace`, `mcpConnections`, `eventLog`, `analytics`, `widget`, `settings`, `uploads`, `skills`, `plugins`, `webStudio`) to control what sidebar items a user sees.

Role deletion is available only for non-default roles. The four seeded roles are `admin`, `user`, and `Utente Cloud` (all `isDefault: true`, so they cannot be deleted) plus `Web Agency` (`isDefault: false`). Default roles' permissions and menu sections can still be updated. When editing a role, permissions and menu sections are updated by two separate endpoints — `PUT /api/roles/:roleId` replaces the permission set (`deleteMany` followed by `createMany`, not wrapped in a transaction) and `PUT /api/roles/:roleId/menu-sections` replaces the menu-section mapping — so the two are not saved atomically together. Validation ensures that every assigned permission exists in the canonical permission set and that menu sections are from the allowed enum values.

Role assignment is performed via `POST /api/roles/assign` with a user ID and role ID. Revocation uses `POST /api/roles/revoke`. A user can hold multiple roles; their effective permissions and menu sections are the union across all assigned roles.

---

## User Administration

Admins can list all users and create new accounts manually. The user list shows account creation dates and assigned roles. `ALLOW_REGISTRATION` is resolved by one shared resolver across `POST /api/auth/register`, `GET /api/auth/auth-config` and the **Settings → Mail e registrazione** panel: environment presence (`true` / `false` / empty, parsed by `envBoolean`) wins over the global `SystemConfig` toggle, which wins over the shared default `false`. When the env var is present the panel shows the env gate (no switch); removing it from the deployment exposes the switch. Existing installations keep their stored row — no backfill or migration is performed (D-02). `docker/Dockerfile`, `.env.example` and `templates/compose/simmetric-chat.yaml` pin the literal `ALLOW_REGISTRATION=false`, while `docker/docker-compose.yml` and `docker/docker-compose.coolify.yml` default through `${ALLOW_REGISTRATION:-false}` (remove that line to use the UI switch).

After creating a user, assign roles via the role assignment interface. A user can hold multiple roles; their effective permissions and menu sections are the union across all assigned roles. Role assignment uses an upsert pattern to prevent duplicate role bindings.

Password resets can be performed by an admin, who sets a new password for a user via `POST /api/auth/admin-reset-password` (new password must be at least 8 characters). An email-based self-service flow also exists: `POST /api/auth/forgot-password`, gated by the `AUTH_RESET_VIA_EMAIL` policy setting (default `""`, which makes the route answer 404 — the surface is absent, not merely disabled), and `POST /api/auth/reset-password`, which has no policy gate and answers 400 for an invalid, expired, or already-used token. When enabled, a reset link is emailed through `mailService`; per `packages/server/src/config/env.ts`, SMTP is configured for password-reset and backup failure notifications.

---

## License Management

Two tiers: **Community** (default) and **Enterprise**.

Enterprise licenses are JWTs signed with **RS256** (asymmetric). The vendor signs each license with a private key that never leaves their tooling; the matching **public key is embedded in the server source** (`packages/server/src/services/license-public-key.ts`), so customer instances verify licenses out of the box with **no secret env config**. To unlock Enterprise, set only `LICENSE_KEY` (the JWT issued by the vendor). There is intentionally no env override: key rotation is done by replacing the embedded PEM in the source and redeploying. If the license expires during runtime, the platform gracefully degrades to Community tier automatically — no restart required.

**Feature flags** (boolean): SSO (`sso_enabled`), immutable audit logs (`audit_log_immutable`), white-label branding (`white_label`), widget system (`widget_enabled`), backup system (`backup_enabled`), widget credits editing (`widget_credits_editing`), SaaS pricing markup (`saas_pricing_markup`), Web Studio (`web_studio_enabled`), and image generation (`image_generation`, enabled by default in Community). Webhooks and push notifications are commodity flags removed from `FEATURE_FLAGS` and are always-ON in Community builds; `custom_agents` is a numeric limit (Community default 3, Enterprise unlimited), not a boolean flag.

**Numeric limits:** `max_workspaces` (default 3), `max_projects` (default 3), `max_users` (default 5), `max_widgets` (default 1), `max_backup_destinations` (default 1), `max_skills` (default 3). Enterprise defaults set all features enabled and limits to Infinity. White-label branding is enforced at the settings level: `BRANDING_*` keys are rejected when the `white_label` feature flag is false.

For security, never include example license keys, JWT secrets, or real admin credentials in documentation. Use placeholders such as `LICENSE_KEY=your-jwt-here` when sharing configuration examples. Always rotate secrets promptly if they are ever exposed.

### Runtime license paste (no .env — Phase 221)

The instance license can also be injected at RUNTIME, without touching the
`.env` file and without a restart: **Settings → Security → License** (admin
only, `admin:settings`) pastes the vendor-issued RS256 JWT. The key is
verified probe-first (a rejected key is never stored), stored ONLY as
AES-256-GCM ciphertext (SystemConfig key `INSTANCE_LICENSE` — the
`SMTP_PASS` write-seam discipline: the plaintext and its ciphertext never
ride ANY response), and applied to the running instance via the same
resolver the boot step runs.

Source precedence — identical at boot and at runtime:

1. **Stored key** (`INSTANCE_LICENSE` slot — `source: "slot"`)
2. **Verified plugin row** (a platform-mode marketplace plugin install with a
   verified enterprise-tier license — `source: "plugin"`)
3. **ENV `LICENSE_KEY`** (`source: "env")
4. **Community** (nothing valid anywhere — `source: "community")

Programmatic equivalents: `PUT /api/license/instance` (`{ licenseKey }` —
`200 { licenseStatus: "verified", tier, licensee, expiresAt }`; rejects are
`400 { error, reason }` with the closed reason `invalid` / `expired` /
`plugin_bound` / `community_tier`), `DELETE /api/license/instance` (clears
the paste — the instance reverts to what the NEXT BOOT would derive, with
boot/runtime parity), and `GET /api/license/instance` (the metadata-only
status surface). The bulk settings channel (`PUT /api/system/settings`)
rejects the key — the paste route is its sole write path.

Notes: a paste must be UNCLAIMED (`plugin`-bound keys act only as that
plugin's license — the instance slot rejects them with `plugin_bound`), and
only an ENTERPRISE-tier key can be stored (a community paste would silently
downgrade over a valid env key — rejected with `community_tier`). Clearing
the paste or its mid-runtime expiry degrades gracefully to the next source
in the chain — symmetric to the env-expiry degradation.

### license:check CLI (LIC-03)

Run `pnpm license:check` from the repo root (or `pnpm --filter server license:check` inside `packages/server`) to verify the configured license without starting the server. It reuses the same verifier as server startup, so the verdict always matches runtime behavior. Add `-- --json` to emit a machine-readable single-line JSON object (`{ tier, expiresAt, reason, exitCode }`) instead of the human-readable verdict.

Exit codes (scriptable for CI/monitoring):

- `0` — valid Enterprise key **or** Community-entitled state (a missing `LICENSE_KEY` is the normal Community state)
- `1` — token-doesn't-entitle: the key exists but fails verification (`expired`, `bad-signature`, `malformed`, `schema-mismatch`)
- `2` — environment/config error (`.env` could not be loaded)

The command never prints the license key, the secret, or the decoded JWT payload — only the tier, expiry, and closed reason. <!-- VERIFY: code currently prints verdict.payload.sub (the licensee, one claim from the decoded JWT payload) in the human-readable success line alongside the tier and expiry (suspect code defect, docs fact-check 2026-11-20) -->

---

## Feature Gating

Server middleware `requireFeature(flag)` returns HTTP 402 for boolean features that are disabled in the current tier. The response includes `{ error, feature, tier }` so clients can identify which feature is blocked. `requireFeatureLimit(flag, model)` returns HTTP 402 when the current count meets or exceeds the limit, with optional `limit` and `current` fields in the response.

On the frontend, `useLicenseFeature()` and `useLicenseTier()` (TanStack Query hooks in `src/queries/use-license-feature.ts`) read the flags and tier from `GET /license/info`, and `useLicenseGate()` (`src/hooks/use-license-gate.ts`) turns a flag into a tri-state gate (`on`/`off`/`loading`/`unknown`/`error`) that disables writes only on an explicit `off`. The `LicenseFeatureNotice` component (`src/components/settings/license-feature-notice.tsx`) renders the locked, unknown, and error states for enterprise-gated settings sections. The instance-license surface uses `useInstanceLicense()`, `useSetInstanceLicense()`, and `useClearInstanceLicense()` in `src/queries/use-license.ts`, cached by the query client — there is no separate license store. On the frontend, the gate fails open on `unknown`/`error` — only an explicit `off` disables writes; server-side gates do not fail open on database errors (`isFeatureEnabled()` returns `false` for an absent flag, `getFeatureLimit()` returns `0`, and license-resolution DB errors fall back to the remaining source chain rather than keeping flags enabled).

---

## Admin-Only and Permission-Gated Features

Access to these capabilities is controlled by the relevant permission set and menu section, not by the admin role alone. Only MCP Connections and System Settings are restricted to the admin role (`admin:settings`, the `isAdmin()` semantic); the other capabilities below are permission-gated and are also held by non-admin roles.

- **MCP Connections (admin-only)** — Top-level `/mcp-connections` page (menu section `mcpConnections`, held only by the admin role; the old `/settings/connessioni-mcp` address redirects there): add, test, and manage external MCP tool servers that extend agent capabilities. Each connection specifies a URL and transport type (`sse` or `streamable-http`; stdio is not supported), plus optional request headers. The MCP router is `requireAdmin` at the router level; OAuth start/revoke additionally requires `mcp:oauth:manage`.
- **Widget Management (permission-gated)** — Top-level `/widgets` route (`/widgets/new`, `/widgets/:widgetId/edit`): full CRUD for embeddable widgets, including branding, workspace whitelist, and CORS origin configuration. Gated by `widget:manage` plus the `widget` menu section, both held by the default user role; only the widget cost-attribution panel in Settings (`spese-widget`) is admin-only (`admin:settings`). Widget creation is gated by `widget_enabled` and `max_widgets`.
- **Analytics Dashboard (permission-gated)** — Token usage, model breakdown, and top-user reports for monitoring platform consumption. Gated by `analytics:read` plus the `analytics` menu section; the non-admin Web Agency role holds both for reports scoped to itself and its sub-users.
- **Event Logs (permission-gated)** — Immutable audit trail of platform actions with webhook auto-dispatch. Gated by `eventlog:read` plus the `eventLog` menu section; the non-admin Web Agency role holds both for events scoped to itself and its sub-users.
- **System Settings (admin-only)** — Runtime configuration with read-only enforcement for infrastructure keys such as JWT_SECRET, DATABASE_URL, and server ports. Settings are resolved with priority: DB setting > ENV > Default for editable keys; ENV > Default for always-read-only keys. The settings API always returns 200 with `{ updated, rejected }` so partial updates are visible immediately.
