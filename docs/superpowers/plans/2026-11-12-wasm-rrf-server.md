# WASM Step D: RRF Fusion Shared With the Server (napi) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the Reciprocal Rank Fusion math out of `hybridSearchService.ts` into the shared Rust core, exercise it in the browser as WASM and in the Node server as a native napi addon, with a parity gate proving TS and Rust return identical results.

**Architecture:** A new pure-Rust module `rrf.rs` in `packages/wasm-core` implements both fusion variants (`fuse` for vector+FTS, `fuse_workspaces` for the per-workspace corpus-size-normalized merge). It is exposed twice: through the existing wasm-bindgen surface (browser readiness, tested in vitest) and through a new `packages/wasm-core-node` crate that uses `napi-rs` to produce a host `.node` addon consumed by `packages/server`. The TS service keeps field assembly, metadata merge, filters and enrichment; only the ranking math moves. Per Q6=b there is **no silent fallback**: if the native addon cannot load, the server fails loudly at import time.

**Tech Stack:** Rust (wasm-bindgen for WASM, napi-rs for the native addon), vitest parity tests, turbo task `native:build`, GitHub Actions (rust toolchain already wired), Dockerfile.server (Rust stage added).

**Spec:** 2026-11-11 grill-me decisions (candidate d = RRF/FTS; client-only phase then), updated 2026-11-12: user chose "RRF only, real server reuse via napi"; FTS query building stays TS (it is Postgres SQL string assembly — no WASM value).

## Global Constraints

