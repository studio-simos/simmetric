<!-- generated-by: gsd-doc-writer -->

# @simmetric-chat/wasm-core-node

Native [napi-rs](https://napi.rs/) addon that exposes the shared Rust reciprocal-rank-fusion (RRF) core (`packages/wasm-core`) to the Simmetric Chat server. This is the server-side twin of the `wasm-bindgen` binding: both feed the same Rust implementation the same pre-normalized inputs, so native and browser ranking stay byte-comparable.

Part of the [Simmetric Chat monorepo](../../README.md). The end-to-end WASM/RRF pipeline, including this native binding, is described in [docs/WASM.md](../../docs/WASM.md).

## What it is

- A Rust `cdylib` crate (`simmetric-wasm-core-node`) that links `simmetric-wasm-core` by path and is loaded by Node as a `.node` shared library.
- A thin napi boundary only. Extraction and normalization of the input structs deliberately mirror the wasm wrapper, so the core receives identical `RankedItem` / `WorkspaceRankedItem` values on both paths.
- Consumed in-process by `packages/server/src/services/rrfNative.ts`, which resolves `native/rrf.node` from `RRF_NATIVE_PATH` when set (the installed desktop tree points it at `runtime/server/native/rrf.node`), then from a repo-root-anchored absolute path (with repo-root-cwd and `packages/server`-cwd fallbacks). It throws a descriptive import-time error when the artifact is missing. **There is no TypeScript fallback by design** — a deployment must never silently rank with different semantics.
- The TypeScript reference functions `rrfFuse` / `rrfFuseWorkspaces` stay exported from `hybridSearchService.ts` only as the parity-test reference; the server runtime calls the native addon.

The package is private and is not published. Consumers do not install it from a registry; they build it from the monorepo.

## Build requirements

- Rust toolchain with `cargo` on `PATH` (CI uses `dtolnay/rust-toolchain` stable; Docker pins `rust:1.99-alpine`). `build.mjs` also prepends `$CARGO_HOME/bin` and `~/.cargo/bin`, so a standard rustup install works even when those directories are not exported.
- Node.js `>= 26.0.0` (monorepo engine requirement).
- No `@napi-rs/cli` and no generated JS wrapper: the build is plain `cargo build --release` plus a file copy.

## Build

```bash
# From the repo root
pnpm --filter @simmetric-chat/wasm-core-node build
```

`build` and its alias `native:build` both run `node build.mjs`, which:

1. Resolves the target. Defaults to the host triple; accepts `TARGET=<triple> node build.mjs`, `node build.mjs --target <triple>`, or `node build.mjs --target=<triple>`.
2. Runs `cargo build --release` (adding `--target <triple>` when a target is given).
3. Appends `-C target-feature=-crt-static` to `RUSTFLAGS` automatically for any `musl` target. musl's default static CRT is incompatible with a `cdylib`, and cargo otherwise refuses to produce the addon. Caller-provided `RUSTFLAGS` are preserved.
4. Copies the cargo artifact to `native/rrf.node` and fails if it is missing or empty.

`build.rs` calls `napi_build::setup()`, which supplies the platform linker flags a Node addon needs (notably `-undefined dynamic_lookup` on macOS). On macOS it also pins the dylib install name to `@rpath/rrf.node`, so the build checkout path is never embedded in the artifact.

The cargo artifact is named per target before the rename: `simmetric_wasm_core_node.dll` on Windows, `libsimmetric_wasm_core_node.dylib` on macOS/Apple targets, and `libsimmetric_wasm_core_node.so` everywhere else. Cross builds read from `target/<triple>/release`; host builds from `target/release`.

Both `packages/wasm-core-node/target/` and `packages/wasm-core-node/native/` are gitignored at the repo root, so a host build can never be committed or leak into a container build context; `.dockerignore` likewise excludes `**/wasm-core-node/target` and `**/wasm-core-node/native`.

### Cross-compiling for Alpine

```bash
cd packages/wasm-core-node
TARGET=x86_64-unknown-linux-musl node build.mjs
```

This form is for cross-compiling from a non-musl host: a rustup toolchain needs the target installed first (`rustup target add x86_64-unknown-linux-musl`) and a musl linker available to cargo. The Docker builds avoid the cross-compile entirely by running `node build.mjs` natively inside the musl-based `rust:1.99-alpine` stage, where `build.mjs` detects the musl host via `rustc -vV`.

## Usage

There is no standalone run mode: the addon has no CLI, `main`, or `bin` entry of its own. It exists to be loaded by the server process. Build it with `pnpm --filter @simmetric-chat/wasm-core-node build` and exercise it through the server suite (`pnpm --filter server test`); both commands are detailed in [Build](#build) and [Testing](#testing). The server loads it at module load through `packages/server/src/services/rrfNative.ts`:

```ts
import { fuse, fuseWorkspaces } from "./services/rrfNative";

const fused = fuse(vectorResults, ftsResults, 60);
```

Calling the addon directly is possible but bypasses the typed wrappers:

```js
const addon = require("./packages/wasm-core-node/native/rrf.node");

const fused = addon.fuse(
  [{ id: "c1", text: "hello", metadata: { documentId: "d1", documentName: "Doc" } }],
  [{ chunkId: "c1", documentId: "d1", documentName: "Doc", chunkText: "hello" }],
  60,
);
```

If the artifact is absent, the server's loader fails at import time with the exact build command and every path it checked; it does not degrade to the TypeScript reference implementation. Set `RRF_NATIVE_PATH` to point the loader at an artifact outside the monorepo layout (the installed desktop shell uses this).

## API summary

`#[napi]` exports two functions. napi converts snake_case Rust fields to camelCase JS fields, and the input structs are plain JS objects matching the TypeScript reference shapes.

### `fuse(vector, fts, k)`

Single-workspace fusion, mirroring `rrfFuse(vectorResults, ftsResults, k)` in `hybridSearchService.ts`.

| Argument | Type | Notes |
|---|---|---|
| `vector` | `NativeVectorResult[]` | `{ id?, text?, metadata?: { documentId?, documentName?, chunkText? } }` |
| `fts` | `NativeFtsResult[]` | `{ chunkId?, documentId?, documentName?, chunkText? }` |
| `k` | `number` | RRF constant, cast to `u32` |

Returns `NativeFusedEntry[]`: `{ chunkId, documentId, documentName?, chunkText, score, source, chunkIndex }`.

### `fuseWorkspaces(perWorkspace, workspaceIds, corpusSizes, k)`

Multi-workspace fusion, mirroring `rrfFuseWorkspaces(perWorkspaceResults, workspaceIds, corpusSizes, k)` in `hybridSearchService.ts`.

| Argument | Type | Notes |
|---|---|---|
| `perWorkspace` | `NativeHybridResult[][]` | One result list per workspace: `{ chunkId?, documentId?, documentName?, chunkText?, source? }` |
| `workspaceIds` | `string[]` | Workspace order defines the corpus-size projection |
| `corpusSizes` | `number[]` | One entry per workspace id, in order; `NaN` for a missing value (the core's `|| 1` guard maps it to divisor 1) |
| `k` | `number` | RRF constant, cast to `u32` |

Returns `NativeFusedWorkspaceEntry[]`: `{ chunkId, documentId, documentName?, chunkText, score, source, chunkIndex, sourceWorkspaceId? }`.

Absent optional keys are omitted exactly like the wasm wrapper, so the JSON serialization matches the TypeScript reference. Struct fields are documented in `src/lib.rs`; the crate has no JS or `.d.ts` generation step.

**Boundary note:** the napi typed structs reject type-mismatched JS inputs (for example a non-string `text`), whereas the wasm boundary coerces them to `None`. Call sites are typed, and the parity corpus is the contract; do not pass structurally invalid values across this edge.

## Testing

This package has no test script of its own. The addon is exercised by the server suite:

```bash
# Build the artifact first, then run the parity and loader contracts
pnpm --filter @simmetric-chat/wasm-core-node build
pnpm --filter server test

# Or run only the native parity gate
pnpm --filter server test rrfNativeParity
```

- `packages/server/src/services/__tests__/rrfFuse.test.ts` pins the TypeScript reference semantics the native path must match — exact `1/(k + rank + 1)` scores, vector/fts source accumulation, duplicate-chunk handling, first-non-empty FTS fill, the score-DESC/documentId-ASC/chunkIndex-ASC tiebreaker, and the corpus-size `|| 1` guard. It does load the addon indirectly: it imports `hybridSearchService`, which imports `./rrfNative` at module scope, where `rrfNative.ts` calls `loadAddon()` at import time — so the suite fails at import when the artifact is absent.
- `packages/server/src/services/__tests__/rrfNativeParity.test.ts` runs the shared corpus in `packages/wasm-core/fixtures/rrf-corpus.json` against both the native addon and the TypeScript reference, comparing `JSON.stringify` output (deep equality including key order and omitted optional keys).
- `packages/server/src/services/__tests__/rrfNativeMissing.test.ts` pins the fail-loud loader contract: descriptive error, build command, checked paths, and rejection of modules missing `fuse` / `fuseWorkspaces`.
- `packages/server/src/__tests__/rrfNativePath.test.ts` covers the installed-desktop resolver (`TAURI-02`): `RRF_NATIVE_PATH` is candidate #0, the three dev candidates keep their order when it is unset or empty, and the module-level load succeeds through the override.

Turbo wires `@simmetric-chat/wasm-core-node#build` as a dependency of the server's `test`, `build`, and `dev` tasks, so `pnpm test` from the repo root builds the addon first. Running `pnpm --filter server test` or `pnpm --filter server test:integration` directly bypasses that edge and requires the explicit build above; the integration config has no turbo task of its own.

## Build graph and CI

- `turbo.json` (package) declares `build` with `inputs` covering `src/**`, `build.rs`, `Cargo.toml`, `Cargo.lock`, plus the path dependency's `packages/wasm-core/src/**`, `Cargo.toml`, and `Cargo.lock`, and `outputs: ["native/**"]`. A change to the shared Rust core invalidates the cached native build.
- The root `turbo.json` also defines a cached `native:build` task with `outputs: ["native/**"]`. The server's `turbo.json` is the only consumer of the `@simmetric-chat/wasm-core-node#build` edge (`build`, `test`, `dev`), so no job runs the Rust build twice.
- CI builds the addon explicitly wherever a job bypasses the turbo edge: server integration suites, the air-gap unit run (`NETWORK_EGRESS_BLOCKED=1`, which then loads the artifact from disk only), and the E2E job that boots the server with `tsx`. The Tauri desktop builds (Linux, Windows, macOS) and the release workflow also run `pnpm --filter @simmetric-chat/wasm-core-node build` before staging the bundled runtime. Jobs that run turbo's `build`/`test` get the addon through the `@simmetric-chat/wasm-core-node#build` edge.
- `docker/Dockerfile.server` and the all-in-one `docker/Dockerfile` each build the addon in a digest-pinned `rust:1.99-alpine` stage (`rrf-builder`), install `nodejs` with `apk`, copy the two Rust crates, run `node build.mjs`, and assert `test -s native/rrf.node`. `Dockerfile.server` stages the artifact into its builder and then copies it into the runtime image; the all-in-one `Dockerfile` copies it straight from `rrf-builder` into its final stage. The Alpine host is musl, so `build.mjs` adds the `-crt-static` override on its own.

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for guidelines.

## License

AGPL-3.0-or-later. See [LICENSE](../../LICENSE) and the repository root `NOTICE`.
