# WASM Step B: Normalizers hot-path Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port the highest-frequency pure normalizer functions from `packages/frontend/src/lib/*-normalize.ts` into the existing `packages/wasm-core` Rust crate, exposed through the same same-origin WASM loader, with a CI parity gate identical to the DLP one.

**Architecture:** Step B reuses the entire Task 1-5 pipeline from the DLP plan (already merged in #6): same crate, same `wasm:build`, same `wasm-loader.ts` factory, same corpus-based parity test pattern, same air-gap and license gates. New Rust module `normalizers.rs` in wasm-core; thin TS wrapper in `packages/frontend/src/lib/wasm-normalizers.ts` that calls into WASM with **no fallback** (per Q6=b: if WASM fails, the consuming feature shows the existing error state — for normalizers this means the TS path is NOT kept alive; see Ruling below).

**Tech Stack:** Rust + wasm-bindgen + serde-wasm-bindgen in packages/wasm-core; vitest parity tests; existing turbo/CI wiring from #6 (no new CI jobs needed).

**Spec:** Design decisions from the 2026-11-11 grill-me session + step-B scoping confirmed 2026-11-12: candidates DLP (done in #6) → SSE/normalizers (this plan) → RRF/FTS (later). Profiling on 2026-11-12 measured the SSE reducer at 2.1 ms for 8000 tokens and JSON.parse of a 50 KB done payload at ~14 µs — SSE parsing is I/O-bound and NOT ported; only pure normalizers are.

## Global Constraints

- All constraints from the DLP plan carry over verbatim: air-gap (same-origin .wasm only), AGPL SPDX headers on new .rs/.ts files, crate license allowlist via scripts/cargo-license-check.cjs, i18n parity for any new UI string, turbo graph intact, no push (HART), test-count tripwire 9337 respected.
- **No TS fallback for ported functions (Q6=b):** the loader already returns a typed error; consumers must handle `ok:false` by showing the established `wasm.loadError` state. Do NOT keep a duplicate TS implementation of a ported function.
- Parity gate: every ported function gets corpus entries compared field-for-field TS-vs-WASM in CI, same as dlp-parity.test.ts.

## Review Focus

1. **Parity drift on edge inputs** (null/undefined/missing keys, arrays vs objects, numeric strings, Unicode) — normalizers are exactly where shape bugs hide. → corpus parity test per function.
2. **Key-order / key-set differences in returned objects** (JSON.stringify key order differs between JS insertion order and serde struct order) — if any consumer serializes the result, pin key order in the parity test.
3. **UTF-16 offset contract** — if any ported function returns string offsets, they must be UTF-16 code units (lesson from Task 2 fix d77801d8).
4. **Which functions actually get ported** — YAGNI: only functions called on hot paths (chat list, streaming view, analytics, DLP panels). Cold settings-page normalizers stay TS.
5. **Bundle size** — each ported function adds wasm bytes; keep the crate lean.

---

### Task 1: Pick the port set and write the parity corpus skeleton

**Files:**
- Create: `packages/wasm-core/fixtures/normalizers-corpus.json` — input fixtures per candidate function.
- Create: `packages/frontend/src/lib/__tests__/normalizers-parity.test.ts` — skeleton that loads TS functions and the WASM module and asserts equality on corpus entries (initially zero entries → trivially green; per-function entries added in Task 2).
- Modify: `packages/frontend/src/lib/wasm-loader.ts` — extend the returned factory to also expose the normalizers module (interface: `Normalizers` struct from wasm-core).

**Interfaces:**
- Produces: the list of ported function names (decided in this task — see the port set below), the corpus schema, and the parity test harness.

**Port set (decided by profiling + call-site grep):** `chat-normalize.ts`, `chat-tokens-normalize.ts`, `dlp-pattern-normalize.ts`, `dlp-eval-normalize.ts` (consumed by the chat view / composer / DLP panels — the hot paths). `analytics-format.ts` was explicitly left in TypeScript (the three Intl formatters stay TS, with empty-corpus stubs for parity). Everything else in `lib/*-normalize.ts` (~3.400 lines) stays TS for now.

- [ ] **Step 1: Read the 4 chosen TS files + their tests, list exported pure functions with signatures.**
- [ ] **Step 2: Write corpus skeleton + parity test harness (0 entries).**
- [ ] **Step 3: Run `pnpm --filter frontend test normalizers-parity`, verify green.**
- [ ] **Step 4: Commit** — `test(wasm): normalizers parity harness + port set decision`

### Task 2: Port the 5 hot normalizers to Rust + parity corpus entries

**Files:**
- Create: `packages/wasm-core/src/normalizers.rs` — one `#[wasm_bindgen]` function per ported TS function, signatures mirroring the TS ones, the manual JSON boundary in `json_value.rs` (js-sys + indexmap) for object in/out; serde-wasm-bindgen serves only the DLP engine.
- Modify: `packages/wasm-core/src/lib.rs` — export the new module.
- Modify: `packages/wasm-core/fixtures/normalizers-corpus.json` — ≥10 edge-case entries per function (null fields, wrong types, empty strings, Unicode, arrays).
- Modify: `packages/frontend/src/lib/__tests__/normalizers-parity.test.ts` — run each corpus entry through TS and WASM, deep-equal assertion incl. key order.
- Create: `packages/wasm-core/src/normalizers-tests.rs` — cargo unit tests mirroring the corpus.

**Interfaces:**
- Consumes: TS reference implementations in the 5 files (read-only).
- Produces: `Normalizers` wasm-bindgen struct consumed by Task 3 wrapper.

- [ ] **Step 1: Write failing cargo tests per function (TDD).**
- [ ] **Step 2: Run `cargo test`, verify fail.**
- [ ] **Step 3: Implement normalizers.rs.**
- [ ] **Step 4: `cargo test` green; `pnpm wasm:build`; parity test green on all corpus entries; iterate until zero divergence.**
- [ ] **Step 5: Commit** — `feat(wasm): port 5 hot normalizers with parity corpus`

### Task 3: TS wrapper + wire hot consumers

**Files:**
- Create: `packages/frontend/src/lib/wasm-normalizers.ts` — typed wrapper: `getWasmNormalizers(): Promise<Result<Normalizers>>` via the loader; on `ok:false` surface the existing `wasm.loadError` i18n state (no TS fallback).
- Modify: the hot consumers found by grep (`use-chats.ts`, `console-token-section.tsx`, `dlp-patterns-panel.tsx`, `dlp-document-scan-panel.tsx`, analytics tabs) — call the WASM normalizer when loaded, TS error state otherwise.
- Test: `packages/frontend/src/lib/__tests__/wasm-normalizers.test.ts` — mocked loader: success path returns working normalizers, failure path yields typed error, no throw.

**Interfaces:**
- Consumes: `Normalizers` from Task 2, loader from #6 Task 3.

- [ ] **Step 1: Write failing wrapper tests.**
- [ ] **Step 2: Implement wrapper + rewire consumers (minimal diffs; keep the TS functions exported for the parity test — do NOT delete them, the parity gate needs them).**
- [ ] **Step 3: Run frontend vitest (`pnpm --filter frontend test`), `i18n:check` (no new strings expected), typecheck, lint; `NETWORK_EGRESS_BLOCKED=1` run of the new tests.**
- [ ] **Step 4: Commit** — `feat(frontend): wire hot normalizers through WASM with no-fallback error state`

### Task 4: CI + docs

**Files:**
- Modify: `.github/workflows/ci.yml` — add the normalizers parity vitest next to dlp-parity in test-unit (rust toolchain already present there).
- Modify: `docs/WASM.md` — add normalizers section (port set, parity gate, no-fallback semantics).
- Modify: `CHANGELOG.md` [Unreleased]→Added.

- [ ] **Step 1: Wire CI + docs + changelog.**
- [ ] **Step 2: Run `pnpm check:docs`, `pnpm changelog:check`, full `pnpm test`, air-gap run; fix failures.**
- [ ] **Step 3: Commit** — `ci(wasm)+docs: normalizers parity gate in CI and WASM.md update`

---

## Out of scope

- SSE parser (`chat-stream.ts`) — measured I/O-bound, not ported.
- The remaining ~30 `*-normalize.ts` files — cold paths, stay TS until profiled.
- RRF/FTS (step d) — separate plan.
