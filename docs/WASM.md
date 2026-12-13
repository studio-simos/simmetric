# WASM Pipeline — Rust Core in the Browser

How Simmetric Chat compiles Rust to WebAssembly, self-hosts the binary same-origin (air-gap safe), loads it from the frontend with an explicit error state, and keeps the TS and WASM implementations behaviorally identical through a CI parity gate. The first port is the client-side DLP PII pre-filter; later phases added the structural normalizers and the RRF fusion core (which the server also consumes through a native napi binding).

## Architecture

```
packages/wasm-core (Rust crate, cdylib)
  │  src/lib.rs          #[wasm_bindgen] exports (DlpEngine, ping)
  │  src/dlp/mod.rs      DlpEngine: scan() / redact(), DlpMatch { type, index, length, matchedText }
  │  src/dlp/patterns.rs  the 10 built-in DLP patterns ported from the server reference
  │  fixtures/corpus.json fixed 50-entry parity corpus
  │  pnpm wasm:build → wasm-pack build --target web --out-dir pkg
  ▼
packages/wasm-core/pkg/           wasm-pack output (gitignored build artifact)
  │  simmetric_wasm_core.js      JS glue — bundled INTO the app via the `@wasm-core` Vite alias
  │  simmetric_wasm_core_bg.wasm the binary — NEVER bundled, fetched at runtime
  │  ← packages/frontend/scripts/copy-wasm.mjs (frontend pre-build) copies pkg/*.wasm → packages/frontend/public/wasm/
  ▼
packages/frontend/public/wasm/simmetric_wasm_core_bg.wasm
  │  Vite emits public/ verbatim → served at `<base>/wasm/simmetric_wasm_core_bg.wasm` (same origin)
  ▼
packages/frontend/src/lib/wasm-loader.ts
  loadWasmCore(): fetch(same-origin URL, respecting VITE_BASE_PATH) → compileStreaming with
  manual-bytes fallback → initWasm(compiled) → { ok, module } | { ok: false, error: "wasm-load-failed" }
  ▼
consumers (e.g. components/settings/dlp-wasm-status.tsx, dlp-panel.tsx)
```

Key properties of the chain:

- **Self-hosted binary, bundled glue.** The `.wasm` bytes are never passed through `init()` from an import; the loader fetches them from the same origin and instantiates manually. This keeps air-gap deployments (`NETWORK_EGRESS_BLOCKED=1`) from ever leaving the origin — no CDN, no runtime egress.
- **Build fails without the binary.** `copy-wasm.mjs` runs as the first step of the frontend `build` script and exits 1 when `pkg/` has no `.wasm`, so a bundle can never ship with the loader silently broken. `pnpm check:wasm` (`scripts/check-wasm-build.cjs`) asserts the three expected pkg artifacts exist after `pnpm wasm:build`.
- **Turborepo orchestration.** The root `pnpm wasm:build` script runs `pnpm --filter @simmetric-chat/wasm-core build`; `packages/wasm-core/turbo.json` declares the `build` task (outputs `pkg/**`), and `packages/frontend/turbo.json` makes the frontend `build`, `lint`, `typecheck` and `test` tasks depend on `@simmetric-chat/wasm-core#build`.
- **Build requirements:** `rustup` with the `wasm32-unknown-unknown` target and `wasm-pack` (CI pins 0.15.1). The crate's own `test` script is `cargo test`.

## Security model: no fallback, server stays authoritative

The WASM DLP engine is a **client-side pre-filter only** (privacy-first UX: flag PII before the payload leaves the browser). The server-side DLP gate (`packages/server/src/services/dlpFilter.ts`, `scanContent` / `scanContentAsync`) remains the authoritative enforcement point and is never weakened by the client module.

There is **no JavaScript fallback** (design decision Q6=b): if the WASM module fails to load — network, non-OK status, wrong MIME, compile error — `loadWasmCore()` collapses every failure to `{ ok: false, error: "wasm-load-failed" }` and never throws across the app boundary. Consumers render a localized error state (`wasm.loadError`, all 8 locales) instead of silently disabling scanning.

