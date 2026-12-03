// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 2 (CORE-02) — Web Studio plugin loader + shutdown seam.
 *
 * Optionally loads the `@simmetric-chat/web-studio` plugin package at boot
 * and hands it a `WebStudioPluginContext` (the shared PluginContext surface
 * PLUS `registerUpgradeHandler`). Community builds (no Web Studio package
 * installed) log an info-level no-op and continue.
 *
 * This is the FOURTH native facade and differs from `saasLoader.ts` ONLY in
 * the parameterized fields: name ("webstudio"), specifier (CORE-02),
 * acceptedApiVersions ([3] — the v3 contract, hardcoded, NEVER the shared
 * `API_VERSION` const which stays 2 for the SaaS gate, Pitfall 1), label
 * ("Web Studio"), and the v3 ctx build (`buildWebStudioPluginContext`).
 *
 * Fail-loud semantics are the shared `createPluginLoader` machinery verbatim:
 * MODULE_NOT_FOUND = community no-op (log info, no webstudio routes); a
 * broken install (load/registration throw) = `process.exit(1)` — NEVER silent
 * degradation. An `apiVersion` other than 3 (including 1 and 2) is rejected
 * at boot; the per-loader acceptance list cuts BOTH ways.
 *
 * quick 261026-1yv (tier boundary audit 261026-1ib TB-09, decision 3A) adds
 * ONE gate in front of the shared machinery: the `web_studio_enabled` tier
 * flag. Before it, module presence was the only gate — the tier was implicit
 * and unreviewable. Flag off = info log + return (no resolve, no load, no
 * register, no exit). Flag on = the machinery above, byte-identical.
 *
 * Boot order (CORE-02, pinned by `__tests__/bootOrder.test.ts`):
 *   loadEnterprisePlugin → loadSaaSPlugin → loadWebStudioPlugin →
 *   loadManagedPlugins → attachUpgradeDispatcher → mountCatchAlls
 * The reverse (teardown) order is therefore
 *   managed → webstudio → saas → enterprise → prisma.$disconnect
 */

import type { Express } from "express";
import { createPluginLoader, buildWebStudioPluginContext, __pluginResolver } from "./pluginLoaderCore";
import { isFeatureEnabled } from "./licenseService";
import { logger } from "../utils/logger";

// Re-export the shared test-injection seam — the webstudioLoader.test.ts
// save/restore pattern overrides THIS export (the same singleton object the
// core owns; mirrored from the enterprise/SaaS facades).
export { __pluginResolver };

/**
 * Phase 2 (CORE-02, D-05) — the Web Studio slice of the core's 5 s teardown
 * budget.
 *
 * The core caps the WHOLE shutdown sequence at 5 s (`gracefulShutdown` in
 * `shutdownSequence.ts`) and, before this facade existed, each plugin
 * teardown got its own 5 s per-item race (Phase 146 D-03): one hanging
 * `onShutdown` callback could consume the entire outer budget and prevent
 * `prisma.$disconnect()` from ever running. The webstudio teardown passes
 * THIS value as its slice so a slow plugin can never starve the DB close.
 *
 * Owned here — not a literal scattered in `shutdownSequence.ts`: the facade
 * owns the number, the sequence imports it.
 */
export const WEBSTUDIO_TEARDOWN_BUDGET_MS = 1000;

/**
 * Per-loader loader instance. Own registry bundle → reverse teardown
 * assertable (Pitfall 2: a default fresh bundle would make
 * `shutdownWebStudioPlugin()` drain an empty registry).
 */
const loader = createPluginLoader({
  name: "webstudio",
  specifier: "@simmetric-chat/web-studio",
  // Hardcoded v3 acceptance — never derived from `API_VERSION` (Pitfall 1:
  // the shared const stays 2 for the SaaS gate).
  acceptedApiVersions: [3],
  label: "Web Studio",
  // Forward the OWNING loader's registries into the v3 ctx factory so
  // `registerUpgradeHandler` closes over THIS loader's route bundle.
  buildContext: (app, registries) => buildWebStudioPluginContext(app, registries),
});

/**
 * Optionally load the Web Studio plugin package and register it against the
 * server's `WebStudioPluginContext`. Async because `plugin.register(ctx)` may
 * return a Promise.
 *
 * Boot order (CORE-02): MUST be called AFTER `loadSaaSPlugin(app)` and
 * BEFORE `loadManagedPlugins(app)` / `attachUpgradeDispatcher(...)` /
 * `mountCatchAlls(app)`. Enforced by `__tests__/bootOrder.test.ts`.
 *
 * quick 261026-1yv (decision 3A): the `web_studio_enabled` tier gate reads
 * the VERIFIED license cache through the canonical `isFeatureEnabled` helper —
 * never `process.env` and never a second helper. Safe at boot because
 * `index.ts` calls `initLicense()` BEFORE this loader (pinned by
 * `__tests__/bootOrder.test.ts`), and `getLicenseInfo()` lazily initializes if
 * the cache is somehow empty, so the read cannot throw. Flag off: log info and
 * return — no resolve, no load, no register, and DELIBERATELY no
 * `process.exit` (a licensed-but-unconfigured tier is not a broken install).
 */
export async function loadWebStudioPlugin(app: Express): Promise<void> {
  if (!isFeatureEnabled("web_studio_enabled")) {
    // Wording kept clear of "community"/"no-op" on purpose: this is a TIER
    // decision, not the shared loader's MODULE_NOT_FOUND no-op, and an
    // operator must be able to tell them apart in the boot log.
    logger.info(
      "[webstudio] Web Studio tier flag is off (web_studio_enabled=false) — plugin load skipped",
      { feature: "web_studio_enabled" },
    );
    return;
  }
  return loader.loadPlugin(app);
}

/**
 * Graceful shutdown — stop Web Studio plugin schedulers, invoke onShutdown
 * callbacks and drain this loader's upgrade routes.
 *
 * `budgetMs` defaults to the facade's own slice
 * (`WEBSTUDIO_TEARDOWN_BUDGET_MS`, D-05) and is forwarded to the shared
 * loader: a pending callback can consume at most the slice, never the core's
 * whole 5 s cap, so `prisma.$disconnect()` is always reached.
 *
 * MUST be called AFTER `detachUpgradeDispatcher()` and BEFORE
 * `shutdownSaaSPlugin()` (D-04 reverse load order) and before
 * `prisma.$disconnect()`. Enforced by `__tests__/bootOrder.test.ts` and
 * `__tests__/webstudioTeardown.test.ts`.
 */
export async function shutdownWebStudioPlugin(
  budgetMs: number = WEBSTUDIO_TEARDOWN_BUDGET_MS,
): Promise<void> {
  return loader.shutdown(budgetMs);
}
