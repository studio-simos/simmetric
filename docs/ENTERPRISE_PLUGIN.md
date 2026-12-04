# Enterprise Plugin

This document describes the Simmetric Chat enterprise plugin architecture: the plugin model, the `PluginContext` contract, the extraction history (Phases 140–148), the air-gap install runbook, the tarball delivery model, and the license JWT shape.

The enterprise package is a **separate private repo** (`simmetric-enterprise/`), not published to the public registry. The community repo declares it only as a local `link:../simmetric-enterprise` dependency — in the root `package.json` and in the `pnpm-workspace.yaml` overrides (the server also declares it as an optional peer dependency). The community repo loads it at boot via `require.resolve("@simmetric-chat/enterprise")`; that resolution is the only runtime seam, and no community source imports it. When the package is absent, the server runs in community mode (graceful degradation). When present but broken, the server fails LOUD (`process.exit(1)` — never silently degrade a paying customer).

## 1. The plugin model

The enterprise package (`@simmetric-chat/enterprise`) is shipped as a private, source-isolated package separate from the community monorepo for three reasons:

- **IP isolation** — enterprise source code lives in a private repo; the community repo never imports it. The runtime seam is the two-step `require.resolve`: `packages/server/src/services/enterpriseLoader.ts` declares the specifier (`specifier: "@simmetric-chat/enterprise"`) and `packages/server/src/services/pluginLoaderCore.ts` executes `require.resolve(specifier)`; `packages/server/src/services/pluginManagerService.ts` also names the package in its native-wins probe list (detection only — it never loads the plugin). This keeps enterprise IP out of the public/community distribution.
- **Air-gap compatibility** — the enterprise package is delivered as a tarball (no `npm install`, no phone-home). The customer extracts it into the server's `node_modules`. See § Air-gap install runbook below.
- **Single-package contract** — exactly one enterprise package is supported. There is no marketplace of competing enterprise plugins. Third-party plugin loading is a separate, already-shipped mechanism (managed CJS packages — see `docs/PLUGINS.md` and §4b), not a second enterprise package. The `PluginContext` contract (`packages/shared/src/schemas/plugin.schema.ts`) is the single integration surface.

The enterprise package provides five feature areas:

- **SSO** (SAML + OIDC + SCIM 2.0) — 
- **Audit log** (immutable `event_logs` table + insert-only DB role) — 
- **White-label branding** (config-key validator pattern) — 
- **Backup** (destinations + scheduler + local/S3 providers) — 
- **DLP** (`dlp` module in the plugin manifest — the org-scoped DLP unmask history surface; the community repo keeps the masking pipeline in `packages/server/src/filters/`) — 

The enterprise package imports ONLY `@simmetric-chat/shared` (Zod schemas, constants, types). It never imports from `packages/server`, `packages/frontend`, `packages/collector`, or `packages/widget`. Core-owned capabilities (auth, crypto) are delegated to the plugin via `ctx.generateToken`, `ctx.encrypt`, and `ctx.decrypt` (see § PluginContext contract).

### License boundary (AGPL-3.0 §7)

The community build's root `NOTICE` carries an additional permission under
AGPL-3.0 §7: loading a proprietary plugin through the `PluginContext` seam
(and the `require.resolve()` → `require()` loader) does not make it a Covered
Work under AGPL-3.0 and does not impose AGPL-3.0 obligations on it. Each
plugin remains licensed solely under its own `LICENSE_EE.md`.
`@simmetric-chat/shared` is dual-licensed — AGPL for the community build,
`LicenseRef-Simmetric-Commercial` for the plugins. The commercial grant rests
on the copyright holder's sole authorship of both sides; it is not a claim
that the plugin is mechanically a separate program (it loads in-process and
shares the host context).

## 2. The PluginContext contract

The `PluginContext` interface is defined in `packages/shared/src/schemas/plugin.schema.ts` (a shared-kernel file — zero runtime deps beyond `zod`). The `ctx` object is built by `buildPluginContext` in `packages/server/src/services/pluginLoaderCore.ts`; `packages/server/src/services/enterpriseLoader.ts` is the thin facade that wires it through `createPluginLoader` and passes the context to `plugin.register(ctx)` at boot.