- Air-gap: the WASM path stays same-origin; the native addon is a build artifact, no runtime network. CI downloads toolchains at build time only.
- AGPL SPDX headers on new `.rs`/`.ts`/`.mjs` files. Crate licenses via `scripts/cargo-license-check.cjs` (napi/napi-derive are MIT — verify and add to the allowlist with documentation if needed).
- No `serde_json` in the Rust boundary: metadata never crosses the Rust boundary (TS merges it by chunkId). Pass only strings/numbers/Option<String> through napi objects and wasm-bindgen JsValue.
- No TS fallback for the server path: the loader throws a clear error if the addon is missing (Q6=b discipline). The TS reference functions stay exported for the parity gate only.
- i18n untouched (no UI strings). Turbo graph: `native:build` must run before server build/test; do not reintroduce duplicate wasm-pack/napi executions (lesson from PR #7).
- Test-count tripwire (9337) must not be bumped; measure headroom.
- HART: commits only, never push; publication/merge is the user's gesture.

## Review Focus

1. **Ranking parity drift**: ties, duplicate chunkIds across legs/workspaces, missing documentName, NaN/absent chunk index, empty inputs, k constant (RRF_K=60), corpus-size `|| 1` guard. → corpus parity test per variant.
2. **Determinism**: the tiebreaker (score DESC, documentId ASC, chunkIndex ASC) must be stable and identical; JS `Array.prototype.sort` is stable, Rust `sort_by` must be too — pin with fixtures containing exact ties.
3. **Boundary errors**: napi object field names camelCase, Option<String> ↔ undefined (not null), numbers as f64; no metadata leakage.
4. **Build/deploy**: the `.node` is platform-specific. CI builds it on ubuntu; Dockerfile.server must build it in-image; dev workflow must not silently use a stale/missing artifact.
5. **No behavior change in hybridSearch**: fields, sources ("both"/"vector"/"fts"), score normalization, slice(limit), enrichment order preserved — the existing RAG tests are the net.

---

### Task 1: Extract the TS RRF reference into pure functions (behavior-preserving)

**Files:**
- Modify: `packages/server/src/services/hybridSearchService.ts` — extract the inline map/scoring/sort blocks (lines ~384-451 and ~584-644) into exported pure functions:
  - `rrfFuse(vectorResults: VectorSearchResult[], ftsResults: FTSResult[], k: number): FusedEntry[]`
  - `rrfFuseWorkspaces(perWorkspaceResults: HybridSearchResult[][], workspaceIds: string[], corpusSizes: Map<string, number>, k: number): FusedEntry[]`
  - `FusedEntry` = `{ chunkId: string; documentId: string; documentName?: string; chunkText: string; score: number; source: "both"|"vector"|"fts"; chunkIndex: number }` (workspace variant adds `sourceWorkspaceId`)
  - Export `compareFusedResults` and `deriveChunkIndex` for the parity test.
  - Keep `hybridSearch`/`multiWorkspaceHybridSearch` calling these functions — no logic change; metadata merge and enrichment stay in the service.
- Test: `packages/server/src/services/__tests__/rrfFuse.test.ts` — unit fixtures pinning scores, source flags, tiebreaker, empty inputs, duplicate ids.

**Interfaces:**
- Produces: the exported TS reference consumed by Task 3's parity test; exact field names above.

- [ ] **Step 1: Write the failing unit tests** for both functions with exact expected scores (`1/(60+rank+1)`), source flags, and tie ordering.
- [ ] **Step 2: Run them, verify they fail** (functions don't exist).
- [ ] **Step 3: Extract the functions verbatim** and rewire the service; no behavior change.
- [ ] **Step 4: Run server unit tests** (`pnpm --filter server test`), all green; run the existing RAG/hybrid tests.
- [ ] **Step 5: Commit** — `refactor(server): extract RRF fusion into pure testable functions`

### Task 2: Rust RRF core in wasm-core (pure, TDD)

**Files:**
- Create: `packages/wasm-core/src/rrf.rs` — pure functions mirroring Task 1:
  - `pub struct RankedItem { id, document_id, document_name: Option<String>, chunk_text }`
  - `pub fn fuse(vector: &[RankedItem], fts: &[RankedItem], k: u32) -> Vec<FusedItem>`
  - `pub fn fuse_workspaces(per_workspace: &[Vec<RankedItem>], workspace_ids: &[String], corpus_sizes: &[f64], k: u32) -> Vec<FusedItem>`
  - `FusedItem { chunk_id, document_id, document_name: Option<String>, chunk_text, score: f64, source: String, chunk_index: i32, source_workspace_id: Option<String> }`
  - `derive_chunk_index`, comparator `score desc, document_id asc, chunk_index asc`.
- Create: `packages/wasm-core/src/rrf-tests.rs` — TDD cases mirroring Task 1 fixtures plus Rust-specific edge cases (empty, duplicates, ties, missing names, NaN corpus size → guard 1.0).
- Modify: `packages/wasm-core/src/lib.rs` — `mod rrf;` + wasm-bindgen wrappers (`RrfFusion` struct or free functions taking `JsValue` arrays of plain objects).

**Interfaces:**
- Produces: `rrf::fuse` / `rrf::fuse_workspaces` for Task 3's napi crate; wasm wrappers for the browser parity leg.

- [ ] **Step 1: Write failing cargo tests** with the exact expected scores/orderings.
- [ ] **Step 2: `cargo test`, verify failure.**
- [ ] **Step 3: Implement rrf.rs + wasm wrappers** (no serde_json; plain types; wasm-bindgen manual object building like normalizers.rs).
- [ ] **Step 4: `cargo test` green; `pnpm wasm:build`; extend the wasm parity corpus with RRF fixtures and confirm TS-vs-WASM green.**
- [ ] **Step 5: Commit** — `feat(wasm): RRF fusion core with parity tests`

### Task 3: Native napi addon + parity gate

**Files:**
- Create: `packages/wasm-core-node/Cargo.toml` — `napi = { version = "2", features = ["napi8"] }`, `napi-derive`, path dep on wasm-core (add `rlib` to its crate-type), `crate-type = ["cdylib"]`.
- Create: `packages/wasm-core-node/src/lib.rs` — `#[napi(object)]` mirror structs and `#[napi]` functions `fuse` and `fuseWorkspaces` converting to/from `wasm_core::rrf`.
- Create: `packages/wasm-core-node/build.mjs` — runs `cargo build --release`, copies/renames the host library to `native/rrf.node` (platform-aware: .so/.dylib/.dll), prints the path; fails loudly.
- Create: `packages/wasm-core-node/package.json` — private package, `build` script → `node build.mjs`, `native/` gitignored.
- Create: `packages/server/src/services/rrfNative.ts` — `createRequire(import.meta.url)` loader for `../..../wasm-core-node/native/rrf.node` (path resolved from repo root; try a small candidate list), throwing a descriptive error if absent; typed wrappers.
- Test: `packages/server/src/services/__tests__/rrfNativeParity.test.ts` — corpus (from Task 1 fixtures + edge cases) run through TS `rrfFuse`/`rrfFuseWorkspaces` and the native module, deep-equal with key order.
- Modify: `turbo.json` — add `native:build` task (outputs `packages/wasm-core-node/native/**`, cache true) and make server `build`/`test` depend on `@simmetric-chat/wasm-core-node#build` via a package-level turbo.json in `packages/server`.

**Interfaces:**
- Consumes: Task 2 `rrf::fuse`, `rrf::fuse_workspaces`.
- Produces: `rrfNative.fuse(...)`, `rrfNative.fuseWorkspaces(...)` consumed by Task 4.

- [ ] **Step 1: Scaffold crate + build script; verify `node -e "require('./native/rrf.node')"` loads and exports.**
- [ ] **Step 2: Write the failing parity test** (TS vs native) with the corpus.
- [ ] **Step 3: Implement napi wrappers until parity is green; verify `cargo test` and rustfmt/clippy clean enough for the repo's Rust bar.**
- [ ] **Step 4: Wire turbo (`native:build`) and verify `pnpm turbo build --filter=@simmetric-chat/server --dry-run` shows one native build edge (no duplicates).**
- [ ] **Step 5: Verify license gate includes napi crates (add documented allowlist entries if the checker flags their SPDX forms).**
- [ ] **Step 6: Commit** — `feat(wasm): native napi RRF addon with TS parity gate`

### Task 4: Server uses the native RRF (no fallback) + build/deploy wiring

**Files:**
- Modify: `packages/server/src/services/hybridSearchService.ts` — `hybridSearch` and `multiWorkspaceHybridSearch` call `rrfNative` instead of the TS reference functions; TS reference functions remain exported for parity only.
- Modify: `packages/server/turbo.json` (create/extend) — `build`, `test`, `dev` depend on `@simmetric-chat/wasm-core-node#build`.
- Modify: `.github/workflows/ci.yml` — build the native addon before server tests/build (reuse rust toolchain steps; add a `pnpm turbo run native:build` or `pnpm --filter @simmetric-chat/wasm-core-node build` step in test-unit, test-integration-server, build, test-e2e). Pin nothing new beyond existing rust/crypto.
- Modify: `docker/Dockerfile.server` — add a Rust stage/toolchain install and build the native addon before server build; copy the `.node` into the runtime image.
- Modify: `AGENTS.md` commands table — add the native build command and the Rust prerequisite for server dev.
- Test: existing server hybrid/RAG suites must stay green; add a test that the loader throws a clear error when the artifact is missing (mock require).

**Interfaces:**
- Consumes: `rrfNative` (Task 3).

- [ ] **Step 1: Rewire both call sites; run `pnpm --filter server test` — green.**
- [ ] **Step 2: Simulate a missing addon** (rename the file) → server import fails with the descriptive error, no silent fallback.
- [ ] **Step 3: CI/Docker wiring; YAML/Dockerfile lint (`python3 yaml.safe_load`, `docker build --check` if available or a parse check).**
- [ ] **Step 4: Commit** — `feat(server): use native RRF fusion; wire native build in CI and Docker`

### Task 5: Docs, changelog, full gate sweep

**Files:**
- Modify: `docs/WASM.md` — RRF section: shared core, two bindings, parity gate, no-fallback, platform artifact and Docker implications.
- Modify: `CHANGELOG.md` [Unreleased]→Added.
- Commit the plan file after checking `check-license-language`.

- [ ] **Step 1: Write docs + changelog + commit plan.**
- [ ] **Step 2: Full sweep:** `pnpm check:docs`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `NETWORK_EGRESS_BLOCKED=1 pnpm test`, `pnpm knip`, `node scripts/cargo-license-check.cjs`, `pnpm --filter frontend build`, native parity suite; fix in-scope failures.
- [ ] **Step 3: Commit** — `docs(wasm): RRF shared-core documentation and changelog`

---

## Out of scope

- FTS query building stays entirely in TS/SQL (Postgres tsquery has no portable WASM equivalent; porting would only string-assemble).
- Multi-platform prebuilt binaries (macOS/Windows) — the build script is platform-aware, CI covers Linux; other platforms build from source.
