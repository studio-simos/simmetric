# Tauri desktop spike — TAURI-01 evidence matrix

Dated: 2026-12-08

This is the dated evidence skeleton for the desktop runtime. It is finalized by
plan 265-04, which fills every cell from an executed run and records the
GO/NO-GO decision. A cell is never filled from a build that did not execute the
step: per distro means per distro (D-11, D-12).

## Matrix

| Distro | Node 26.13.1 | PostgreSQL 19.0 | pgvector 0.8.7 | initdb | migrations | wizard `/setup` | chat | RAG | HNSW | shutdown |
|--------|--------------|-----------------|---------------|--------|------------|-----------------|------|-----|------|----------|
| ubuntu-22.04 | pending | pending | pending | pending | pending | pending | pending | pending | pending | pending |
| fedora-45 | pending | pending | pending | pending | pending | pending | pending | pending | pending | pending |

Decision: PENDING — finalized by 265-04

## Accepted out-of-matrix risk (D-03)

pgvector 0.8.7 on PostgreSQL 19 is an accepted, documented out-of-matrix risk:
PGDG compiles and ships the package, but upstream pgvector does not declare
PostgreSQL 19 support. This follows the same model as the already-accepted
Prisma 7.10.1-on-PostgreSQL-19 risk recorded for the deploy templates. The spike
proves `CREATE EXTENSION vector` and an HNSW index on both distros before the
decision is taken; the acceptance is dated 2026-12-08 and is revisited when
upstream declares or drops PG19 support.

## Payload provenance

The pinned artifacts and their sha256 values live in
`scripts/tauri/prepare-desktop.cjs` and are checked before any extraction. The
payload proof from plan 265-01 runs `initdb`, `CREATE EXTENSION vector` and an
HNSW index on ubuntu:22.04 as a non-root account, plus the bundled Node
`--version`. The full boot path, TCP authentication, Fedora 45 library closure
and the wizard/chat/RAG cells are exercised by 265-04.
