# AGENTS.md — Simmetric Chat

Local-first, air-gap-capable AI chat workspace with RAG + RBAC + embeddable widget. pnpm + Turborepo monorepo, Node >= 26, pnpm 12.30.1 (pinned via `packageManager` in root `package.json`).

## Repo layout

Seven packages, strict unidirectional deps — `@simmetric-chat/shared` is the ONLY cross-package import:

- `packages/shared` — Zod schemas, constants, types. Zero deps except `zod`. **Must be built** (`pnpm --filter @simmetric-chat/shared build`) for server/collector and their Jest runs (they map `@simmetric-chat/shared` to `shared/dist/index.js`). The frontend aliases shared **source** in vite and vitest and does not need the build; the widget's `jest.config.js` maps to `shared/src/index.ts`, but its vite bundle resolves `@simmetric-chat/shared` through the package exports to `shared/dist/index.js`, so the widget build still needs the shared build (turbo supplies it via `^build`).
- `packages/server` — Express 5 API (port 3000). CJS. Entry `src/index.ts`. Prisma 7 (driver adapter `@prisma/adapter-pg`). **Never `new PrismaClient()`** — import the singleton from `packages/server/src/utils/prisma.ts` (adds `withSoftDelete()`); soft deletes via `deletedAt` are the norm. Server↔collector communicate over HTTP only (shared secret `COLLECTOR_SECRET`), never imports.
- `packages/collector` — parse/chunk/embed pipeline (port 3210). CJS. No ORM/Prisma access, but the pgvector provider (`src/services/pgVectorProvider.ts`) creates a `pg.Pool` and queries Postgres directly; receives jobs via HTTP.
- `packages/frontend` — TanStack Start + Router + Query (React 19) with Nitro `node-server` SSR, port 5173. ESM. Vite 8 + Tailwind CSS 4. `vite dev` is the dev server and `vite preview` serves the production SSR build for E2E; the build artifact is `.output/` (`.output/server/index.mjs` + `.output/public/`), not `dist/`. **No Next.js.** Detailed frontend conventions live in `packages/frontend/AGENTS.md` (state golden rule: REST → TanStack Query, SSE → `fetchEventSource` + `useRef`, UI state → Context; the persisted client stores are `src/lib/chat-store.ts` and `src/lib/settings-store.ts` (Zustand) — there is no `src/stores/`).
- `packages/widget` — embeddable widget service (port 3211). **CJS**; preact bundle via `build:widget` → `dist-widget/` (gitignored). Detailed conventions in `packages/widget/AGENTS.md`; likewise `packages/server/AGENTS.md`, `packages/collector/AGENTS.md`, `packages/shared/AGENTS.md` — read the package file before working in a package.
- `src-tauri/` — Tauri v2 desktop shell: a Rust shell plus bundled Node sidecars, shipped as a `.deb` and an AppImage for Ubuntu 22.04/Debian 12 and Fedora 45. Both hooks run the real commands from the repository root (`build.beforeBuildCommand = pnpm build`, `build.beforeDevCommand` starts the server and collector dev processes), so `pnpm tauri`, `pnpm tauri:dev` and `pnpm tauri:build` build the desktop app. See [docs/TAURI_DESKTOP.md](docs/TAURI_DESKTOP.md).

Module formats differ per package: root + frontend are ESM; server, collector, shared, widget are CJS. Respect each package's tsconfig `module`.

## Private plugin packages

THREE optional private sibling repos (IP isolation + air-gap + single-package contract); `simmetric-enterprise` and `simmetric-saas` are wired via `pnpm-workspace.yaml` overrides as `link:../simmetric-*`, and `simmetric-web-studio` is resolved by its own loader:

- `simmetric-enterprise/` → `@simmetric-chat/enterprise`, loaded by `packages/server/src/services/enterpriseLoader.ts` — SSO, audit log, white-label branding, backup, license-limit overrides.
- `simmetric-saas/` → `@simmetric-chat/saas`, loaded by `packages/server/src/services/saasLoader.ts` — SaaS plugin (Phase 186); same seam pattern, but with an `apiVersion` acceptance check (`pluginLoaderCore.ts`).
- `simmetric-web-studio/` → `@simmetric-chat/web-studio`, loaded by `packages/server/src/services/webstudioLoader.ts` — Web Studio plugin (CORE-02); hardcoded API-v3 acceptance, its own loader registries and a 1 s teardown slice.

