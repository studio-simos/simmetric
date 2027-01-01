<!-- generated-by: gsd-doc-writer -->
# Contributing to Simmetric Chat

Thank you for contributing to Simmetric Chat — a local-first, privacy-first AI chat workspace with RAG, RBAC, and full air-gap capability. This document covers the conventions and process for contributing to the community repository.

## Contributor License Agreement

By submitting a pull request, issue, or any other contribution, you agree to the [Contributor License Agreement](CLA.md) (v1.0). The CLA protects the project's dual-license model (AGPL-3.0-or-later community + proprietary commercial enterprise plugin) by ensuring the maintainer has the rights to distribute contributions under both licenses.

Include this line in your PR description:

```
I have read and agree to the Simmetric Chat Contributor License Agreement (v1.0).
```

The CI `cla-check` job verifies the acceptance line on every pull request (`scripts/check-cla.cjs`). Maintainers and automation accounts are exempt, and the maintainer can record an off-platform signature with the `cla-signed` label.

## Development Setup

See [GETTING_STARTED.md](docs/GETTING_STARTED.md) for prerequisites and first-run instructions, and [DEVELOPMENT.md](docs/DEVELOPMENT.md) for local development setup (build commands, environment configuration, code style).

Quick reference:

- **Prerequisites**: Node.js `>=26.0.0`, pnpm `12.30.1` (pinned via `packageManager` in the root `package.json`), PostgreSQL 19 with the pgvector extension 0.8.7 (local dev/Compose images pin `pgvector/pgvector:0.8.7-pg19`; CI service containers use `pgvector/pgvector:pg19`), and a Rust stable toolchain for the WASM/native crates (`wasm32-unknown-unknown` target plus `wasm-pack` 0.15.1, the version CI installs).
- **Install**: `pnpm install` from the repo root. pnpm strictness enforces no phantom dependencies — every import must be declared in the consuming package's `package.json`.
- **Environment**: copy the root `.env.example` to `.env` (gitignored, never commit it). The root `.env` is the single runtime config — per-package `.env` files are not read (the tracked `packages/server/.env.test` is test-only).
- **Database**: run `pnpm db:generate` before build/lint/typecheck/test, then `pnpm db:migrate` and `pnpm db:seed` for a fresh local DB. Turbo's `build` task depends on `db:generate`.
- **Native and WASM builds**: the workspace includes two Rust-backed packages — `packages/wasm-core` (Rust → WASM via `pnpm wasm:build`, used by the frontend) and `packages/wasm-core-node` (native napi RRF addon via `pnpm --filter @simmetric-chat/wasm-core-node build`, loaded by the server with no TS fallback). Turbo orders the WASM core build for `build`, `lint`, `typecheck` and `test`, and the native addon build for `build`, `test` and server `dev`; `pnpm dev` does not build the WASM core (the root `dev` task has no `dependsOn` and the frontend has no `dev` edge), but the frontend `dev` script runs `node scripts/copy-wasm.mjs --if-present` before `vite dev`, so after `pnpm wasm:build` the binary is copied into `public/wasm/` automatically on the next `pnpm dev`; with no build present, dev still starts and the loader reports `wasm-load-failed`. Direct package runs such as `pnpm --filter server test:integration` bypass Turbo and need the native addon pre-built.
- **Run**: `pnpm dev` starts all four services (server `:3000`, frontend `:5173`, collector `:3210`, widget `:3211`) plus `@simmetric-chat/shared` in `tsc --watch` mode; it builds the native RRF addon first but not the WASM core (see the previous bullet).
- **Scoped commands**: use `pnpm --filter <pkg> <script>` to run a command in one package (e.g., `pnpm --filter server test`).
- **Read the AGENTS guides first**: the root `AGENTS.md` plus a per-package `AGENTS.md` in each application package (`packages/server`, `packages/frontend`, `packages/collector`, `packages/widget`, `packages/shared`) hold package-specific conventions; the two Rust crates have their own `README.md` and are covered in [WASM.md](docs/WASM.md).
- **Shared rebuilds**: after editing `packages/shared/src/**`, rebuild it (`pnpm --filter @simmetric-chat/shared build`) or run through Turbo, otherwise the server tests a stale `shared/dist`.
- **Git hooks**: `pnpm hooks:install` copies the pinned `pre-commit` and `pre-push` hooks from `scripts/git-hooks/` into `.git/hooks/`. The `pre-commit` hook runs the Broken Windows ledger consistency gate (`scripts/check-windows-ledger.cjs`) when `.planning/WINDOWS.md` is staged; the `pre-push` hook runs `pnpm check:push` (and `actionlint` when the push touches `.github/workflows/` and actionlint is installed), so no push leaves the clone without the local gate chain. Both hooks are optional locally — the same gates run in CI (the ledger gate in the Docs Guard workflow, the rest across the `ci.yml` jobs). Skip with `git commit --no-verify` / `git push --no-verify` only for a known grandfathered row or an environment that cannot run the chain, never to bypass a real failure.

