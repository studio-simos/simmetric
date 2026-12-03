# WASM Pipeline + DLP-first Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Introduce a Rust→WASM pipeline in the monorepo (wasm-bindgen crate, self-hosted `.wasm`, Turborepo-orchestrated build, air-gap-safe loader, CI parity gate) and ship the first port: client-side DLP PII scanning, with behavioral parity against the existing TypeScript implementation.

**Architecture:** A new `packages/wasm-core` crate compiles to `wasm32-unknown-unknown` via `wasm-pack --target web`, emitting a JS/TS glue module that Vite bundles. The frontend loads it through a small loader (`packages/frontend/src/lib/wasm-loader.ts`) that fetches the self-hosted `.wasm` from the same origin, instantiates it, and exposes a typed API. Per the confirmed design decisions, there is **no TypeScript fallback**: if WASM fails to load, the client DLP pre-filter is disabled with a clear error state, while the server-side DLP gate remains the authoritative control. A CI parity test runs the same fixed corpus through both the TS and WASM implementations and fails on any divergence.

**Tech Stack:** Rust (edition 2021, `wasm-bindgen`, `regex` crate — linear-time, ReDoS-immune), `wasm-pack`, Turborepo orchestration (`build` task for `packages/wasm-core` declared in `packages/wasm-core/turbo.json`, with consumers depending on `@simmetric-chat/wasm-core#build`), Vite 8 (rolldown) for bundling, vitest for parity tests, GitHub Actions (Rust toolchain via `dtolnay/rust-toolchain` or `istics`), existing `regex`-based DLP patterns in `packages/server/src/services/dlpFilter.ts` as the parity reference.

**Spec:** Design decisions confirmed in conversation 2026-11-11 (grill-me session): candidates DLP + SSE/normalizers + RRF/FTS; client-only target; self-hosted `.wasm` via fetch (air-gap compatible, `NETWORK_EGRESS_BLOCKED=1`); wasm-bindgen/wasm-pack orchestrated by Turborepo; opaque-handle session API for DLP, pure functions for normalizers, never SharedArrayBuffer; no fallback (feature disabled with clear error); order DLP → SSE → RRF/FTS; `cargo test` + CI parity test on fixed corpus.

## Global Constraints

- Air-gap: the `.wasm` file MUST be served from the same origin as the app; no CDN, no runtime egress. CI job `test-airgap` runs the unit suite with `NETWORK_EGRESS_BLOCKED=1` and must keep passing.
- License: project is AGPL-3.0-or-later; every new npm dependency goes through the allowlist in `scripts/license-policy-check.cjs`. **New:** Rust crate licenses must be checked (cargo-deny or an equivalent allowlist of the same 8 core licenses as the npm gate — MIT/Apache 2.0/BSD/ISC/0BSD/Unlicense/CC0) and the check wired into CI next to `license-policy-check`; document any non-standard crate license like the existing COPY_VERDICTS pattern.
- SPDX header `// SPDX-License-Identifier: AGPL-3.0-or-later` on Rust sources (`scripts/add-headers.cjs` covers `packages/*/src/**`; extend or replicate for the crate).
- `pnpm db:generate` runs before build/test (turbo `build` depends on it) — the new `wasm:build` task must slot into the existing `dependsOn` graph without breaking it.
- No `git push` (HART rule); commits only, publication is the user's explicit gesture. GSD manages commits inside workflows — do not commit manually inside a GSD workflow.
- i18n strict parity (8 locales) applies to any new user-facing string, including the WASM-load error state.
- The server-side DLP gate (`dlpFilter.ts` / `scanContentAsync`) remains authoritative; the WASM port is an additional client-side pre-filter and must never weaken server enforcement.

## Review Focus

1. **Regex parity drift** (JS `u`/`g` semantics vs Rust `regex`): Unicode property classes, lookbehind `(?<!...)`, lazy quantifiers — a pattern that matches differently silently changes what gets flagged/redacted. → pinned by the CI parity corpus test (Task 4).
2. **WASM load failure UX**: with no fallback (Q6=b), a failed load must surface a clear, localized error state and must NOT break chat or silently disable DLP without notice. → pinned by Task 3 loader tests + i18n check.
3. **Air-gap regression**: any accidental runtime fetch to a non-same-origin URL breaks the air-gap proof. → pinned by `test-airgap` job + a loader test asserting same-origin URL construction.
4. **Bundle size / build time**: `.wasm` + glue added to the frontend bundle can regress load performance and the community bundle check (`check-community-bundle.mjs`). → pinned by Task 1 build-output size assertion and existing smoke checks.
5. **CI toolchain cost**: adding Rust to CI slows every pipeline; caching (`Swatinem/rust-cache`) mandatory. → verified in Task 5 CI job run.

---

### Task 1: Scaffold `packages/wasm-core` crate + Turborepo build task

