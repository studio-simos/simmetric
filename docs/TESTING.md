<!-- generated-by: gsd-doc-writer -->

# Testing Guide

Simmetric Chat runs **six test tasks across seven packages**: **vitest 5** (`^5.1.1`, jsdom) for the frontend, **Jest 30** (`^30.5.2`, with the `@swc/jest ^0.2.39` transform) for shared, server, collector and widget, **`cargo test`** for the Rust `packages/wasm-core` crate (99 unit tests), and **Playwright 1.66** (`^1.66.1`) for end-to-end browser tests. HTTP-level integration tests use **supertest 7** (`^7.3.2`). A seventh, non-workspace suite lives in the **desktop shell** (`src-tauri/`): a Rust crate with **118 `#[test]` functions**, exercised through a Docker-backed cargo harness on Linux plus headless smoke runs of the packaged `.deb`/AppImage, NSIS installer and macOS `.dmg`. Tests run on **Node >= 26** with **pnpm 12.30.1** (pinned via `packageManager`); the WASM and native RRF artifacts additionally need a Rust toolchain, the `wasm32-unknown-unknown` target and `wasm-pack` whenever they are not already built, and the Linux desktop suites need Docker with the Linux bundle toolchain (WebKitGTK 4.1 dev packages) unless run on the native Windows/macOS CI runners. This document covers how the suites are organized, how to run them, and what the CI pipeline enforces.

## Test framework and setup

### Suite layout

| Layer | Tool | Environment | Database | Location |
|---|---|---|---|---|
| Frontend unit / component | vitest 5 | jsdom (opt out per file with `@vitest-environment node`) | Mocked (no DB) | `packages/frontend/src/**/*.{test,spec}.{ts,tsx}` |
| Other TS package unit | Jest 30 + `@swc/jest` | Node | Mocked (no DB) | `packages/{shared,server,collector,widget}/src/**/__tests__/**/*.test.ts` |
| Server integration | Jest 30 + supertest 7 | Node | Real PostgreSQL (template + per-worker clone; port 5434 locally) | `packages/server/src/**/__tests__/**/*.integration.test.ts` |
| Collector integration | Jest 30 + `@swc/jest` | Node | Real PostgreSQL (pgvector, port 5433) | `packages/collector/src/**/__tests__/**/*.integration.test.ts` |
| Rust unit (`wasm-core`) | `cargo test` | Host (native) | None | `packages/wasm-core/src/**` — `dlp/tests.rs`, `normalizers-tests.rs`, `rrf-tests.rs`, plus inline `#[cfg(test)]` modules |
| WASM / native parity | vitest 5 (frontend) + Jest 30 (server) | jsdom / Node | None (server module graph mocked) | `packages/frontend/src/lib/__tests__/*-parity.test.ts`, `packages/server/src/services/__tests__/rrfNative*.test.ts` |
| E2E | Playwright | Chromium | Real PostgreSQL (dedicated `simmetricchat_e2e` locally; throwaway DB in CI) | `e2e/*.spec.ts` |
| Desktop Rust unit (`src-tauri`) | `cargo test` via `scripts/tauri/cargo-test.sh` on Linux; native `cargo test --manifest-path src-tauri/Cargo.toml` in the Windows/macOS CI jobs | Docker container (Rust 1.100 + WebKitGTK 4.1 dev) on Linux; native Windows/macOS runner otherwise | None | Inline `#[cfg(test)]` modules under `src-tauri/src/**` |
| Desktop packaged smoke | Node harness (`scripts/tauri/smoke-desktop.cjs`, `smoke-desktop-windows.cjs`, `smoke-desktop-macos.cjs`) | Headless X (`xvfb-run` + `dbus-run-session`) inside the Linux artifact's distro; clean-machine Windows/macOS runners for their installers | Bundled PostgreSQL 19 inside the artifact (pgvector arm) or the collector ingest path (LanceDB arm) | `scripts/tauri/smoke-desktop*.cjs` |

The Jest configs (four project configs plus three integration configs) all declare **`@swc/jest`** as their TypeScript transform. The frontend runs through Vite's own transform pipeline (`vitest.config.ts`), so it needs no Jest transformer. Both Rust crates (`wasm-core` and the desktop shell) use cargo's built-in test harness; neither has a Jest/vitest config.

The dated TypeScript 7.1.2 compatibility spike and its verdict are recorded in [TYPESCRIPT7_SPIKE.md](TYPESCRIPT7_SPIKE.md).
The dated evaluation of Ollama's upstream integration tests and its app-level opt-in proposal are recorded in [OLLAMA_INTEGRATION_TESTS.md](OLLAMA_INTEGRATION_TESTS.md).

### Package test runners

Turborepo runs each package's own runner; there is **no root aggregator** (the former root `jest.config.cjs` was removed on 2026-10-24 — `jest` is not a root dependency, so the file could not be invoked):

1. `packages/frontend/vitest.config.ts` — the frontend runner
2. `packages/shared/jest.config.js`
3. `packages/server/jest.config.js`
4. `packages/collector/jest.config.js`
5. `packages/widget/jest.config.js`
6. `packages/wasm-core` — `test` script is `cargo test`

That is **four Jest projects**, **one vitest project** and **two cargo suites** (the WASM core, inside turbo, and the desktop shell, outside it). `packages/wasm-core-node` has no test script: the native addon has no suite of its own and is validated through the server-side native parity and missing-artifact suites described below. The desktop shell is **outside the pnpm workspace and the turbo graph** (`src-tauri/Cargo.toml` is a standalone crate), so `turbo test` never invokes it; it runs through `scripts/tauri/cargo-test.sh` on Linux (the Windows and macOS CI build jobs run `cargo test --manifest-path src-tauri/Cargo.toml` natively) and the headless smoke harnesses. Three more Jest configs cover real-database and no-database integration arms: `packages/server/jest.config.integration.js`, `packages/server/jest.config.integration-nodb.js`, and `packages/collector/jest.config.integration.cjs`.

Per-package `testPathIgnorePatterns` exclude only `*.integration.test.ts` (server, collector); the frontend's vitest run includes `src/**/*.{test,spec}.{ts,tsx}`. `check-build-freshness.test.ts` is part of the server unit suite; CI's `build` job additionally runs the freshness check directly as a script (`check-build-freshness.cjs`).

### Per-package Jest facts

- **shared** — `node` environment, `src/__tests__/**/*.test.ts`. Pure Zod schema/constant tests; no dependencies beyond `zod` are mocked. `TMPDIR` is redirected to `~/.jest-tmp` (outside the repo tree so `loadEnv.test.ts` marker-walk fixtures cannot collide with the real workspace marker).
- **server (unit)** — `node` environment; roots `src` + `scripts`; matches `**/__tests__/**/*.test.ts` and excludes `*.integration.test.ts`. Loads `packages/server/.env.test` via the `setupFiles` entry `src/__tests__/helpers/setupEnv.ts`; all three server configs (unit, integration, integration-nodb) use the same `setupFiles` entry, so they resolve one environment. Maps `@simmetric-chat/shared` to `../shared/dist/index.js`. Pins `maxWorkers: 4` (the filesystem-swap/serialization suites are contention-sensitive at the default worker count) and `testTimeout: 15000`.
- **frontend** — **vitest** (`vitest.config.ts`), `jsdom` environment by default; includes `src/**/*.{test,spec}.{ts,tsx}`, so suites live in `src/test/` (and anywhere else under `src/`). `setupFiles: ["./src/test/setup.ts"]` loads `@testing-library/jest-dom/vitest` and the jsdom polyfills (`matchMedia`, `scrollIntoView`, `scrollTo`, `elementFromPoint`). `i18next`/`react-i18next` are inlined through `server.deps.inline` so `vi.resetModules()` really reboots their singleton. The `@/` alias, the shared-source alias, and the `@wasm-core` alias (pointing at `../wasm-core/pkg/simmetric_wasm_core.js`) are declared in the config (vitest does not read `tsconfig` paths).
- **widget** — `node` environment; `src/__tests__/**/*.test.ts`. Maps `@simmetric-chat/shared` to shared **source** (`../shared/src/index.ts`).
- **collector** — `node` environment; excludes `*.integration.test.ts` (mirrors the server pattern). Maps `@simmetric-chat/shared` to `../shared/dist/index.js`.
- **wasm-core** — `cargo test` runs **99** `#[test]` functions: 34 in `src/dlp/tests.rs`, 36 in `src/normalizers-tests.rs`, 25 in `src/rrf-tests.rs`, 3 in `src/json_value.rs`, and 1 in `src/lib.rs`. The crate is built twice from the same source — as a `cdylib` for wasm-pack and as an `rlib` linked by the native addon. `pnpm test` invokes this suite through turbo; CI also runs it explicitly after `pnpm wasm:build`.
- **wasm-core-node** — no `test` script. `build.mjs` compiles the napi crate and stages `native/rrf.node` (gitignored). Its contract is pinned from the server side: `rrfNativeParity.test.ts` proves output equality against the TS reference, and `rrfNativeMissing.test.ts` proves the loader fails loudly when the artifact is absent.

