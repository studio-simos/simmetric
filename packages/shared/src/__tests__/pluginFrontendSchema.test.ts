// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-27y (TB-05) — plugin UI delivery seam (shared contract).
 *
 * Pins the additive contract introduced by the approved design:
 *  - the slot vocabulary and the per-entry schema (unknown slot / non-relative
 *    routePath on either route-bearing slot, "app.route" or the quick
 *    261026-shg "admin.nav" / unknown permission or feature are rejected);
 *  - the manifest schema (`seamVersion` literal 1, root-relative `moduleUrl`);
 *  - the lenient read path (`parsePluginFrontendManifest`): unknown
 *    seamVersion ignores the whole block, an unknown slot drops only that
 *    entry, a non-relative moduleUrl drops only that entry;
 *  - `PluginContext` still accepts an implementation that never calls the two
 *    new OPTIONAL members, and `API_VERSION` does not move.
 */
import {
  API_VERSION,
  FRONTEND_SLOTS,
  frontendModuleEntrySchema,
  frontendSlotSchema,
  parsePluginFrontendManifest,
  pluginFrontendManifestSchema,
  type FrontendChatCost,
  type FrontendChatMessageProps,
  type FrontendSlotProps,
  type FrontendWidgetFormSectionProps,
  type PluginContext,
} from "../schemas/plugin.schema";

const VALID_ENTRY = {
  id: "pricing",
  pluginId: "sibling-plugin",
  slot: "settings.section",
  moduleUrl: "/api/plugin-assets/sibling/pricing.js",
};

describe("TB-05 — slot vocabulary", () => {
  it("exports the seven approved slots in a fixed order", () => {
    // quick 261026-q86 — four pre-existing slots, then the two additive ones
    // the SaaS panels need. The order is part of the contract: the shared
    // `FrontendSlotProps` map and every consumer's partition follow it.
    // quick 261026-shg — `admin.nav` is APPENDED LAST (additive nav-only slot),
    // so the six earlier members keep their positions.
    expect([...FRONTEND_SLOTS]).toEqual([
      "settings.section",
      "settings.subsection",
      "app.route",
      "chat.toolbar",
      "widget.form.section",
      "chat.message.below",
      "admin.nav",
    ]);
    // Runtime companion to the compile-time props map below: the Zod enum must
    // expose exactly the same seven members, so `frontendSlotSchema.parse`
    // cannot accept a slot the props map does not name.
    expect([...frontendSlotSchema.options]).toEqual([...FRONTEND_SLOTS]);
  });

  it("rejects an unknown slot", () => {
    expect(frontendSlotSchema.safeParse("settings.sidebar").success).toBe(false);
  });
});

describe("quick 261026-q86 — per-slot props map", () => {
  // Compile-time assertions: each annotation fails to build if the map loses a
  // slot or changes a shape. The runtime `expect`s keep the cases non-vacuous.
  const widgetFormProps: FrontendSlotProps["widget.form.section"] = {
    widgetId: "",
    enabled: false,
  };
  const chatNoCostProps: FrontendSlotProps["chat.message.below"] = { cost: null };
  const chatPricedProps: FrontendSlotProps["chat.message.below"] = {
    cost: { totalCost: 1, billedCost: 0.5, currency: "EUR" },
  };
  const legacyProps: FrontendSlotProps["settings.section"] = {};
  // quick 261026-shg — the nav slot carries no data; the annotation IS the pin.
  const adminNavProps: FrontendSlotProps["admin.nav"] = {};

  // The named payload types stay assignable to their map slots.
  const widgetShape: FrontendWidgetFormSectionProps = widgetFormProps;
  const chatShape: FrontendChatMessageProps = chatPricedProps;
  const costShape: FrontendChatCost = { totalCost: null, currency: null };

  it("keeps the four pre-existing slots on the empty props record", () => {
    expect(legacyProps).toEqual({});
  });

  it("types the nav slot as the empty props record", () => {
    expect(adminNavProps).toEqual({});
  });

  it("types the widget form slot with widgetId + enabled", () => {
    expect(widgetShape).toEqual({ widgetId: "", enabled: false });
  });

  it("types the chat slot with a nullable cost slice", () => {
    expect(chatNoCostProps).toEqual({ cost: null });
    expect(chatShape).toEqual({ cost: { totalCost: 1, billedCost: 0.5, currency: "EUR" } });
    // A null amount or currency means N/A — it is never coerced to zero.
    expect(costShape).toEqual({ totalCost: null, currency: null });
  });
});