All three live in the parent dir (`../simmetric-enterprise`, `../simmetric-saas`, `../simmetric-web-studio`); all import ONLY `@simmetric-chat/shared`; the community repo imports NOTHING from them — the loaders' `require.resolve()` are the ONLY seams. If absent, community mode (graceful degradation — `MODULE_NOT_FOUND` caught, logged at info). A broken install (load throws) is fail-LOUD (`process.exit(1)` — never silently degrade a paying customer). `autoInstallPeers: false` in `pnpm-workspace.yaml` keeps `pnpm install` from hard-failing on the registry when the private packages are absent.

### PluginContext contract

The `ctx` object passed to `register(ctx)` (type at `packages/shared/src/schemas/plugin.schema.ts`):

| Property / method | Purpose |
|-------------------|---------|
| `app` | Express app — mount routers via `mountProtected`/`mountPublic`. |
| `prisma` | Prisma singleton (never `new PrismaClient()` — cast through `unknown` for the index signature). |
| `logger` | Server winston logger (info/warn/error/debug). |
| `env` | Parsed + validated env config (`getEnv()`). |
| `licenseInfo` | Resolved license info (Community or Enterprise) — read at boot, reflects the current tier. |
| `mountProtected(path?, router)` | Mount router at `/api/enterprise` (default) or explicit `path`. Applies `authMiddleware` BEFORE the router — core owns auth, plugin owns the handler. Missing `Authorization` → 401. |
| `mountPublic(path?, router)` | Mount router WITHOUT `authMiddleware` — for IdP-initiated callbacks (SAML/OIDC `/api/auth`) + SCIM (`/scim/v2`, applies its own Bearer token). |
| `registerScheduler(name, {start, stop})` | `start()` called immediately at boot; `stop()` called during graceful shutdown (5s per-teardown cap). |
| `onShutdown(fn)` | Teardown callback invoked before `prisma.$disconnect()` (5s per-callback cap). |
| `registerAuditLogWriter(fn)` | Injects the enterprise audit writer into the community `logEvent()` shim (IoC — the shim never imports enterprise). |
| `registerConfigKeyValidator(fn)` | Injects a config-key validator into `updateSettings()` (e.g. the branding validator rejects non-Enterprise `BRANDING_*` keys). |
| `auditLog` | Typed `AuditLog` contract for enterprise-internal routes (set by `register(ctx)`; placeholder until then). |
| `overrideFeatureLimit(flag, value)` | Raise a numeric limit (e.g. `max_workspaces` to `Infinity`). Reactive revocation: `clearLimitOverrides()` runs at the start of `initLicense()`. |
| `generateToken(userId)` | Issue a JWT for a user (core-owned auth delegated — SSO callback routes need this). |
| `encrypt(plaintext)` / `decrypt(ciphertext)` | AES-256-GCM crypto (core-owned, delegated — enterprise SSO needs to encrypt/decrypt `SsoConfig.clientSecretEncrypted`). |

### Air-gap install runbook

1. Build the enterprise package: `cd simmetric-enterprise && pnpm build` (produces `dist/`).
2. Tarball: `tar czf enterprise.tgz -C dist .`.
3. On the customer server, extract to `packages/server/node_modules/@simmetric-chat/enterprise/`.
4. Set `LICENSE_KEY` in the root `.env` (the RS256 JWT — see "License JWT shape" in `docs/ENTERPRISE_PLUGIN.md`).
5. Restart the server — the loader finds the package via `require.resolve()` and the license service validates the JWT.
6. Verify: `curl -H "Authorization: Bearer <admin-jwt>" http://localhost:3000/api/enterprise/modules` → 200 with the module manifest.

No npm install, no phone-home, no telemetry. The license service is read-only + local-validation only (verified by the airgap-grep CI gate).

### Boot order

`prisma.$connect()` → `initLicense()` (validates JWT, builds `tierFeatures`) → `loadEnterprisePlugin(app)` → `loadSaaSPlugin(app)` → `loadWebStudioPlugin(app)` → `loadManagedPlugins(app)` (each plugin calls `register(ctx)` which mounts routes, registers schedulers, calls `overrideFeatureLimit`; managed plugins are user-installed packages, not sibling repos) → routes live.

