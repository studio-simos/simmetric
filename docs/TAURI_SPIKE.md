# Tauri desktop spike — TAURI-01 evidence matrix

Dated: 2026-12-09

This is the dated evidence record for the desktop runtime. Every cell comes
from an executed run of the packaged artifact: per distro means per distro
(D-11, D-12). Machine rows were produced by `scripts/tauri/spike-matrix.cjs`
and `scripts/tauri/smoke-desktop.cjs`; the manual rows are human checks and
are not claimed by the harness.

## Artifacts

| Artifact | Size | sha256 |
|----------|------|--------|
| `Simmetric Chat_0.1.0_amd64.deb` | 595,932,416 B (568.3 MiB) | `5a4a03189fd054c09e78890fe4a7558db7b3166c6fcf82d35cb08c5537f8ea98` |
| `Simmetric Chat_0.1.0_amd64.AppImage` | 678,058,488 B (646.6 MiB) | `04eebcf659fb5bd76d6a4908baeac02410a6ec863baac300fa399a4c21f0a411` |

Both artifacts were rebuilt at the gap-closure tree (`cdf228876`, 2026-12-09),
which carries the session-restore (G-265-1) and second-launch (G-265-2) fixes,
from the same build (ubuntu:22.04, Node 26.13.1, PostgreSQL 19.0, pgvector
0.8.7). The earlier 265-06 build at the final code-review tree (`be817488b`,
2026-12-09) measured 589,430,728 B (562.1 MiB) for the `.deb` and
676,137,464 B (644.8 MiB) for the AppImage; that record stays as history. The
AppImage is assembled from the `.deb` payload with Tauri's linuxdeploy plugin:
linuxdeploy 1-alpha cannot resolve the depth of the bundled `node_modules`, and
the plugin packs the same binary/resources without its dependency pass. Both
rebuilt artifacts are within budget after the 265-06 pruning pass and Debian
xz-6 compression: the `.deb` is 568.3 MiB (≤ 600 MiB) and the AppImage
646.6 MiB (≤ 1.0 GiB, and under the 900 MiB target).

## Matrix

Vectors: `pgvector` exercises `CREATE EXTENSION vector`, the
`chunk_vectors_384` table and its HNSW index through the bundled `psql` on the
trust socket; `lancedb` exercises the collector's ONNX/LanceDB path (the
LanceDB row runs inside `unshare -n` with egress impossible).

| Distro | Provider | Node | PostgreSQL | pgvector | initdb | migrations | wizard `/setup` | chat | RAG ingest | search | HNSW | shutdown | Result |
|--------|----------|------|------------|----------|--------|------------|-----------------|------|------------|--------|------|----------|--------|
| ubuntu-22.04 | pgvector | 26.13.1 | 19.0 | 0.8.7 | PASS | PASS | PASS | PENDING | PASS | PASS | PASS | PASS | PASS |
| ubuntu-22.04 | lancedb | 26.13.1 | 19.0 | n/a | PASS | PASS | PASS | PENDING | PASS | PASS | n/a | PASS | PASS |
| fedora-45 | pgvector | 26.13.1 | 19.0 | 0.8.7 | PASS | PASS | PASS | PENDING | PASS | PASS | PASS | PASS | PASS |
| fedora-45 | lancedb | 26.13.1 | 19.0 | n/a | PASS | PASS | PASS | PENDING | PASS | PASS | n/a | PASS | PASS |

Machine evidence per row (from `src-tauri/target/spike-report.json`,
generated 2026-12-09T15:57:53Z by the gap-closure rebuild):

- **Fresh first boot:** every row's data dir was absent before launch
  (`fresh-data-dir` PASS) and the shell booted and created the application
  database itself, so `pg::wait_ready → pg::ensure_database` ran against a
  fresh cluster. The owner's manual AppImage check found the old probe
  (`pg_isready -d simmetricchat`) timing out before `ensure_database` created
  that database; fixed at `a4b89d9c6` (probe the always-present `postgres`
  database, pinned by a unit test; 29 cargo tests green).