describe("TB-05 — frontend module entry schema", () => {
  it("accepts a minimal entry (id, pluginId, slot, moduleUrl)", () => {
    const result = frontendModuleEntrySchema.safeParse(VALID_ENTRY);
    expect(result.success).toBe(true);
  });

  it("accepts the optional label/permission/feature/order fields", () => {
    const result = frontendModuleEntrySchema.safeParse({
      ...VALID_ENTRY,
      labelKey: "settings.tabs.advanced",
      labels: { en: "Pricing", it: "Prezzi" },
      icon: "credit-card",
      permission: "admin:settings",
      feature: "saas_pricing_markup",
      order: 10,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a breadcrumbParent with a root-relative routePath and labels or labelKey", () => {
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        breadcrumbParent: {
          routePath: "/saas-admin",
          labels: { en: "Admin dashboard", it: "Dashboard amministratore" },
        },
      }).success,
    ).toBe(true);
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        breadcrumbParent: { routePath: "/saas-admin", labelKey: "settings.title" },
      }).success,
    ).toBe(true);
    // The field is optional: the existing no-parent entry keeps validating.
    expect(frontendModuleEntrySchema.safeParse(VALID_ENTRY).success).toBe(true);
  });

  it("rejects a breadcrumbParent whose routePath is missing, empty or relative", () => {
    for (const routePath of [undefined, "", "saas-admin"]) {
      const parent = routePath === undefined ? {} : { routePath };
      expect(
        frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, breadcrumbParent: parent }).success,
      ).toBe(false);
    }
  });

  it("rejects an unknown slot", () => {
    expect(frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, slot: "app.widget" }).success).toBe(false);
  });

  it("accepts an entry on each quick 261026-q86 slot without a routePath", () => {
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        id: "widget-cost",
        slot: "widget.form.section",
        moduleUrl: "/api/plugin-assets/sibling/widget-cost.js",
      }).success,
    ).toBe(true);
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        id: "chat-cost",
        slot: "chat.message.below",
        moduleUrl: "/api/plugin-assets/sibling/chat-cost.js",
      }).success,
    ).toBe(true);
  });

  it("rejects an app.route entry without a root-relative routePath", () => {
    expect(
      frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, slot: "app.route" }).success,
    ).toBe(false);
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        slot: "app.route",
        routePath: "relative/path",
      }).success,
    ).toBe(false);
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        slot: "app.route",
        routePath: "/plugin/pricing",
      }).success,
    ).toBe(true);
  });

  it("rejects an admin.nav entry without a root-relative routePath (quick 261026-shg)", () => {
    // The nav slot is a LINK: an absent or relative path would send
    // react-router nowhere (or resolve an origin), so it is rejected exactly
    // like `app.route`.
    expect(
      frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, slot: "admin.nav" }).success,
    ).toBe(false);
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        slot: "admin.nav",
        routePath: "sso",
      }).success,
    ).toBe(false);
    expect(
      frontendModuleEntrySchema.safeParse({
        ...VALID_ENTRY,
        slot: "admin.nav",
        routePath: "/sso",
      }).success,
    ).toBe(true);
  });

  it("names the offending slot in the routePath issue message", () => {
    const result = frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, slot: "admin.nav" });
    expect(result.success).toBe(false);
    if (!result.success) {
      const message = result.error.issues.map((issue) => issue.message).join(" | ");
      expect(message).toContain('slot "admin.nav" requires a root-relative routePath');
    }
  });

  it("rejects an unknown permission literal", () => {
    expect(
      frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, permission: "not:a:permission" }).success,
    ).toBe(false);
  });

  it("rejects an unknown feature literal", () => {
    expect(
      frontendModuleEntrySchema.safeParse({ ...VALID_ENTRY, feature: "not_a_flag" }).success,
    ).toBe(false);
  });
});

describe("TB-05 — plugin frontend manifest schema", () => {
  it("requires seamVersion exactly 1 and a modules array", () => {
    expect(
      pluginFrontendManifestSchema.safeParse({
        seamVersion: 1,
        assetsBase: "/api/plugin-assets",
        modules: [VALID_ENTRY],
      }).success,
    ).toBe(true);
    expect(
      pluginFrontendManifestSchema.safeParse({
        seamVersion: 2,
        assetsBase: "/api/plugin-assets",
        modules: [],
      }).success,
    ).toBe(false);
    expect(
      pluginFrontendManifestSchema.safeParse({ seamVersion: 1, assetsBase: "/api/plugin-assets" }).success,
    ).toBe(false);
  });
});