The plugins load AFTER the license is validated so `ctx.licenseInfo` reflects the current tier. Enforced by `packages/server/src/__tests__/bootOrder.test.ts`. See `packages/server/src/index.ts` for the boot sequence.

## Two-repo topology (public = primary)

- **⬅ HART RULE — AGENTI NON FANNO MAI `git push`.** Nessuna eccezione, nessun commit "già sincronizzato comunque", nessun push di docs/planning: commit SOLO LOCALI è il contratto di default. La pubblicazione (push su qualsiasi remote) è SEMPRE un gesto esplicito dell'utente, mai dell'agente. Vale anche per gli script di pubblicazione: l'agente non esegue né `sync-public-release.cjs` né `replay-public-history.cjs --confirm-publish`.
- **`main` branch ↔ `public` remote (studio-simos/simmetric)** — PRIMARY. Curated snapshot history, append-only. Coolify deploys from it. Never merge dev history into it, never rewrite it.
- **`origin` remote ↔ simooooone/simmetric-chat (dev repo)** — SECONDARY. No `dev` branch: the working branch is `main`, tracking `origin/main`. Full dev history and every tracked file. All day-to-day work happens here. A fresh clone has only `origin`; the `public` remote is configured on the first sync run, after which `public/main` exists only as a remote-tracking ref.
- **Two publication models, one cutoff.** Up to and including `v0.37.0` the public tree is an append-only SNAPSHOT history produced by `node scripts/sync-public-release.cjs --confirm-publish` (one tree commit per release via the sibling clone `../simmetric-public`, auto-cloned on first run; `--check` assembles+gates, `--dry-run` previews the diff). **From `v0.38.0` the public history is the filtered DEV commit history** produced by `node scripts/replay-public-history.cjs`: one gated public commit per dev commit, built from git objects with the exact `prepare-public-release.cjs` rules (EXCLUDE, `.env` keep, private `link:` stripping, published `.gitignore` filtering) and scanned for personal data and credentials before any ref moves. The first replayed commit is grafted onto the current public tip (fast-forward, **no force-push**), commits whose filtered tree has no public content are skipped, and the private marker `.planning/public-release-marker.json` records the last published dev sha (initialised at `v0.38.0^`). `pnpm history:replay --check` is the offline preflight, `--dry-run` the local rehearsal against `../simmetric-public`; **only `--confirm-publish` mutates or pushes**, and unknown arguments are a hard error. Do NOT cherry-pick or use worktrees for publication — the two histories are intentionally divergent. **Release tags are the exception to the divergence:** every `vX.Y.Z` must exist in BOTH repos with the same tag name and the same `CHANGELOG.md` section — on the dev release commit and, from `v0.38.0`, on the mapped public commit created by the replay (pre-`v0.38.0` tags sit on the snapshot commit). Only the paths excluded by `prepare-public-release.cjs` may differ; tagging only one side is drift.

## Commands

Package manager: **pnpm 12.30.1** (pinned via `packageManager` in root `package.json`). Node **>= 26** (CI uses Node 26). PostgreSQL 19 for dev/E2E.

