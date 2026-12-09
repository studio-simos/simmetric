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