## UTF-16 offset contract

`DlpMatch.index` and `DlpMatch.length` are **UTF-16 code-unit offsets** — exactly what JS `RegExpExecArray.index` and `match[0].length` report (a character above U+FFFF counts as 2). The Rust engine scans on byte offsets internally and converts at match construction (`utf16_len` per char), so consumers can slice JS strings with the reported offsets directly. This contract is pinned by the parity corpus, which includes Unicode edge cases.

## Parity gate: TS reference vs WASM on a fixed corpus

The Rust port is pinned against the real server module, not a copy:

- `packages/wasm-core/fixtures/corpus.json` — fixed corpus of 50 strings: true positives per pattern, near-misses (IBAN wrong length, email without TLD, lowercase codice fiscale, glued lookbehind/lookahead), Unicode edge cases, empty and very long strings.
- `packages/frontend/src/lib/__tests__/dlp-parity.test.ts` — vitest that loads the TS reference (`scanContent` from `packages/server/src/services/dlpFilter.ts`, via a computed dynamic import so the frontend `tsc` program never pulls the server graph) and the compiled WASM engine (`.wasm` bytes read from disk, same instantiation path as the loader minus the fetch), runs every corpus entry through both, and asserts identical `matches` arrays (`type`/`index`/`length`/`matchedText`) and identical `redactedText`. `expectTypes` in the corpus is informational only — the test asserts TS == WASM equality.
- `packages/wasm-core/src/dlp/tests.rs` — per-pattern Rust unit tests run by `cargo test`.

In CI (`.github/workflows/ci.yml`, job `test-unit`): Rust toolchain (`dtolnay/rust-toolchain`, target `wasm32-unknown-unknown`, `Swatinem/rust-cache`) → pinned `wasm-pack` 0.15.1 → `pnpm wasm:build` → `cargo test` → `pnpm --filter frontend test dlp-parity`. The `test-airgap` job builds the pkg first (the build step itself runs without the egress block) and then runs the unit suite with `NETWORK_EGRESS_BLOCKED=1`, proving the tests execute with the WASM artifacts present and zero egress. Toolchain and wasm-pack are downloaded at CI build time only; the parity test itself makes no network call.

When you change a DLP pattern, change it in **both** `dlpFilter.ts` (reference) and `packages/wasm-core/src/dlp/patterns.rs`, and extend the corpus with the new edge case — the gate fails on any divergence.

## Normalizers (WASM step B)

Twelve structural normalizers from the hot paths (chat list, streaming view, console token section, DLP panels) are ported to `packages/wasm-core/src/normalizers.rs` and exposed through the `Normalizers` struct on the same loader — no new module channel, same same-origin binary, same no-fallback semantics (`{ ok: false }` → `wasm.loadError` state; the TS implementations of the object normalizers stay exported as the parity-test reference and are never used as a runtime fallback; the sole exception is the small `chatTimestamp` date parser in `chat-normalize.ts`, which `group-threads.ts` still imports at runtime for sidebar grouping and sorting).

**Port set** (12 functions, `#[wasm_bindgen]` methods on `Normalizers`):

- `normalizeMetadata`, `normalizeChatMessage`, `normalizeChatMessages`, `normalizeChatList`, `chatTimestamp` (chat-normalize.ts)
- `normalizeChatTokens`, `normalizeTodayTokens` (chat-tokens-normalize.ts)
- `normalizeDlpPattern`, `normalizeDlpPatterns`, `normalizeDlpPatternEnvelope`, `normalizeDlpEvalResult`, `normalizeDlpBackfill` (dlp-pattern-normalize.ts / dlp-eval-normalize.ts)

**Not ported:** the three `Intl`-based formatters in `analytics-format.ts` (`formatTokens`, `formatRate`, `formatAnalyticsDate`) stay TypeScript — `Intl.NumberFormat`/`Intl.DateTimeFormat` locale data is exactly what WASM does not bundle, and re-implementing locale-aware formatting in Rust would duplicate the platform for no measurable win (the analytics chart path is not the hot loop; profiling measured it cold relative to the normalizers above).

