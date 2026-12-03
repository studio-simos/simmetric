// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-kmj — fake UI plugin for the TB-05 delivery E2E.
 *
 * Plain CJS so the spawned child can `require` it from the `tsx -r` preload
 * without a further transform step (the E2E fixtures directory is inside the
 * root package scope, which is `"type": "module"`).
 *
 * The fixture implements ONLY the shared plugin contract the core consumes:
 *  - `mountProtected(path, handler)` — the manifest route. The core wraps it
 *    with auth → tenant → `withFrontendManifest()`, so the body written here
 *    is decorated with the per-caller `frontend` block and the asset cookie
 *    exactly like a real plugin's modules route.
 *  - `mountPluginAssets(prefix, dir)` + `registerFrontendModule(entry)` — the
 *    UI seam, behind `TB05_UI !== "off"` so the same plugin can also play the
 *    "registers NO UI" arm.
 *
 * NOTHING here is reachable from a production boot: the file is never
 * imported by any package, and the injection exists only as a `tsx -r`
 * preload argument supplied by the spec (T-kmj-01). It names no private
 * package and carries no tenant data.
 */

/** One settings voice, after the core `providers` section. */
const SETTINGS_ENTRY = {
  id: "tb05-fake-settings",
  pluginId: "tb05-fake",
  slot: "settings.section",
  slotParent: "providers",
  moduleUrl: "/api/plugin-assets/tb05/entry.js",
  labels: { en: "TB-05 Plugin" },
  order: 10,
};

/** One application route rendered by the SAME chunk. */
const ROUTE_ENTRY = {
  id: "tb05-fake-route",
  pluginId: "tb05-fake",
  slot: "app.route",
  routePath: "/plugin/tb05",
  moduleUrl: "/api/plugin-assets/tb05/entry.js",
  labels: { en: "TB-05 Plugin" },
  order: 20,
};

/**
 * One tab inside Aspetto (Phase 241 D-06). The host attaches the entry to the
 * `aspetto` settings section's tab strip; the rail never shows a subsection
 * row. This is the post-241 `settings.subsection` contract the fake proves.
 */
const SUBSECTION_ENTRY = {
  id: "tb05-fake-subsection",
  pluginId: "tb05-fake",
  slot: "settings.subsection",
  slotParent: "aspetto",
  moduleUrl: "/api/plugin-assets/tb05/entry.js",
  labels: { en: "TB-05 Panel" },
  order: 30,
};

module.exports = {
  // The enterprise loader accepts apiVersion 1 (its hardcoded acceptance list).
  apiVersion: 1,

  register(ctx) {
    // (a) The manifest route — always mounted, in BOTH arms. A plain Express
    // middleware is accepted by `app.use`; requiring the express package
    // here would violate pnpm strictness (express is not a root dependency).
    ctx.mountProtected("/api/enterprise/modules", (_req, res) => {
      res.json({ modules: ["tb05-fake"] });
    });

    // (b) UI only when the arm asks for it. With TB05_UI=off the plugin is a
    // server-only plugin: the modules body must stay byte-identical to the
    // original `{ modules: [...] }` and no asset route may exist.
    if (process.env.TB05_UI === "off") return;

    const assetDir = process.env.TB05_ASSET_DIR;
    if (!assetDir) {
      throw new Error(
        "plugin-ui-fake: TB05_ASSET_DIR is required when the UI arm is active " +
          "(set TB05_UI=off for the server-only arm)",
      );
    }

    ctx.mountPluginAssets("/api/plugin-assets/tb05", assetDir);
    ctx.registerFrontendModule(SETTINGS_ENTRY);
    ctx.registerFrontendModule(ROUTE_ENTRY);
    ctx.registerFrontendModule(SUBSECTION_ENTRY);
  },
};