| Command | What it does |
|---|---|
| `pnpm install` | Installs everything (the native build allowlist `allowBuilds` lives in `pnpm-workspace.yaml`; this repo ships no patches — the bree patch moved to the enterprise package) |
| `pnpm db:generate` | **Required before build/lint/typecheck/test** (turbo `build` depends on it; server also runs `scripts/fix-prisma-pnpm.cjs`) |
| `pnpm dev` | All 4 services: server :3000, frontend :5173 (SSR via `vite dev`), collector :3210, widget :3211 |
| `pnpm build` / `pnpm lint` / `pnpm typecheck` / `pnpm test` | Via turbo (cached on `^build`). The frontend runs **vitest**; shared, server, collector and widget run **Jest** |
| `pnpm --filter @simmetric-chat/frontend test` | Frontend unit suite — **vitest** (`vitest run`); `… test:watch` for watch mode |
| `pnpm --filter @simmetric-chat/frontend typecheck` / `… lint` / `… build` | Package-scoped `tsc --noEmit` / `oxlint .` / `vite build` → `.output/` (Nitro `node-server`), plus the bundle guards |
| `pnpm test:all` | Alias of `pnpm test` (turbo) |
| `pnpm test:e2e` | Playwright — see below |
| `pnpm check:docs` | Docs/boundary gates: repo + tier boundaries, doc facts, license language, protocol table, `verify-doc-commands --dry-run` |
| `pnpm check:scripts` | Self-tests for every gate script in `scripts/` |
| `pnpm --filter server test -- src/__tests__/auth.test.ts` | Single test file (jest args pass through) |
| `pnpm --filter server test:integration` | `.integration.test.ts` suites against real Postgres (`localhost:5434`, template DB created by globalSetup) |
| `pnpm --filter @simmetric-chat/shared build` | Builds shared → `dist/` (needed by server/collector and their jest runs) |
| `pnpm wasm:build` | Builds the Rust WASM core (`packages/wasm-core`) via wasm-pack → `pkg/`; frontend build copies the `.wasm` same-origin — see `docs/WASM.md` |
| `pnpm --filter @simmetric-chat/wasm-core-node build` | Builds the native napi RRF addon (Rust → `packages/wasm-core-node/native/rrf.node`). The server loads it at import time with **no TS fallback**; turbo runs it automatically for server `build`/`test`/`dev`, but a direct `pnpm --filter server test` or `pnpm --filter server test:integration` bypasses turbo and needs it pre-built. `TARGET=<triple>` cross-builds, and musl targets automatically get `RUSTFLAGS=-C target-feature=-crt-static` (cdylib + static CRT is rejected by cargo; the Docker image builds natively in a digest-pinned `rust:1.99-alpine` stage whose host triple is already musl) |
| `pnpm i18n:check` | UI string parity across the 8 locales (en, it, ru, de, es, fr, zh, pt) — fails on any missing key |
| `pnpm knip` | Dead-code gate (allowlist in `knip.json`) |
| `pnpm version:check` / `pnpm version:bump <ver>` | Version discipline: root major.minor ≡ latest tag; bump updates the 8 manifests (6 package.json + 2 Tauri), the 4 template image pins + CHANGELOG, and refuses an empty `[Unreleased]` (exit 1, no writes) unless the target version header already exists |
| `pnpm changelog:check` | Diffs the full pushed range (`CHANGELOG_BASE_SHA`/`CHANGELOG_HEAD_SHA`, or `origin/main...HEAD`; never `HEAD~1`); `[Unreleased]` and the newest released section must be non-empty when the range touches `packages/*/src/**` (excluding `__tests__/`), `packages/*/prisma/**`, root `prisma/**`, `src-tauri/**`, `docker/**` or `.github/workflows/**`, and every section must be in English (release notes are extracted verbatim by `release.yml`) |
| `pnpm audit:migrations` | Regenerates `docs/MIGRATION_AUDIT.md` after any schema change |
| `pnpm db:migrate` / `pnpm db:seed` | Migrate + seed (workflow: edit schema → `db:generate` → `db:migrate` → `db:seed`) |
| `pnpm audit:secrets` | Secret scan before publishing |
| `pnpm history:replay --check` / `--dry-run` | Public-history replay preflight: `--check` builds and gates the filtered commits offline; `--dry-run` rehearses against `../simmetric-public` (full prepare gates + gitleaks when installed). `--confirm-publish` is owner-only — never run by the agent (see "Two-repo topology") |
| `pnpm check` | **Every local gate before a commit**: hygiene (`check-tracked-generated`, `check-windows-ledger`) + docs (`repo-boundary`, `check-doc-facts`, `verify-protocol-table`, `verify-doc-commands --dry-run`) + script self-tests (`check:scripts`) + `db:generate`/build shared + `typecheck`/`lint`/`knip`/`changelog:check`/`version:check`/`i18n:check`/`deps:check`/`license:check-self`/`audit:secrets` |
| `pnpm check:full` | `pnpm check` + the full unit battery (vitest for the frontend, Jest for the other packages) |
| `node scripts/add-headers.cjs` | Adds the SPDX AGPL header to files in `packages/*/src/**` (idempotent) |