| Property / method | Signature | Purpose |
|-------------------|-----------|---------|
| `app` | `MinimalExpressApp` | Structural subset of `express.Express` — mount routers via `mountProtected`/`mountPublic`. The enterprise package casts to the full `Express` type at its own boundary. |
| `prisma` | `MinimalPrismaClient` | Structural subset of `@prisma/client`'s `PrismaClient` — avoids importing Prisma into the shared kernel. The real singleton (from `packages/server/src/utils/prisma.ts`) is cast through `unknown` to satisfy the index signature. Never `new PrismaClient()`. |
| `logger` | `MinimalLogger` | Server winston logger shape — `info`, `warn`, `error`, `debug` with optional meta object. Mirrors `packages/server/src/utils/logger.ts`. |
| `env` | `Record<string, unknown>` | Parsed + validated env config from `getEnv()` (Zod-validated in `packages/server/src/config/env.ts`). Env vars override DB settings on boot. |
| `licenseInfo` | `LicenseInfo` | Resolved license info (Community or Enterprise) — read at boot, reflects the current tier. The enterprise plugin loads AFTER `initLicense()` so this reflects the validated JWT. |
| `mountProtected` | `(router) => void` \| `(path, router) => void` | Mount router at `/api/enterprise` (default, backward-compatible with health route) or explicit `path`. The loader applies the community `authMiddleware` BEFORE the plugin's router — core owns auth, plugin owns the handler. Missing `Authorization` → 401. |
| `mountPublic` | `(router) => void` \| `(path, router) => void` | Mount router WITHOUT `authMiddleware` — for IdP-initiated callbacks (`/api/auth` SAML/OIDC) + SCIM (`/scim/v2`, applies its own `scimAuth` Bearer token). Default path standardized to `/api/enterprise` ( Finding 1 fix). |
| `registerScheduler` | `(name, {start, stop}) => void` | `start()` called immediately at boot (after `prisma.$connect`); `stop()` called during graceful shutdown (5s per-teardown cap via `Promise.race`). |
| `onShutdown` | `(fn) => void` | Teardown callback invoked during graceful shutdown BEFORE `prisma.$disconnect()` (5s per-callback cap). |
| `registerAuditLogWriter` | `(fn: (event) => Promise<void>) => void` | : injects the enterprise audit writer into the community `logEvent()` shim. The shim holds a module-level delegate set by this hook — it never imports the enterprise package. Same IoC shape as `mountProtected`. |
| `registerConfigKeyValidator` | `(fn: ConfigKeyValidator) => void` | : injects a config-key validator into the community `updateSettings()` loop (e.g. the branding validator rejects non-Enterprise `BRANDING_*` keys). Same IoC pattern as `registerAuditLogWriter`. |
| `auditLog` | `AuditLog` | : typed `AuditLog` contract for enterprise-internal routes (the `eventLogService.ts` reader). Set by `register(ctx)`; placeholder (`undefined as unknown as AuditLog`) until then. The community `logEvent()` shim does NOT use this — it delegates via `registerAuditLogWriter`. |
| `overrideFeatureLimit` | `(flag: string, value: number) => void` | : real resolver — raises a numeric limit (e.g. `max_workspaces` to `Infinity`). Forwards to `licenseService.setLimitOverride`. Reactive revocation: `clearLimitOverrides()` runs at the START of `initLicense()` and in `getLicenseInfo()`'s runtime-expiry branch, so a Community JWT loaded after an Enterprise one cannot inherit `Infinity` overrides. |
| `generateToken` | `(userId: string) => string` | : core-owned auth delegated — issue a JWT for a user. SSO callback routes need this after a successful IdP callback (the enterprise package cannot import the community `authService`). Uses `require()` to avoid circular-import risk. |
| `encrypt` | `(plaintext: string) => string` | : AES-256-GCM encryption (core-owned crypto delegated). The enterprise `saveSsoConfig` encrypts the client secret before storage via `ctx.encrypt` — same crypto as the community (`packages/server/src/services/encryptionService.ts`, T-113-01-01). |
| `decrypt` | `(ciphertext: string) => string` | : AES-256-GCM decryption (core-owned crypto delegated). Enterprise SSO routes/services decrypt `SsoConfig.clientSecretEncrypted` before sending it to the IdP via `ctx.decrypt`. |
| `registerChatConnectorAdapter` | `(platform: string, adapter: unknown) => void` | Extension seam reserved for third-party plugins that add a chat platform (Phase 247 D-13). No in-tree consumer: the four community adapters register through the explicit `initConnectors()` boot call. Registrations land in the community Map-backed registry, which is fail-closed for any unregistered platform. |
| `handleChatConnectorInbound` | `(connector: unknown, message: unknown) => Promise<void>` | Extension seam for third-party plugins whose inbound transport is WS/push-only (Phase 247 D-13). No in-tree consumer today — the community Discord gateway calls the messageRouter directly. Delivery rides the same pipeline (session resolution, dedup, rate limit, agent turn) as the community `handleIncomingMessage`. |
| `registerFrontendModule?` | `(entry: FrontendModuleEntry) => () => void` | OPTIONAL (plugin UI seam, §2b): declare one UI unit; the disposer removes exactly that entry. |
| `mountPluginAssets?` | `(pathPrefix: string, dir: string) => void` | OPTIONAL (plugin UI seam, §2b): serve a built asset directory under `/api/plugin-assets/<namespace>`. |

