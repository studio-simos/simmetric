<!-- generated-by: gsd-doc-writer -->
# @simmetric-chat/wasm-core

Rust core for Simmetric Chat compiled to WebAssembly: the client-side DLP PII pre-filter, eleven structural normalizers plus the `chatTimestamp` helper, and the Reciprocal Rank Fusion (RRF) math shared with the server's native addon.

Part of the [Simmetric Chat](../../README.md) monorepo. This package is `private` and is not published to npm; the artifact is consumed in-tree by the frontend and by the napi-rs sibling crate `packages/wasm-core-node`. The widget has only a build-graph edge on it (`packages/widget/turbo.json` depends on `@simmetric-chat/wasm-core#build`): it does not import the artifact and has no dependency on this package. For the end-to-end pipeline (same-origin hosting, loader error state, parity gate), see [`docs/WASM.md`](../../docs/WASM.md).

## What is in the crate

| Module | Purpose |
| --- | --- |
| `src/dlp/` | `DlpEngine` — PII scanning and redaction. `patterns.rs` ports the ten built-in patterns from `packages/server/src/services/dlpFilter.ts`; `eu_phone` is present but disabled, so scans run with nine active patterns. Uses the linear-time `regex` crate (ReDoS-immune) with explicit boundary predicates replacing JS look-around. `scan()` returns `{ type, index, length, matchedText }` with **UTF-16 code-unit offsets**, matching JS `RegExpExecArray.index`; `redact()` replaces matches with the fixed `[REDACTED]` placeholder. |
| `src/rrf.rs` | Pure RRF core mirroring `rrfFuse` / `rrfFuseWorkspaces` from `packages/server/src/services/hybridSearchService.ts`. Array index is the rank, each leg contributes `1 / (k + rank + 1)`, entries are created once on first occurrence, and ordering is score DESC, documentId ASC, chunkIndex ASC with a stable sort. The same module is linked as an `rlib` by `packages/wasm-core-node` (napi-rs) for the server. |
| `src/normalizers.rs` | The `Normalizers` struct: eleven structural normalizers ported from the hot paths in `packages/frontend/src/lib/{chat,chat-tokens,dlp-pattern,dlp-eval}-normalize.ts`, plus `chatTimestamp` (ported from `chat-normalize.ts`) — twelve methods in total. Preserves `null` vs `undefined` and JS object key order exactly. |
| `src/json_value.rs` | Minimal insertion-ordered JSON model (`Value` / `Map`) backed by `indexmap`, plus a manual JSON parser (`parse_json`). Deliberately avoids `serde_json` (its `ryu` / `foldhash` dependencies fall outside the cargo license allowlist); JS values cross the WASM boundary through hand-written `js_to_value()` / `value_to_js()` in `src/normalizers.rs` (using `js-sys` + `Reflect`). `serde-wasm-bindgen` is used only at `lib.rs:55` to serialize `DlpMatch` structs for `DlpEngine.scan`. |
| `src/lib.rs` | Module root: declares `dlp`, `normalizers`, `rrf`, and `json_value`; defines the `#[wasm_bindgen]` `DlpEngine` wrapper around `dlp::DlpEngine` and the free functions `ping()`, `rrfFuse` / `rrfFuseWorkspaces`; the `Normalizers` struct itself is defined in `src/normalizers.rs`. |
| `fixtures/` | Fixed TS-vs-WASM parity corpora: `corpus.json` (50 DLP cases), `normalizers-corpus.json` (15 function blocks: 10–13 cases for each of the 12 ported normalizers plus empty stubs for the three TS-only `Intl` formatters), `rrf-corpus.json` (24 entries: 14 for `rrfFuse`, 10 for `rrfFuseWorkspaces`). |

The DLP engine is a **client-side pre-filter only**. The server-side gate in `packages/server/src/services/dlpFilter.ts` remains the authoritative enforcement point and must never be weakened by this module.

## Build

