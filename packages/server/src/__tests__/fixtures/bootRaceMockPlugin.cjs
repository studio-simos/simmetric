// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * bootRaceMockPlugin.cjs — the loadable mock enterprise plugin for
 * bootRace.integration.test.ts (Phase 31, FLOW-02 / D-07).
 *
 * Loaded by the `tsx -r` bootstrap (bootRaceBootstrap.ts) through the loader's
 * `__pluginResolver.load` seam. Plain CJS on purpose: `require`d inside the
 * child process without a further transform step.
 *
 * It declares apiVersion 1 (the enterprise loader's accepted version) and
 * mounts exactly ONE public route, `/api/__boot_probe__`, returning 200 JSON.
 * Because `mountPublic` is the loader seam (pluginLoaderCore.ts), a 200 here
 * proves the request was served by a route mounted BY THE BOOT CHAIN — not by
 * the boot-window catch-all 404 the pre-fix tree returns.
 */

const express = require("express");

const bootRaceMockPlugin = {
  apiVersion: 1,
  register(ctx) {
    const router = express.Router();
    router.get("/", (_req, res) => {
      res.status(200).json({ ok: true, probe: "boot" });
    });
    ctx.mountPublic("/api/__boot_probe__", router);
  },
};

module.exports = bootRaceMockPlugin;
module.exports.default = bootRaceMockPlugin;