**Manual JSON boundary.** Normalizers pass whole objects across the JS/WASM boundary, and the crate deliberately has **no serde_json**: recent serde_json pulls `ryu` (an OR-expression license the cargo gate does not allowlist) and `foldhash` (Zlib, outside the core allowlist and only accepted through a documented exception). Instead `packages/wasm-core/src/json_value.rs` defines a minimal `Value` enum backed by `indexmap::IndexMap` (its OR-expression resolves to allowlisted branches), converting via `js-sys` on the boundary: insertion-ordered keys are preserved exactly like JS objects, so object key order survives the round trip unchanged. The normalizers' JSON boundary therefore uses only `wasm-bindgen`, `js-sys`, and `indexmap`; the crate's other dependencies (`regex`, `serde`, `serde-wasm-bindgen`) serve the DLP engine.

**Parity gate.** `packages/wasm-core/fixtures/normalizers-corpus.json` (10–13 entries per ported function — null/missing keys, wrong types, numeric strings, empty strings, Unicode, arrays-vs-objects — plus empty stubs for the three TS-only `Intl` formatters) is run through both the TS references and the compiled WASM in `packages/frontend/src/lib/__tests__/normalizers-parity.test.ts`, asserting deep equality including key order; `normalizers-tests.rs` mirrors the corpus as `cargo test` unit tests. In CI the `test-unit` job runs `pnpm --filter frontend test normalizers-parity` right after the DLP parity gate (same Rust toolchain + pinned wasm-pack steps), and `test-airgap` runs it under `NETWORK_EGRESS_BLOCKED=1` as part of the full frontend suite with the pkg built — the test reads the `.wasm` from disk and makes no network call. Divergence on any corpus entry fails the gate, same as DLP.

**Consumers** (wired in `packages/frontend/src/lib/wasm-normalizers.ts`, consumed via `getWasmNormalizers()`): `queries/use-chats.ts`, `queries/use-chat-tokens.ts`, `queries/use-dlp-patterns.ts`, `queries/use-dlp-docs.ts`, and the components `chat/console-token-section.tsx`, `settings/dlp-patterns-panel.tsx`, `settings/dlp-document-scan-panel.tsx`.

## RRF fusion (WASM step D)

The Reciprocal Rank Fusion math behind hybrid RAG is centralized in `packages/wasm-core/src/rrf.rs`, a pure Rust module (no JS, no `serde_json`) that mirrors the exported TS reference functions `rrfFuse` / `rrfFuseWorkspaces` from `packages/server/src/services/hybridSearchService.ts`. That core owns both fusion passes; the pre-existing vector-only fallback branch (taken when FTS is unavailable) keeps its inline single-leg `1 / (RRF_K + i + 1)` score in the service. Unlike the DLP engine and the normalizers, this core is shared with the **server**, so it is compiled twice from the same source:

- **WASM binding (browser / parity leg)** — free functions `rrfFuse` / `rrfFuseWorkspaces` in `packages/wasm-core/src/lib.rs` (`#[wasm_bindgen(js_name = …)]`), served on the same `@wasm-core` module the loader provides. There is no UI consumer: the binding exists to run the exact Rust code under vitest and to feed the WASM parity gate.
- **Native binding (server)** — `packages/wasm-core-node`, a private napi-rs crate (`napi` / `napi-derive`, MIT, allowlisted by the cargo license gate; the crate links `wasm-core` as an `rlib`) built by `packages/wasm-core-node/build.mjs` into a host-native `native/rrf.node`. `packages/server/src/services/rrfNative.ts` loads it with `createRequire` and exposes typed wrappers; `hybridSearchService.ts` calls `rrfNative.fuse` / `rrfNative.fuseWorkspaces`, and the TS `rrfFuse` / `rrfFuseWorkspaces` functions stay exported **only** as the parity-test reference.