- **Rust prerequisite (server):** the server imports the native RRF addon at module load (no TS fallback), so server `build`/`test`/`dev` and the direct `test:integration` run need a Rust toolchain on PATH — turbo builds `@simmetric-chat/wasm-core-node#build` first for `build`/`test`/`dev`, while `pnpm --filter server test:integration` bypasses turbo and needs `pnpm --filter @simmetric-chat/wasm-core-node build` run first. `pnpm wasm:build` additionally needs `wasm-pack` + the `wasm32-unknown-unknown` target. CI installs both with `dtolnay/rust-toolchain`; `docker/Dockerfile.server` builds the musl addon in a digest-pinned `rust:1.99-alpine` stage (native for the image architecture).
- **Release ownership:** pushing an annotated `v*` tag IS the whole action — `.github/workflows/release.yml` creates the GitHub Release (notes from `CHANGELOG.md`) and the six GHCR images (five services + the all-in-one). Never run `gh release create` by hand: the workflow owns that step and the second call fails with `422 tag_name already exists` (2026-10-25 incident). Flow + verification jobs: `docs/DEPLOYMENT.md` § CI/CD release pipeline. Use `git push --follow-tags` only after `git tag -a` (lightweight tags are not pushed by that flag). **Both repos carry the same release tag:** the dev tag is owner-created on the release commit; from v0.38.0 the replay creates the same annotated `vX.Y.Z` on the mapped public commit and pushes it right after public `main` (pre-v0.38.0 tags sit on the snapshot commit). The owner pushes each; the public repo is the release of record, the dev tag keeps `version:check` green and is the private trace.
- `pnpm test` (turbo) runs all 5 package suites (shared, server, frontend, collector, widget); the frontend suite is **vitest**, the other four are Jest. `pnpm test:all` is an alias for the same turbo run (the root multi-project `jest.config.cjs` aggregator was removed on 2026-10-24 — `jest` is not a root dependency, so it was not runnable). `pnpm test` requires a Postgres-free environment — server unit tests mock the DB; only `test:integration` suites hit real Postgres. **v0.31 (Phase 235 — HARD-01): the battery is ALSO green with the stack reachable** — every server suite whose imports chain the ledger (`privacyLedgerService`/prisma) mocks `../utils/prisma` via `helpers/mockPrisma` AND carries `DATABASE_URL` in its env mock; `__mocks__/pgpass.js` (moduleNameMapper) makes any residual passwordless-connection consult degrade to a clean connection failure instead of a post-teardown worker death (`pgPass is not a function` — root-caused in 235-RESEARCH.md Level C). The pin guarding this: `pgpassStackUpGate.test.ts` (LEDGER_CHAIN_SUITES).
- Single test: `pnpm --filter server test -- src/__tests__/auth.test.ts` (jest positional args pass through).
- Server integration tests (real Postgres, `.integration.test.ts`): `pnpm --filter server test:integration`. Needs a Postgres user with CREATEDB (jest globalSetup creates a template DB); uses `packages/server/.env.test` which points at `localhost:5434`.
- Server unit tests load `packages/server/.env.test` (via `setupEnv.ts`) and mock or transform-allowlist heavy deps (uuid, jsdom, pdfjs-dist, puppeteer, pg-boss, openid-client — see `jest.config.js` `moduleNameMapper`/`transformIgnorePatterns`) — they must not require a live DB.
- E2E needs local Postgres running with `prisma migrate deploy` applied, plus `pnpm --filter @simmetric-chat/shared build`, `pnpm --filter @simmetric-chat/wasm-core-node build` (playwright boots the server with plain `tsx`, bypassing turbo — the server import fails loud without the native RRF addon) and `pnpm --filter frontend build` (playwright.config.ts boots server/widget with plain `tsx`, not `tsx watch`, and the frontend via `vite preview`, which serves the Nitro `.output` on **5173** — `preview.port` + `strictPort` are the package contract). globalSetup seeds admin/admin123 session, the hardcoded workspace and widget API key; the `mustChangePassword` flag is cleared by the login helper in `e2e/fixtures.ts` (it detects the "Set a new password" screen and posts the initial-password flow), not by globalSetup. Requires the Enterprise license JWT in the root `.env` (widget gating). `E2E_PROFILE=community` (`pnpm test:e2e:community`) pins `LICENSE_KEY` to the non-JWT `ci-test-license` literal so the licence-gated arms self-skip exactly as they do in CI — it changes the LICENCE, not the plugin set, so the request-level connector/marketplace specs still run. See `docs/TESTING.md` § E2E → Licence profiles.

