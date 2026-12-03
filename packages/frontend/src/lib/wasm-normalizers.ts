// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Normalizers } from "@wasm-core";

import { loadWasmCore } from "@/lib/wasm-loader";

export type WasmNormalizersResult =
  | { ok: true; normalizers: Normalizers }
  | { ok: false; error: "wasm-load-failed" };

/** Error message thrown into query hooks when the WASM normalizers are down. */
export const WASM_LOAD_FAILED = "wasm-load-failed";

/** True when a query/mutation error is the WASM load failure, not an HTTP one. */
export function isWasmLoadError(error: unknown): boolean {
  return error instanceof Error && error.message === WASM_LOAD_FAILED;
}

// The wasm module instantiates once per app: every consumer shares the same
// promise, so parallel queryFns do not re-fetch the .wasm each. The settled
// result is STICKY for the page session, success and failure alike: a failure
// therefore costs exactly one fetch instead of one per retry/consumer. The
// trade-off is deliberate — a transport failure (e.g. a QUIC/HTTP3 error that
// a reload may route around) will not self-heal within the page; a full reload
// re-attempts. There is no reset helper: nothing needs one, and an unused
// export would trip the knip gate.
let cached: Promise<WasmNormalizersResult> | null = null;

/**
 * Single typed surface for the WASM `Normalizers` (Task 2 port set). Reuses
 * {@link loadWasmCore} and never throws: a load failure collapses to
 * `{ ok: false, error: "wasm-load-failed" }`. Per Q6=b there is NO TS
 * fallback — callers must handle `ok: false` by surfacing the existing
 * `wasm.loadError` i18n state (the server-side gates stay authoritative).
 */
export function getWasmNormalizers(): Promise<WasmNormalizersResult> {
  cached ??= loadWasmCore().then((loaded) => {
    if (loaded.ok) return { ok: true, normalizers: loaded.module.normalizers };
    return { ok: false, error: "wasm-load-failed" };
  });
  return cached;
}
