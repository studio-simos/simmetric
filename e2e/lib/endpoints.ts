// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The ONE source of E2E ports, hosts and origins (Phase 243, CONTEXT D-07).
 *
 * Every local listener the suite talks to is declared here once:
 *
 *  - the three E2E ports (`:5173` frontend preview, `:3000` API, `:3211` widget),
 *  - the scheme-less `localhost:<port>` HOST forms (needed inside
 *    `iframe[src*="…"]` selectors, which cannot carry a full origin),
 *  - the three `http://localhost:<port>` ORIGIN forms.
 *
 * Consumers: `playwright.config.ts`, `e2e/globalSetup.ts`, `e2e/fixtures.ts`
 * and every spec. The `5173`/`3000`/`3211` literals no longer live in `e2e/`
 * code (CONTEXT D-07). `:8080` is the internal container port and is never an
 * E2E origin.
 *
 * Import constraints (all verified during research):
 *
 *  - **Side-effect free at import time.** `playwright.config.ts` imports this
 *    module and knip loads that config as an entry, so a top-level probe here
 *    would run on every lint/knip invocation. There is none.
 *  - **Relative imports only.** Playwright's esbuild transform does not read
 *    `tsconfig` paths, so `@/…` aliases would not resolve.
 *  - **Not importable from `e2e/fixtures/plugin-ui-bootstrap.cts`.** That file
 *    is CJS-by-extension and preloaded with `tsx -r`; it must keep `require()`.
 *
 * `SERVER_ORIGIN` keeps honouring `E2E_SERVER_URL`: `e2e/globalSetup.ts` and
 * two specs read that local override today, and CI leaves it unset so the
 * origin resolves to the loopback default.
 *
 * Plugin-delivery fake ports (3197-3199, 5273/5274) are deliberately absent:
 * those are spec-owned fakes, not suite topology.
 */

export const FRONTEND_PORT = 5173;
export const SERVER_PORT = 3000;
export const WIDGET_PORT = 3211;

/** Scheme-less host forms — the contract for `iframe[src*="…"]` selectors. */
export const FRONTEND_HOST = `localhost:${FRONTEND_PORT}`;
export const SERVER_HOST = `localhost:${SERVER_PORT}`;
export const WIDGET_HOST = `localhost:${WIDGET_PORT}`;

/** Full origins — `http://localhost:<port>`. */
export const FRONTEND_ORIGIN = `http://${FRONTEND_HOST}`;
export const SERVER_ORIGIN = process.env["E2E_SERVER_URL"] ?? `http://${SERVER_HOST}`;
export const WIDGET_ORIGIN = `http://${WIDGET_HOST}`;

/**
 * A SECOND origin string for the SAME preview server. `localhost` and
 * `127.0.0.1` are distinct origins to the browser even though they reach the
 * same listener, so this serves as the non-allowlisted embedder parent: the
 * E2E widget's `allowedOrigins` carries FRONTEND_ORIGIN only (globalSetup),
 * which makes `frame-ancestors` refuse this one. Used by
 * `e2e/widget-origin-allowlist.spec.ts`.
 */
export const FRONTEND_ALT_ORIGIN = `http://127.0.0.1:${FRONTEND_PORT}`;