The contract also defines `EnterprisePlugin` (the default export shape the enterprise package must export): `apiVersion: 1` (literal — the loader rejects mismatches with `process.exit(1)`, D-03), optional `name`/`version`, and `register(ctx): void | Promise<void>`.

### 2b. Plugin UI delivery seam (`frontend` modules)

A plugin can put UI on the screen without shipping panel code in the AGPL tree. The seam is **additive and optional**: nothing below is required, and `acceptedApiVersions` (the per-loader acceptance lists) and the shared `API_VERSION` do not move.

Two optional `PluginContext` members:

| Member | Signature | Purpose |
|---|---|---|
| `registerFrontendModule` | `(entry: FrontendModuleEntry) => () => void` | Declares one UI unit for this plugin and returns a disposer that removes exactly that entry (same IoC shape as `onShutdown`). Duplicate `id` within one plugin replaces the previous entry; across plugins the first loader wins with a warn. |
| `mountPluginAssets` | `(pathPrefix: string, dir: string) => void` | Registers a static directory under `/api/plugin-assets/<plugin-namespace>`. The prefix is validated (no `..`, no `//`, no trailing slash); the directory is resolved and must exist. |

**Manifest shape.** The existing modules response gains an OPTIONAL block:

```json
{
  "modules": ["..."],
  "frontend": {
    "seamVersion": 1,
    "assetsBase": "/api/plugin-assets",
    "modules": [
      {
        "id": "pricing",
        "pluginId": "sibling-plugin",
        "slot": "settings.section",
        "slotParent": "providers",
        "moduleUrl": "/api/plugin-assets/sibling-plugin/pricing.js",
        "labelKey": "settings.tabs.advanced",
        "labels": { "en": "Pricing", "it": "Prezzi" },
        "icon": "credit-card",
        "routePath": "/plugin/pricing",
        "permission": "admin:settings",
        "feature": "saas_pricing_markup",
        "order": 10
      }
    ]
  }
}
```

Slots: `settings.section`, `settings.subsection`, `app.route` (requires a root-relative `routePath`), `chat.toolbar`, `widget.form.section`, `chat.message.below`, `admin.nav` (a menu-only link — label + icon + `routePath`; the core never imports its chunk for navigation). Entries are ordered by `order` ascending with an `id` tie-break.

**Filtering is server-side and per request.** The core drops an entry whose `permission` the caller lacks (`isAdmin` passes everything, otherwise the effective permission set must contain it), whose `feature` is disabled for the current license, or whose `moduleUrl` is not root-relative and under a registered same-origin prefix (logged). When nothing survives — or no plugin registered UI — the `frontend` key is **absent**: the community response is byte-identical. The manifest is a render hint; the asset route enforces its own credential, so no client check is the only gate.