**Files:**
- Create: `packages/wasm-core/Cargo.toml`
- Create: `packages/wasm-core/src/lib.rs` (minimal `#[wasm_bindgen] pub fn ping() -> String { "pong".into() }`)
- Create: `packages/wasm-core/package.json` (name `@simmetric-chat/wasm-core`, scripts: `build`: `wasm-pack build --target web --out-dir pkg`, `test`: `cargo test`)
- Create: `packages/wasm-core/README.md` (build requirements: rustup target `wasm32-unknown-unknown`, wasm-pack)
- Modify: `pnpm-workspace.yaml` (add `packages/*` already covers it — verify; no change expected)
- Modify: `packages/wasm-core/turbo.json` — declare the package `build` task with `"outputs": ["pkg/**"]`, and make the `build` tasks in `packages/frontend/turbo.json` and `packages/widget/turbo.json` depend on `@simmetric-chat/wasm-core#build`
- Modify: root `package.json` — add `"wasm:build": "pnpm --filter @simmetric-chat/wasm-core build"`

**Interfaces:**
- Produces: `@simmetric-chat/wasm-core/pkg/simmetric_wasm_core.js` + `.wasm` + `.d.ts`, consumed by Task 3's loader.

- [ ] **Step 1: Write the failing check** — a root script step asserting `packages/wasm-core/pkg/simmetric_wasm_core_bg.wasm` exists after `pnpm wasm:build`.
- [ ] **Step 2: Run it, verify it fails** (`file not found`).
- [ ] **Step 3: Create the crate files** with the exact contents above; `Cargo.toml` deps: `wasm-bindgen = "0.2"` (pin minor), crate-type `cdylib`.
- [ ] **Step 4: Run `pnpm wasm:build`, verify the `.wasm` + glue are emitted** and `cargo test` passes (add one trivial unit test for `ping`).
- [ ] **Step 5: Wire turbo.json/root scripts; run `pnpm turbo build --filter=@simmetric-chat/frontend --dry-run` and verify `wasm-core#wasm:build` precedes frontend build.**
- [ ] **Step 6: Commit** — `feat(wasm): scaffold wasm-core crate and turborepo build task`

### Task 2: Pin the DLP pattern set as the parity reference (Rust side)

**Files:**
- Create: `packages/wasm-core/src/dlp/patterns.rs` — the 10 built-in patterns from `packages/server/src/services/dlpFilter.ts` (`DLP_PATTERNS`: email, credit_card, api_key, ssn, aws_key, private_key, it_vat_iva, it_codice_fiscale, iban, eu_phone [disabled]) translated to Rust `regex::Regex` with Unicode classes (`\p{L}`, `\p{N}`).
- Create: `packages/wasm-core/src/dlp/mod.rs` — `DlpEngine` struct holding compiled regexes + enabled flags; `scan(text) -> Vec<DlpMatch>` and `redact(text) -> String` mirroring `DLPMatch { type, index, length, matchedText }` / `DLPResult` shapes.
- Create: `packages/wasm-core/src/lib.rs` — re-export `#[wasm_bindgen] pub struct DlpEngine` with `#[wasm_bindgen(constructor)] new()`, `scan(&self, text: &str) -> JsValue`, `redact(&self, text: &str) -> String` (serde-wasm-bindgen for JsValue).
- Test: `packages/wasm-core/src/dlp/tests.rs` — unit tests per pattern with known PII and known non-PII strings.

**Interfaces:**
- Consumes: parity reference = `packages/server/src/services/dlpFilter.ts` `DLP_PATTERNS` (read-only).
- Produces: `DlpEngine` API consumed by Task 3 loader and Task 4 parity test.

- [ ] **Step 1: Write failing Rust tests** — one per pattern: e.g. `scan("contatto: mario.rossi@example.it") == [{type:"email", index:9, length:22, matchedText:"mario.rossi@example.it"}]` (compute exact index/length in the test from the fixture, do not hand-wave).
- [ ] **Step 2: Run `cargo test --manifest-path packages/wasm-core/Cargo.toml`, verify all fail** (no `DlpEngine` yet).
- [ ] **Step 3: Implement patterns.rs + mod.rs + lib.rs** with signatures above. The Rust `regex` crate supports `\p{L}` but has **no lookaround** (`(?<!...)`, `(?=...)`); decompose each JS look-around into a core regex plus an explicit boundary check against the original text (as documented in `patterns.rs`). Where JS uses lazy quantifiers, use Rust equivalents and note any semantic difference in a code comment.
- [ ] **Step 4: Run `cargo test`, verify all pass.**
- [ ] **Step 5: Commit** — `feat(wasm): DLP engine in Rust with per-pattern unit tests`

### Task 3: Frontend loader with same-origin fetch + explicit error state