## Environment (biggest gotcha)

- **ROOT `.env` is THE single runtime config.** Bootstrap + shared secrets (`DATABASE_URL`, `JWT_SECRET`, `COLLECTOR_SECRET`, `WIDGET_API_KEY`, `API_KEY_HMAC_SECRET`, optional `ENCRYPTION_KEY`/`REDIS_URL`/`LICENSE_KEY`) live in the repo-root `.env` (gitignored); template: root `.env.example` — the single exhaustive file documenting EVERY schema key of every package, organized in per-package sections with `[server]`/`[collector]`/`[widget]` applicability markers (guarded by the three `envExampleParity` tripwires, which all point at the root file). The per-package `.env` override layer was REMOVED (Phase 177 cleanup): no runtime loader reads `packages/{collector,widget}/.env`, and none exist. A gitignored, untracked `packages/server/.env` can exist on disk (one does today) and is **not** read by the runtime — but `packages/server/prisma/seed.ts` and `prisma.config.ts` import `dotenv/config`, so Prisma CLI paths (`pnpm --filter server db:seed`) may consume it. Do not rely on it. Loader resolution: `process.env > root .env > Zod default` (root-only `loadRootEnv()` in `packages/shared/src/config/loadEnv.ts`, marker-walk to the repo root; containers get env via compose `env_file`, Tauri packaged layout falls back gracefully). `packages/server/.env.test` stays tracked for tests.
- Strictly required (Zod `.min(1)` in `packages/server/src/config/env.ts`): `JWT_SECRET` and `COLLECTOR_SECRET`. `DATABASE_URL` has a code default, and `LICENSE_KEY` is optional — `licenseService.initLicense()` falls back to Community when missing (a working Enterprise JWT enables widget/SSO/webhooks/etc. — the committed `.env.test` does NOT carry the JWT; the gitignored `.env` does, read by E2E `globalSetup`).
- Default DB (code default in `packages/server/src/config/env.ts`): `postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat` (the tracked root `.env.example` uses `host.docker.internal:5432` with a comment listing the `localhost:5432` host-native alternative; `docs/GETTING_STARTED.md` / `docs/DEPLOYMENT.md` document both variants). Vector DB defaults to LanceDB (local); LLM defaults to Ollama.
- The server loads env on boot. **Precedence (code-verified, `systemConfigService.ts`):** `ALWAYS_READONLY` infra keys (JWT_SECRET, DATABASE_URL, SERVER_PORT, COLLECTOR_PORT, SERVER_URL, COLLECTOR_URL) are ENV-only, never DB; every other UI-editable key resolves DB > ENV > default (the DB wins — UI edits take effect immediately). Versioning is pre-1.0 beta: root `package.json` tracks the latest 0.x tag (currently v0.41.0; `pnpm version:check` enforces root version ≡ latest tag on major.minor — bump via `pnpm version:bump <ver>`, which updates the 8 manifests, the 4 template image pins and CHANGELOG). <!-- VERIFY: for the ALWAYS_READONLY keys, the global (no-org) path of systemConfigService.getSetting() still falls back to getDbValue()/prisma.systemConfig.findFirst when no ENV override is present, so "never DB" is not strictly enforced (suspect code defect, docs fact-check 2026-11-20) -->

## Migrations

- Workflow: edit `packages/server/prisma/schema.prisma` → `pnpm db:generate` → `pnpm --filter server db:migrate` → `pnpm db:seed`.
- **Additive-only policy.** After any schema change run `pnpm audit:migrations` and commit the regenerated `docs/MIGRATION_AUDIT.md` in the same PR — CI fails if it drifts. Destructive migrations need consent via the `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` repo variable. See `docs/MIGRATION_SAFETY.md`.
- `docs/` is **not** gitignored as a directory; files under `docs/` are tracked normally with plain `git add`. A handful of local-only files under `docs/` are listed individually in `.gitignore` (`docs/COPY_VERDICTS.md`, `docs/FEAT-01-EVALUATION.md`, `docs/FEAT-02-EVALUATION.md`, `docs/hf-cache-layout-verdict.md`, `docs/LICENSE_DECISION.md`, `docs/LICENSE_KEY_ROTATION.md`, `docs/DONE/`, `docs/Come_abilitare_enteprise_Coolify.md`).