**Where the server uses it.** `hybridSearch` (vector + FTS fusion for one workspace) and `multiWorkspaceHybridSearch` (the per-workspace, corpus-size-normalized merge). Only the ranking math moved: field assembly, `source` flags, `slice(limit)` and metadata enrichment stay in TypeScript. The pinned semantics are: the array index is the rank and each leg contributes `1 / (k + rank + 1)` (`RRF_K = 60`); entries are created once from their first occurrence, so later duplicates only accumulate score/source flags; ordering is score DESC, documentId ASC, chunkIndex ASC with a **stable** sort for full ties (Rust `sort_by` matches JS `Array.prototype.sort`).

**Metadata stays out of the Rust boundary.** Only strings, numbers and `Option<String>` cross either binding: chunk id, document id/name, chunk text, score, source, `chunkIndex` and (multi-workspace) `sourceWorkspaceId`. The service merges `msg.metadata` by chunkId **after** fusion. Both bindings perform the same pre-normalization (vector `metadata` reads, `documentName` truthiness, corpus-size `Map` lookup → `NaN` → divisor-1 guard), so the core receives identical `RankedItem`s from either side.

**Parity gates.** One corpus — `packages/wasm-core/fixtures/rrf-corpus.json`, 24 entries (14 `rrfFuse`, 10 `rrfFuseWorkspaces`: empty legs, exact ties, duplicate chunkIds across legs, missing names/chunk text, absent corpus sizes) — is consumed by two suites that both assert deep equality including key order and the absence of optional keys:

- `packages/frontend/src/lib/__tests__/rrf-parity.test.ts` — TS reference vs the compiled WASM (`pnpm --filter frontend test rrf-parity`). It needs only the built `packages/wasm-core/pkg/`; the `services/rrfNative` module is mocked, so no native addon is required.
- `packages/server/src/services/__tests__/rrfNativeParity.test.ts` — TS reference vs the native addon (`pnpm --filter server test rrfNativeParity`).

`packages/wasm-core/src/rrf-tests.rs` mirrors the corpus as `cargo test` unit tests, and `rrfFuse.test.ts` pins the reference functions directly. In CI the `test-unit` job runs both suites inside `pnpm test`: before their consumers, turbo builds the pkg for `frontend#test` (`@simmetric-chat/wasm-core#build`) and the addon for `server#test` (`@simmetric-chat/wasm-core-node#build`). There is no separate RRF parity step — the explicit `pnpm wasm:build` later in the job backs the named DLP/normalizers gates. `test-airgap` runs the same suites with `NETWORK_EGRESS_BLOCKED=1` (both read artifacts from disk — no network call).

**No fallback (Q6=b).** `rrfNative.ts` has no TypeScript fallback: if `native/rrf.node` is missing, fails to load, or lacks the `fuse`/`fuseWorkspaces` exports, the module **throws at import time** with the exact build command, so a deployment can never silently rank with different semantics than the parity gate pins. The frontend side likewise has no runtime consumer to fall back to.

**Platform artifact and build prerequisite.** The `.node` is platform-specific. `build.mjs` is platform-aware (`.so`/`.dylib`/`.dll`), honors `TARGET=<triple>` for cross-builds, and renames the cargo artifact to `native/rrf.node`; the output is gitignored. Build it with `pnpm --filter @simmetric-chat/wasm-core-node build`, or let turbo do it: `server` `build`/`test`/`dev` depend on `@simmetric-chat/wasm-core-node#build`. A Rust toolchain on `PATH` is therefore a **server development prerequisite**; direct `pnpm --filter server test`, `test:integration` and E2E runs (plain `tsx`) bypass turbo and need the addon pre-built. `docker/Dockerfile.server` builds the addon in a digest-pinned `rust:1.99-alpine` stage (its host triple is already `<arch>-unknown-linux-musl`, so no target is added) and copies only `native/rrf.node` into the runtime image; `build.mjs` detects the musl host and adds `-C target-feature=-crt-static` because musl's default static CRT is incompatible with the crate's cdylib type. CI builds the host artifact on Linux; macOS/Windows are supported by building from source (no prebuilt binaries are published).