- **Both distros, both providers:** booted as a non-root uid (1000);
  `runtime.json` mode 0600 with three sidecars; Nitro `/healthz` echoed the
  per-process nonce; `/api/system/initialize` returned 201 and
  `is-initialized` flipped to true; login, project, workspace and multipart
  document upload succeeded; the collector ingested one chunk and the document
  reached `completed`; the collector query returned 1 hit at 384 dimensions;
  all four app-owned listeners were on `127.0.0.1`; no secret appeared in any
  `/proc/<pid>/cmdline`; SIGTERM exited the app, all three sidecars and
  PostgreSQL within 30 s.
- **pgvector arm:** `vector 0.8.7`, `chunk_vectors_384` with 1 row and HNSW
  index `chunk_vectors_384_embedding_hnsw` on both distros.
- **lancedb arm:** the collector query returned 1 hit with egress blocked by
  `unshare -n`.
- **Fedora library closure:** bundled `postgres`, `initdb` and `psql` resolve
  every soname (`ldd` shows no `not found`), including the jammy
  `libssl.so.3`/`libcrypto.so.3` that Fedora 45 no longer ships (OpenSSL 4).

## Manual checks (human)

These are not confirmable from the headless Xvfb matrix and are recorded as
human checks. They are the only outstanding evidence for D-12.

| Check | Distro | Status | Source |
|-------|--------|--------|--------|
| Splash + main window render | fedora-45 | CONFIRMED | Owner manual check, 2026-12-09: the generated AppImage showed the splash and the window. |
| Splash + main window render | ubuntu-22.04 | NOT SEPARATELY REPORTED | The owner ratified GO without a separate Ubuntu 22.04 manual report; not claimed. |
| Chat turn with a real local Ollama | fedora-45 | CONFIRMED | Owner manual check, 2026-12-09: a streamed chat turn with a local Ollama succeeded. |
| Chat turn with a real local Ollama | ubuntu-22.04 | NOT SEPARATELY REPORTED | Not separately reported by the owner; not claimed. |

## Accepted out-of-matrix risk (D-03)

pgvector 0.8.7 on PostgreSQL 19 is an accepted, documented out-of-matrix risk:
PGDG compiles and ships the package, but upstream pgvector does not declare
PostgreSQL 19 support. This follows the same model as the already-accepted
Prisma 7.10.1-on-PostgreSQL-19 risk recorded for the deploy templates. The
spike measured `CREATE EXTENSION vector` (0.8.7) and the `chunk_vectors_384`
HNSW index on **both** Ubuntu 22.04 and Fedora 45 on 2026-12-09. The acceptance
is dated 2026-12-09 and is revisited when upstream declares or drops PG19
support.

## Payload provenance

The pinned artifacts and their sha256 values live in
`scripts/tauri/prepare-desktop.cjs` and are checked before any extraction.
The spike's build added the Fedora-45 closure the initial research missed:
OpenSSL 4 (no `libssl.so.3`/`libcrypto.so.3`), so the jammy `libssl3`
(`3.0.2-0ubuntu1.31`) is staged with the other libraries and placed on the
schema engine's `LD_LIBRARY_PATH` as well as the PostgreSQL tools'.

## Decision

Decision: GO

Owner ratification (2026-12-09): on Fedora 45 the generated AppImage showed
the splash and the window, and a streamed chat turn with a local Ollama
succeeded. The Ubuntu 22.04 manual render/chat check was **not separately
reported** by the owner; it remains unconfirmed and is not claimed here. The
owner's GO ratifies TAURI-01 on the four PASS machine rows (both distros, both
vector arms) plus the reported Fedora 45 manual checks. The dated D-03 risk
acceptance stands; 265-05..265-08 are unblocked and proceed under their own
gates.

## Windows x64 (Node 26.13.1 / PostgreSQL 19.0 / pgvector 0.8.7)

Dated: 2026-12-26