## Coding Standards

- **Linting**: `oxlint` (`.oxlintrc.json` at repo root). Run `pnpm lint` across all packages. Several rules are intentionally `warn` with debt documented in the config / `docs/OXLINT_MIGRATION.md` — do not "fix" them as drive-by changes.
- **Type checking**: TypeScript strict mode in all five TypeScript packages (`shared`, `server`, `frontend`, `collector`, `widget`); run `pnpm typecheck`. Avoid `any` where possible; narrow errors with `err instanceof Error ? err.message : String(err)` in catch blocks. The two Rust crates are checked by `cargo` through their package builds, not by `tsc`.
- **Formatting**: No Prettier or Biome — oxlint and TypeScript strict mode enforce style. Respect each package's `tsconfig.json` `module` setting: `frontend` is ESM (`module: ESNext`, plus `"type": "module"`), while `server`, `collector`, `shared` and `widget` are CommonJS (`module: commonjs`; `widget` also pins `"type": "commonjs"`). The root manifest is ESM via `"type": "module"` and has no `tsconfig.json` of its own.
- **Dead code**: `pnpm knip` runs the dead-code gate (unused files, dependencies, exports) against the allowlists in `knip.json` (including the WASM crate script entries). Keep the gate green; only document a new allowance when it is intentional.
- **License headers**: TypeScript/TSX files under `packages/*/src/**` carry the AGPL-3.0-or-later SPDX header — except `packages/shared/src/**`, which carries the dual `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial` expression — and Rust sources under `packages/wasm-core/src`, `packages/wasm-core-node` and `src-tauri` carry the AGPL-3.0-or-later header; each Cargo manifest declares `license = "AGPL-3.0-or-later"`. When you create new TS/TSX files, run `node scripts/add-headers.cjs` (idempotent; it covers the five TypeScript `src/` trees only — copy the existing Rust header shape by hand for new `.rs` files; `scripts/license-artifacts.test.cjs` pins the `src-tauri` ones). Never remove or rewrite existing headers.
- **Rust/WASM changes**: the WASM core has its own unit suite (`pnpm --filter @simmetric-chat/wasm-core test`, i.e. `cargo test`) and a build-output gate (`pnpm wasm:build && pnpm check:wasm`). The frontend runs DLP and normalizer parity tests against the built `.wasm`; the server imports the native RRF addon at module load, so a broken native build fails loud rather than degrading.
- **Schemas**: define Zod schemas only in `packages/shared/src/schemas/` — never redeclare them per package — and validate with `safeParse` in handlers.
- **RBAC and license gating**: every new endpoint declares its required permissions through `requirePermission()` or `requireAdmin()` from `packages/server/src/middleware/rbac.ts`; permission names live in `packages/shared/src/constants/permissions.ts`. Enterprise-only features gate through `requireFeature()` / `requireFeatureLimit()` in `packages/server/src/middleware/license.ts`, using the flag union in `packages/shared/src/constants/license.ts` — never check the license tier ad hoc inside a handler.
- **CI enforcement**: `.github/workflows/ci.yml` runs `pnpm check:scripts`, `pnpm lint`, `pnpm typecheck`, `pnpm knip`, the i18n parity gate, `pnpm changelog:check`, the test suites (including the Rust unit suite and WASM parity gates), and the rest of the pipeline on every push to `main` and every pull request. Docs-only pushes are covered by Docs Guard — see below. All checks must pass before a PR can be merged.

