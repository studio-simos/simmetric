<!-- generated-by: gsd-doc-writer -->
# Development Guide

This guide covers local development setup, build commands, code style, testing, migrations, Rust/WASM artifacts, and the conventions enforced across the Simmetric Chat monorepo — pnpm + Turborepo with five TypeScript packages and two Rust crates under `packages/*`.

## Table of Contents

- [Local Setup](#local-setup)
- [Build Commands](#build-commands)
- [Testing Strategy](#testing-strategy)
- [Database and Migrations](#database-and-migrations)
- [Code Style](#code-style)
- [Rust, WASM and Native Artifacts](#rust-wasm-and-native-artifacts)
- [i18n Requirements](#i18n-requirements)
- [Zod Schemas and API Error Shape](#zod-schemas-and-api-error-shape)
- [RBAC and License Middleware](#rbac-and-license-middleware)
- [Monorepo Gotchas](#monorepo-gotchas)
- [Dev-Mode Quirks](#dev-mode-quirks)
- [Air-Gap Mode](#air-gap-mode)
- [Branch Conventions](#branch-conventions)
- [PR Process](#pr-process)

## Local Setup

Prerequisites: Node.js `>=26.0.0` (enforced by `engines.node` in root `package.json`), pnpm `12.30.1` (pinned via `packageManager`), PostgreSQL 19 with the pgvector extension (the compose files pin `pgvector/pgvector:0.8.7-pg19`; CI uses the floating `pgvector/pgvector:pg19` tag), and a stable Rust toolchain (`cargo`) on `PATH`. The server imports the native RRF addon `packages/wasm-core-node/native/rrf.node` at module load, so `build`/`test`/`dev` compile it first; no TypeScript fallback exists. Building the WASM crate additionally needs `wasm-pack` 0.15.1 (the version CI pins) and the `wasm32-unknown-unknown` target. For full setup from scratch — clone, root `.env`, Postgres, Prisma client, seed — see [GETTING_STARTED.md](./GETTING_STARTED.md). The short version:

```bash
git clone git@github.com:studio-simos/simmetric.git simmetric-chat
cd simmetric-chat
pnpm install
rustup target add wasm32-unknown-unknown          # once, for the WASM crate
cargo install wasm-pack --version 0.15.1 --locked # pinned like CI
pnpm --filter @simmetric-chat/wasm-core-node build   # native RRF addon (Rust); turbo also does this for server build/test/dev
pnpm wasm:build                                   # WASM core → packages/wasm-core/pkg
cp .env.example .env   # repo-root .env is THE single runtime config
# replace the template placeholders with real secrets (see below)
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm dev
```

After `cp .env.example .env`, replace every `<sostituire-con-valore-generato>` placeholder. Generate `JWT_SECRET` and `COLLECTOR_SECRET` with `openssl rand -hex 32`, `WIDGET_API_KEY` with any high-entropy value, and `API_KEY_HMAC_SECRET` with `openssl rand -base64 32` (exactly 32 decoded bytes). `API_KEY_HMAC_SECRET` is not optional in this setup: the server's boot-time `seedWidgetApiKey()` signs the configured `WIDGET_API_KEY` with it, so a `.env` copied from the example (which keeps `WIDGET_API_KEY` set) aborts boot without it. `.env.example` also documents the dev-only `ALLOW_PLACEHOLDER_SECRETS=1` escape hatch: it lets `JWT_SECRET`/`COLLECTOR_SECRET` keep a scaffolding placeholder only when `NODE_ENV` is explicitly `development` or `test`, is ignored in production, and does not relax the `API_KEY_HMAC_SECRET` requirement. See [GETTING_STARTED.md](./GETTING_STARTED.md#2-configure-the-environment) for the full rationale.

`pnpm wasm:build` populates `packages/wasm-core/pkg/` only. `pnpm dev` copies that package into `packages/frontend/public/wasm/` when it exists and prints a warning without failing when it does not, so run `pnpm wasm:build` first for WASM-backed client-side DLP (pre-filter, normalizers). Without the binary the loader reports `wasm-load-failed` and consumers render the localized error state; the frontend `build` and `build:dev` scripts still hard-fail when `packages/wasm-core/pkg/` has no `.wasm`.

`pnpm dev` (`turbo dev`) builds the native RRF addon first (`@simmetric-chat/wasm-core-node#build` is a dependency of the server `dev` task) and then boots the four services concurrently, plus shared's `tsc --watch`:

| Service | Port | Dev command |
|---------|------|-------------|
| Server (Express 5 API) | `3000` | `tsx watch src/index.ts` |
| Frontend (TanStack Start SSR; Nitro plugin is off in dev and registered only for build/preview) | `5173` | `node scripts/copy-wasm.mjs --if-present && vite dev` (`strictPort`, so an occupied 5173 fails loudly) |
| Collector (parse/chunk/embed) | `3210` | `tsx watch src/index.ts` |
| Widget (embeddable service) | `3211` | `tsx watch src/index.ts` |

Scope any command to one package with `pnpm --filter <pkg> <script>`, e.g. `pnpm --filter server test`. The two Rust crates have no `dev` task; `wasm-core` is built on demand by its consumers, `wasm-core-node` only when the server needs the addon.

Environment notes:

- The per-package `.env` override layer is not part of the config model — collector and widget have no package-local file, and all three Node services load the repo-root `.env` via `loadRootEnv()` in `packages/shared/src/config/loadEnv.ts`. Precedence: `process.env` > root `.env` > Zod default. Caveat: a gitignored `packages/server/.env` can exist on disk as a local leftover, and Prisma CLI paths do read it — `packages/server/prisma/seed.ts` and `packages/server/prisma.config.ts` both `import "dotenv/config"`, which loads the cwd `.env`, so `pnpm --filter server db:seed` may consume it. The service runtime never does.
- Strictly required by the server's Zod env schema: `JWT_SECRET` and `COLLECTOR_SECRET`. The widget service requires `WIDGET_API_KEY` (its own Zod `.min(1)`), and because the server's boot-time `seedWidgetApiKey()` signs that key with `API_KEY_HMAC_SECRET`, keeping `WIDGET_API_KEY` set (as `.env.example` does) makes `API_KEY_HMAC_SECRET` mandatory too — a missing or non-32-byte value aborts boot. `DATABASE_URL` has a code default; `LICENSE_KEY` is optional (missing key falls back to Community tier).
- Server tests read the tracked `packages/server/.env.test` (points at `localhost:5434`); it carries test secrets only and no `LICENSE_KEY`.

## Build Commands

All scripts live in the root `package.json` (Turborepo-orchestrated unless noted). `pnpm db:generate` must run before build/lint/typecheck/test — turbo's `build` task depends on it, and the server's `db:generate` also applies the Prisma 7 + pnpm symlink workaround (`packages/server/scripts/fix-prisma-pnpm.cjs`).

Because of the package-level turbo edges, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and the frontend/widget `build` tasks require a **Rust toolchain + `wasm-pack` 0.15.1**; `pnpm dev` needs only Rust (for the native addon). Direct `pnpm --filter …` runs bypass turbo and need the artifacts pre-built (see [Rust, WASM and Native Artifacts](#rust-wasm-and-native-artifacts)).

| Command | Description |
|---------|-------------|
| `pnpm dev` | Start all services via Turborepo (server `:3000`, frontend `:5173`, collector `:3210`, widget `:3211`). Builds `@simmetric-chat/wasm-core-node#build` first; does not rebuild the WASM pkg |
| `pnpm build` | Production build all packages (depends on `^build` + `db:generate`). Turbo builds `@simmetric-chat/wasm-core#build` for frontend/widget and `@simmetric-chat/wasm-core-node#build` for server. The frontend writes `.output/**` (Nitro `node-server`: `.output/server/index.mjs` + `.output/public/`) and then runs the `check-plugin-runtime.mjs`, `check-community-bundle.mjs` and `check-pwa-artifacts.mjs` build guards; the other TypeScript packages write `dist/**` (`build:widget` emits the preact bundle into `dist-widget/`) |
| `pnpm lint` | oxlint across all packages. The frontend cascade pulls in `@simmetric-chat/wasm-core#build`, so `wasm-pack` is required |
| `pnpm typecheck` | TypeScript strict-mode checking across all packages; same frontend → wasm build cascade |
| `pnpm test` | Workspace test run via Turborepo: vitest for the frontend, Jest for shared/server/collector/widget, and `cargo test` for `wasm-core`. Turbo builds the WASM pkg and the native addon first — Rust + `wasm-pack` required. Postgres-free (DB mocked) |
| `pnpm test:all` | Alias of `pnpm test` (Turborepo). The root multi-project `jest.config.cjs` aggregator was removed on 2026-10-24: `jest` is not a root dependency, so the file was not runnable |
| `pnpm test:e2e` | Playwright E2E browser tests (see prerequisites below) |
| `pnpm test:e2e:community` | Playwright with `E2E_PROFILE=community` (pins `LICENSE_KEY` to the CI literal so Enterprise-gated specs self-skip) |
| `pnpm test:e2e:spec e2e/<file>.spec.ts` | Run exactly one Playwright spec (under the pinned pnpm, `pnpm test:e2e -- <file>` forwards the separator verbatim and runs the whole suite) |
| `pnpm --filter @simmetric-chat/shared build` | Rebuild shared → `dist/` after editing `packages/shared/src/**` (server/collector and their jest runs resolve the built output) |
| `pnpm wasm:build` | Build the Rust WASM core (`wasm-pack build --target web --out-dir pkg`) → `packages/wasm-core/pkg/` (gitignored). Frontend `build` copies the `.wasm` into `public/wasm/` same-origin |
| `pnpm check:wasm` | Assert the expected wasm-pack artifacts exist in `packages/wasm-core/pkg/` (JS glue, `.wasm`, `.d.ts`) after `pnpm wasm:build` |
| `pnpm check:widget-beacon -- --url <widget-document-url>` | Fail-closed check of a deployed widget loader document: no third-party script sources and no `script-src` widening. No Cloudflare credentials required |
| `pnpm cf-analytics:doctor` | Read-only Cloudflare token/account/Web Analytics diagnostics; requires `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment |
| `pnpm cf-analytics:off -- --host <hostname> --dry-run` | Preview disabling Cloudflare Web Analytics for one hostname; omit `--dry-run` only for the deliberate account-scoped change |
| `pnpm --filter @simmetric-chat/wasm-core test` | Rust unit suite (`cargo test`) for the WASM crate; also runs inside `pnpm test` |
| `pnpm --filter @simmetric-chat/wasm-core-node build` | Build the native napi RRF addon (`packages/wasm-core-node/native/rrf.node`) from Rust. Turbo runs it first for server `build`/`test`/`dev`; a direct `pnpm --filter server test`, `test:integration` or an E2E run (plain `tsx`) bypasses turbo and needs this pre-built. `TARGET=<triple>` cross-builds; musl targets get `-C target-feature=-crt-static` automatically |
| `pnpm db:generate` | Regenerate the Prisma client (`turbo db:generate`) |
| `pnpm db:migrate` | Apply/create migrations interactively (`prisma migrate dev`) |
| `pnpm db:seed` | Seed default roles, permissions, MCP/provider catalog, DLP patterns, and system config (`admin` / `admin123`, `mustChangePassword` set). Built-in templates are seeded at server boot by `seedTemplates()`, not by this command |
| `pnpm audit:migrations` | Audit migrations for destructive ops; writes `docs/MIGRATION_AUDIT.md` |
| `pnpm db:migrate:guard` / `pnpm db:migrate:reset:guard` | Consent guards for destructive migrate/reset |
| `pnpm i18n:check` | Validate 8-locale translation parity and usage (frontend + widget) |
| `pnpm license:check` | Verify the configured license without booting the server (exit `0` valid or no key → Community, `1` token doesn't entitle, `2` env-load error) |
| `pnpm version:check` / `pnpm version:bump <ver>` | Root `package.json` major.minor vs the latest git tag; `bump` updates the 8 manifests (root + five packages + the two Tauri manifests), the 4 project image pins in the Coolify template, and CHANGELOG. The bump refuses to rename an empty `[Unreleased]` (exit 1, no file writes) unless the target version header already exists (idempotent no-op) |
| `pnpm changelog:check` | Diffs the full pushed range (`CHANGELOG_BASE_SHA`/`CHANGELOG_HEAD_SHA`, or `origin/main...HEAD`; never `HEAD~1`); requires an `[Unreleased]` bullet and at least one bullet in the newest released section when the range touches `packages/*/src/**` (excluding `__tests__/` at any depth), `packages/*/prisma/**`, root `prisma/**`, `src-tauri/**`, `docker/**` or `.github/workflows/**`; rejects Italian narrative prose (the changelog is the verbatim source of the GitHub release notes) |
| `pnpm license:check-self` | Asserts the root + five TypeScript package manifests stay `AGPL-3.0-or-later`, with `packages/shared` keeping `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial` |
| `pnpm deps:check` | Offline dependency-policy gate: npm license allowlist plus `THIRD_PARTY_NOTICES.md` / `docs/LICENSE_AUDIT.md` drift; included in `pnpm check` |
| `pnpm deps:check:audit` | Network-only production vulnerability audit (`pnpm audit --prod --audit-level=high`); fails closed on registry errors or a malformed report and is deliberately not part of `pnpm check` |
| `pnpm knip` | Dead-code gate (exit 1 on new unused files/deps/exports) |
| `pnpm check` | Full local gate chain: `check:push` plus `version:check` (hygiene, docs, script self-tests, `db:generate`, shared build, typecheck, lint, knip, changelog, i18n, deps:check, license-self, license:sync, secret audit, version) |
| `pnpm check:full` | `pnpm check` plus the workspace test run (`pnpm test`, including `cargo test`) |
| `pnpm check:docs` | Doc gates: `repo-boundary-check`, `check-doc-facts`, `check-license-language`, `verify-protocol-table`, `verify-doc-commands --dry-run`, `tier-boundary-check`, `check-doc-links`, `security-pins-check`, `coolify-upstream-guard`, `compose-url-check` |
| `pnpm check:hygiene` | Tracked-generated-artifact check, Broken Windows ledger consistency, and code-review disposition ledger consistency (`scripts/debt-disposition-check.cjs`) |
| `pnpm hooks:install` | One-time per clone: copies BOTH `scripts/git-hooks/pre-commit` and `scripts/git-hooks/pre-push` into the untracked `.git/hooks/`. The pre-commit hook runs `check-windows-ledger.cjs` whenever the Windows ledger file is staged (CI runs the same gate via `check:hygiene`; the hook only saves a round-trip); the pre-push hook runs `pnpm check:push` (plus `actionlint` when a workflow changed). The tracked copies live at fixed paths on purpose — never point `core.hooksPath` at a tracked directory, or merged PRs could alter auto-executing hook code (pinned by `scripts/git-hooks-selftest.test.cjs`) |
| `pnpm check:scripts` | Script self-tests: `run-script-selftests.cjs` over every `scripts/*.test.cjs`, plus `selftest:smoke-multi-instance` and `selftest:preflight-json` (both also runnable individually) |
| `pnpm selftest:smoke-multi-instance` | Self-test arm of the multi-instance Redis smoke (`--self-test`) |
| `pnpm selftest:preflight-json` | `node --test` self-test for the E2E preflight JSON helper (`e2e/lib/preflight-json.selftest.ts`) |
| `pnpm smoke:ollama` | Smoke-test Ollama connectivity from both the server and the collector |
| `pnpm seed:reranker` | Seed the CrossEncoder reranker models (collector) |
| `pnpm smoke:license-e2e` | License E2E smoke test (server) |
| `pnpm smoke:multi-instance` | Multi-instance Redis scale smoke — needs Redis on `localhost:6379` |
| `pnpm audit:secrets` | Publication secret audit over all tracked files (complements the CI gitleaks job) |
| `pnpm license:sync` | Cross-repo master-copy gate for the enterprise license text: byte-compares the community copy with the sibling checkout and exits 1 on divergence (loud skip when the sibling is absent) |
| `pnpm coolify:ac6` | Run the AC-6 post-deploy checklist against a deployed Coolify Service (health, wizard reachability, default credentials, closed endpoints, PostgreSQL 19 + pgvector); requires Docker access |
| `pnpm history:replay` | Owner-only public-history replay; read-only with `--check`/`--dry-run`, and only `--confirm-publish` mutates or pushes (the entry point is denied in fenced doc blocks by `verify-doc-commands`) |
| `pnpm tauri` | Tauri v2 CLI passthrough (see [TAURI_DESKTOP.md](TAURI_DESKTOP.md)) |
| `pnpm tauri:prepare` | Stage and prune the bundled desktop runtime payload (Linux x64 by default; `--target windows-x64` / `--target macos-arm64` for the other platforms; pinned PostgreSQL 19.0 + pgvector 0.8.7 + Node 26); `--check` is offline and write-free |
| `pnpm tauri:dev` / `pnpm tauri:build` | Tauri v2 desktop shell — builds the desktop app for the host platform from the repository root (Linux `.deb` + AppImage, Windows NSIS installer, macOS arm64 `.dmg`); see [TAURI_DESKTOP.md](TAURI_DESKTOP.md) |

> **Desktop (Tauri) — supported on Linux, Windows and macOS.** The desktop app bundles PostgreSQL 19 + pgvector, the Prisma migrations, the model cache and the Node sidecars, and ships as a `.deb` and an AppImage for Ubuntu 22.04/Debian 12, plus an AppImage for Fedora 45, an NSIS installer for Windows 10 1803+/11 (x64) and a `.dmg` with `.app` for macOS 14+ (arm64; macOS x64 is parked). Both Tauri hooks run the real commands (`beforeBuildCommand = pnpm build`, the unguarded dev command), so `pnpm tauri`, `pnpm tauri:dev` and `pnpm tauri:build` build the app from the repository root. Install, update and limits are in [TAURI_DESKTOP.md](TAURI_DESKTOP.md); the go/no-go evidence is in [TAURI_SPIKE.md](TAURI_SPIKE.md).

## Testing Strategy

Three runners: **vitest 5** for the frontend (`packages/frontend/vitest.config.ts` — jsdom, `src/test/setup.ts`, include glob `src/**/*.{test,spec}.{ts,tsx}`), **Jest 30** with `@swc/jest` for shared, server, collector and widget, and **`cargo test`** for the Rust `wasm-core` crate. Turborepo runs each package's own script; there is no root aggregator config since 2026-10-24. The dated TypeScript 7.1.2 compatibility spike and its verdict are recorded in [TYPESCRIPT7_SPIKE.md](TYPESCRIPT7_SPIKE.md).

`pnpm test` therefore also builds artifacts before the suites run: `@simmetric-chat/wasm-core#build` (wasm-pack) for the frontend, and `@simmetric-chat/wasm-core-node#build` (napi) for the server. CI installs a Rust toolchain (with `wasm32-unknown-unknown`) and pinned `wasm-pack` 0.15.1 before `pnpm test`; a clean checkout has no `pkg/` or `native/` (both gitignored), and the frontend suites fail to resolve `@wasm-core` without them.

- **Unit suites (`pnpm test`)** run Postgres-free. Server unit tests load `packages/server/.env.test` via `src/__tests__/helpers/setupEnv.ts` and mock heavy deps through jest `moduleNameMapper` (`uuid`, `jsdom`, `pdfjs-dist`, `puppeteer`, `pg-boss`, etc.). Server tests map `@simmetric-chat/shared` to `shared/dist/index.js` — see the shared-rebuild gotcha below.
- **Integration suites (`pnpm --filter server test:integration`)** hit real Postgres on `localhost:5434` (per `packages/server/.env.test`), matching `*.integration.test.ts` files. Requires a Postgres user with CREATEDB — `jest.globalSetup.js` builds a template database (`simmetricchat_test_template`), each test file gets a cloned worker DB, and `jest.globalTeardown.js` cleans up. It also needs the native RRF addon pre-built (`pnpm --filter @simmetric-chat/wasm-core-node build`) because the direct run bypasses turbo. A no-database subset (`pnpm --filter server exec jest --config jest.config.integration-nodb.js`) runs the integration-pattern suites that need no Postgres (e.g. `migrateGuard.integration`). The collector has its own integration suite (`pnpm --filter collector test:integration`) against a `pgvector_test` DB on port `5433` (separate jest config, `jest.config.integration.cjs`).
- **Rust crate tests:** `pnpm --filter @simmetric-chat/wasm-core test` (`cargo test`) covers the DLP patterns, normalizers and RRF core; it also runs as part of `pnpm test`. The cross-language parity gates are documented in [WASM.md](./WASM.md).
- **Single test:**

```bash
pnpm --filter server test -- src/__tests__/auth.test.ts   # by file (positional args pass through)
pnpm --filter server test -t "test name"                  # by name (do NOT add `--`: pnpm forwards it and Jest reads it as a path)
pnpm --filter @simmetric-chat/wasm-core test              # Rust unit tests
```

- **Watch mode:** `pnpm --filter @simmetric-chat/frontend test:watch` runs vitest interactively; the Jest packages have no dedicated watch script (pass `-- --watch` after the package's `test` script).
- **Exclusions:** `packages/server` and `packages/collector` ignore only `*.integration.test.ts`; the frontend's vitest run includes `src/**/*.{test,spec}.{ts,tsx}`, while shared and widget Jest configs use `**/__tests__/**/*.test.ts`. `check-build-freshness.test.ts` runs with the server suite and passes locally.
- **E2E (`pnpm test:e2e`)** needs local Postgres with `prisma migrate deploy` applied, plus built `@simmetric-chat/shared`, the WASM pkg (`pnpm wasm:build` — the frontend `build` script's `copy-wasm.mjs` hard-fails without it), the native RRF addon (`pnpm --filter @simmetric-chat/wasm-core-node build` — Playwright boots the server with plain `tsx`, bypassing turbo, and the server fails loud without it), the built frontend (`pnpm --filter @simmetric-chat/frontend build` — Playwright serves its `.output` through `vite preview`, and the build's `copy-wasm.mjs` pre-step hard-fails without the WASM pkg) and the widget iframe bundle (`pnpm --filter widget build:widget` — the service serves the gitignored `packages/widget/dist-widget/app.js`; a stale bundle makes the embed arms fail for an artifact reason). The widget webServer fails loud at boot without `WIDGET_API_KEY` (Zod `.min(1)`), and the plaintext must match the `api_keys` row `e2e/globalSetup.ts` seeds. `playwright.config.ts` supplies a CI-class throwaway `API_KEY_HMAC_SECRET` to the E2E server process (32 zero bytes; the spawn env wins over the root `.env`), rewrites `host.docker.internal` to loopback, and routes the run at the dedicated `simmetricchat_e2e` database. The Enterprise license JWT belongs in the gitignored root `.env`; enterprise-gated specs self-skip in Community, and `pnpm test:e2e:community` pins the CI posture. Run a single spec with `pnpm test:e2e:spec e2e/<file>.spec.ts`; under the pinned pnpm, `pnpm test:e2e -- <file>` does not filter and runs the whole suite.

Full details: [TESTING.md](./TESTING.md).

## Database and Migrations

Schema lives at `packages/server/prisma/schema.prisma`. Workflow:

1. Edit the schema.
2. `pnpm db:generate` — regenerate the Prisma client (server script also runs the pnpm symlink fix).
3. `pnpm --filter server db:migrate` — create/apply the migration interactively.
4. `pnpm db:seed` — seed roles, permissions, MCP/provider catalog, DLP patterns, and system config. Template rows are not created here: `seedTemplates()` runs at server boot (`packages/server/src/services/bootServer.ts`).
5. `pnpm audit:migrations` — regenerate `docs/MIGRATION_AUDIT.md` and **commit it in the same PR** (CI's `migration-safety-check` job fails on drift).

**Additive-only policy:** migrations must not contain `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, a table-level `ALTER TABLE … DROP`, or any `DELETE FROM` (every occurrence is flagged, filtered or not). Prisma's foreign-key `DROP CONSTRAINT` / re-add, `DROP INDEX` and `ALTER COLUMN … DROP DEFAULT` are metadata-only (no data loss) and are not flagged by the audit. Destructive migrations require explicit consent via the `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` repo variable (accepted values: `yes`, `1`, `true`). Full policy: [MIGRATION_SAFETY.md](./MIGRATION_SAFETY.md).

Prisma rules: never call `new PrismaClient()` — import the singleton from `packages/server/src/utils/prisma.ts` (driver-adapter pool + `withSoftDelete()`). Soft deletes via `deletedAt` are the norm; hard deletes are the exception (`MCPConnection` uninstall, `ChatMCPPin` unpin).

## Code Style

**Linting: oxlint only** (`.oxlintrc.json` at repo root). **No Prettier or Biome** — formatting is enforced through oxlint and TypeScript strict mode. oxlint runs syntax-only rules (no type-aware rules and no `oxlint-tsgolint`). Several rules are intentionally `warn` with debt documented in `.oxlintrc.json` and `docs/OXLINT_MIGRATION.md` — do not "fix" them as drive-by changes.

Key rules (verified in `.oxlintrc.json` — several relaxations apply only through the `packages/*/src/**` override):

| Rule | Setting |
|------|---------|
| `typescript/no-explicit-any` | `error` base; `warn` under `packages/*/src/**` |
| `no-unused-vars` | `error` base; `warn` under `packages/*/src/**` (`_`-prefixed args/vars ignored) |
| `typescript/no-require-imports` | `error` base; `off` under `packages/*/src/**` (server, collector, shared, and widget are CommonJS) |
| `typescript/no-namespace` | `error` base; `off` under `packages/*/src/**` |
| `typescript/no-unsafe-function-type` | `error` base; `warn` under `packages/*/src/**` |
| `no-async-promise-executor` | `error` base; `warn` under `packages/*/src/**` |
| `no-empty` | `error`; `allowEmptyCatch: true` under `packages/*/src/**` |
| `no-control-regex` | `error` base; `off` under `packages/*/src/**` (deliberate control-char sanitization in `fileUtils.ts`) |
| `preserve-caught-error` | `error` |
| `react/rules-of-hooks` | `error` |
| `react/exhaustive-deps` | `warn` |
| `typescript/ban-ts-comment` | `error` base; `off` under `__tests__/` (`@ts-nocheck` is allowed there only) |
| React Compiler | 8 rules at `error` (`error-boundaries`, `globals`, `incompatible-library`, `preserve-manual-memoization`, `purity`, `set-state-in-render`, `use-memo`, `unsupported-syntax`); 4 deferred at `off` (`immutability`, `refs`, `set-state-in-effect`, `static-components`), documented in `docs/OXLINT_MIGRATION.md` |

The root config folds in the former frontend overrides (browser/node/serviceworker env, the `server-only` import ban, `react/only-export-components` and test overrides). Run with `pnpm lint` (all packages) or `pnpm --filter <pkg> lint`.

**TypeScript:** `strict: true` and `noUncheckedIndexedAccess: true` in all five TypeScript packages; target `ES2022`. `exactOptionalPropertyTypes` is enabled in **frontend and shared**. The frontend additionally enables `noPropertyAccessFromIndexSignature`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch` and `noUncheckedSideEffectImports` (its `noUnusedLocals` / `noUnusedParameters` are `false`). Dependency ranges, including TypeScript `7.1.2`, live in the `pnpm-workspace.yaml` default catalog (the frontend keeps the `7.1.2` literal). Run `pnpm typecheck`.

**Module formats differ per package** — root and frontend are ESM (`"type": "module"`); server, collector, shared, and widget are CommonJS. Respect each package's tsconfig `module` setting.

**Naming:** camelCase files for routes/services (`authService.ts`), PascalCase for React components (`ChatPanel.tsx`), `.schema.ts` suffix for shared schemas, `.test.ts` / `.integration.test.ts` co-located in `__tests__/`, SCREAMING_SNAKE_CASE for module constants, no `React.FC`.

**SPDX headers:** every TypeScript source under `packages/*/src/**` carries the AGPL-3.0-or-later SPDX header (the dual expression `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial` under `packages/shared/src/**`). `node scripts/add-headers.cjs` adds it idempotently, but that script only walks `.ts`/`.tsx` files. The Rust sources (`packages/wasm-core/src/**`, `packages/wasm-core-node/src/**`, `src-tauri/src/**`) and all three `Cargo.toml` files carry the same AGPL header manually — keep it when editing them (`scripts/license-artifacts.test.cjs` pins the `src-tauri` ones). Deliberately headerless, and documented in that script: `routeTree.gen.ts` (generated), the two CSS files (no `//` comments), the server `__mocks__` stubs, and the collector integration `globalSetup`/`globalTeardown` helpers. The vendored shadcn/ui primitives under `packages/frontend/src/components/ui/` (except the custom `form-field.tsx`) and `lib/utils.ts` carry `SPDX-License-Identifier: MIT` — see `THIRD_PARTY_NOTICES.md`.

## Rust, WASM and Native Artifacts

The Rust crates are build-time dependencies of the TypeScript packages, not workspace dependencies imported from TS:

- `packages/wasm-core` — the Rust source of the client-side DLP pre-filter, the structural normalizers, and the RRF fusion core. `crate-type = ["cdylib", "rlib"]`: the `cdylib` feeds the browser build, the `rlib` is linked by the native crate.
- `packages/wasm-core-node` — a private napi-rs crate that links `wasm-core` and builds `native/rrf.node` for the server. `packages/server/src/services/rrfNative.ts` loads it with `createRequire` and throws at import time when it is missing — there is no TypeScript fallback.

Prerequisites and commands:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.1 --locked
pnpm wasm:build                                        # → packages/wasm-core/pkg (gitignored)
pnpm check:wasm                                        # asserts js/wasm/d.ts artifacts
pnpm --filter @simmetric-chat/wasm-core test           # cargo test
pnpm --filter @simmetric-chat/wasm-core-node build     # → packages/wasm-core-node/native/rrf.node (gitignored)
```

Both artifact directories are gitignored (`packages/wasm-core/pkg/`, `packages/wasm-core-node/native/`, and the copied `packages/frontend/public/wasm/`), so a clean checkout always rebuilds them.

**Turbo wiring — one edge per artifact, never duplicate the tasks.** The graph has exactly one `@simmetric-chat/wasm-core#build` edge (declared in `packages/frontend/turbo.json` for frontend `build`/`lint`/`typecheck`/`test`, and in `packages/widget/turbo.json` for the widget `build`) and exactly one `@simmetric-chat/wasm-core-node#build` edge (`packages/server/turbo.json` for server `build`/`test`/`dev`). The root `pnpm wasm:build` is a plain `pnpm --filter` script, not a turbo task; the root `turbo.json` also declares a `native:build` task (outputs `native/**`) that no `dependsOn` references, so it is inert and not part of the `build`/`test`/`dev` graph. Do not wire a second `wasm:build`/`native:build` invocation into that graph — a duplicate task would run the same Rust build twice per CI job. The package-level `turbo.json` files declare the outputs (`pkg/**`, `native/**`); `packages/wasm-core-node/turbo.json` also lists `$TURBO_ROOT$/packages/wasm-core/src/**`, `$TURBO_ROOT$/packages/wasm-core/Cargo.toml` and `$TURBO_ROOT$/packages/wasm-core/Cargo.lock` as inputs so a change to the shared Rust core invalidates the addon.

**Direct package runs bypass turbo.** `pnpm --filter server test`, `pnpm --filter server test:integration`, Playwright (plain `tsx`) and `pnpm --filter @simmetric-chat/frontend build` (its `copy-wasm.mjs` pre-step) do not trigger the turbo edges. Pre-build the artifact they need first. `pnpm build`, `pnpm test`, `pnpm lint`, `pnpm typecheck` and `pnpm dev` do run the edges (turbo only; `dev` needs the addon, not `wasm-pack`).

**Frontend consumption.** The wasm-bindgen JS glue is bundled via the `@wasm-core` Vite alias (`packages/frontend/vite.config.ts` → `packages/wasm-core/pkg/`); the `.wasm` binary is fetched same-origin from `<base>/wasm/simmetric_wasm_core_bg.wasm` by `packages/frontend/src/lib/wasm-loader.ts`. `copy-wasm.mjs` is a hard gate in the frontend `build` script: with no `.wasm` in `pkg/` the build exits 1, because the loader has no fallback and would break client-side scanning silently. On failure the loader returns `{ ok: false, error: "wasm-load-failed" }` and consumers render `wasm.loadError` in all 8 locales.

**Containers.** `docker/Dockerfile.frontend` builds the pkg in a digest-pinned `rust:1.99-alpine` stage with `wasm-pack` 0.15.1 and the matching `wasm-bindgen-cli` (`--mode no-install`, so no helper binary is fetched at build time); `.dockerignore` excludes `pkg/` so a host artifact cannot mask a broken in-image build. `docker/Dockerfile.server` builds the native addon in its own `rust:1.99-alpine` stage (the musl host triple needs no `rustup target add`) and copies only `native/rrf.node` into the runtime image.

**Rust dependency licenses** are enforced by `scripts/cargo-license-check.cjs` (run in CI's `license-policy-check` job) against the same 8-license allowlist as the npm gate. When adding a crate outside the allowlist, document the exception in the script header; do not add a silent pass. Full architecture and parity details: [WASM.md](./WASM.md).

## i18n Requirements

New UI strings must exist in **all 8 locales**: `en`, `it`, `ru`, `de`, `es`, `fr`, `zh`, `pt`. EN is the baseline; parity is strict — no locale may lag.

- `pnpm i18n:check` runs the frontend gate (`packages/frontend/scripts/i18n-check.mjs`, preceded by its `--self-test`) and the widget gate (`packages/widget/scripts/i18n-check.cjs --self-test`). It exits 1 on any missing **or extra** base key in any locale relative to `en`.
- The frontend gate is plural-aware and derives everything from the shipped catalogues (`packages/frontend/src/i18n/locales/*.json`) plus `Intl.PluralRules`: base-key parity (`_zero|one|two|few|many|other` suffixes stripped), plural-form validity per locale, and a usage check that every literal `t("…")` / `i18n.t("…")` key resolves against English (template prefixes must match at least one key; calls with a safe fallback are skipped). There is no per-namespace allowlist to register — the locale set and rules live in the gate script.
- The widget gate mirrors the same locale set over `packages/widget/src/widget/i18n/`: exact flat key-set parity with `en.json` (no missing, no extra) and it also fails on empty-string values.
- Shared's `widgetLocalesParity.test.ts` pins the widget locale set against the `resources` map in `packages/frontend/src/i18n/resources.ts` — add/remove locales in both gates, that resource map, and the test together.
- `UI_LANGUAGE_CODES` in `packages/shared/src/constants/uiLanguages.ts` is the canonical ordered locale tuple for the instance language policy, SSR and the frontend. Use `resolveUiLanguagePolicy()` / `normalizeUiLanguagePolicy()` instead of reimplementing fallback rules.
- SSR language rendering is request-scoped: `packages/frontend/src/server.ts` resolves the instance policy and the `simmetric-language` cookie, and the root route renders through a `createRequestI18n()` clone inside `I18nextProvider`. Never mutate the shared i18next singleton during a server render or read `localStorage` at module scope. Only an explicit user selection persists the cookie and `localStorage`; policy re-alignment must not write either one.

## Zod Schemas and API Error Shape

**Schemas** are defined once in `packages/shared/src/schemas/` and re-exported from `schemas/index.ts`. Never re-declare schemas per-package. Export the inferred type alongside (`export type LoginInput = z.infer<typeof loginSchema>`). Validate with **`safeParse` (not `parse`)** in route handlers so validation failures return 400 instead of throwing 500.

**Error shape.** New endpoints and touched handlers use the canonical envelope from `packages/server/src/utils/httpError.ts` — `sendError` for handled errors and `sendInternalServerError` for every 500 (it logs the real error server-side and never echoes internal text):

```json
{ "error": { "code": "snake_case_code", "message": "human-readable text", "details": {}, "requestId": "…" } }
```

- `code` is machine-readable and stable; `message` may change; `details` carries structured context (e.g. Zod field errors); `requestId` matches the `X-Request-Id` response header assigned by `requestIdMiddleware`.
- Legacy `{ error: "<string>" }` sites still exist on older routes and migrate as they are touched; the frontend reader (`packages/frontend/src/lib/api.ts`) accepts both shapes.
- License/feature-gated failures return `402` with `{ error, feature, tier }` (optionally `limit`, `current`) — `packages/server/src/middleware/license.ts` still emits this legacy shape.
- Settings `PUT` returns `{ updated, rejected }` — partial success is normal; refetch after save.
- Auth / RBAC / conflict return `401` / `403` / `409`.

SSE chat streams emit `chat`, `token`, `status`, `citations`, `done` and `error`, plus the agent/opt-in events `thinking`, `plan` and `wiki_edit`; errors arrive as `event: error` with `{ error }` data.

## RBAC and License Middleware

- **RBAC:** new endpoints must declare their permission requirement via `packages/server/src/middleware/rbac.ts` (`requirePermission(...)`). The 49 permissions and 16 menu sections (`MENU_SECTIONS`) are defined in `packages/shared/src/constants/permissions.ts` — **every count-sentinel pin bumps in the SAME change** (permission-count pin in `packages/shared/src/__tests__/dlpDocumentScanSchemas.test.ts`, envExampleParity sentinels, the seed twin-entry in `packages/server/prisma/seed.ts` — stale pins have broken the suite three times; seed twin drift also makes `npx prisma db seed` throw mid-seed).
- **License gating:** enterprise features gate through `packages/server/src/middleware/license.ts` (`requireFeature`, `requireFeatureLimit`) and the feature flags in `packages/shared/src/constants/license.ts`. Gated failures return `402 { error, feature, tier }`.
- Typical handler stack: `authMiddleware` → `requirePermission("...")` → workspace/project access check → handler.

## Monorepo Gotchas

- **TypeScript dependency graph is strictly unidirectional:** `shared` (Zod schemas, constants, types; only dependency `zod`) is the ONLY TypeScript cross-package import. Server and collector never import each other — they communicate over HTTP with the `COLLECTOR_SECRET` shared secret. Two edges sit outside that TS graph: the Rust crates (`wasm-core-node` links `wasm-core` as an `rlib`) and the built artifacts (frontend bundles the WASM glue via the `@wasm-core` alias and fetches the binary same-origin; the server `createRequire`s `native/rrf.node`). Neither is an npm workspace import.
- **Turbo caching — shared rebuild:** turbo caches `build`/`lint`/`typecheck`/`test` on `^build`. After editing `packages/shared/src/`, server and collector jest runs resolve `@simmetric-chat/shared` from `shared/dist/index.js` (via each package's jest `moduleNameMapper`) and may run against a **stale `shared/dist`**. Rebuild with `pnpm --filter @simmetric-chat/shared build`, or run the task through turbo (which replays the `^build` dependency). The widget's Jest config and the frontend's vitest config map shared to **source** (`shared/src/index.ts`), so their tests are unaffected; the frontend also aliases shared source in Vite.
- **Turbo caching — Rust artifacts:** `pkg/**` and `native/**` are cached outputs. Editing `packages/wasm-core/src/**` invalidates the addon through the explicit `$TURBO_ROOT$` inputs in `packages/wasm-core-node/turbo.json`; if a cached artifact looks stale, re-run `pnpm wasm:build` / `pnpm --filter @simmetric-chat/wasm-core-node build` or `turbo … --force`. Never "fix" a stale artifact by checking it in — both directories are gitignored.
- **No phantom dependencies:** every import must be declared in the consuming package's `package.json` (pnpm strictness enforces this).

## Dev-Mode Quirks

- **Vite proxy retry hook:** the server (`tsx watch`) boots slower than Vite (~1s) — Prisma + Postgres + auto-seed + license/FTS/schedulers. `packages/frontend/src/lib/dev-proxy.ts` (wired from `vite.config.ts`) installs a proxy `onError` handler that retries `ECONNREFUSED` up to 8 times over ~4 seconds (GET/HEAD only — POST/SSE bodies are never replayed), then falls back to a single concise 502. The same map drives the `vite preview` proxy, which must be registered before the Nitro plugin (Nitro's preview middleware answers every request without calling `next()`). Repeated 502s after that window mean the backend is genuinely down. **Do not remove this hook** — the default handler dumps an `AggregateError` stack on every cold start.
- **WASM in dev:** the frontend `dev` task runs `node scripts/copy-wasm.mjs --if-present` before `vite dev`. A fresh clone has no `packages/wasm-core/pkg/*.wasm`, so the copy step exits 0 with a warning and the loader shows the `wasm-load-failed` state until you run `pnpm wasm:build` and restart `pnpm dev` (or run `node packages/frontend/scripts/copy-wasm.mjs` directly). `pnpm build` and `build:dev` run the same pre-step without `--if-present`, so they hard-fail instead.
- **Docker template seeding:** seed templates are copied into the server image by the server `build` script that `docker/Dockerfile.server` runs (`src/templates/*.json` → `dist/templates/`; `templateService.ts` resolves them `__dirname`-relative). A stale image silently seeds no templates — rebuild with `--no-cache` to fix.
- **`tsx watch` boot time:** the server takes several seconds to bind; this is expected, not a hang.
- **`pnpm --filter server start` freshness guard:** the server refuses to start if `dist/` is stale relative to `src/` (`check-build-freshness`); CI enforces the same. There is no root `start` script — `pnpm start` at the repo root fails with a missing-script error.
- **Jest cache location:** every Jest package sets `cacheDirectory` to `.jest-cache/<pkg>/` in the repo root. The `/tmp` default is tmpfs on some hosts and fails with SIGBUS / quota-full — do not redirect it back to `/tmp`. The frontend runs vitest and has no such cache.
- **Port 5173 is a contract, not a preference:** both `vite dev` and `vite preview` bind `5173` with `strictPort: true`. A second Vite process (or the Docker `frontend` container) fails loudly on the occupied port instead of silently starting an undiscoverable server — the Playwright base URL, `ALLOWED_ORIGINS` and the E2E listener preflight all assume 5173.
- **Jest exclusions:** the server and collector configs ignore `*.integration.test.ts`; there is no root aggregator config, so no suite-level local exclusions apply.

## Air-Gap Mode

The air-gap guarantee is enforced at test time with `NETWORK_EGRESS_BLOCKED=1`: unit suites must stay green with the flag set, so any outbound call introduced by a dependency or a new test fails the run instead of silently reaching the network.

- CI runs this as a separate `test-airgap` job: it installs Rust + pinned `wasm-pack`, builds `packages/wasm-core/pkg/` and `native/rrf.node` **with network available**, then runs `pnpm --filter shared test`, `pnpm --filter server test`, `pnpm --filter frontend test` and `pnpm --filter @simmetric-chat/collector test` with `NETWORK_EGRESS_BLOCKED=1`. The parity tests read both artifacts from disk, so the proof is artifact-complete. The same job also runs the image-egress proof and the image-adapter import gate under the flag, so a new remote image engine or provider SDK import fails there instead of at runtime.
- The primary enforcement is the `airgap-grep` gate in the `test-unit` job (no outgoing HTTP primitives in the license service); the env flag is the runtime proof.
- Locally, run the same with the artifacts pre-built: `NETWORK_EGRESS_BLOCKED=1 pnpm test`. The frontend also exposes `pnpm --filter @simmetric-chat/frontend airgap:check` for its own static scan.
- The WASM binary is served from the app's own origin (`<base>/wasm/simmetric_wasm_core_bg.wasm`); there is no CDN or runtime fetch to a cross-origin host. See [WASM.md](./WASM.md) for the full chain.

## Branch Conventions

The default branch is `main`. Use descriptive branch names prefixed with the change type: `feat/widget-embed`, `fix/auth-token-expiry`, `docs/api-update`, and keep each branch focused on a single change.

Commit messages follow the conventional format `type(scope): description` (`feat`, `fix`, `test`, `refactor`, `ci`, `chore`, `docs`). Keep descriptions concise and in the imperative mood, with one logical change per commit.

## PR Process

All PRs require CI to pass before merging. Per [CONTRIBUTING.md](../CONTRIBUTING.md):

1. Branch from `main` with a type-prefixed name; commit as `type(scope): description`.
2. Add or update tests for any behavioral change (co-located in `__tests__/`; `.integration.test.ts` for real-Postgres suites; `cargo test` cases in the Rust module for WASM changes).
3. Touching source (`packages/*/src/**` excluding `__tests__/` at any depth, `packages/*/prisma/**`, root `prisma/**`, `src-tauri/**`, `docker/**` or `.github/workflows/**`) requires a `[Unreleased]` bullet in `CHANGELOG.md` (`pnpm changelog:check`); the gate diffs the full pushed range (`CHANGELOG_BASE_SHA`..`CHANGELOG_HEAD_SHA`, or `origin/main...HEAD`, never `HEAD~1`) and also requires the newest released section to carry at least one bullet. Write entries in English — the release workflow extracts the section verbatim into the GitHub Release notes. Each user-facing change contributes a bullet to `[Unreleased]`; `pnpm version:bump` refuses an empty `[Unreleased]` (exit 1, no file writes) and stays idempotent when the target version header already exists. A **release-bump range** (`version:bump` bumped the root `package.json` to the newest released section's version inside this range: head version === newest released version and base version differs) is exempt from the `[Unreleased]` requirement — the newest released section is the changelog entry for that range, and its non-empty check still applies; pushes after the release commit have base version === head version and the normal rule returns.
4. Schema changes require `pnpm audit:migrations` plus the regenerated `docs/MIGRATION_AUDIT.md` committed in the same PR.
5. String changes require all 8 locales (`pnpm i18n:check`).
6. New or updated dependencies must pass the npm allowlist (`scripts/license-policy-check.cjs`); Rust dependencies must pass `scripts/cargo-license-check.cjs`. After an npm dependency change, run `node scripts/generate-notices.cjs` and commit the regenerated `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` in the same PR.
7. Include the CLA acceptance line from [CLA.md](../CLA.md) in the PR description — the `cla-check` job fails the PR otherwise (maintainers use the `cla-signed` label for off-platform signatures).
8. Never run `git push` on a contributor's or agent's behalf — commits stay local and publication is an explicit user action.

Pre-PR checklist:

```bash
pnpm hooks:install    # one-time: install the pinned pre-commit and pre-push hooks
pnpm check:docs       # fast doc/boundary gate first (repo + tier boundaries, doc facts, license language, protocol table, doc commands, security pins, published links, Coolify upstream guard, compose URL posture)
pnpm check:push       # the pre-push chain: every gate except version:check
pnpm check            # check:push + version:check
pnpm check:full       # the above + the workspace test run (vitest + Jest + cargo test)
pnpm lint
pnpm typecheck
pnpm knip
pnpm test
pnpm test:e2e         # if frontend/UI changed
pnpm wasm:build       # if packages/wasm-core changed
pnpm check:wasm
pnpm --filter @simmetric-chat/wasm-core test
pnpm version:check
pnpm changelog:check
pnpm audit:migrations # if schema changed
pnpm i18n:check       # if strings changed
pnpm license:check-self
```

**The pre-push hook.** `pnpm hooks:install` copies both review-gated hooks
(`scripts/git-hooks/pre-commit`, `scripts/git-hooks/pre-push`) into the
per-clone `.git/hooks/`. The pre-push hook runs `pnpm check:push` and, when the
push touches `.github/workflows/**`, `actionlint` (if installed). `check:push`
is the same chain as `check` without `version:check`, because that gate is red
by design between a release bump and its tag — the hook must not block the push
that lets CI verify the release commit. A release is one commit and one push;
the tag is created only after that CI run is green.

**knip reads the workflows.** knip's GitHub Actions parser treats a plain
`node scripts/...` invocation in a workflow as an entry point. Changing that
line's shape — wrapping it in `timeout ... > "$LOG"`, for example — can drop
the script from knip's graph and surface every CLI export as dead code.
Declare the script in `knip.json`'s `entry` list rather than reverting the
workflow change.

CI (`.github/workflows/ci.yml`) runs on push to `main` (docs-only pushes — markdown, `docs/**`, LICENSE/SECURITY/CLA, `THIRD_PARTY_NOTICES.md`, `.gitignore` — skip the build/test workflow and are covered by `.github/workflows/docs-guard.yml`, which runs the repo-boundary, tier-boundary, tracked-generated, windows-ledger, check-doc-facts, changelog-language, protocol-table, doc-commands dry-run, license-language, doc-links, security-pins and gitleaks gates, and also triggers on pushes/PRs touching the gate scripts or the source paths those gates read; mixed code+docs commits run both), PRs targeting `main`, and a manual `workflow_dispatch` run: `lint-and-typecheck` (installs Rust + wasm-pack because frontend lint/typecheck cascade into the WASM build; includes `check:scripts`, the publication secret audit, the security-pins and doc-facts gates, `lint`, `typecheck`, `knip`, `i18n:check`, `changelog:check`), `cla-check` (PR-only), `test-unit` (MinIO service container for the S3 conformance arm; builds the WASM pkg and native addon, runs the Rust `cargo test` suite, the DLP/normalizer parity gates, the router-dedup and nginx-parity checks, plus the air-gap-grep, image-egress-grep, frontend air-gap, raw-500, FTS-locale-grep and test-count-cap gates), `test-integration-server`, `test-integration-collector`, `test-airgap` (the unit suite re-run with `NETWORK_EGRESS_BLOCKED=1`; also runs the image-egress proof and the image-adapter import gate), `migration-safety-check`, `test-e2e` (Playwright against `pgvector/pgvector:pg19`, followed by the E2E spec-coverage gate), `license-policy-check` (regenerates `THIRD_PARTY_NOTICES.md` + `docs/LICENSE_AUDIT.md` and fails on drift; runs the cargo license gate), `repo-boundary-check` (`repo-boundary-check.cjs` + `coolify-upstream-guard.cjs` + `tier-boundary-check.cjs`, then the publication assembly gate `prepare-public-release.cjs` and a tier scan of the assembled `.public-release` tree), `compose-config` (validates the main compose file, the Coolify template, and the six-service Coolify Service template structurally and through a rendered `docker compose config`), `audit-prod` (the network-only production audit that gates `build`), `build` (with a frontend build smoke and a dist-freshness check), `tauri-build` (Linux: produces the `.deb`/AppImage and gates their contents, followed by headless smoke jobs on Ubuntu 22.04 and Fedora 45), `tauri-build-windows` (NSIS installer, followed by a clean-machine smoke job) and `tauri-build-macos` (arm64 `.dmg`, followed by a clean-machine smoke job), and `security` (gitleaks scan). A `changes` job computes per-platform filters (`tauri_linux`, `tauri_windows`, `tauri_macos`, `e2e`) and fails closed — a git error or an unknown base SHA runs every scoped job instead of skipping it. Shared desktop inputs (`packages/**`, the workspace manifests, `turbo.json`, the workflows) widen all three desktop platforms; platform-only files narrow to their own platform. `test-e2e` is scoped to `packages/{frontend,server,widget,shared}/`, `e2e/`, `playwright.config.*`, the manifests and the workflows. A manual `workflow_dispatch` runs everything unless the `ci_scope` input (or the `CI_SCOPE` repository variable for push/PR) selects a desktop-only run (`tauri-macos`, `tauri-windows`, `tauri-linux`, or `tauri-all`), which runs only that platform's build/smoke set plus `changes` and `lint-and-typecheck`.

## See also

- [Documentation index](./INDEX.md)
- [Getting Started](./GETTING_STARTED.md) — prerequisites, install, first run
- [Testing Guide](./TESTING.md) — test framework, integration harness, E2E
- [WASM Pipeline](./WASM.md) — rust crates, parity gates, same-origin loader
- [Architecture](./ARCHITECTURE.md) — system overview and data flow
- [Repository Boundaries](./REPO_BOUNDARIES.md) — the 4-repo map: what may reference the private sibling packages, and where the loader seams are
- [Contributing Guide](../CONTRIBUTING.md) — full conventions, CLA, security/RBAC/license details