describe("TB-05 — parsePluginFrontendManifest (lenient read path)", () => {
  it("returns undefined for a non-object", () => {
    expect(parsePluginFrontendManifest(undefined)).toBeUndefined();
    expect(parsePluginFrontendManifest(null)).toBeUndefined();
    expect(parsePluginFrontendManifest("frontend")).toBeUndefined();
  });

  it("returns undefined for an unknown seamVersion (whole block ignored)", () => {
    expect(
      parsePluginFrontendManifest({
        seamVersion: 2,
        assetsBase: "/api/plugin-assets",
        modules: [VALID_ENTRY],
      }),
    ).toBeUndefined();
  });

  it("drops an entry with an unknown slot while keeping the valid ones", () => {
    const parsed = parsePluginFrontendManifest({
      seamVersion: 1,
      assetsBase: "/api/plugin-assets",
      modules: [
        VALID_ENTRY,
        // quick 261026-q86 — a valid entry on each new slot must survive
        // beside the legacy one, proving neither is treated as unknown.
        { ...VALID_ENTRY, id: "widget-cost", slot: "widget.form.section" },
        { ...VALID_ENTRY, id: "chat-cost", slot: "chat.message.below" },
        // quick 261026-shg — an admin.nav entry needs its routePath to survive
        // the strict schema; the lenient read keeps it beside the others.
        { ...VALID_ENTRY, id: "sso-nav", slot: "admin.nav", routePath: "/sso" },
        { ...VALID_ENTRY, id: "bad", slot: "unknown.slot" },
      ],
    });
    expect(parsed?.modules.map((entry) => entry.id)).toEqual([
      "pricing",
      "widget-cost",
      "chat-cost",
      "sso-nav",
    ]);
  });

  it("drops an entry whose moduleUrl is not root-relative", () => {
    const parsed = parsePluginFrontendManifest({
      seamVersion: 1,
      assetsBase: "/api/plugin-assets",
      modules: [
        VALID_ENTRY,
        { ...VALID_ENTRY, id: "external", moduleUrl: "https://cdn.example/x.js" },
      ],
    });
    expect(parsed?.modules.map((entry) => entry.id)).toEqual(["pricing"]);
  });

  it("returns the surviving manifest (an empty modules array is a no-merge signal)", () => {
    const parsed = parsePluginFrontendManifest({
      seamVersion: 1,
      assetsBase: "/api/plugin-assets",
      modules: [],
    });
    expect(parsed).toEqual({
      seamVersion: 1,
      assetsBase: "/api/plugin-assets",
      modules: [],
    });
  });
});

describe("TB-05 — additive/optional posture", () => {
  it("API_VERSION stays 2 (the SaaS gate does not move)", () => {
    expect(API_VERSION).toBe(2);
  });

  it("a PluginContext implementation that never calls the two optional members still type-checks", () => {
    // Compile-time proof: assigning this literal to PluginContext fails if the
    // new members were required. Runtime assertion keeps the test non-empty.
    const minimal = {
      app: { use: () => undefined },
      prisma: { $connect: async () => undefined, $disconnect: async () => undefined },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
      env: {},
      licenseInfo: { tier: "community", features: {}, valid: true },
      mountProtected: () => undefined,
      mountPublic: () => undefined,
      generateToken: () => "",
      getVisibilityScope: async () => ({ visibleUserIds: null }),
      decrypt: () => "",
      encrypt: () => "",
      registerScheduler: () => undefined,
      onShutdown: () => undefined,
      registerAuditLogWriter: () => undefined,
      registerConfigKeyValidator: () => undefined,
      auditLog: { log: async () => undefined },
      overrideFeatureLimit: () => undefined,
      invalidateAuthCache: async () => undefined,
      provisionPersonalWorkspace: async () => ({}),
      registerChatConnectorAdapter: () => undefined,
      handleChatConnectorInbound: async () => undefined,
    } satisfies PluginContext;

    expect(minimal.registerFrontendModule).toBeUndefined();
    expect(minimal.mountPluginAssets).toBeUndefined();
  });
});