## Branch and Commit Conventions

- **Default branch**: `main`.
- **Branch naming**: descriptive names prefixed with the change type — e.g., `feat/widget-embed`, `fix/auth-token-expiry`, `docs/api-update`.
- **Commit messages**: conventional format `type(scope): description`. Common types: `feat`, `fix`, `test`, `refactor`, `ci`, `chore`, `docs`. Keep descriptions concise and in the imperative mood ("add" not "added").
- **Atomic commits**: one logical change per commit; avoid mixing unrelated refactors with feature work.
- **Never push on an agent's behalf (HART rule)**: automated agents and coding assistants must never run `git push`. Commits stay local by default; publication to any remote is always an explicit user action. See the root [AGENTS.md](AGENTS.md) for the full contract.

## PR Guidelines

- **Fork/branch** from `main` using the branch naming above; keep PRs focused on a single change.
- **CLA**: include the acceptance line from [CLA.md](CLA.md) in the PR description — the `cla-check` CI job fails the PR otherwise (bots/maintainers exempt; `cla-signed` label for off-platform signatures).
- **Tests**: add or update tests for any behavioral change. Unit tests are co-located with the code: `__tests__/**/*.test.ts` in the Jest packages (shared, server, collector, widget), and `src/**/*.{test,spec}.{ts,tsx}` under `packages/frontend` (which runs vitest). Rust changes need `cargo test` for the affected crate — `pnpm --filter @simmetric-chat/wasm-core test` for the WASM core, or `cargo test` inside `packages/wasm-core-node` for the native addon (no package-script wrapper). Real-PostgreSQL integration tests use `.integration.test.ts` (`pnpm --filter server test:integration`); build the native addon first (`pnpm --filter @simmetric-chat/wasm-core-node build`) because that direct run bypasses Turbo. `pnpm test` itself is Postgres-free (DB mocked) and builds the WASM/native prerequisites through Turbo.
- **Migration safety**: if your PR includes Prisma schema changes, migrations MUST be additive-only — no `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, or `DELETE FROM` — every `DELETE FROM` is flagged, filtered or not (Prisma's foreign-key drop/re-add, `DROP INDEX`, and `DROP DEFAULT` are metadata-only and are not flagged). Run `pnpm audit:migrations` and commit the regenerated `docs/MIGRATION_AUDIT.md` in the same PR — CI fails on drift. Destructive migrations require explicit consent via the `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` repository variable (set to `yes`, `1`, or `true` in Settings → Secrets and variables → Actions → Variables). See [MIGRATION_SAFETY.md](docs/MIGRATION_SAFETY.md).
- **i18n strict parity**: if you add user-facing strings, add keys for all 8 locales (`en`, `it`, `de`, `es`, `fr`, `pt`, `ru`, `zh`) — no locale may lag. Run `pnpm i18n:check`, which runs the frontend and widget gates: both check base-key parity against `en` (the widget gate also rejects empty values), and the frontend gate additionally validates plural forms via `Intl.PluralRules` and unresolved literal `t()` / template-prefix usage. The locale catalogues live in `packages/frontend/src/i18n/locales/*.json` and `packages/widget/src/widget/i18n/*.json`; the gates derive the expected keys from them rather than from a hand-maintained list.
- **Dependency licenses**: new or updated dependencies must pass two per-dependency allowlists — `scripts/license-policy-check.cjs` for npm and `scripts/cargo-license-check.cjs` for the Rust crates (`wasm-core` and `wasm-core-node`, with documented `Unicode-3.0` allowances for `unicode-ident` and the ICU4X crates in the Tauri tree). After an npm dependency change, run `node scripts/generate-notices.cjs` and commit the regenerated `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` in the same PR — CI fails on drift. Do not describe the project as using the old permissive license; it is AGPL-3.0-or-later.
- **Version discipline**: `pnpm version:check` fails if the root `package.json` major.minor drifts from the latest git tag; resync with `pnpm version:bump <tag-version>` if flagged. The bump updates the root, the five TypeScript package manifests, the two Tauri manifests (`tauri.conf.json` and `Cargo.toml`), the four project image tags in `templates/compose/simmetric-chat.yaml`, and the CHANGELOG; it refuses an empty `[Unreleased]` (exit 1, no file writes) unless the target version header already exists (idempotent no-op). The release workflow re-checks `package.json` against the release tag.
- **Changelog**: `pnpm changelog:check` diffs the full pushed range (`CHANGELOG_BASE_SHA`..`CHANGELOG_HEAD_SHA`, or `origin/main...HEAD`, never `HEAD~1`). If your PR touches source — `packages/*/src/**` (excluding `__tests__/` at any depth), `packages/*/prisma/**`, root `prisma/**`, `src-tauri/**`, `docker/**` or `.github/workflows/**` — add a `[Unreleased]` entry to `CHANGELOG.md`; the newest released section must also carry at least one bullet. The one exemption is a release-bump range (the push containing a `version:bump` commit, where the working-tree root `package.json` version equals the newest released section's version and the base version differs): `[Unreleased]` is expected empty there, while the newest released section still needs its bullet. Write entries in **English**: the release workflow extracts the section verbatim into the GitHub Release notes, and `pnpm changelog:check` rejects Italian narrative prose (quoted UI/error strings are exempt).
- **No secrets**: never stage `.env` files, API keys, JWT secrets, or `LICENSE_KEY` values. (The license public key is not a secret — it ships in source by design; the private minting half lives only in the separate `simmetric-license-tool` repo.)
- **Docs**: most files under `docs/` are tracked normally (`git add docs/...`; no `-f` flag needed), but a few internal docs are gitignored (e.g. `docs/LICENSE_DECISION.md`, `docs/COPY_VERDICTS.md`, `docs/LICENSE_KEY_ROTATION.md`). Docs and test fixtures must never contain real user data — use synthetic data only (see [DLP_EVAL.md](docs/DLP_EVAL.md)). Links in published docs must resolve to tracked paths that survive publication filtering — never link `.planning/**`, gitignored/excluded internal docs, or the generated desktop build trees (`src-tauri/target`, `src-tauri/binaries`, `src-tauri/runtime`); `node scripts/check-doc-links.cjs` (part of `pnpm check:docs`) enforces this.
- **Enterprise IP boundary**: the private plugins live in SEPARATE private sibling repositories — `simmetric-enterprise/` → `@simmetric-chat/enterprise`, `simmetric-saas/` → `@simmetric-chat/saas`, and `simmetric-web-studio/` → `@simmetric-chat/web-studio` — plus `simmetric-license-tool` for key minting (see [REPO_BOUNDARIES.md](docs/REPO_BOUNDARIES.md) for the boundary matrix). The community repo imports NOTHING from them. The sanctioned seams are the two-step `require.resolve()` → `require()` pair in `packages/server/src/services/pluginLoaderCore.ts`, re-exported by the thin `enterpriseLoader.ts`, `saasLoader.ts` and `webstudioLoader.ts` facades; the native-first `require.resolve()` in `managedLoader.ts` (graceful Community-mode fallback when absent); and the native-wins probe in `pluginManagerService.ts`. Cross-repo contracts live in `@simmetric-chat/shared` (`packages/shared/src/schemas/plugin.schema.ts`, `packages/shared/src/connectors/platformAdapter.ts`). Never add a direct import from community code to private code — the CI `repo-boundary-check.cjs` and `tier-boundary-check.cjs` gates fail the build on any reference outside the allowlisted seams. The tier gate also rejects new enterprise/SaaS/web-studio identifiers and tier-named paths without an explicit, reasoned allowlist entry.
- **Review**: all PRs require CI to pass; request review from a maintainer for significant changes.

### Pre-PR Checklist

Run locally before opening a PR:

```bash
pnpm hooks:install      # one-time: install the pinned pre-commit + pre-push hooks (optional;
                        # pre-push enforces `pnpm check:push`)
pnpm check:docs         # fast docs/boundary gate (repo + tier boundaries, Coolify upstream
                        # guard, doc facts, license language, protocol table, doc commands,
                        # security pins, published links, compose URL posture)
pnpm check:push         # the pre-push chain: every gate in `pnpm check` except version:check
                        # (deliberately red between a version bump and its tag)
pnpm check              # every local gate: hygiene, docs gates, script self-tests,
                        # db:generate + shared build, typecheck, lint, knip,
                        # changelog/version/i18n/license checks (self + sync),
                        # deps:check, secret scan
pnpm check:full         # pnpm check + the full unit battery (vitest for the frontend,
                        # Jest for the other packages)
pnpm lint               # oxlint across all packages
pnpm typecheck          # TypeScript strict-mode checking across all packages
pnpm knip               # Dead-code gate (unused files/deps/exports) against knip.json
pnpm test               # Unit tests (vitest for the frontend, Jest for the other packages)
pnpm test:e2e           # Playwright E2E browser tests (if frontend/UI changed)
pnpm wasm:build         # Build the WASM core (if packages/wasm-core changed)
pnpm check:wasm         # Assert the wasm-pack output (JS glue, .wasm, .d.ts) exists
pnpm --filter @simmetric-chat/wasm-core test   # cargo unit tests for the Rust core
pnpm version:check      # Root package.json major.minor matches latest git tag
pnpm changelog:check    # CHANGELOG.md [Unreleased] + newest-release entries present (if source changed)
pnpm audit:migrations   # Migration audit (if schema changed) — commit docs/MIGRATION_AUDIT.md in the same PR
pnpm i18n:check         # i18n key/plural parity across all 8 locales (if strings changed)
pnpm license:check-self # Assert root + five package license fields (shared = dual expression)
```

If you changed npm dependencies, also run `node scripts/generate-notices.cjs` and commit `THIRD_PARTY_NOTICES.md` + `docs/LICENSE_AUDIT.md`. If you changed Rust dependencies, `node scripts/cargo-license-check.cjs` must pass (CI runs it; it needs `cargo metadata`).

`pnpm check` runs `pnpm db:generate` and rebuilds `@simmetric-chat/shared` before typecheck/lint/knip, so a stale Prisma client or `shared/dist` cannot produce a misleading local failure. `pnpm check:push` is the same chain without `version:check` (the pre-push hook runs it, because `version:check` is red by design between a version bump and its tag). For docs-only changes, `pnpm check:docs` is the fast subset; running only one of its scripts can miss a boundary violation or a dead published link that CI then catches on push.

**IP boundary applies to every mention, not just imports.** `node scripts/repo-boundary-check.cjs` fails on any reference to a private package name (`@simmetric-chat/enterprise`, `@simmetric-chat/saas`, `simmetric-license-tool`, `../simmetric-enterprise`, `../simmetric-saas`, `../simmetric-license-tool`) outside the allowlisted seams — including prose, comments, READMEs and runbooks. Its companion `node scripts/tier-boundary-check.cjs` does the same for enterprise/SaaS/web-studio tier identifiers and tier-named paths. Both are part of `pnpm check:docs` (and therefore `pnpm check`); run them after touching docs as well as code.

CI (`.github/workflows/ci.yml`) runs on every push to `main`, every PR targeting `main`, and a manual `workflow_dispatch`. Docs-only pushes (`**.md`, `docs/**`, `LICENSE*`, `THIRD_PARTY_NOTICES.md`, `SECURITY.md`, `CLA.md`, `.gitignore`) skip the build/test workflow and are covered by the **Docs Guard** workflow (`.github/workflows/docs-guard.yml`): repo/tier boundary, gitleaks, and the deterministic doc gates below. Mixed code+docs commits run both. A `changes` job path-scopes the costliest suites: `test-e2e` runs only when the change touches `packages/{frontend,server,widget,shared}/`, `e2e/`, the Playwright config, the manifests or the workflows, and each desktop job runs only when its platform output (`tauri_linux` / `tauri_windows` / `tauri_macos`) is true. The filter fails closed — an unknown base, a manual dispatch or a git error runs everything; a manual dispatch `ci_scope` input (or the `CI_SCOPE` repository variable) can instead restrict a run to a desktop-only scope (`tauri-linux`, `tauri-windows`, `tauri-macos`, `tauri-all`), gating off every other job. The jobs are:

- `lint-and-typecheck` — `pnpm check:scripts`, the publication-secret audit (`scripts/audit-publication-secrets.cjs`), the security-pins gate (`scripts/security-pins-check.cjs`), the doc-facts gate (`scripts/check-doc-facts.cjs`), `pnpm lint`, `pnpm typecheck`, the knip dead-code gate, `pnpm i18n:check`, and `pnpm changelog:check` (with the Rust toolchain installed because frontend lint/typecheck cascade into `wasm:build`).
- `cla-check` — PR-only; verifies the CLA acceptance line in the PR body (`scripts/check-cla.cjs`), with the `cla-signed` label as the maintainer override.
- `test-unit` — the unit suite (vitest for the frontend, Jest for the other packages) with a MinIO service container for S3 conformance; also builds the WASM core and runs the Rust cargo unit tests, the DLP/normalizer parity gates, the router-dedup gate, the nginx config parity check, and the grep/count gates: no outbound HTTP primitives in the license service, no remote resources in the frontend `src` and `public` trees (air-gap), no provider SDKs imported by the image adapters (the image egress gate), no English-only `to_tsquery`/`plainto_tsquery` literals outside `ftsService.ts` (RAG locale regression), no internal error text in 5xx bodies (raw-500 gate), and the community-suite test-count cap (threshold + recalibration history live in the `Test-count guard` step of `.github/workflows/ci.yml` — do not restate the number).
- `test-integration-server` and `test-integration-collector` — the real-PostgreSQL integration suites (server and collector), each building `@simmetric-chat/shared` first; only `test-integration-server` also installs the Rust toolchain and builds the native RRF addon (`wasm-core-node`), because it invokes Jest directly and bypasses Turbo's native-build edge.
- `test-airgap` — the unit suite re-run with `NETWORK_EGRESS_BLOCKED=1` (including the WASM build under the egress block).
- `migration-safety-check` — `pnpm audit:migrations` plus a drift check on the committed `docs/MIGRATION_AUDIT.md`, and consent enforcement for destructive migrations.
- `test-e2e` — Playwright against a `pgvector/pgvector:pg19` service container (path-scoped by `changes`; see above).
- `license-policy-check` — the npm and cargo per-dependency allowlists, regeneration and drift checks for `THIRD_PARTY_NOTICES.md` / `docs/LICENSE_AUDIT.md`, the project-self license check, the license-artifact conformance test, and the stale old-permissive-license reference gate.
- `audit-prod` — the network-only production audit (`node scripts/deps-check.cjs --audit`, the same command as `pnpm deps:check:audit`), which gates `build`; a registry outage or a high/critical production advisory fails the job.
- `repo-boundary-check` — `scripts/repo-boundary-check.cjs`, `scripts/coolify-upstream-guard.cjs` and `scripts/tier-boundary-check.cjs`, plus the publication assembly gate (`scripts/prepare-public-release.cjs`) and a tier scan of the assembled public tree (both zero-dependency; community code must not reference private plugin packages, license-minting paths, or enterprise/SaaS/web-studio tier identifiers outside the allowlisted seams).
- `compose-config` — validates that the main compose file and the Coolify compose template interpolate (`docker compose config -q`), runs the structural and render checks on the six-service Coolify Service template (`scripts/coolify-template-check.cjs`), enforces Postgres image/mount parity, and runs the PG16-preflight smoke.
- `build` — `pnpm build` (including the WASM/native cascade), the frontend build smoke, and a build-freshness check (compiled server `dist` not stale relative to `src`).
- `tauri-build` — builds the Linux desktop bundles (`.deb` and AppImage) on Ubuntu 22.04 with the WebKitGTK/GTK bundle toolchain; `tauri-build-windows` builds the Windows NSIS installer on `windows-latest`; `tauri-build-macos` builds the macOS arm64 `.app`/`.dmg`. All three depend on `lint-and-typecheck` and are path-scoped per platform.
- `tauri-smoke-ubuntu22` and `tauri-smoke-fedora45` — install and launch the built Linux bundles under Ubuntu 22.04 and a Fedora 45 container; `tauri-smoke-windows` and `tauri-smoke-macos` do the clean-machine install/launch smoke for the Windows installer and the macOS dmg. The packaged artifacts are exercised rather than only compiled.
- `security` — gitleaks secret scan of the working tree.
- **Docs Guard** (`.github/workflows/docs-guard.yml`) — the same repo-boundary, tier-boundary and gitleaks gates plus `check-doc-facts`, `verify-protocol-table`, `verify-doc-commands --dry-run`, `check-tracked-generated`, `check-windows-ledger`, `check-license-language`, `check-doc-links`, `security-pins-check` and the changelog English-language gate (`CHANGELOG_LANGUAGE_ONLY=1 node scripts/changelog-check.cjs`). Runs on doc-only pushes (which the main workflow skips) and on any PR touching docs, the gate scripts, or the code paths those gates read (permissions, env schema, server routes, widget sources).

## Issue Reporting

Report bugs and request features via [GitHub Issues](https://github.com/studio-simos/simmetric/issues).

For bug reports, include:

- Steps to reproduce the issue
- Expected behavior vs. actual behavior
- Environment details: Node.js version (`node --version`), pnpm version (`pnpm --version`), PostgreSQL version, Rust/wasm-pack version if the WASM or native build is involved, browser (if frontend), and any relevant configuration

For feature requests, include:

- A clear description of the feature and the problem it solves
- Any relevant use cases or examples
- Whether the feature should be gated behind the Enterprise license (see [CONFIGURATION.md](docs/CONFIGURATION.md) for the feature-flag list)

## Security Issues

**Do NOT open a public GitHub issue for security vulnerabilities.** Report vulnerabilities privately via GitHub Security Advisories (the **Security** tab of this repository → **Report a vulnerability**). See [SECURITY.md](SECURITY.md) for the full policy, response timelines, and scope.

## License

By contributing, you agree that your contributions will be licensed under **AGPL-3.0-or-later** (see the [LICENSE](LICENSE) file), with the dual-license grant described in the [CLA](CLA.md) covering the proprietary enterprise plugin. The private plugins themselves are not part of this repo and are never imported by community code. `packages/shared` is the contract kernel and its manifest carries the dual SPDX expression `AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial`; the other TypeScript packages and the root are AGPL-only, and `pnpm license:check-self` pins those fields.

---

## See also

- [Documentation index](docs/INDEX.md) — hub for all canonical dev docs
- [Getting Started](docs/GETTING_STARTED.md) — install, configure, first run
- [Development Guide](docs/DEVELOPMENT.md) — local development setup and build commands
- [Testing Guide](docs/TESTING.md) — test framework, commands, integration harness, E2E
- [WASM Guide](docs/WASM.md) — Rust → WASM core and the native RRF addon
- [Migration Safety](docs/MIGRATION_SAFETY.md) — additive-only policy and consent flow
- [Repository Boundaries](docs/REPO_BOUNDARIES.md) — the four-repo map and tier gates
- [Scaling Guide](docs/SCALING.md) — multi-instance deployment, Redis layer, pg-boss schedulers