The four project Jest configs use per-package `cacheDirectory` subdirectories under `.jest-cache/` so the concurrently-run turbo `test` tasks never race on shared cache entries, and all run with `verbose: true` (the streaming reporter avoids a native CJS-loader abort observed with the buffered reporter). Server, shared and collector redirect `TMPDIR` to `~/.jest-tmp`; widget redirects it to `.jest-cache/tmp`. vitest uses its own cache and needs no redirect.

### WASM core and the parity gates

The Rust core is pinned against the real TypeScript reference functions, not against a copy. Three corpora under `packages/wasm-core/fixtures/` drive the four TypeScript parity suites. The cargo unit tests read no fixture files: they are hand-written mirrors of the same expectations, pinned inline in `src/dlp/tests.rs`, `src/normalizers-tests.rs` and `src/rrf-tests.rs` (the fixtures are parsed only by the TS suites).

| Corpus | Contents | Consumed by |
|---|---|---|
| `corpus.json` | 50 fixed DLP strings: true positives per pattern, near-misses, Unicode/UTF-16 edge cases, empty and very long inputs | `dlp-parity.test.ts` |
| `normalizers-corpus.json` | 11 ported structural normalizers plus the `chatTimestamp` helper, with 10–13 entries each (135 entries total), plus empty stubs for the three TypeScript-only `Intl` formatters | `normalizers-parity.test.ts` |
| `rrf-corpus.json` | 24 entries across the two fusion variants: 14 `rrfFuse` + 10 `rrfFuseWorkspaces` | `rrf-parity.test.ts`, `rrfNativeParity.test.ts` |

The parity suites:

- **`packages/frontend/src/lib/__tests__/dlp-parity.test.ts`** — loads the compiled `.wasm` bytes from `packages/wasm-core/pkg/simmetric_wasm_core_bg.wasm`, dynamically imports the server reference `scanContent` from `packages/server/src/services/dlpFilter.ts`, and asserts identical `matches` (type/index/length/matchedText) and `redactedText` for all 50 entries. One corpus-shape test plus one test per entry.
- **`packages/frontend/src/lib/__tests__/normalizers-parity.test.ts`** — runs all 135 corpus entries through the TS references and the WASM `Normalizers` binding, asserting deep equality **including object key order**. One corpus-shape test plus one test per entry.
- **`packages/frontend/src/lib/__tests__/rrf-parity.test.ts`** — runs the 24-entry RRF corpus through the TS reference `rrfFuse`/`rrfFuseWorkspaces` and the WASM binding, comparing `JSON.stringify` output so both key order and the omission of absent optional keys are pinned. It mocks the whole server module graph — including `services/rrfNative` — so it needs only the built `pkg/`, never the native addon.
- **`packages/server/src/services/__tests__/rrfNativeParity.test.ts`** — runs the same 24 entries through the TS reference and the **native napi addon** loaded from `packages/wasm-core-node/native/rrf.node`, with the same `JSON.stringify` comparison. This suite requires the addon to exist on disk.
- **`packages/server/src/services/__tests__/rrfNativeMissing.test.ts`** — three tests pinning the no-fallback contract through the exported `loadAddon(candidates)` seam: the error names the build command and every checked path, and a candidate module that lacks `fuse`/`fuseWorkspaces` is rejected. It uses temp paths, so it does not touch a real artifact.
- **`packages/server/src/services/__tests__/rrfFuse.test.ts`** — pins the TS reference functions directly (scoring, rank/index semantics, tiebreakers, workspace normalization).

**Prerequisites.** The WASM parity suites need `packages/wasm-core/pkg/`; `dlp-parity`, `normalizers-parity` and `rrf-parity` read the built `.wasm` from disk. The server native parity suite needs `packages/wasm-core-node/native/rrf.node`. Build them with:

```bash
pnpm wasm:build                                     # wasm-pack → packages/wasm-core/pkg/
pnpm --filter @simmetric-chat/wasm-core-node build  # cargo → native/rrf.node
```

Both commands need a Rust toolchain on `PATH`; the first also needs `wasm-pack` and the `wasm32-unknown-unknown` target. CI pins `wasm-pack` 0.15.1. `pnpm test` builds both artifacts automatically through turbo's dependency edges (`frontend#test` ← `@simmetric-chat/wasm-core#build`; `server#test` ← `@simmetric-chat/wasm-core-node#build`), but a direct `pnpm --filter frontend test` or `pnpm --filter server test` bypasses those edges and needs the artifacts pre-built. The frontend `rrf-parity` suite is the exception on the native side: it mocks `rrfNative`, so it never loads the `.node`.

All parity suites are Postgres-free and network-free: they read corpora and artifacts from disk and mock the server module graph. `test-airgap` re-runs them under `NETWORK_EGRESS_BLOCKED=1` as the runtime proof.

## Running tests