**Assets are same-origin and authenticated.** A browser's native `import()` cannot send an `Authorization` header, so the authenticated manifest response also mints a signed, HttpOnly, `SameSite=Strict` cookie scoped to `Path=/api/plugin-assets` with the session expiry. `Secure` is added only when the request itself arrived over TLS (`req.secure`, so a TLS-fronted deployment with `trust proxy` configured gets it while a LAN / plain-HTTP / air-gapped deployment keeps working). The cookie payload's `u` field is informational, NOT an authorization input: the route authorizes on the signature + expiry (or a Bearer principal), since plugin assets are instance-global code. The asset route accepts that cookie OR the Bearer `authMiddleware` fallback (no credential → 401), serves only files under the registered directory (decoded `..`/NUL rejected with 404; malformed encoding 400; dotfiles denied), and emits only `Cache-Control: private, max-age=300` + `X-Content-Type-Options: nosniff`. A token never travels in a query string.

**Failure degrades to absence.** An unknown `seamVersion` makes the client ignore the whole block; an unknown slot drops only that entry; a rejected dynamic import (or a module without a default export) removes the entry from its slot and renders nothing — never a blank panel or a crash. The import is cached per URL for the session.

**Teardown.** `shutdown()` drains the owning loader's frontend registrations and asset mounts alongside schedulers, shutdown callbacks and upgrade routes. An entry disposed before the response is served is never sent.

**Versioning policy.** Additive OPTIONAL members do not bump any acceptance list. The web-studio loader keeps `acceptedApiVersions: [3]` and the shared `API_VERSION` stays `2` (the SaaS gate). A future REQUIRED member or changed semantics bumps the per-loader acceptance list explicitly.

## 3. Extraction history

The enterprise plugin architecture was built across 9 phases (the v1.1 milestone). One paragraph per phase:

