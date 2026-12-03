// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 252 (SEC-06): before routeTree is evaluated, so zod's JIT probe never
// runs under the enforced CSP. Must stay the FIRST import.
import "./lib/zod-jitless";

import { createRouter } from "@tanstack/react-router";

import { routerBasepath } from "./lib/base-path";
import { currentNonce } from "./lib/csp-nonce";
import { createQueryClient } from "./lib/query-client";
import { currentUiLanguage } from "./lib/ssr-language";
import { resolveUiLanguage } from "./lib/ui-language";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  const queryClient = createQueryClient();
  // Phase 252 (D-06): the per-request CSP nonce. Start stamps it on the inline
  // scripts it emits; outside an SSR request the seam returns undefined (client
  // render) and the option is omitted (exactOptionalPropertyTypes). The source
  // is registered by server.ts only.
  const nonce = currentNonce();

  // Phase 256 (LANG-04, D-03): the request's effective language. On the server
  // it comes from the AsyncLocalStorage populated by server.ts; in the browser
  // the server already wrote it into <html lang>, so the client reuses it and
  // hydration does not re-initialise a different language. `getRouter` stays
  // synchronous: the async policy fetch lives in server.ts.
  const i18nLanguage =
    currentUiLanguage() ??
    (typeof document !== "undefined"
      ? resolveUiLanguage(document.documentElement.lang)
      : resolveUiLanguage(undefined));

  const router = createRouter({
    routeTree,
    context: { queryClient, i18nLanguage },
    basepath: routerBasepath(import.meta.env.BASE_URL),
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
    ...(nonce ? { ssr: { nonce } } : {}),
  });

  return router;
};