Target: `x86_64-pc-windows-msvc` (Windows x64 only; arm64 is out of scope —
see the macOS section below). This is the dated Windows evidence record
for Phase 284 (DESK-01, DESK-02). Measured on the first fully green
`windows-latest` run, CI run `51934704622` (commit `1a03e199a`, 2026-12-26):
`tauri-build-windows` and `tauri-smoke-windows` both PASS. The runtime arm is
measured; the interactive Windows 10/11 clean-machine GUI + offline WebView2
check remains PENDING (manual owner UAT) — the first `windows-latest` runs on
2026-12-25 (run `51857979213` build green, smoke failed on the `\\?\` boot
path; run `51866368406` failed on the `pg_ctl` log sharing violation) were
fixed in `afd169f85` and `1a03e199a`.

### Pinned inputs

| Component | Pinned artifact | sha256 |
|-----------|-----------------|--------|
| Node.js 26.13.1 (win-x64) | `node-v26.13.1-win-x64.zip` — https://nodejs.org/dist/v26.13.1/ | `e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7` |
| PostgreSQL 19.0 (EDB binaries) | `postgresql-19.0-4-windows-x64-binaries.zip` — https://www.postgresql.org/ (EDB binaries) | `f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80` |
| pgvector 0.8.7 (source) | `https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz` — built with `nmake /F Makefile.win` against the staged PostgreSQL 19 root | `cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85` |

The pins above are the constants in `scripts/tauri/prepare-desktop.cjs`
(`TARGETS['windows-x64']` and `WINDOWS_PINS`); downloads are sha256-verified
before extraction. The installer embeds the Microsoft Edge WebView2 Runtime
through Tauri's `webviewInstallMode: offlineInstaller` (about 127 MB), so no
internet access is needed at install time. Prisma 7.10.1 resolves its
`schema-engine-windows.exe` on Windows.

### Artifact status

**Unsigned:** the Windows installer is built unsigned by default. No signing
credentials exist in CI or the release path until the owner configures the
protected `windows-signing` environment; an unsigned release bundle is labelled
with `UNSIGNED.txt` next to the installer. SmartScreen may warn on an unsigned
download. Measured on run `51934704622`: `Simmetric Chat_0.40.0_x64-setup.exe`,
**826,817,584 bytes** (788.51 MiB, version 0.40.0), under the 1.5 GiB budget;
`verify-bundle --platform windows` PASS (`BUNDLE_OK`); artifact
`tauri-windows-bundles` ID 17908319639 (827,048,461-byte zip, digest
sha256:`6f0bc353eb4f53315adbe31fa1fef718bfb9e4e59bacf765bb32af6c04c01f11`).
The GitHub artifact carries the dotted name
(`Simmetric.Chat_0.40.0_x64-setup.exe`, from the CI staging step) with sha256
`4d47de43b6a0fbff979eea24a3eb6a78168172850106a6d02cf1243c7e005712`.

### Windows matrix

Measured on run `51934704622`: `runtime-manifest` PASS proves boot steps 1–12
(data dirs, keyring, ports, PG major guard, initdb, pg_ctl start, Prisma
migrate deploy, seed, model cache, three sidecars, readiness nonces);
`healthz-*` proves the Nitro/server/collector nonces; `orderly-shutdown` and
`orphans` prove the stop ladder; the harness runtime arm proves pgvector
0.8.7, HNSW and the vector query on a throwaway cluster. The interactive
wizard `/setup`, chat, RAG ingest and search in the GUI are not exercised by
the headless smoke harness (the harness records `GUI_VERIFICATION=manual-uat`)
and stay PENDING for the manual Windows 10/11 UAT.

| Distro | Provider | Node | PostgreSQL | pgvector | initdb | migrations | wizard `/setup` | chat | RAG ingest | search | HNSW | shutdown | Result |
|--------|----------|------|------------|----------|--------|------------|-----------------|------|------------|--------|------|----------|--------|
| windows-latest (CI run 51934704622) | pgvector | 26.13.1 | 19.0 | 0.8.7 | PASS | PASS | PENDING (GUI, manual UAT) | PENDING (GUI, manual UAT) | PENDING (GUI, manual UAT) | PENDING (GUI, manual UAT) | PASS | PASS | PASS (runtime arm; GUI_VERIFICATION=manual-uat) |
| Windows 10/11 clean machine (manual UAT) | pgvector | 26.13.1 | 19.0 | 0.8.7 | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |

### Static evidence and pure tests (executed locally, 2026-12-25)

| Check | Result | Source |
|-------|--------|--------|
| Target table, Windows pins and fail-closed CLI | PASS | `node scripts/tauri-prepare-desktop.test.cjs` |
| Windows payload staging, traversal-safe archives, VC runtime and pgvector build contract | PASS (fixtures) | `node scripts/tauri-prepare-desktop.test.cjs`, `node scripts/tauri-windows-build.test.cjs` |
| Windows verify-bundle payload/manifest/leak/WebView2/size fixtures | PASS (fixtures) | `node scripts/tauri-verify-bundle.test.cjs` |
| Clean-machine smoke harness pure contracts | PASS | `node scripts/tauri-smoke-windows.test.cjs`, `node scripts/tauri/smoke-desktop-windows.cjs --self-test` |
| Rust platform, paths, PostgreSQL args/liveness, browser, keyring and migrate tests | PASS (Linux host, `cargo test --lib`: 89 passed) | `bash scripts/tauri/cargo-test.sh --lib` |
| Secret scan and cargo license gate | PASS | `node scripts/tauri-secret-scan.test.cjs`, `node scripts/cargo-license-check.cjs` |
| Windows NSIS build, installer version/size, verify-bundle, native Rust tests | PASS (2026-12-26, run `51934704622`: 89 Rust tests, installer 826,817,584 bytes, `BUNDLE_OK`) | `.github/workflows/ci.yml` `tauri-build-windows` |
| Windows runtime smoke (silent install, launch, health nonces, pgvector/HNSW/vector query, orderly shutdown, no orphans) | PASS (2026-12-26, run `51934704622`) | `.github/workflows/ci.yml` `tauri-smoke-windows` |
| Windows GUI + offline WebView2 clean-machine check | PENDING (dated manual Windows 10/11 UAT) | owner manual UAT |

The smoke harness records `GUI_VERIFICATION=manual-uat` and never claims GUI
proof; WebView2 GUI and offline install remain a dated manual Windows 10/11
UAT. The PENDING cells above (wizard `/setup`, chat, RAG ingest, search in the
GUI, and the whole manual row) are filled by that UAT without changing the
pinned inputs above.

Windows verdict: PASS (runtime arm, 2026-12-26, run `51934704622`) — GUI + offline WebView2 remain PENDING dated manual Windows 10/11 UAT.

## macOS arm64 / x64 (Node 26.13.1 / PostgreSQL 19.0-3 / pgvector 0.8.7)

Dated: 2026-12-26

Targets: `aarch64-apple-darwin` (arm64, full local RAG, the only target CI and
release build and publish) and `x86_64-apple-darwin` (x64, **parked** — its
code and pins stay dormant in `scripts/tauri/`, and it is explicitly limited:
no local ONNX embeddings/reranker and no LanceDB). This is the dated macOS evidence record
for Phase 285 (DESK-03, DESK-04). No native macOS CI run has been measured yet:
GitHub macOS runners execute only after the owner pushes and runs the
workflows (HART: the agent never pushes), so every measured cell below reads
`PENDING` until the first macOS CI run and the dated manual UAT.

### Pinned inputs

| Component | Pinned artifact | sha256 |
|-----------|-----------------|--------|
| Node.js 26.13.1 (darwin-arm64) | `node-v26.13.1-darwin-arm64.tar.gz` — https://nodejs.org/dist/v26.13.1/ | `aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735` |
| Node.js 26.13.1 (darwin-x64) | `node-v26.13.1-darwin-x64.tar.gz` — https://nodejs.org/dist/v26.13.1/ | `82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f` |
| PostgreSQL 19.0-3 (EDB macOS binaries) | `postgresql-19.0-3-osx-binaries.zip` — https://www.postgresql.org/ (EDB binaries) | `502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b` |
| pgvector 0.8.7 (source) | `https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz` — built with PGXS against the thinned EDB PostgreSQL 19 root | `cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85` |

The pins above are the constants in `scripts/tauri/prepare-desktop.cjs`
(`TARGETS['macos-arm64']`, `TARGETS['macos-x64']` and `MACOS_PINS`); downloads
are sha256-verified before extraction. EDB universal binaries are thinned per
target architecture with `lipo -thin` and re-signed ad-hoc for unsigned builds
(or with the Developer ID identity on the signed path); universal binaries are
never constructed.

### Artifact status

**Unsigned by default:** the macOS dmg bundles are built unsigned. When the
owner configures the protected `macos-signing` environment, the tag-only
`tauri-bundles-macos` release job signs every runtime Mach-O inside-out,
notarizes and staples the app; otherwise an unsigned release bundle is labelled
with `UNSIGNED-macos-<arch>.txt` next to the dmg. Gatekeeper may warn on an
unsigned download (see [TAURI_DESKTOP.md](TAURI_DESKTOP.md)). CI and release
build, smoke and publish arm64 only; the x64 target is parked. The measured
artifact size, sha256 checksum and CI run id remain **PENDING until the first
macOS CI run**; the budget is the 1.5 GiB `MACOS_DMG_MAX_BYTES` enforced by
`verify-bundle --platform macos`.

### macOS matrix

Unmeasured cells read `PENDING`; no PASS is claimed without a measured run.
The clean-machine smoke harness records `GUI_VERIFICATION=manual-uat` for the
interactive GUI cells (wizard `/setup`, chat, RAG ingest and search) and never
claims GUI proof.

| Distro | Provider | Node | PostgreSQL | pgvector | initdb | migrations | wizard `/setup` | chat | RAG ingest | search | HNSW | shutdown | Result |
|--------|----------|------|------------|----------|--------|------------|-----------------|------|------------|--------|------|----------|--------|
| macos-latest (arm64, PENDING first CI run) | pgvector | 26.13.1 | 19.0 | 0.8.7 | PENDING | PENDING | PENDING (GUI, manual UAT) | PENDING (GUI, manual UAT) | PENDING (runtime arm) | PENDING (GUI, manual UAT) | PENDING | PENDING | PENDING |
| macos-15-intel (x64, parked — not built by CI/release) | pgvector | 26.13.1 | 19.0 | 0.8.7 | — | — | — | — | — | — | — | — | PARKED (localRag: false) |
| macOS 14+ clean machine (manual UAT, PENDING) | pgvector | 26.13.1 | 19.0 | 0.8.7 | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING | PENDING |

The arm64 build carries the full local RAG stack (local ONNX embeddings and
reranker, LanceDB) and is the only macOS target built and published. The x64
target is parked (the dedicated Intel runner path was too slow and its smoke
still failed): its scripts and pins stay dormant, and it would be explicitly
limited — `onnxruntime-node` 1.30.0 and `@lancedb/lancedb` 0.42.1 publish no
`darwin/x64` binaries, so `localRag: false`, pgvector with an external
embedding provider only.

macOS 14+ is the minimum because the bundled EDB PostgreSQL 19.0-3 binaries and
the ONNX darwin-arm64 binaries target minOS 14.0; the Mach-O verification in
`verify-bundle --platform macos` rejects anything newer than 14.0 and any
non-target architecture.

### Static evidence and pure tests (executed locally on this Linux host, 2026-12-28)

Every row below was executed on this host on the date shown; the `PENDING`
rows were not executed here and are not claimed as PASS.

| Date | Command executed | Measured result | Source |
|------|------------------|-----------------|--------|
| 2026-12-28 | `node scripts/run-script-selftests.cjs` | PASS — 55/55 script self-tests | local run |
| 2026-12-28 | `bash scripts/tauri/cargo-test.sh --lib` | PASS — 111 passed, 0 failed (Linux host; macOS `cfg` branches run in CI) | local run |
| 2026-12-28 | `node scripts/tauri/prepare-desktop.cjs --target linux-x64 --check` | PASS — `TAURI_PREPARE_DESKTOP_CHECK_OK`, Linux pins/layout unchanged | local run |
| 2026-12-28 | `node scripts/tauri/prepare-desktop.cjs --target windows-x64 --check` | PASS — `TAURI_PREPARE_DESKTOP_CHECK_OK`, `x86_64-pc-windows-msvc` | local run |
| 2026-12-28 | `node scripts/tauri/prepare-desktop.cjs --target macos-arm64 --check` | PASS — `TAURI_PREPARE_DESKTOP_CHECK_OK` | local run |
| 2026-12-28 | `node scripts/tauri/prepare-desktop.cjs --target macos-x64 --check` | PASS — `TAURI_PREPARE_DESKTOP_CHECK_OK` | local run |
| 2026-12-28 | `node scripts/tauri-macos-build.test.cjs` | PASS — 15 contract groups including the Linux/Windows non-regression group; `tauri-macos-build self-test: OK` | local run |
| 2026-12-28 | `node scripts/tauri-prepare-desktop.test.cjs` | PASS — `tauri-prepare-desktop self-test: OK` | local run |
| 2026-12-28 | `node scripts/tauri-verify-bundle.test.cjs` | PASS — Linux, Windows and macOS fixtures; `tauri-verify-bundle self-test: OK` | local run |
| 2026-12-28 | `node scripts/tauri-smoke-macos.test.cjs` | PASS — `tauri-smoke-macos self-test: OK` | local run |
| 2026-12-28 | `node scripts/tauri/smoke-desktop-macos.cjs --self-test` | PASS — `smoke-desktop-macos self-test: OK` | local run |
| 2026-12-28 | `node scripts/tauri/sign-macos-resources.cjs --self-test` | PASS — `sign-macos-resources self-test: OK` | local run |
| 2026-12-28 | `node scripts/tauri-desktop-session.test.cjs` | PASS — `tauri-desktop-session self-test: OK` (D-13 single `__TAURI_INTERNALS__` consumer, five permissions, `withGlobalTauri` false) | local run |
| 2026-12-28 | `pnpm test` | PASS — 9/9 turbo tasks; server 530 suites, 8957 passed, 3 skipped | local run |
| 2026-12-28 | `pnpm check:docs` | PASS — repo-boundary, doc facts, links, pins and compose URL gates | local run |
| 2026-12-28 | `pnpm changelog:check` | PASS — 17 `[Unreleased]` entries | local run |
| 2026-12-28 | `pnpm i18n:check` | PASS — 8 locales in parity | local run |
| 2026-12-28 | `pnpm knip` | PASS — no unused files or exports | local run |
| 2026-12-28 | `node scripts/generate-notices.cjs --check` | PASS — notices and license audit up to date (964 packages) | local run |
| PENDING | Native macOS CI build (`tauri-build-macos`, arm64), verify-bundle and smoke (`tauri-smoke-macos`, arm64, shell + runtime arm) | PENDING (owner runs the workflows; HART: no push). The x64 target is parked and not built. | `.github/workflows/ci.yml` `tauri-build-macos`/`tauri-smoke-macos` |
| PENDING | Signed/notarized macOS dmg release (`tauri-bundles-macos` under `macos-signing`) | PENDING (owner-configured Apple credentials; tag-only release) | `.github/workflows/release.yml` `tauri-bundles-macos` |
| PENDING | macOS 14+ GUI + WKWebView clean-machine UAT | PENDING (dated manual UAT) | owner manual UAT |

The static evidence above ran on this Linux host and proves the contracts and
pure parsers; it does not replace the native macOS CI run, the signed/notarized
release or the dated manual GUI UAT recorded above as PENDING.

macOS verdict: PENDING (first macOS CI run and dated manual UAT)