- **EPA-01** — Established the plugin architecture: the `PluginContext` contract, the `EnterprisePlugin` interface, the `apiVersion` runtime check (the shared constant is `API_VERSION = 2`; `enterpriseLoader` accepts the hardcoded list `[1]` and exits on mismatch), the two-step `require.resolve` → `require` loader (D-05 — never collapse, that's fail-open), the community no-op path (D-06 — info-level "Community build"), and the fail-loud register-throws policy (D-07 — `process.exit(1)`, never silently degrade). `overrideFeatureLimit` shipped as a throwing stub ("not wired until ").
- **** — The migration verdict: the community repo is the canonical migration record. The four enterprise migrations (`20260816000001_enterprise_add_sso_models`, `20260818000001_enterprise_add_event_log_model`, `20260818000002_enterprise_event_logs_insert_only_grant`, `20260818000003_enterprise_add_backup_models`) were flattened into the single additive `00000000000000_init` baseline, so `docs/MIGRATION_AUDIT.md` lists only the 63 current migration directories and contains no `enterprise_`-prefixed rows.
- **** — Added the `/api/enterprise` health route. The `mountProtected`/`mountPublic` shims hardcoded `/api/enterprise` as the single prefix (this became the Finding 1 bug in — SSO routes needed their original paths).
- ** (EPA-03 — SSO extraction)** — Extracted SAML + OIDC + SCIM into the enterprise package. Finding 1: the hardcoded `/api/enterprise` prefix broke SSO callback URLs (`/api/sso/*`, `/api/auth/*`, `/scim/v2/*`) — fixed by adding the path-arg overload to `mountProtected`/`mountPublic`. Added `ctx.generateToken`, `ctx.encrypt`, `ctx.decrypt` (core-owned auth/crypto delegated — the enterprise package can only import `@simmetric-chat/shared`).
- ** (EPA-04 — audit log extraction)** — Extracted the audit log into the enterprise package. Replaced the `auditLog(event: unknown)` throwing stub with the typed `AuditLog` contract + the `registerAuditLogWriter(fn)` IoC hook — the community `logEvent()` shim holds a module-level delegate set by this hook and never imports the enterprise package. The enterprise audit writer uses the `simmetric_audit_writer` DB role with INSERT-only grants.
- ** (EPA-05 — white-label extraction)** — Extracted white-label branding config. Added `registerConfigKeyValidator(fn)` — the branding validator rejects non-Enterprise `BRANDING_*` keys via the community `updateSettings()` loop. Same IoC pattern as `registerAuditLogWriter` ( D-11). Pitfall 1: alias import (`addConfigKeyValidator`) to avoid the name collision between the `ctx.registerConfigKeyValidator` method and the community `registerConfigKeyValidator` export.
- ** (EPA-06 — backup extraction)** — Extracted backup destinations + scheduler + local/S3 providers. Added the 5s per-teardown `Promise.race` cap in `shutdownEnterprisePlugin` (D-03 — SC-2) so one hanging teardown cannot consume the whole 5s outer shutdown budget. Originally added the `GSD_TEST_MOCK_PLUGIN` env var for subprocess-aware test mocking (Open Question 4); that production-code seam was removed in the dead-code sweep (PUB-02) in favor of a `tsx -r` bootstrap fixture that overrides `__pluginResolver` in the child process.
- ** (EPA-07 — license override + frontend conditional loading)** — Replaced the `overrideFeatureLimit` throwing stub with the real resolver — forwards to `licenseService.setLimitOverride`. Reactive revocation: `clearLimitOverrides()` runs at the START of `initLicense()` (D-02 — Pitfall 3) and in `getLicenseInfo()`'s runtime-expiry branch (SC-1), so a Community JWT loaded after an Enterprise one cannot inherit `Infinity` overrides. Frontend conditional loading: the frontend reads `licenseInfo.tier` and hides enterprise-only UI when Community. Signature byte-identical to D-02 — no shared version bump .
- ** (EPA-12 — tests/docs/env alignment)** — The v1.1 ship gate: plugin auth boundary test (SC-1 — every `mountProtected` route returns 401 without `Authorization`), air-gap CI profile (SC-2 — grep gate on `packages/server/src/services/licenseService.ts` for HTTP-call primitives), plugin absent/present test matrix (SC-3 — community suite green with plugin absent, ≤15% test-count growth cap), this docs/env alignment (SC-4), and the `custom_agents` verdict (SC-5 — numeric limit, config-only).

## 4. Air-gap install runbook

The enterprise package is delivered as a tarball — no npm install, no phone-home, no telemetry. Step-by-step:

1. **Build the enterprise package** (on the vendor side or a build host):
```bash
cd simmetric-enterprise
pnpm build # produces dist/
```

2. **Create the tarball**:
```bash
tar czf enterprise.tgz -C dist .
```
This captures the compiled JS + any assets in `dist/` (the enterprise Prisma schema is not in the tarball — it lives in the community repo at `packages/server/prisma/schema-enterprise.prisma`).

3. **Transfer the tarball to the customer server** (USB, scp, signed artifact — air-gap means no `npm install`).

4. **Extract into the server's `node_modules`**:
```bash
mkdir -p packages/server/node_modules/@simmetric-chat/enterprise/
tar xzf enterprise.tgz -C packages/server/node_modules/@simmetric-chat/enterprise/
```
The loader's `require.resolve("@simmetric-chat/enterprise")` finds the package here. No `npm install` needed — the `require.resolve` walks `node_modules` and resolves the `package.json` `main`/`exports` field.

5. **Set `LICENSE_KEY` in the root `.env`**:
```bash
LICENSE_KEY=eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.... # the RS256 JWT
```
The license service validates the JWT against the public key embedded in `packages/server/src/services/license-public-key.ts`. No outbound HTTP — the public key is in the server source, the JWT carries all feature flags.

6. **Restart the server**:
```bash
pnpm --filter server start
# or, in Docker: docker compose restart server
```
On boot: `prisma.$connect()` → `initLicense()` (validates the JWT, builds `tierFeatures`) → `loadEnterprisePlugin(app)` (calls `register(ctx)` which mounts routes, registers schedulers, calls `overrideFeatureLimit`) → routes live.

7. **Verify**:
```bash
curl -H "Authorization: Bearer <admin-jwt>" \
http://localhost:3000/api/enterprise/modules
```
Expected: `200 OK` with a JSON manifest of the enterprise modules (`sso`, `audit`, `backup`, `white-label`, `dlp`). A `404` means the plugin didn't load (check `packages/server/node_modules/@simmetric-chat/enterprise/`); a `401` means the request lacks a valid `Authorization` Bearer token. The manifest route is mounted with `mountProtected` (auth only) and has no license/tier gate, so it still returns `200` when `LICENSE_KEY` is missing, invalid, or expired.

### Boot error: Cannot find module './env.schema'

**Symptom** — the server crash-loops at boot right after license init: the loader's fail-loud policy (§1, `process.exit(1)` on register failure) turns one plugin error into a restart loop. The Docker log shows:

```
[enterprise] Plugin registration failed
{"error":"Cannot find module './env.schema'" ...
"requireStack":[…/@simmetric-chat/shared/dist/schemas/index.js]}
```

The throw originates in shared's `schemas/index.js` re-export, invoked inside the enterprise plugin's `register(ctx)`.

**Cause** — the enterprise repo installs `@simmetric-chat/shared` via `file:../simmetric-chat/packages/shared`; pnpm snapshots `file:` packages into `node_modules/.pnpm` and hardlinks only files that already exist, so files **created** in shared after the last `pnpm install` never reach the snapshot. When a community phase adds a new schema file (e.g. the `env.schema.ts` + its `schemas/index` re-export added in ), the snapshot's (hardlinked, updated) `index.js` now requires a module that does not exist on the enterprise side.

**Fix** — refresh the stale snapshot, then rebuild against it:

```bash
cd simmetric-enterprise && pnpm install && pnpm build
```

`pnpm install` re-snapshots the `file:` package (picking up new dist files); `pnpm build` then rebuilds enterprise against the refreshed snapshot. See the enterprise repo's `README.md` ("### 1. Rebuild `@simmetric-chat/shared`") for the full runbook note.

**Check** — the one-liner below must succeed before restarting the server container:

```bash
node -e "require('./node_modules/@simmetric-chat/shared/dist/schemas/index.js')"
```

### Docker volume mount (optional sidecar pattern)

For Docker deployments, the enterprise tarball can be mounted as a read-only volume instead of baked into the image. In `docker/docker-compose.yml`, the `server` service has an active read-only volume mount of the sibling repo:

```yaml
# ─── Enterprise plugin (optional — air-gap tarball delivery) ───
# Extract the enterprise tarball to ./simmetric-enterprise/dist/ on the host,
# then uncomment to mount it into the server container. The loader's
# require.resolve("@simmetric-chat/enterprise") finds it here at boot.
- ../../simmetric-enterprise:/simmetric-enterprise:ro
```

The mount is already active — restart the server container to pick up changes to the enterprise package. The `:ro` flag ensures the container cannot modify the enterprise package (defense in depth).

## 4b. Plugin manager path (managed plugins)

Third-party CJS plugins can also be installed WITHOUT the air-gap tarball: upload
a `.zip` through the **Plugin manager** admin UI (`/plugin`, `plugins:manage`).
The managed loader loads them fail-soft at boot after `loadSaaSPlugin`, with the
per-plugin license gate for `licenseMode: "platform"` rows. The native runbook
above stays the recommended path for the enterprise plugin itself (native
`require.resolve` wins over any managed install of the same slug, and the native
loaders keep the fail-loud contract).

Full contract, packaging rules, license modes and the restart/supervisor
runbook (Docker / Coolify / Tauri caveat): see [docs/PLUGINS.md](PLUGINS.md).

## 5. Tarball delivery model

The enterprise package is shipped as a tarball — NOT via `npm install`. The customer extracts it directly into the server's `node_modules`:

```
packages/server/node_modules/@simmetric-chat/enterprise/
├── package.json # name: @simmetric-chat/enterprise, main: dist/index.js
├── LICENSE_EE.md # the APPLIED license (bundled; the community copy is the master)
├── dist/
│ ├── index.js # the register(ctx) entry
│ ├── services/
│ ├── routes/
│ └── middleware/
└── ...
```

The bundled `LICENSE_EE.md` must be byte-identical to the community master:
`pnpm license:sync` (wired into `pnpm check` here and into the plugin's
`test`/`predeploy`) compares the two copies and fails on drift.

Why tarball (not npm):

- **Air-gap** — customer environments may have no outbound network. `npm install` would fail; the tarball is carried in via USB/scp/signed artifact.
- **IP isolation** — the enterprise package is private. It is NOT published to the public npm registry. The tarball is delivered directly to paying customers.
- **No phone-home** — the license service is read-only + local-validation only. The JWT carries all feature flags; the public key is embedded in `packages/server/src/services/license-public-key.ts`. There is NO outbound HTTP from the license subsystem (verified by the `airgap-grep` CI gate, SC-2 — `rg 'fetch\(|axios|got\(|request\(|http\.get|http\.request|https\.get|https\.request|undici' packages/server/src/services/licenseService.ts` returns zero matches).
- **No telemetry** — the enterprise package does not emit usage data. `DISABLE_TELEMETRY=true` is the default in `.env.example`.

## 6. License JWT shape

The `LICENSE_KEY` env var carries an **RS256 JWT** issued by the vendor's private key. The customer's server validates it against the public key embedded in `packages/server/src/services/license-public-key.ts` — no secret env config needed on the customer side.

### Properties

- **Algorithm:** RS256 (RSA signature with SHA-256). The vendor signs with the private key; the customer's server verifies with the embedded public key.
- **Additive-only flags:** new feature flags can be added to the JWT payload without breaking old JWTs. The `tierFeatures` check uses `key in tierFeatures` — unknown flags are ignored, so an old JWT loaded against a newer server simply lacks the new flags (the server falls back to the community default for unknown flags). This means a customer does NOT need a new JWT when the vendor adds a flag the customer's tier doesn't entitle.
- **No outbound HTTP:** the license service is read-only + local-validation only. The JWT is verified entirely in-process against the embedded public key. There is no license-server phone-home, no revocation API, no telemetry. This is verified by the `airgap-grep` CI gate ( SC-2).
- **Runtime expiry:** `getLicenseInfo()` checks `exp` on every read. If the JWT has expired at runtime, `clearLimitOverrides()` runs (so `Infinity` overrides from the expired Enterprise tier are revoked) and the server falls back to Community tier. A restart with a fresh JWT restores Enterprise.
- **Reactive revocation:** `clearLimitOverrides()` runs at the START of `initLicense()` ( D-02 — Pitfall 3) and in `getLicenseInfo()`'s runtime-expiry branch ( SC-1). This prevents a Community JWT loaded after an Enterprise one from inheriting `Infinity` overrides (e.g. a downgrade from Enterprise to Community must not leave `max_workspaces = Infinity` in effect).

### Verifying the license

```bash
pnpm license:check
# exit 0 = entitled (Enterprise) or Community (no JWT)
# exit 1 = token invalid (bad signature, wrong alg, malformed)
# exit 2 = env error (dotenv load failure / uncaught throw in main())
```

The `licenseService.initLicense()` runs at boot (before `loadEnterprisePlugin`) and builds the `tierFeatures` map from the JWT payload. If `LICENSE_KEY` is unset or the JWT is invalid/expired, the server runs in Community tier (graceful degradation — the enterprise plugin still loads if present, but `overrideFeatureLimit` still applies in Community — it unconditionally forwards to `setLimitOverride`, and `getFeatureLimit()` consults `limitOverrides` first, ahead of the licensed tier — and enterprise routes return 402 for tier-gated features).

## See also

- [INDEX.md](INDEX.md) — documentation hub
- [CONFIGURATION.md](CONFIGURATION.md) — full environment variable reference (including `LICENSE_KEY`)
- [DEPLOYMENT.md](DEPLOYMENT.md) — Docker deployment + air-gap notes
- [MIGRATION_AUDIT.md](MIGRATION_AUDIT.md) — the migration safety audit: 63 current migration directories, all additive (the four enterprise migrations were flattened into the `00000000000000_init` baseline, so no `enterprise_`-prefixed rows remain)
- `packages/shared/src/schemas/plugin.schema.ts` — the `PluginContext` type (canonical contract)
- `packages/server/src/services/pluginLoaderCore.ts` — the shared loader + `buildPluginContext` (the `ctx` implementation); `enterpriseLoader.ts` is the thin facade. The plugin UI seam (§2b: registry, manifest builder, mount decorator) lives here; the asset route is `packages/server/src/routes/pluginAssets.ts`
- `packages/server/src/services/licenseService.ts` — `initLicense()`, `getFeatureLimit()`, `getLicenseInfo()`, `setLimitOverride()`, `clearLimitOverrides()`
- `AGENTS.md` § Private plugin packages — the short-form developer reference