**Files:**
- Create: `packages/frontend/src/lib/wasm-loader.ts` — `loadWasmCore(): Promise<WasmCoreModule>`; builds the URL as `${basePath}/wasm/simmetric_wasm_core_bg.wasm` (same origin, respecting the existing `base-path.ts` helper), fetches it, uses `WebAssembly.instantiateStreaming` with a manual-bytes fallback; on any failure returns a typed error, never throws across the app boundary.
- Create: `packages/frontend/public/wasm/` — populated at build time by a small copy step in the frontend build (or Vite `publicDir` plugin): copies `packages/wasm-core/pkg/*.wasm` there. Verify no other asset lands there.
- Modify: `packages/frontend/package.json` build script — prepend the wasm copy step before `vite build`.
- Modify: one consumer (e.g. `components/chat/dlp-notice.tsx` or the DLP settings panel) — call the loader, `new DlpEngine()`, and on load error render a localized error state.
- Create: i18n keys (all 8 locale files, per strict parity) e.g. `wasm.loadError` = "Advanced content scanning unavailable (WebAssembly failed to load). Server-side protection is still active."
- Test: `packages/frontend/src/lib/__tests__/wasm-loader.test.ts` — vitest with mocked `fetch`: (a) same-origin URL asserted, (b) success path returns engine, (c) fetch failure → typed error, no throw.

**Interfaces:**
- Consumes: `@simmetric-chat/wasm-core` pkg output (Task 1), `DlpEngine` (Task 2), `base-path.ts` helper.
- Produces: loaded, typed `DlpEngine` factory for Task 4 consumers.

- [ ] **Step 1: Write failing vitest cases** for (a) same-origin URL, (b) success, (c) failure-without-throw as specified.
- [ ] **Step 2: Run `pnpm --filter frontend test wasm-loader`, verify fail.**
- [ ] **Step 3: Implement loader + build copy step + one consumer wiring + 8-locale strings.**
- [ ] **Step 4: Run frontend tests + `pnpm --filter frontend i18n:check`; verify pass; run `NETWORK_EGRESS_BLOCKED=1 pnpm --filter frontend test` to prove no egress in tests.**
- [ ] **Step 5: Commit** — `feat(frontend): same-origin WASM loader with explicit error state`

### Task 4: CI parity gate — fixed corpus, TS vs WASM, plus Rust in CI

**Files:**
- Create: `packages/wasm-core/fixtures/corpus.json` — fixed corpus (~50 strings): true positives per pattern, near-misses (IBAN wrong length, email without TLD, codice fiscale lowercase), Unicode edge cases, empty string, very long string.
- Create: `packages/frontend/src/lib/__tests__/dlp-parity.test.ts` — vitest that loads the TS reference (`dlpFilter.ts` patterns via the server-side logic replicated or imported through shared) AND the built WASM engine, runs the corpus through both, and asserts identical `matches` arrays (type/index/length/matchedText) and identical `redactedText`.
- Modify: `.github/workflows/ci.yml` — add `rust-toolchain` setup + `cargo test` + `wasm-pack build` to a job (or extend `test-unit`), cache with `Swatinem/rust-cache`; add the parity vitest to the `test-unit` job after `wasm:build`; extend the air-gap job to also build with the wasm pkg present.
- Modify: `scripts/license-policy-check.cjs` (or a new `scripts/cargo-license-check.cjs` invoked from the same CI job) — run `cargo metadata`/`cargo deny` (or `cargo-license`) on `packages/wasm-core` and enforce the same 8-license core allowlist; document verdicts.

**Interfaces:**
- Consumes: `DlpEngine` (Task 2), loader (Task 3), corpus fixture, `DLP_PATTERNS` reference.
- Produces: the CI gate that keeps TS and WASM behaviorally identical forever.

- [ ] **Step 1: Write the corpus fixture and the failing parity test** (WASM engine not yet built in CI → test fails).
- [ ] **Step 2: Run parity test locally after `pnpm wasm:build`, record any divergences** — iterate Task 2 patterns until zero divergence on the corpus.
- [ ] **Step 3: Wire CI: rust toolchain, `pnpm wasm:build`, parity test in test-unit, cargo license check.**
- [ ] **Step 4: Verify locally: `pnpm test` (community suite) passes including parity; `cargo test` passes; license check script exits 0.**
- [ ] **Step 5: Commit** — `ci(wasm): parity gate TS-vs-WASM on fixed corpus + cargo license check`

### Task 5: Documentation + verification sweep

**Files:**
- Create: `docs/WASM.md` — architecture (crate → wasm-pack → same-origin `.wasm` → loader), how to add a new WASM module, parity-gate explanation, air-gap guarantee, license policy for crates.
- Modify: `AGENTS.md` commands table — add `pnpm wasm:build`.
- Run the full quick-task gate: `pnpm check:docs`, `pnpm lint`, `pnpm typecheck`, `pnpm test` on affected packages; `NETWORK_EGRESS_BLOCKED=1` unit run.

- [ ] **Step 1: Write docs/WASM.md + AGENTS.md row.**
- [ ] **Step 2: Run `pnpm check:docs && pnpm lint && pnpm typecheck` and the unit tests with egress blocked; fix anything that fails.**
- [ ] **Step 3: Commit** — `docs(wasm): WASM pipeline architecture and parity gate`

---

## Out of scope (later phases, per confirmed order)

SSE parsing / `lib/*-normalize.ts` port (candidate b) and RRF/FTS (candidate d) — each gets its own plan after this one is merged and the pipeline is proven in production.