Requirements: a Rust stable toolchain via rustup with the `wasm32-unknown-unknown` target, and `wasm-pack` 0.15.1 (the version CI and the Docker frontend image install).

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.1 --locked
```

Build from the repository root, or through the package filter:

```bash
pnpm wasm:build                                            # root script -> package build
pnpm --filter @simmetric-chat/wasm-core build              # same thing
pnpm --filter @simmetric-chat/wasm-core wasm:build         # wasm-pack directly
```

Both scripts run `wasm-pack build --target web --out-dir pkg`, emitting `pkg/simmetric_wasm_core.js`, `pkg/simmetric_wasm_core.d.ts`, `pkg/simmetric_wasm_core_bg.wasm`, the matching `pkg/simmetric_wasm_core_bg.wasm.d.ts`, and wasm-pack's own `pkg/package.json` / `pkg/README.md`. `pkg/` is a gitignored build artifact. Verify it:

```bash
pnpm check:wasm   # scripts/check-wasm-build.cjs asserts the JS glue, .d.ts, and .wasm exist
```

`wasm-opt` is intentionally disabled in `Cargo.toml` (`[package.metadata.wasm-pack.profile.release] wasm-opt = false`) because wasm-pack's binaryen download is unreliable on CI; the release profile already uses `opt-level = "z"`. The Docker frontend image additionally pins `wasm-bindgen-cli` 0.2.130 and runs `wasm-pack ... --mode no-install`, so the build fetches no helper binary at build time.

Turborepo wiring: this package's `build` task (outputs `pkg/**`) is a dependency via `@simmetric-chat/wasm-core#build` of the frontend's `build`, `lint`, `typecheck`, and `test` tasks and of the widget's `build` task. The frontend's `copy-wasm.mjs` copies the `.wasm` into `packages/frontend/public/wasm/`, where `wasm-loader.ts` fetches it same-origin at runtime. There is no CDN fetch and no JavaScript fallback.

## Usage

App code consumes the module through two typed wrappers and never imports `@wasm-core` directly, so the same-origin/air-gap and no-fallback properties stay centralized:

- `loadWasmCore()` from `packages/frontend/src/lib/wasm-loader.ts` — loads the binary and returns `{ ok: true, module: { DlpEngine, normalizers, ping } }` on success (`normalizers` is a `Normalizers` instance created at load time); every failure collapses to `{ ok: false, error: "wasm-load-failed" }`. The module also exports `wasmCoreUrl(base)` — the base-aware same-origin URL of the `.wasm` binary.
- `getWasmNormalizers()` from `packages/frontend/src/lib/wasm-normalizers.ts` — reuses `loadWasmCore()`, caches the single load promise for the page session (the settled result is sticky on success and failure alike), and returns `{ ok, normalizers }` without throwing. It also exports `WASM_LOAD_FAILED` and `isWasmLoadError(error)` for callers that need to distinguish a WASM load failure from an HTTP error.

The loader, its unit test (`wasm-loader.test.ts`, which mocks the alias), the normalizers wrapper (a type-only import), and the three parity suites are the only source files that reference the `@wasm-core` alias; `tsconfig.json` and `vite.config.ts` map it for the build, and `vitest.config.ts` maps it again for the tests because vitest does not read `tsconfig` paths. (`wasm-normalizers.test.ts` exercises the wrapper without importing the alias.)

```ts
import { loadWasmCore } from "@/lib/wasm-loader";
import { getWasmNormalizers } from "@/lib/wasm-normalizers";

const loaded = await loadWasmCore();
if (!loaded.ok) {
  // Renders the localized `wasm.loadError` state; the server DLP gate still applies.
  throw new Error(loaded.error);
}

const dlp = new loaded.module.DlpEngine();
dlp.scan("contatto: mario.rossi@example.it");
// [{ type: "email", index: 10, length: 22, matchedText: "mario.rossi@example.it" }]
dlp.redact("contatto: mario.rossi@example.it");
// "contatto: [REDACTED]"

const normalizers = await getWasmNormalizers();
if (!normalizers.ok) throw new Error(normalizers.error);

const message = normalizers.normalizers.normalizeChatMessage({
  id: "c1",
  role: "user",
  content: "hi",
  createdAt: "2026-01-02T03:04:05Z",
});
// { id: "c1", role: "user", content: "hi", createdAt: "2026-01-02T03:04:05Z" }
```

The RRF exports have no UI consumer: they exist so the parity suite can run the exact Rust code in the browser build, while the server calls the same core through `packages/wasm-core-node/native/rrf.node` (`packages/server/src/services/rrfNative.ts`). Both bindings receive the same pre-normalized input, and the TS functions remain only as parity references.

There is **no standalone run mode** — this package produces build artifacts, not an executable. Use the build and test commands above.

## API summary

WASM exports (free functions unless noted):

| Export | Signature | Notes |
| --- | --- | --- |
| `ping` | `() => string` | Liveness probe; returns `"pong"`. The loader's module surface exposes a hardcoded `ping: () => "pong"`; no post-instantiation smoke call is made. |
| `DlpEngine` | `new DlpEngine()` | Compiles all enabled patterns once. |
| `DlpEngine.scan` | `(text: string) => DlpMatch[]` | Matches across enabled patterns, in pattern order then position, against the pristine input. |
| `DlpEngine.redact` | `(text: string) => string` | Sequential per-pattern replacement with `[REDACTED]`, mirroring the TS `String.replace` loop. |
| `rrfFuse` | `(vector, fts, k) => FusedItem[]` | Single-workspace fusion; mirrors TS `rrfFuse`. |
| `rrfFuseWorkspaces` | `(perWorkspaceResults, workspaceIds, corpusSizes, k) => FusedItem[]` | Multi-workspace fusion with `corpusSize` normalization; `corpusSizes` is a JS `Map<string, number>`. |
| `Normalizers` | `new Normalizers()` | Twelve methods: eleven `normalize_*` exports plus `chatTimestamp`, all exposed under their TS names. |

`DlpMatch` is `{ type, index, length, matchedText }`. `FusedItem` is `{ chunkId, documentId, documentName?, chunkText, score, source, chunkIndex, sourceWorkspaceId? }`, with optional keys omitted when absent.

`Normalizers` methods: `normalizeMetadata`, `normalizeChatMessage`, `normalizeChatMessages`, `normalizeChatList`, `chatTimestamp`, `normalizeChatTokens`, `normalizeTodayTokens`, `normalizeDlpPattern`, `normalizeDlpPatterns`, `normalizeDlpPatternEnvelope`, `normalizeDlpEvalResult`, `normalizeDlpBackfill`.

Rust-level entry points: `rrf::fuse()` / `rrf::fuse_workspaces()` with `RankedItem`, `WorkspaceRankedItem`, and `FusedItem`.

## Testing

Run the crate's Rust tests:

```bash
pnpm --filter @simmetric-chat/wasm-core test   # runs cargo test
cargo test                                     # from packages/wasm-core
```

The crate has 99 `#[test]` functions: `src/dlp/tests.rs` (34), `src/normalizers-tests.rs` (36), `src/rrf-tests.rs` (25), `src/json_value.rs` (3), and the `ping` test in `src/lib.rs` (1).

Behavioral parity with TypeScript is enforced by corpora in `fixtures/`, consumed outside this package:

```bash
pnpm wasm:build
pnpm --filter frontend test dlp-parity
pnpm --filter frontend test normalizers-parity
pnpm --filter frontend test rrf-parity
pnpm --filter server test rrfNativeParity   # needs the native addon built first
```

The frontend suites compare the TS references against the compiled WASM and assert deep equality including key order; the server suite pins the same `rrf-corpus.json` against the native napi addon. In CI, the `test-unit` job installs the Rust toolchain and pinned `wasm-pack`, runs `pnpm wasm:build`, `cargo test`, and the named DLP and normalizers parity gates; the full `pnpm test` and `test-airgap` jobs run all three frontend parity suites (the air-gap run with `NETWORK_EGRESS_BLOCKED=1`, reading the built artifacts from disk).

## Conventions

- Every `src/**` file carries the SPDX header `SPDX-License-Identifier: AGPL-3.0-or-later`, including the Rust sources. `node scripts/add-headers.cjs` only scans the TypeScript/TSX sources under `packages/{shared,server,frontend,collector,widget}/src`, so it does not cover this package's Rust files — those headers are maintained manually.
- Changing a DLP pattern or a ported normalizer requires updating both the TS reference and the Rust implementation, then extending the relevant fixture corpus — the parity gates fail on divergence.
- Dependencies must stay inside the cargo license allowlist enforced by `scripts/cargo-license-check.cjs` (which covers this crate, `wasm-core-node`, and `src-tauri`). Non-standard license ids require a documented exception in that script's header.

## License

AGPL-3.0-or-later. See [LICENSE](../../LICENSE) and [NOTICE](../../NOTICE) at the repository root.