All commands run from the repository root. Install dependencies first (`pnpm install`), and run `pnpm db:generate` before any test invocation that compiles or imports the server: the generated Prisma client must exist on disk (this is the project's documented precondition for build, lint, typecheck, and test). Server tests import the native RRF addon at module load (no TS fallback): `pnpm test` builds it through turbo (`@simmetric-chat/wasm-core-node#build`), while a direct `pnpm --filter server test` / `test:integration` needs `pnpm --filter @simmetric-chat/wasm-core-node build` first and a Rust toolchain on `PATH`.

| Command | What it runs |
|---|---|
| `pnpm test` | Unit tests for all packages via Turborepo (`turbo test`, depends on `^build`): vitest for the frontend, Jest for shared/server/collector/widget, and `cargo test` for wasm-core. Turbo builds `packages/wasm-core/pkg/` and `native/rrf.node` first. **Postgres-free** — server unit tests mock the DB. |
| `pnpm test:all` | Alias of `pnpm test` (`turbo run test`). There is no root multi-project Jest config. |
| `pnpm --filter server test` | Server unit tests. |
| `pnpm --filter server test -- src/__tests__/auth.test.ts` | Single server test file (jest positional args pass through). |
| `pnpm --filter server test -t "name"` | Single server test by name. Do not insert `--` before `-t`: pnpm forwards the separator and Jest then treats `-t` as a test-path pattern. |
| `pnpm --filter server test:integration` | Server integration tests against real PostgreSQL (`jest --config jest.config.integration.js --forceExit`). |
| `pnpm --filter shared test` | Shared package tests. |
| `pnpm --filter frontend test` | Frontend unit/component tests (`vitest run`, config `vitest.config.ts`); `pnpm --filter frontend test:watch` for watch mode. |
| `pnpm --filter frontend test dlp-parity` | DLP parity gate (vitest positional filter). `normalizers-parity` and `rrf-parity` work the same way. |
| `pnpm --filter collector test` | Collector unit tests. |
| `pnpm --filter widget test` | Widget unit tests. |
| `pnpm --filter @simmetric-chat/wasm-core test` | Rust unit tests (`cargo test`, 99 tests). No wasm-pack needed. |
| `pnpm wasm:build` | `wasm-pack build --target web --out-dir pkg` → `packages/wasm-core/pkg/`. Needs Rust + `wasm-pack` + the `wasm32-unknown-unknown` target. |
| `pnpm check:wasm` | Asserts the expected `pkg/` artifacts exist. |
| `pnpm --filter @simmetric-chat/wasm-core-node build` | Compiles the native napi addon → `native/rrf.node` (Rust toolchain required). |
| `pnpm --filter server test -- rrfNativeParity` | TS reference vs native addon (requires `native/rrf.node`). |
| `pnpm --filter server test -- rrfNativeMissing` | Missing-addon contract; uses temp paths, no artifact required. |
| `bash scripts/tauri/cargo-test.sh` | Desktop shell Rust unit tests on Linux (`cargo test --manifest-path src-tauri/Cargo.toml`) in a Docker image carrying Rust 1.100 and the WebKitGTK 4.1 dev packages; cargo registry/target live in named volumes. Extra arguments pass through to `cargo test` (e.g. a test-name filter). Windows and macOS run `cargo test --manifest-path src-tauri/Cargo.toml` natively after `prepare-desktop.cjs` stages the sidecar/resources. |
| `node scripts/tauri/smoke-desktop.cjs --self-test` | Network-free self-test of the packaged-desktop smoke harness (argument parsing and report helpers); launches no artifact and opens no socket. The Windows and macOS harnesses have the same `--self-test` flag. |
| `pnpm check:scripts` | Runs every `scripts/*.test.cjs` self-test plus the two extra self-tests (`smoke-multi-instance.ts --self-test` and `e2e/lib/preflight-json.selftest.ts` via `node --test`). |
| `node scripts/e2e-origins-gate.cjs` | E2E topology gate: no executable loopback port or legacy `language` storage key outside `e2e/lib/endpoints.ts`, and every spec imports the shared origins module. |
| `node scripts/e2e-spec-coverage.cjs` | Reads `test-results/e2e-report.json` and fails when the spec set differs from `e2e/` on disk or a spec executes zero tests without a written skip reason. |
| `pnpm --filter collector test:integration` | Collector integration tests against a dedicated `pgvector_test` DB on port 5433 (`jest --config jest.config.integration.cjs`). |
| `pnpm test:e2e` | Playwright end-to-end browser tests (whole suite). |
| `pnpm test:e2e:community` | Playwright suite under the CI licence profile (`E2E_PROFILE=community`). |
| `pnpm test:e2e:spec e2e/<file>.spec.ts` | Exactly one Playwright spec (wrapper `scripts/e2e-spec.cjs`; the plain `pnpm test:e2e -- <file>` form does not filter). |

> **Turbo/stale-dist gotcha:** turbo caches `test` on `^build`. After editing `packages/shared/src/`, server and collector tests can run against a stale `shared/dist` unless you rebuild (`pnpm --filter @simmetric-chat/shared build`) or run via turbo (which rebuilds first). The frontend and widget map `@simmetric-chat/shared` to its **source** and do not need the build. The same applies to the Rust artifacts: after editing `packages/wasm-core/src/**`, re-run `pnpm wasm:build` and the native addon build, or run through turbo, so the parity suites compare against current code.

### Postgres-free requirement for `pnpm test`

`pnpm test` must never require a live database. Server unit tests load `.env.test` and mock or transform-allowlist heavy dependencies:

- **Module mocks** (`moduleNameMapper` to `src/__mocks__/`): `uuid`, `jsdom`, `@mozilla/readability`, `turndown`, `archiver`, `pdfjs-dist`, `puppeteer`, `pg-boss` (pure-ESM v12 — the manual CJS mock unblocks suites that transitively load `src/index.ts`), and `pgpass` (a plain `.js` stub that turns a residual passwordless-connection consult into a clean failure instead of a post-teardown worker death).
- **Transform allowlist** (`transformIgnorePatterns` scoped exception): `pdfjs-dist`, `@napi-rs/canvas`, and the transitive ESM-only `jose`, `oauth4webapi`, `openid-client` packages bypass the ignore so `@swc/jest` can process their ESM exports. This is a scoped exception (Jest bug #16266) — never convert it to a global `transformIgnorePatterns: []`.

Suites that wholesale-replace `getEnv()` must include `DATABASE_URL` in the mock: a missing value lets `pg` consult `pgpass` after teardown and kills the worker. `__tests__/pgpassStackUpGate.test.ts` pins the `^pgpass$` → `src/__mocks__/pgpass.js` mapping in `jest.config.js` and requires the four observed stack-up suites (`openaiToolCalls`, `anthropicToolCalls`, `ollamaToolCalls`, `llmStreaming`) to keep that parameter. A suite whose imports chain the privacy ledger should also mock `../utils/prisma` via `helpers/mockPrisma`.

The WASM and native parity suites extend the same guarantee: `dlp-parity`, `normalizers-parity` and `rrf-parity` read the corpus and `.wasm` from disk, `rrfNativeParity` reads `rrf.node` from disk, and both RRF suites mock the server module graph (FTS, env, system config, logger, Prisma, rerank, axios). None of them opens a socket.

### Server integration tests (`test:integration`)

- **Config:** `packages/server/jest.config.integration.js`, run with `--forceExit` (the mounted MCP server leaves async handles open).
- **Pattern:** `src/**/__tests__/**/*.integration.test.ts`.
- **Database:** `.env.test` points at `postgresql://simmetricchat:simmetricchat@localhost:5434/simmetricchat_test`. The PostgreSQL user needs the **CREATEDB** privilege. None of the compose files hard-code that port: `docker/docker-compose.yml` and `docker/docker-compose.infra.yml` publish Postgres on `${POSTGRES_PORT:-5432}`, so set `POSTGRES_PORT=5434` (or run a separate instance on `:5434`) to match `.env.test`.
- **Native addon:** the server imports `services/rrfNative` at module load, and the loader throws when `native/rrf.node` is absent. Direct Jest runs bypass turbo, so build the addon first: `pnpm --filter @simmetric-chat/wasm-core-node build`.
- **Environment:** the integration config loads `packages/server/.env.test` through the same `setupFiles` entry as the unit config (`src/__tests__/helpers/setupEnv.ts`), and `jest.globalSetup.js` / `jest.globalTeardown.js` load it too — they run in the Jest main process, which does not see `setupFiles`, so without their own load they would prepare and drop the template on a different server from the one the workers clone from. All loads are **non-overriding**: a `DATABASE_URL`/`JWT_SECRET`/`NODE_ENV`/`COLLECTOR_SECRET`/`LICENSE_KEY` exported by CI or the CLI always wins, so a bare package-local `npx jest --config jest.config.integration.js` and the CI job agree by default. Consequence: `setupEnv.ts`'s `LICENSE_KEY=""` fallback pins local integration runs to Community tier, matching CI's non-JWT `ci-test-license`.
- **Template DB lifecycle:**
  1. `jest.globalSetup.js` drops and recreates `simmetricchat_test_template`, runs `prisma migrate deploy` and `prisma db seed` against it (roles, permissions, system config).
  2. `jest.setup.integration.ts` derives a per-test-file worker DB from the SHA-256 hash of the test file path (`simmetricchat_test_<16 hex chars>`), clones the template via `CREATE DATABASE ... TEMPLATE`, and overrides `process.env.DATABASE_URL`. Its lifecycle hooks get a 60s budget (`jest.setTimeout(60000)`) because the drop+clone can exceed the default under parallel workers.
  3. `jest.globalTeardown.js` drops the template database; its residual-worker sweep is a no-op due to a naming mismatch — it queries `datname LIKE 'simmetricchat_test_worker_%'`, but worker DBs are actually named `simmetricchat_test_<16 hex chars>` (SHA-256 of the test file path, per `jest.setup.integration.ts` `getDbNameForFile`), so the sweep never matches them. Interrupted runs therefore leave worker DBs behind (see Troubleshooting).
- **No-DB subset:** `npx jest --config jest.config.integration-nodb.js -- migrateGuard.integration` runs integration-pattern tests that need no database (no global setup/teardown; Prisma mocked at the test level).
- **Helpers:** `src/__tests__/helpers/integration.ts` re-exports `getTestApp()` (fresh app after `jest.resetModules()`), `getTestPrisma()`, and `clearTestData()` (per-table DELETE over the mutable tables) from `testApp.ts`. `jest.setup.integration.ts` also exports `ensureOrgMembership()` — call it when a suite mints bare users, because tenant-scoped requests 404 without a live organization membership.
- The per-file worker URL is pinned in `jest.setup.integration.ts` at setup-module evaluation time, before the test file is evaluated: suites that import a Prisma singleton at module scope bind to their own worker DB, not the base test database (the 2026-10-31 clean-DB fix). Keep that ordering — assigning `DATABASE_URL` only in `beforeAll` is too late for module-scope imports.

### Collector integration tests

- **Config:** `packages/collector/jest.config.integration.cjs` — note the **`transformIgnorePatterns` tempered allowlist** for the ESM-only `uuid@13` chain (Milvus SDK → parquetjs → thrift; the double-`node_modules`-boundary lookahead `node_modules/(?!.pnpm/uuid@)(?!.*uuid/)`) — remove/update it only together with the SDK chain.
- **Database:** a dedicated `pgvector_test` DB on port **5433** — never the main DB. Start it before running:

  ```bash
  docker run -d -p 5433:5432 -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
    -e POSTGRES_DB=pgvector_test pgvector/pgvector:pg19
  ```

- The integration `globalSetup` probes Postgres and sets `PGVECTOR_AVAILABLE`; if Postgres is unavailable the suites skip loudly instead of false-passing. The config sets a 30s `testTimeout` and `forceExit: true` (lingering `pg.Pool` idle clients).

### Milvus live-twin tests (the SDK-shape oracle)

`packages/collector/src/__tests__/milvusProvider.integration.test.ts` runs against a REAL Milvus container — the ONLY suite that proves the provider contract end-to-end (read-after-write with `consistency_level: Strong`, upsert idempotency, filter matrix, delete/get arms, ghost-collection safety, COSINE polarity). Unit mocks can lie about SDK response shapes, so run the twin on any provider/SDK change:

```bash
docker compose -f docker/docker-compose.infra.yml --profile milvus up -d milvus   # waits for etcd+minio health
cd packages/collector && MILVUS_AVAILABLE=true MILVUS_TEST_URL=http://127.0.0.1:19530 \
  node_modules/.bin/jest --config jest.config.integration.cjs milvusProvider.integration
```

Without `MILVUS_AVAILABLE` the suite skips (6 skipped, exit 0) — same idiom as the pgvector `PGVECTOR_AVAILABLE` gate. Collections use unique-suffix names + `afterAll` cleanup.

### S3 conformance tests (StorageProvider)

- **Where:** `packages/server/src/__tests__/storage/storageProvider.conformance.test.ts` — one parametrized suite factory (`defineStorageConformance`) run against both providers: the LocalFS arm runs ALWAYS (Postgres-free, part of `pnpm test`); the S3 arm runs against a real S3-compatible endpoint (MinIO) when `S3_AVAILABLE=true`.
- **Gate semantics:** `S3_AVAILABLE=true` arms the S3 describe. When the env is unset (local runs without Docker), each gated test early-returns with a loud `[s3-conformance]` console.warn — skipped loudly, never a green-empty false-pass. The factory-pin assertions (`forcePathStyle: true` + `WHEN_REQUIRED` checksums on a custom endpoint) are UNCONDITIONAL — client construction is offline, so they run in every run regardless of the gate.
- **Local run:**

  ```bash
  docker compose -f docker/docker-compose.yml up -d minio minio-init
  S3_AVAILABLE=true S3_ENDPOINT=http://localhost:9000 S3_BUCKET=simmetricchat \
  S3_REGION=us-east-1 S3_ACCESS_KEY_ID=simmetricchat S3_SECRET_ACCESS_KEY=simmetricchat \
    pnpm --filter server test -- src/__tests__/storage
  ```

- **CI:** the `test-unit` job always provisions a MinIO service container (pinned `milvusdb/minio:RELEASE.2024-12-18T13-15-44Z`, healthcheck `mc ready local`), creates the bucket by running `mc` inside that same pinned image (`docker run --rm --network host --entrypoint sh ...`), and exports the `S3_*` env — the S3 conformance arm executes in every CI run, never skipped.
- **Multipart:** the suite uploads a ~100MB buffer via `@aws-sdk/lib-storage` (13 × 8MB parts) and asserts byte-equality, plus an abort probe (`leavePartsOnError: false` → no orphaned object, idempotent re-put).

#### Static assets under S3 — avatar + branding runbook

When `STORAGE_PROVIDER=s3`, static serving moves to provider-first download endpoints with a **permanent local-disk fallback** (`/avatars/:size/:file` and `/branding/:file` in `packages/server/src/index.ts`). Neither endpoint returns 500 when the provider is unavailable — a provider error degrades to the filesystem arm.

- **Avatars** are written through the provider automatically on every upload. The download handler resolves the avatar owner's live `OrganizationMember` row (never the request), then probes, in order: the per-user key produced by `buildUserStorageKey` (the same chain the writer used), the older `{organizationId}/avatars/{size}/{file}` key, and finally `storage/uploads/avatars/` on disk. Pre-provider files keep serving via the filesystem arm, which is also the rollback point.
- **Branding has NO upload endpoint** (the write path is the enterprise white-label route, which writes to local disk only). When `STORAGE_PROVIDER=s3`, the operator uploads the app icon into the bucket so `/branding/app-icon.png` resolves from object storage:

  ```bash
  # Bucket copy of the operator-managed branding file (no file migration on disk).
  # Uses the pinned MinIO server image (it ships `mc`); `minio/mc` and `quay.io/minio/mc`
  # are no longer pullable. S3_ENDPOINT must be the IN-NETWORK URL (http://minio:9000).
  docker run --rm --network <compose-network> \
    -e S3_ENDPOINT -e S3_ACCESS_KEY_ID -e S3_SECRET_ACCESS_KEY -e S3_BUCKET \
    -e DEFAULT_ORGANIZATION_ID=00000000-0000-0000-0000-000000000000 \
    -v "$PWD/app-icon.png:/tmp/app-icon.png:ro" \
    --entrypoint sh milvusdb/minio:RELEASE.2024-12-18T13-15-44Z -c \
    'mc alias set local "$S3_ENDPOINT" "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY" && \
     mc cp /tmp/app-icon.png "local/$S3_BUCKET/$DEFAULT_ORGANIZATION_ID/branding/app-icon.png"'
  ```

  The object key is `{organizationId}/branding/{file}` — the default-org prefix (`00000000-0000-0000-0000-000000000000/branding/`) for the global arm. `BRANDING_APP_ICON_URL` config stays untouched; the file behind it is what the endpoint serves. On provider miss the endpoint falls back to `storage/branding/` on disk, so an icon uploaded via the enterprise route keeps working until the bucket copy lands.

### Desktop (Tauri) tests

The desktop shell is a standalone Rust crate at `src-tauri/` (crate `simmetric-chat`, library `simmetric_chat_lib`) and is **not** part of the pnpm workspace or the turbo `test` graph.

- **Unit tests** — 118 `#[test]` functions in inline `#[cfg(test)]` modules: `pg.rs` (39), `oauth_loopback.rs` (19), `migrate.rs` (10), `secrets.rs` (11), `paths.rs` (9), `sidecars.rs` (10), `platform.rs` (8), `session.rs` (7), `readiness.rs` (3), `ports.rs` (2). On Linux run them with `bash scripts/tauri/cargo-test.sh`: the script builds (once) a `simmetric-tauri-test:1.100` image with the Rust toolchain and the WebKitGTK 4.1/GTK dev packages the Fedora dev host lacks, keeps the cargo registry and target directory in named volumes, and runs `cargo test --manifest-path src-tauri/Cargo.toml` against the bind-mounted tree. Docker is required on Linux; host `cargo test` fails without the WebKitGTK dev packages. The Windows and macOS CI build jobs run `cargo test --manifest-path src-tauri/Cargo.toml` natively after `node scripts/tauri/prepare-desktop.cjs --target windows-x64|macos-arm64`, which stages the sidecar and resources `build.rs` validates.
- **Packaged-desktop smoke** — `scripts/tauri/smoke-desktop.cjs` proves the Linux packaged boot path, which the unit suite deliberately does not cover. Running inside the artifact's distro under `dbus-run-session` + `xvfb-run` (it re-execs itself when `DISPLAY` is unset), it launches the binary, waits for `<data>/runtime.json`, then drives the product's own endpoints: healthz → `is-initialized` → the setup-wizard payload → login → project → workspace → upload → document `completed`. It then proves vector storage (`chunk_vectors_384` + HNSW through the bundled psql on the `pgvector` arm; the collector's `/api/ingest/query` path on the `lancedb` arm, where the pgvector checks are reported as skips), asserts air-gap/loopback/no-secret-in-argv properties, and SIGTERMs the app to prove every child and PostgreSQL exit. The Windows (`smoke-desktop-windows.cjs`) and macOS (`smoke-desktop-macos.cjs`) harnesses cover the same packaged-boot contract for their installers — silent NSIS install or dmg mount, launch with a fresh data dir/HOME, nonce health checks, bundled PostgreSQL vector proof and orderly shutdown — and record `GUI_VERIFICATION=manual-uat` because the WebView2/WKWebView GUI is never claimed headless. Usage:

  ```bash
  node scripts/tauri/smoke-desktop.cjs --binary <path> --rag-provider pgvector|lancedb
  node scripts/tauri/smoke-desktop.cjs --self-test   # no artifact, no socket
  node scripts/tauri/smoke-desktop-windows.cjs --bundle-dir dist
  node scripts/tauri/smoke-desktop-macos.cjs --bundle-dir dist --arch arm64
  ```

- **CI** — the desktop lane is split per platform and each job is gated on its own `changes` output. `tauri-build` (Ubuntu 22.04, `changes.tauri_linux`) produces the `.deb` and AppImage and gates them with `scripts/tauri/verify-bundle.cjs`; `tauri-smoke-ubuntu22` installs the `.deb` and `tauri-smoke-fedora45` extracts the AppImage in a Fedora 45 container — each runs `smoke-desktop.cjs` under `xvfb-run` + `dbus-run-session` for both `--rag-provider` arms. `tauri-build-windows` (`changes.tauri_windows`) stages the payload, runs native `cargo test`, builds the NSIS installer, gates it with `verify-bundle.cjs --platform windows` and uploads `tauri-windows-bundles`; `tauri-smoke-windows` runs `smoke-desktop-windows.cjs --bundle-dir dist`. `tauri-build-macos` (arm64 only on `macos-latest`, `changes.tauri_macos`) stages the payload, runs native `cargo test`, builds the unsigned dmg/app via `scripts/tauri/build-macos-dmg.sh`, gates with `verify-bundle.cjs --platform macos --arch arm64` and uploads `tauri-macos-bundles-arm64`; `tauri-smoke-macos` runs `smoke-desktop-macos.cjs --bundle-dir dist --arch arm64`. None of these jobs is in `build`'s `needs:` list. The Linux build job does not run the cargo unit suite — run `scripts/tauri/cargo-test.sh` locally; the Windows and macOS build jobs do run `cargo test` natively.

### Test environment (`.env.test`)

Server tests load `packages/server/.env.test` (tracked in git, test-only secrets) via `src/__tests__/helpers/setupEnv.ts`; the unit, integration and integration-nodb Jest configs all wire it as `setupFiles`, and server unit tests conventionally also import it first. The integration `globalSetup`/`globalTeardown` scripts load the same file themselves (the main process never runs `setupFiles`), so a bare local command and CI resolve the same database. Every load is non-overriding: **CI-provided environment variables always win** over `.env.test`.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | `postgresql://simmetricchat:simmetricchat@localhost:5434/simmetricchat_test` |
| `JWT_SECRET` | Required by env validation (`process.exit(1)` if missing); a test value is committed |
| `NODE_ENV` | `test` |
| `COLLECTOR_SECRET` | Required by Zod `.min(1)`; agent-service tests crash without it |
| `WIDGET_SERVICE_URL` / `WIDGET_API_KEY` | Widget cache-bust handshake defaults |
| `API_KEY_HMAC_SECRET` | Base64 32-byte HMAC key (all-zero test value) |

`setupEnv.ts` applies fallbacks for `JWT_SECRET`, `NODE_ENV`, `LICENSE_KEY` (empty = Community tier), and `COLLECTOR_SECRET`; `DATABASE_URL` has no fallback. The committed `.env.test` does **not** carry a `LICENSE_KEY` — the Enterprise JWT lives only in the gitignored root `.env`, read by the E2E `globalSetup`.

## Writing new tests

- **Naming/location:** shared/server/collector/widget tests live in `__tests__/` directories with a `.test.ts` / `.test.tsx` suffix; real-PostgreSQL integration tests use `.integration.test.ts`. Frontend suites live under `packages/frontend/src/test/` (and anywhere else under `src/`) with a `.test.ts` / `.test.tsx` suffix — the vitest include glob `src/**/*.{test,spec}.{ts,tsx}` is the contract.
- **Server unit test** — start with `import "./helpers/setupEnv";`, then mock Prisma (`src/__tests__/helpers/mockPrisma.ts` provides `createMockPrisma()` returning `{ prisma, resetAll }`) and heavy deps, import `createApp` from `../index`, and wrap with `supertest`. Under `@swc/jest`, a `jest.mock()` factory cannot reference outer block-scoped variables (TDZ error) — either let the factory create its own `jest.fn()` handles and retrieve them via import-cast, or reference module-level `const` objects. Any suite that mocks `../config/env` wholesale must include `DATABASE_URL` in the mock (the pgpass stack-up crash class — see Postgres-free requirement).
- **Server integration test** — create `*.integration.test.ts`, import helpers from `./helpers/integration`, call `getTestApp()` in `beforeAll` and `clearTestData()` in `afterAll`. The worker DB is already migrated and seeded; use `ensureOrgMembership()` from `jest.setup.integration.ts` when the suite creates users directly.
- **Frontend component test** — use `@testing-library/react` (16). Anything touching TanStack Query builds its own `QueryClientProvider` wrapper with a fresh `QueryClient` (`retry: false`); there is no shared `renderWithProviders` helper. Write ESM `import`/`export` (the package is `"type": "module"`). `@simmetric-chat/shared` maps to source and `@/` maps to `src/` via the aliases in `vitest.config.ts`; `src/test/setup.ts` loads `@testing-library/jest-dom/vitest` and the jsdom polyfills (`matchMedia`, `scrollIntoView`, `scrollTo`, `elementFromPoint`). Node-environment assertions opt out per file with `// @vitest-environment node`.
- **Widget / collector tests** — widget maps shared to source (no build needed for tests); collector maps shared to `dist` (build shared first). New heavy native/ESM deps in the server unit suite must be mocked under `src/__mocks__/` and mapped in the Jest configs that load them: `jest.config.js` carries the full set including `pg-boss` and `pgpass`, while the integration configs keep the real `pg`/`pgpass` path and map only the dependencies they load.
- **Rust unit test** — add cases in the module's own test file (`src/dlp/tests.rs`, `src/normalizers-tests.rs`, `src/rrf-tests.rs`) or an inline `#[cfg(test)] mod tests` next to the code. Run `pnpm --filter @simmetric-chat/wasm-core test`. Keep the tests dependency-free — no database, no network, no JS runtime.
- **Desktop Rust test** — add an inline `#[cfg(test)] mod tests` next to the code in `src-tauri/src/*.rs` and run `bash scripts/tauri/cargo-test.sh` on Linux (Docker required) or `cargo test --manifest-path src-tauri/Cargo.toml` natively on Windows/macOS after `prepare-desktop.cjs`. Keep the unit tests free of a display and of sockets: the packaged boot path belongs to the `scripts/tauri/smoke-desktop*.cjs` harnesses, not the cargo suite. Desktop changes are only smoke-tested in CI when the `changes` filter marks the push as Tauri-relevant for that platform, so run the harness locally before relying on a green unrelated CI run.
- **Parity test for a new port** — the TypeScript implementation stays the source of truth; never copy it into the test. Add entries to the matching corpus under `packages/wasm-core/fixtures/`, then add (or extend) one suite per binding: a frontend vitest suite against the built `.wasm` and a server Jest suite against the native addon if the server consumes the module. Compare with `JSON.stringify` when key order matters, and mock the server module graph so the suite stays Postgres-free and network-free. When a binding must be tested without its artifact, expose and use a seam like `loadAddon(candidates)` rather than touching the real file.
- **E2E spec** — create `e2e/{flow}.spec.ts`, use the `adminPage` fixture for authenticated flows or `widgetPage` for widget-embed flows (requires `E2E_WIDGET_ID`, seeded by globalSetup). Prefer `locator` assertions with explicit timeouts. The default browser context uses `englishStorageState()` from `e2e/lib/language.ts`, which seeds the language cookie before the first request so SSR paints English immediately; an isolated `browser.newContext()` does not inherit it, so pass `storageState: englishStorageState()` explicitly.

### E2E (Playwright)

**Config:** `playwright.config.ts` — test directory `./e2e/`, 60s per-test timeout, `retries: 2` (absorbs historically flaky rename/synthesis specs under degraded environments), base URL `http://localhost:5173`, globalSetup `./e2e/globalSetup.ts`. The default `storageState` seeds the English language cookie for SSR; the frontend preview also receives `SSR_API_ORIGIN` pointing at the backend.

Playwright boots three web servers automatically. All three set `reuseExistingServer: false`: Playwright refuses to run against a process this run did not start, so an occupied port fails loud instead of silently exercising a stale build (see the stale-listener prerequisite below).

| Server | Command | Port | Startup timeout |
|---|---|---|---|
| Backend | `pnpm --filter server exec tsx src/index.ts` (plain `tsx`, plus `E2E_RUN=1` so the server skips `authRateLimiter`) | 3000 | 120s |
| Frontend | `pnpm --filter frontend exec vite preview` | 5173 | 120 s (`url` probe on `http://localhost:5173`) |
| Widget | `pnpm --filter widget exec tsx src/index.ts` (plain `tsx` — watch mode stalls on CI) | 3211 | 60s |

**Prerequisites** before `pnpm test:e2e`:

1. Local PostgreSQL 19 with pgvector (`pgvector/pgvector:pg19`; the init migration needs `CREATE EXTENSION vector`) reachable, and the E2E database created with migrations applied. `playwright.config.ts` reads `DATABASE_URL` from the root `.env` and, only when the URL contains `host.docker.internal`, rewrites the host to `127.0.0.1` and the database to `simmetricchat_e2e`; otherwise the rewrite is a no-op and the run targets whatever database the URL names. To keep the dev database untouched, create and migrate the dedicated DB explicitly:

   ```bash
   export E2E_DB_URL="postgresql://simmetricchat:simmetricchat@127.0.0.1:5432/simmetricchat_e2e"
   psql -h 127.0.0.1 -U simmetricchat -d postgres \
     -c "DROP DATABASE IF EXISTS simmetricchat_e2e;" \
     -c "CREATE DATABASE simmetricchat_e2e OWNER simmetricchat;"
   DATABASE_URL="$E2E_DB_URL" pnpm --filter server exec prisma migrate deploy
   DATABASE_URL="$E2E_DB_URL" pnpm db:seed
   ```

2. Rust toolchain + `wasm32-unknown-unknown` + `wasm-pack`, then the builds the servers and the previewed frontend resolve at boot: `pnpm wasm:build`, `pnpm --filter @simmetric-chat/wasm-core-node build`, `pnpm --filter @simmetric-chat/shared build`, `pnpm --filter frontend build` **and `pnpm --filter widget build:widget`**. The server and widget resolve shared from `dist/`; the server also imports the native RRF addon at load time and Playwright boots it with plain `tsx`, bypassing turbo; the frontend build runs `scripts/copy-wasm.mjs`, which requires `packages/wasm-core/pkg/*.wasm` to exist; and the frontend build emits `.output/` (Nitro `node-server`) which `vite preview` serves on 5173. The widget service is booted from source too, but the iframe's Preact bundle is the **gitignored** `packages/widget/dist-widget/app.js` that only `build:widget` produces — skip it and the embed runs whatever stale bundle sits on disk. A stale bundle can predate the current widget protocol: for example, one that sends no `X-Widget-Origin` makes the opaque-origin arms fail for an artifact reason, not a code one.
3. The Enterprise license JWT in the gitignored root `.env` (`LICENSE_KEY`) — widget creation is license-gated. Without it the server falls back to Community and enterprise-gated specs self-skip. The `community` licence profile below reproduces that fallback on purpose.
4. No stale listeners on ports 3000, 3211, and 5173. `reuseExistingServer` is **false** for all three webServers: Playwright refuses to run against a process this run did not start, because the local Docker stack (`simmetric-chat-server/-frontend/-widget`) serves the image's build and does not contain the sibling plugins. Stop it first, and restart it afterwards:

   ```bash
   docker stop simmetric-chat-server simmetric-chat-frontend simmetric-chat-widget
   pnpm test:e2e                 # full suite
   pnpm test:e2e:spec e2e/<file>.spec.ts   # ONE spec — `pnpm test:e2e -- <file>` does not filter
   docker start simmetric-chat-server simmetric-chat-frontend simmetric-chat-widget
   ```

   A server started without `E2E_RUN=1` keeps the auth rate limiter armed and produces a 429 cascade.

**Licence profiles — `licensed` (default) and `community`:**

The suite has two profiles, selected by the `E2E_PROFILE` environment variable. They differ in exactly one thing: the `LICENSE_KEY` the server boots with.

| Profile | How to select | `LICENSE_KEY` | What runs | What self-skips |
|---|---|---|---|---|
| `licensed` (default) | `pnpm test:e2e` | whatever the root `.env` carries (Enterprise JWT) | the full set, including the enterprise-gated arms | only the surfaces the current tree does not port |
| `community` | `pnpm test:e2e:community` (`E2E_PROFILE=community`) | pinned to `ci-test-license`, the non-JWT literal from `.github/workflows/ci.yml` | the community surface | the `widget_enabled`-gated arms (widget embed, ownership, archive, origin allowlist, plus the widget-gated arms in the DLP and custom-skills specs); `plugin-real-ui` skips because the sibling plugin manifest is absent, not for licence reasons |

The profile changes the **licence**, not the plugin set. Most specs carry no licence gate and run in both profiles; in particular, the request-level specs that carry none — `mcp-connector-tools`, `mcp-oauth-flow`, `gmail-marketplace-oauth`, `marketplace-lifecycle` Steps 1-4, and the four `connectors-*` specs — run in both profiles (and in CI). The connector specs carry no licence gate because the chat connectors are a community feature, so their in-process fakes drive them in both profiles. An unknown `E2E_PROFILE` value fails the config instead of silently falling back to `licensed`.

`community` exists so a local run can reproduce what `.github/workflows/ci.yml`'s `test-e2e` job sees: CI mints no enterprise token (the vendor private key is not on the runner), so those arms skip instead of running. Without the switch, a green local run and a green CI run can report very different skip counts while both are correct — the licensed run proves the arms, the CI run proves the community posture.

The split is not fixed — it moves with which specs self-skip for licence or porting reasons. The authoritative numbers for a given tree are the ones the CI job's `E2E spec coverage gate` step prints for the run it just made (`N spec(s): X executed test(s), Y skipped test(s)`); do not restate them here, because a doc cannot know which commit it is describing.

Both profiles must leave `node scripts/e2e-spec-coverage.cjs` green: the report's spec set must match `e2e/` exactly (a spec on disk missing from the report or a reported spec absent from disk fails), and a spec that executes zero tests passes only when every skip carries a written reason of at least 20 characters (the `notPortedReason(...)` / `*_SKIP_REASON` helpers in `e2e/lib/licenseGate.ts`).

**Seeding (`e2e/globalSetup.ts`, idempotent):**

- On a fresh DB, initializes the system through the setup wizard endpoint (`POST /api/system/initialize`) so `admin`/`admin123` exists, then logs in with those credentials. It also heals a stale `setup_wizard_mode` to `completed` when an admin already exists, so the login form mounts instead of the wizard.
- Ensures the hardcoded workspace `9a334821-b880-411b-affc-805664e7fd66` (the ID used across all E2E specs in `e2e/fixtures.ts`) plus its project, admin workspace access, workspace agent config, a seeded chat and the edit/regenerate chat with user/assistant turns exist.
- Creates or reuses the "E2E Test Widget" and persists its id as `E2E_WIDGET_ID`; seeds the matching `api_keys` row (HMAC-SHA256 digest keyed by `API_KEY_HMAC_SECRET`).
- Ensures the E2E widget→workspace whitelist, the deterministic `E2E Ollama` provider plus its model rows, and the org-b second-tenant fixture exist; the widget, model-resolving and cross-tenant specs depend on them. It also pins the E2E organization to `plan=team` so the sibling SaaS plugin's `QuotaEnforcer` does not 402 the feature fixtures (a no-op in CI, which has no plugin).
- Clears the admin's `mustChangePassword` flag so the force-change modal never blocks navigation.

`e2e/fixtures.ts` extends the base Playwright test with `adminPage` (auto-login as admin/admin123) and `widgetPage` (host page with the real widget loader, session seeded via `POST http://localhost:3211/api/sessions` with the allowlisted parent `Referer`, since the widget service forwards `X-Widget-Origin`). The suite has 49 `*.spec.ts` files (plus `fixtures.ts`, `globalSetup.ts`, and the `fixtures/`/`lib/` helper directories) covering admin flows, chat send/stream, chat edit/regenerate, local chat secret vault reveal, upload → RAG, unified upload destinations, upload-consolidation removal, widget embed/ownership/workspace archive plus the per-widget origin allowlist, synthesis runs, marketplace and MCP OAuth lifecycles (including the Gmail arm and the MCP OAuth marketplace/row-credentials UAT specs), MCP pin/use and connector tools, the Slack/Discord/Telegram/WhatsApp connector OAuth flows, core TOTP MFA (enrollment, disable dialog and 320px overflow), theme switching (including the hacker theme) and header theme preferences, SSR-backed header language preferences, web-search settings UAT, settings navigation plus mobile-menu overflow, non-admin settings without a logout affordance, project creation from the sidebar, workspace access grants, agency hierarchy, cross-tenant isolation, the DLP document pipeline, custom skills, privacy panel, user model surface, plugin manager plus the real-plugin UI delivery specs, the app CSP under the real browser (`csp-app.spec.ts`), the `tracer.spec.ts` UI-contract guard, the image composer/gallery UAT (`images-uat.spec.ts`), card-grid/attachment long-name overflow guards, and schema-prompt flows.

## Coverage requirements

No coverage thresholds are configured in any Jest config or in `vitest.config.ts`, and coverage is not a blocking CI gate. The vitest coverage provider (`@vitest/coverage-v8`) is not installed, so frontend coverage needs that dependency added first. Jest's built-in Istanbul reporter works per package:

```bash
pnpm --filter server test --coverage               # server unit
pnpm --filter server test:integration --coverage  # server integration
pnpm --filter shared test --coverage               # shared
pnpm --filter collector test --coverage            # collector
pnpm --filter widget test --coverage               # widget
```

Do not use `pnpm exec turbo run test -- --coverage`: turbo forwards the flag to every test task, including wasm-core's `cargo test`, which does not accept it. Use package filters (as above) or add the coverage flags per package.

The closest quality gate is the CI **test-count guard** in the `test-unit` job: it source-line counts matches of `^\s*(it|test|describe)\(` over `packages/server/src/__tests__/*.test.ts` plus `packages/frontend/src/**/*.test.{ts,tsx}` (via `rg --glob`) and fails when the community suite exceeds the cap. The current cap **14241** was recalibrated on 2027-01-01 over a measured 13826 (server 9617 + frontend 4209 at the recalibration commit), leaving ~3% headroom; the +51 over the 13775 planning-time baseline is feature-bearing growth from the Phase 292 SearXNG suites (server classifier, URL normalizer, failure log, compose-static assertions and route-test arms plus frontend web-search preset, test action, docs link and locale parity tests). The 2026-12-25 cap of 13789 was superseded by this 2027-01-01 measurement (that cap was itself set over 13387 for Phase 282, +517 over the 12870 baseline); the 2026-12-23 cap of 13257 was superseded by the 2026-12-25 measurement; the 2026-11-17 cap of 9820 was already red at the 2026-11-21 audit (measured 10190), and the 10580 cap set on 2026-11-24 was itself superseded by the 2026-11-30 measurement. **The threshold and the dated recalibration history live in `.github/workflows/ci.yml`** (the `Test-count guard` step) and remain the source of truth; `scripts/check-doc-facts.cjs` (part of `pnpm check:docs`) fails if any doc restates a different cap. Keep the cap an anti-bloat tripwire, not a permanent red: when it trips, measure with the job's exact command, audit whether the growth is feature-bearing, and land a dated recalibration row there. Note the server glob is one level deep (`src/__tests__/*.test.ts`), so nested server suites such as `src/services/__tests__/` are not counted; the frontend glob covers every `src/**/*.test.{ts,tsx}`.

## CI integration

`.github/workflows/ci.yml` runs on every push to `main`, every PR targeting it, and manual `workflow_dispatch` (which accepts a `ci_scope` input that overrides the repository variable `CI_SCOPE` for that run). A `changes` job (`scripts/ci-changes.cjs`, fail-closed: a git error widens every output to true) diffs the push and path-scopes the costliest groups per platform — the browser E2E suite (`e2e`) and the Linux, Windows and macOS Tauri jobs (`tauri_linux`, `tauri_windows`, `tauri_macos`) — so they run only when their surface changed. A shared desktop input (`packages/`, the manifests, `turbo.json`, `.github/workflows/`) widens all three platforms; a platform-only config or smoke-harness edit narrows to one. An unknown base or a manual dispatch computes the full tree; a non-empty `CI_SCOPE` value (`tauri-linux`, `tauri-windows`, `tauri-macos`, `tauri-all`) switches off the non-desktop jobs and runs only the chosen desktop build/smoke set (plus `changes` and `lint-and-typecheck`). Docs-only pushes (`paths-ignore`: markdown, `docs/**`, LICENSE/SECURITY/CLA, `THIRD_PARTY_NOTICES.md`, `.gitignore`) skip the build/test workflow and are covered by `.github/workflows/docs-guard.yml` instead — the doc gates (repo-boundary, tier-boundary, `check-doc-facts`, changelog language, protocol table, doc-commands dry-run, license language, doc links), security-pins and gitleaks. Mixed commits run both. Testing-relevant jobs:

1. **test-unit** — installs the Rust toolchain (`wasm32-unknown-unknown` target) and pinned `wasm-pack` 0.15.1 before `pnpm test`, because the frontend test task builds `packages/wasm-core/pkg/` and the server test task builds `native/rrf.node`. Runs `pnpm test` (vitest, the four Jest suites, and `cargo test` for wasm-core) after `pnpm db:generate` and a Prisma client resolvability check. Attaches a MinIO service container for the S3 conformance arm and creates its bucket. After the battery it explicitly runs `pnpm wasm:build` + `pnpm --filter @simmetric-chat/wasm-core test`, then the DLP and normalizers parity gates (`pnpm --filter frontend test dlp-parity` / `normalizers-parity`). Also runs the air-gap grep gate (zero outbound HTTP primitives in `licenseService.ts`), the image egress grep gate (outbound HTTP primitives confined to the three image adapters plus `egressGuard.ts`), the frontend air-gap asset gate, the nginx config parity gate (static twin vs template, four files), the FTS locale grep gate, the raw-500 grep gate (no internal error text in 5xx bodies), the router-dedup gate, and the test-count guard. **No Postgres service is attached** — the unit suite is proven DB-free.
2. **test-integration-server** — the real-database half: a `pgvector/pgvector:pg19` service on :5432 (`simmetricchat`/`simmetricchat`, DB `simmetricchat_test`) with a superuser role, so `jest.globalSetup.js` can create the template DB, run `migrate deploy` + `db seed` on it, and clone one worker DB per test file. All three real-database jobs (`test-integration-server`, `test-integration-collector` and `test-e2e`) run PostgreSQL 19; the PG16 lane was removed deliberately. Runs `pnpm db:generate`, builds `@simmetric-chat/shared`, builds the native RRF addon explicitly (the job invokes Jest directly, bypassing turbo), then `pnpm --filter server test:integration`. No collector container is provided — suites that reach the collector must mock it. **Blocking gate since 2026-10-31, re-measured on PostgreSQL 19 on 2026-12-05** (also in `build`'s `needs:` list): on a pristine database the server integration suites pass with 0 failures, while the 2 external-LLM-gated suites self-skip with documented reasons. The suite count and wall time drift with new files, so they are not restated here.
3. **test-integration-collector** — a **separate job** because the harness (`integration-globalSetup.cjs` + `setup-integration.ts`) calls `process.exit(1)` when `DATABASE_URL` is set (Pitfall 4). Its own pgvector service is published on **:5433** with DB `pgvector_test`, and the job exports only `PGVECTOR_TEST_URL` — never `DATABASE_URL`. A pre-flight step asserts the `vector` extension is really present, because the harness degrades to `describe.skip` (a silent green) when it is not. This one IS a gate (in `build`'s `needs:`); it runs green on a pristine database in ~2s.
4. **test-airgap** — re-runs the shared/server/frontend/collector unit suites with `NETWORK_EGRESS_BLOCKED=1` (runtime air-gap proof), after building shared, `packages/wasm-core/pkg/` and the native RRF addon so the parity suites run with their artifacts present; it invokes package test scripts directly, bypassing turbo's `^build` edges, which is why those builds are explicit. It also runs the named image egress proof (`src/__tests__/images/imageEgress.test.ts`) under the block and asserts the image adapters import no provider SDK.
5. **test-e2e** — `needs: [test-unit, changes]` and runs only when `changes.e2e == 'true'` (a change under `packages/(frontend|server|widget|shared)/`, `e2e/`, `playwright.config.*`, the workspace/lockfile manifests, or `.github/workflows/`; a manual dispatch or a full-tree compute sets it) and no narrowing `CI_SCOPE` is active. It spins up a `pgvector/pgvector:pg19` service container (`simmetricchat`/`simmetricchat`, DB `simmetricchat_test` on :5432), installs the Rust toolchain + wasm-pack, runs the `E2E origins` gate (no spec may hard-code a loopback port or the legacy `language` storage key, and every spec imports `e2e/lib/endpoints.ts`), runs `pnpm db:generate`, applies the schema with `pnpm --filter server exec prisma migrate deploy`, builds `@simmetric-chat/shared`, `pnpm wasm:build`, the native RRF addon, the widget iframe bundle (`pnpm --filter widget build:widget`), and the frontend production artifact, asserts that artifact exists (`.output/server/index.mjs` + `.output/public`), installs Playwright Chromium, then runs `pnpm test:e2e` and the `E2E spec coverage gate`. CI sets `LICENSE_KEY=ci-test-license` (a non-JWT literal, so the server degrades to Community and enterprise-gated specs self-skip by design) plus the throwaway `WIDGET_API_KEY` / `API_KEY_HMAC_SECRET` values that match `e2e/globalSetup.ts`.
6. **build** — runs `pnpm build` plus the frontend build smoke and the build-freshness check as a direct script invocation (not the excluded Jest suite). The Rust toolchain and wasm-pack are present because turbo's frontend build cascades into wasm-core's build, and turbo inserts the native addon build as a server build dependency. `needs:` is `lint-and-typecheck`, `test-unit`, `test-integration-server`, `test-integration-collector`, `test-airgap`, `migration-safety-check`, `license-policy-check`, `audit-prod`, `repo-boundary-check`, and `compose-config`.

7. **audit-prod** — the network-only production audit: runs `node scripts/deps-check.cjs --audit` (the `pnpm audit --prod --audit-level=high` arm, whose JSON output is parsed so a registry outage is a red, never a silent green) and gates `build` through its `needs:` list. It runs no service container and holds no write permission.

8. **tauri-build / tauri-smoke-\*** — the desktop lane, scoped per platform. `tauri-build` (Ubuntu 22.04, gated on `changes.tauri_linux`) stages the bundled runtime, builds the `.deb` and AppImage, gates them with `scripts/tauri/verify-bundle.cjs`, writes `SHA256SUMS`, and uploads the `tauri-linux-bundles` artifact; `tauri-smoke-ubuntu22` installs the `.deb` and `tauri-smoke-fedora45` extracts the AppImage in a Fedora 45 container — both run `smoke-desktop.cjs` under `xvfb-run` + `dbus-run-session` for the `pgvector` and `lancedb` arms. `tauri-build-windows` (gated on `changes.tauri_windows`) stages the payload, runs `cargo test --manifest-path src-tauri/Cargo.toml` natively, builds the NSIS installer, gates it with `verify-bundle.cjs --platform windows` and uploads `tauri-windows-bundles`; `tauri-smoke-windows` runs `smoke-desktop-windows.cjs --bundle-dir dist`. `tauri-build-macos` (arm64 matrix on `macos-latest`, gated on `changes.tauri_macos`) stages the payload, runs native `cargo test`, builds the unsigned dmg/app via `scripts/tauri/build-macos-dmg.sh`, gates with `verify-bundle.cjs --platform macos --arch arm64` and uploads `tauri-macos-bundles-arm64`; `tauri-smoke-macos` runs `smoke-desktop-macos.cjs --bundle-dir dist --arch arm64`. None of these jobs is in `build`'s `needs:` list. The Linux build job does not run the cargo unit suite (run `scripts/tauri/cargo-test.sh` locally); the Windows and macOS build jobs run it natively.

Other jobs in the same workflow: `changes` (per-platform path filter for `e2e`, `tauri_linux`, `tauri_windows` and `tauri_macos`), `lint-and-typecheck` (script self-tests, publication secret audit, security pins, doc facts, lint, typecheck, knip, i18n parity, changelog discipline), `cla-check` (PR-only contributor-license gate), `migration-safety-check`, `license-policy-check`, `repo-boundary-check`, `compose-config`, and `security` (gitleaks).

Typical CI env across the test jobs (varies slightly by job): `JWT_SECRET=ci-test-secret-key-32chars-long!!`, `DATABASE_URL=postgresql://simmetricchat:simmetricchat@127.0.0.1:5432/simmetricchat_test`, `LICENSE_KEY=ci-test-license`, `COLLECTOR_SECRET=ci-test-collector-secret`, `NODE_ENV=test`, `NODE_OPTIONS=--max-old-space-size=4096`, Node 26, pnpm 12.30.1 (via `packageManager`). `test-integration-collector` is the exception: it uses `PGVECTOR_TEST_URL=postgres://test:test@127.0.0.1:5433/pgvector_test` and deliberately exports **no** `DATABASE_URL`. The parity jobs additionally rely on the Rust toolchain and `wasm-pack` installed at job start.

CI always runs `pnpm db:generate` before test steps because Jest module mappings and integration imports rely on the generated Prisma client existing on disk.

## Troubleshooting quick reference

- **`process.exit(1)` during env validation** — a test invocation bypassed the config's `setupFiles` entry (so `src/__tests__/helpers/setupEnv.ts` never ran) or `.env.test` lacks a required variable (most often `COLLECTOR_SECRET`, read at import time by agent services).
- **`Cannot find module '@simmetric-chat/shared'`** — the server/collector configs map shared to `dist`; rebuild it: `pnpm --filter @simmetric-chat/shared build`.
- **`Failed to resolve import "@wasm-core"`** — `packages/wasm-core/pkg/` is gitignored and absent. Install a Rust toolchain plus `wasm-pack`, add the `wasm32-unknown-unknown` target, then run `pnpm wasm:build`.
- **`Native RRF addon not found` at server import / test startup** — `native/rrf.node` is missing. Run `pnpm --filter @simmetric-chat/wasm-core-node build` (Rust toolchain on `PATH`); direct Jest, `tsx` and E2E runs bypass turbo's dependency edge, so they must build it explicitly.
- **Parity suite diverges** — do not edit the test to match one side. Fix the Rust and TypeScript implementations together, add the failing case to the relevant `packages/wasm-core/fixtures/*.json` corpus, and rebuild the artifact under test. Key-order differences are failures by design (`JSON.stringify` comparison in the RRF suites).
- **Integration "database does not exist"** — ensure Postgres is running on :5434 (per `.env.test`) and the user has CREATEDB: `psql -U postgres -c "ALTER USER simmetricchat CREATEDB;"`.
- **Playwright `ECONNREFUSED` / 429 cascade** — check ports 3000/3211/5173; a stale server started without `E2E_RUN=1` will rate-limit the suite — kill it (`lsof -ti:3000`) and re-run.
- **E2E mutating the dev database** — `playwright.config.ts` only rewrites the URL to `simmetricchat_e2e` when `DATABASE_URL` contains `host.docker.internal`. Export a host-native `DATABASE_URL` pointing at `simmetricchat_e2e` (as in the E2E prerequisites) when the root `.env` already uses `127.0.0.1`/`localhost`.
- **Worker DB accumulation** — if Jest is killed mid-run, drop leftover `simmetricchat_test_%` databases via psql.
- **Test-count guard failure** — run the same glob from `ci.yml` (`rg -c '^\s*(it|test|describe)\(' --glob 'packages/server/src/__tests__/*.test.ts' --glob 'packages/frontend/src/**/*.test.{ts,tsx}' .`) and either trim or recalibrate the cap deliberately.
- **`scripts/tauri/cargo-test.sh` fails** — the harness needs Docker; it builds `simmetric-tauri-test:1.100` on first run (Rust 1.100 plus the WebKitGTK 4.1/GTK dev packages inside). A host Linux `cargo test` fails without those dev packages — that is the failure the script exists to avoid, not a product bug. The Windows and macOS build jobs run `cargo test` natively after `prepare-desktop.cjs` stages the sidecar and resources.
- **Desktop smoke cannot start or finds no display** — on Linux run it under `xvfb-run` + `dbus-run-session` as CI does, and pass the built artifact with `--binary`. Use `--self-test` first to separate argument/report-harness failures from artifact failures. The Windows and macOS harnesses take `--bundle-dir` (plus `--arch` on macOS) and also support `--self-test`; their GUI verification is recorded as `manual-uat`, never claimed headless. The `lancedb` arm reports the pgvector probes (`pg-extension`, `pg-vector-table`, `pg-hnsw`) as skips by design and proves retrieval through the collector; a missing `COLLECTOR_SECRET` in the collector's `/proc` environ fails the RAG-search step.
- **`E2E spec coverage gate` fails** — the report's spec set no longer matches `e2e/` (a spec was added or removed without a full run), or a spec executed zero tests with a skip reason shorter than 20 characters; pass a written reason via `test.skip(true, notPortedReason(...))` or the `*_SKIP_REASON` helpers.
- **Stale `dist/` vs `src/`** — `pnpm start` (and CI) refuses to run when the server build is stale; rebuild.

## See also

- [WASM Pipeline](./WASM.md) — architecture of the Rust/WASM/native core and the parity contract
- [Ollama integration tests](./OLLAMA_INTEGRATION_TESTS.md) — dated upstream evaluation, verdict and app-level opt-in proposal
- [Desktop Application](./TAURI_DESKTOP.md) — the packaged desktop shell the Tauri smoke harness exercises
- [Development Guide](./DEVELOPMENT.md)
- [Configuration](./CONFIGURATION.md)
- [Architecture](./ARCHITECTURE.md)
- [README](../README.md)
