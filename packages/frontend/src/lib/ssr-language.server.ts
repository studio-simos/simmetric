// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 256 (LANG-04, D-01/D-06) — server-only effective-language store.
 *
 * Imported ONLY by `server.ts`. `AsyncLocalStorage` carries the language that
 * `server.ts` resolved for the request being rendered, so `router.tsx` can read
 * it through the pure seam and put it in the router context. Always `run()`,
 * never `enterWith()` (the store would leak into subsequent handlers on the
 * same synchronous chain).
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { registerLanguageSource } from "./ssr-language";

/** Request-scoped effective-language carrier. `name` aids async-hook diagnostics. */
export const languageStore = new AsyncLocalStorage<string>({
  name: "ssrUiLanguage",
});

registerLanguageSource(() => languageStore.getStore());