**Not ported.** FTS query building stays in TS/SQL: Postgres `tsquery` assembly has no portable WASM equivalent, so porting it would only move string concatenation.

## Adding a new WASM module

1. Add the Rust code under `packages/wasm-core/src/<module>/` with `#[wasm_bindgen]` exports in `lib.rs` (opaque-handle sessions for stateful modules, pure functions for stateless ones; never `SharedArrayBuffer`).
2. Add per-module unit tests in `src/<module>/tests.rs` (`cargo test`).
3. Add corpus/parity coverage if the module must match a TS behavior: extend `fixtures/corpus.json` and the parity test.
4. Run `pnpm wasm:build` (turbo output lands in `pkg/`), then `pnpm check:wasm`.
5. On the frontend, consume the new export through `loadWasmCore()`'s returned module — do not import `@wasm-core` outside `wasm-loader.ts`, so the same-origin/air-gap and no-fallback properties stay centralized.
6. If the server also needs the module, keep the logic in a pure module of `packages/wasm-core` and add a napi twin in `packages/wasm-core-node` (struct conversions only, same pre-normalization), a loader in `packages/server/src/services/`, and a shared-corpus parity suite for **both** bindings — never a TS runtime fallback.
7. Update `scripts/cargo-license-check.cjs` only if a new dependency crate lands outside the allowlist.

## Air-gap guarantee

- The `.wasm` is served from the app's own origin (`<base>/wasm/…`) via `packages/frontend/public/wasm/`; the loader builds the URL with the existing `withBase` helper, so `VITE_BASE_PATH` deployments work too.
- No runtime fetch ever targets a cross-origin URL; `test-airgap` (`NETWORK_EGRESS_BLOCKED=1`) runs the full unit suite — including `dlp-parity.test.ts` and `normalizers-parity.test.ts` — with the WASM artifacts present.
- wasm-bindgen glue is bundled at build time by Vite (the `@wasm-core` alias in `vite.config.ts`); only the binary is fetched.

## Cargo license policy

`scripts/cargo-license-check.cjs` (self-test: `scripts/cargo-license-check.test.cjs`, run by `pnpm check:scripts`; wired into the `license-policy-check` CI job) runs `cargo metadata` on `packages/wasm-core` and enforces the same 8-license core allowlist as the npm gate (`scripts/license-policy-check.cjs`): MIT, Apache 2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, CC0-1.0, Unlicense. SPDX license **expressions** (`MIT OR Apache 2.0`, `(MIT OR Apache 2.0) AND Unicode-3.0`) are accepted when every license id inside them resolves to an allowlisted branch; the project's own crate (AGPL-3.0-or-later) is skipped. Every non-standard id is a documented exception in the script's `EXCEPTIONS` map (COPY_VERDICTS pattern, no silent passes); the current list is `Unicode-3.0` for `unicode-ident` (Unicode Character Database terms alongside the core license — permissive, required at compile time by proc-macro2/syn), `MPL-2.0` for the Tauri/GTK tree (`cssparser`, `selectors` and friends — file-level weak copyleft, satisfied by shipping the crates unmodified), `CDLA-Permissive-2.0` for `webpki-root-certs` (permissive data license, reserved for the optional Tauri updater tree), `MIT-0` for `constant_time_eq`/`dunce` (public-domain-equivalent branch of a permissive disjunction) and `Zlib` for `foldhash`/`zlib-rs` (OSI-approved and permissive, notice preservation only).

## Related

- [DLP_DOCUMENT_PIPELINE.md](DLP_DOCUMENT_PIPELINE.md) — server-side DLP pipeline (the authoritative gate)
- [ARCHITECTURE.md](ARCHITECTURE.md) — system overview and package graph
- [TESTING.md](TESTING.md) — test commands, including the air-gap run
