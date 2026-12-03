// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Guarded JSON reads for the E2E plugin preflight.
 *
 * A 200 response with a non-JSON body used to reject `runPreflight`; because
 * `ensurePreflight` caches that promise, every arm then failed with an
 * unhandled rejection instead of the documented `test.skip(true, reason)`.
 * These readers turn a parse failure into `{ ok: false }` so the caller can
 * convert it into the skip shape.
 */
export type JsonRead = { ok: true; body: unknown } | { ok: false };

export async function readJsonOrFail(response: {
  json: () => Promise<unknown>;
}): Promise<JsonRead> {
  try {
    return { ok: true, body: await response.json() };
  } catch {
    return { ok: false };
  }
}
