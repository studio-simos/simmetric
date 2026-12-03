// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Agent } from "undici";

/**
 * collectorDispatchAgent.ts — undici dispatcher for the server→collector
 * ingest dispatch (documents.ts POST /api/ingest).
 *
 * WHY: Node's global fetch (undici) enforces a 300s `headersTimeout` — if the
 * collector holds the connection open longer than that before sending response
 * headers, undici kills the socket with a bare TypeError("fetch failed") whose
 * cause carries UND_ERR_HEADERS_TIMEOUT. That code is deliberately NOT in
 * fetchDiagnostics' CONNECTION_CODES set (it is not a connection-level
 * failure), so the enriched "Collector fetch failed before response" log line
 * stays silent and the operator sees only the raw "fetch failed".
 *
 * This is exactly what happened on 2026-09-18 17:18:58: a 2.58 MB PDF with
 * ~270k chars of text, dispatched at 17:13:57, failed ~5:01 later — the local
 * (Xenova) CPU embedding pipeline legitimately exceeds any fixed 300s window,
 * while the D-1 design makes the ingest wait cap an operator OPT-IN
 * (COLLECTOR_INGEST_TIMEOUT_MS unset = unbounded). The dispatcher restores
 * that intent at the transport layer: header/body timeouts disabled, keeping
 * only an idle-socket keepalive so a dead collector still surfaces as
 * ECONNRESET/UND_ERR_SOCKET instead of hanging forever.
 *
 * Module-level singleton: agents hold connection pools; one per process is
 * the intended shape (mirrors vectorStore's singleton convention).
 *
 * UPGRADE RULE — this dependency is PINNED to undici v7 while every call site
 * hands this Agent to Node's BUILT-IN `globalThis.fetch`.
 *
 * Current state (quick 261031-um9): `packages/server/package.json` declares
 * `undici ^7.30.1` — the latest v7 (npm dist-tag `seven`), NOT `8.x` (the
 * `latest` tag). The dependency major and the fetch pairing are ONE unit:
 * Node 24's global fetch runs its bundled undici 7.x dispatcher protocol
 * (the v1 handler interface), so the Agent it receives must speak v1.
 *
 * Incident history — this exact pairing has broken twice:
 *   1. 2026-09-19 (Docker incident): undici was bumped to 8.10.2 and passed
 *      to the built-in fetch. v8 rewrote the Dispatcher handler protocol
 *      around `onRequestStart` (the new v2 interface); the v8 Agent failed
 *      handler validation BEFORE any network I/O and surfaced as a bare
 *      TypeError("fetch failed") whose cause carries
 *      `InvalidArgumentError: UND_ERR_INVALID_ARG — invalid onRequestStart
 *      method`, while `health collector: true` stayed green because
 *      `checkCollectorHealth` (hybridSearchService) rides axios and never
 *      receives this dispatcher.
 *   2. 2026-10-30 dependency sweep: the same instant failure returned after
 *      the bump to 8.12.3 — Test 1 of the loopback regression suite rejected
 *      with the same TypeError/InvalidArgumentError and Test 2 tripped its
 *      `version.startsWith("7.")` guard. quick 261031-um9 resolved it by
 *      pinning back to `^7.30.1`; the v8 bump was not security-driven
 *      (`pnpm audit --prod` was zero on 7.30.1).
 *
 * There are FOUR dispatcher call sites, and they must move together:
 *   - `routes/documents.ts` (:2146) — POST /api/ingest ingest dispatch;
 *   - `services/dlpDocumentMasking.ts` (:200) — DLP reembed;
 *   - `agent/builtinSkills.ts` (:543) — `document_temp_process`;
 *   - `agent/connectors/ingestBridge.ts` (:178) — connector ingest (the site
 *     the pre-261031 comment omitted).
 *
 * A future upgrade to undici v8 therefore requires SIMULTANEOUSLY switching
 * ALL FOUR call sites to undici's OWN `fetch` export (v8 fetch + v8 Agent are
 * mutually compatible), updating the loopback test's pairing assertion AND
 * its `version.startsWith("7.")` guard in the SAME commit — never one half of
 * the pairing. The regression test (collectorDispatchAgent.test.ts) fails
 * loudly if this pairing breaks.
 */
export const collectorDispatchAgent = new Agent({
  headersTimeout: 0,
  bodyTimeout: 0,
  keepAliveTimeout: 30_000,
});