// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-10, D-06) — client-safe nonce seam.
 *
 * `router.tsx` reads the per-request nonce from here. The implementation that
 * produces it lives in `csp-nonce.server.ts` (AsyncLocalStorage), which is
 * imported ONLY by `server.ts`; this module imports nothing from the Node
 * runtime, so the async-hooks built-in never enters the client bundle.
 */

type NonceSource = () => string | undefined;

let nonceSource: NonceSource | null = null;

/**
 * Register the server-side source. Called once by `csp-nonce.server.ts` at
 * module load in the SSR runtime; never called in the browser.
 */
export function registerNonceSource(source: NonceSource): void {
  nonceSource = source;
}

/**
 * The current request's nonce, or `undefined` outside an SSR request (client
 * render, build-time, or before registration).
 */
export function currentNonce(): string | undefined {
  return nonceSource ? nonceSource() : undefined;
}
