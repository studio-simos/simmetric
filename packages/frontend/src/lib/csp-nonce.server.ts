// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-10, D-06) — server-only nonce store.
 *
 * Imported ONLY by `server.ts`. `AsyncLocalStorage` carries the nonce of the
 * request being rendered so `router.tsx` can read it through the pure seam.
 * Always `run()`, never `enterWith()` (the store would leak into subsequent
 * handlers on the same synchronous chain).
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { registerNonceSource } from "./csp-nonce";

/** Request-scoped nonce carrier. `name` aids async-hook diagnostics. */
export const nonceStore = new AsyncLocalStorage<string>({
  name: "cspNonce",
});

registerNonceSource(() => nonceStore.getStore());