## Conventions

- **Lint**: oxlint only; no Prettier/Biome. Several rules are intentionally `warn` with debt documented in `.oxlintrc.json` / `docs/OXLINT_MIGRATION.md` — don't "fix" them as drive-by. `@ts-nocheck` is allowed in `__tests__/` files.
- **i18n**: new UI strings must exist in all 8 locales — `pnpm i18n:check` runs the frontend `scripts/i18n-check.mjs` and the widget's mirrored `scripts/i18n-check.cjs`, then exits 1 on any missing/extra key in ANY locale relative to `en`; de/fr/es/zh/pt cannot lag (the widget script also fails on empty values). The frontend script adds plural-aware checks (base-key parity, valid `Intl.PluralRules` forms) plus an in-file usage rule that fails on literal `t()` keys and template prefixes absent from `en` (calls with a safe fallback are skipped — there is no separate `i18n-usage-check.cjs`). The frontend check is unscoped — it scans all of `packages/frontend/src` (excluding `src/test`) and `src/i18n/locales`; there is no `--namespaces=` list. Shared's `widgetLocalesParity.test.ts` pins widget ↔ frontend locale sets.
- **Schemas**: define in `packages/shared/src/schemas/`, export inferred types, validate with `safeParse` (not `parse`) in handlers. Never re-declare schemas per-package.
- **API shape**: errors follow the canonical envelope `{ error: { code, message, details?, requestId } }` (`sendError` in `packages/server/src/utils/httpError.ts`; a 500 always uses `sendInternalServerError`, which never echoes internal text); settings PUT returns `{ updated, rejected }` (partial success is normal — refetch after save); license-gated failures return 402 `{ error, feature, tier }`.
- **RBAC/license**: new endpoints must declare permissions via `packages/server/src/middleware/rbac.ts`; enterprise features gate through `packages/server/src/middleware/license.ts` and `packages/shared/src/constants/license.ts`.
- **GSD workflow**: per `CONTRIBUTING.md`, route work through `/gsd:quick`, `/gsd:debug`, or `/gsd:execute-phase`; GSD handles commits — do not commit manually inside a workflow. Planning artifacts live in `.planning/`. Note the hybrid state: `.gitignore` lists it (so the published copy is stripped) but several thousand files are already tracked, so the ignore rule does not take effect locally — new files under `.planning/` ARE ignored, tracked ones keep versioning.

## Dev-mode quirks

- Every **Jest** package (shared, server, collector, widget) sets `cacheDirectory` under **`.jest-cache/<pkg>/` in the repo root** — the `/tmp` default is tmpfs on this host and fails with SIGBUS / quota-full. The frontend runs vitest and has no such cache.
- `check-build-freshness.test.ts` runs as part of the server suite (per-package configs only exclude `*.integration.test.ts`) and passes locally; CI's `build` job also runs the freshness check directly as `check-build-freshness.cjs`.
- Vite proxies `/api` → `:3000` with a retry hook for the server's slow boot (GET/HEAD only, ~4s). Repeated 502s after that window = backend actually down; don't remove the hook.
- Turbo caches `build`/`lint`/`typecheck`/`test` on `^build`, so after editing `packages/shared/src/`, server tests may run against a stale `shared/dist` unless you rebuild shared (`pnpm --filter @simmetric-chat/shared build`) or run via turbo.
- Docker seed requires template files copied into the image (`packages/server/src/templates/` — `Dockerfile.server` copies them to `dist/templates/`; `templateService.ts` resolves them `__dirname`-relative, so a stale image silently seeds no templates). Stale-image seed failures are fixed by rebuilding with `--no-cache`.

## High-value sources

- `packages/frontend/AGENTS.md` — frontend architecture, components, i18n, chat/SSE internals
- `CONTRIBUTING.md` — full conventions, PR checklist, security/RBAC/license details
- `docs/DEVELOPMENT.md`, `docs/TESTING.md`, `docs/ARCHITECTURE.md`
- `.planning/codebase/*` — STRUCTURE.md, STACK.md, CONVENTIONS.md, TESTING.md (up-to-date codebase maps)
