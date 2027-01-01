// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 219 (SETP-01, D-02/D-03/D-04/D-10) — visibilityService modify domain.
 *
 * The D-10 matrix: fallback constants byte-identical, explicit deny (deny-wins
 * across roles), the never-grants intersection (subtract-only D-04), the
 * admin:settings terminal bypass, and the widen-additive response shape.
 * The VIEW domain assertions (206 D-15 chain) prove the chain is untouched.
 */

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../services/licenseService", () => ({ checkLicenseActive: jest.fn().mockResolvedValue(true) }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(), setAuditLogDelegate: jest.fn() }));

import prisma from "../utils/prisma";
import {
  resolveRoleSections,
  resolveUserSections,
} from "../services/visibilityService";
import {
  SETTINGS_SECTION_MODIFY_PERMISSIONS,
  SETTINGS_TAB_PERMISSIONS,
  SETTINGS_SUBSECTION_KEYS,
  SETTINGS_SUBSECTION_MODIFY_DOMAIN,
  SETTINGS_SUBSECTION_PARENT,
  SETTINGS_SUBSECTION_PERMISSIONS,
} from "@simmetric-chat/shared";

const ALL_TABS = ["profile", "llm", "appearance", "security", "advanced", "team"];

function userFixture(opts: {
  permissions: string[];
  visibilities?: { sectionKey: string; visible: boolean; canModify: boolean }[];
}): unknown {
  return {
    id: "u1",
    roles: [
      {
        role: {
          menuSections: [{ menuSection: "dashboard" }, { menuSection: "chat" }],
          sectionVisibilities: opts.visibilities ?? [],
          permissions: opts.permissions.map((permissionName) => ({ permissionName })),
        },
      },
    ],
  };
}

describe("visibilityService — Phase 219 modify domain (D-10 matrix)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("D-10e fallback byte-identical: no rows → modify only where the write-fallback matches the effective perms", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({ permissions: ["provider:read", "chat:read"] }),
    );
    const resolved = await resolveUserSections("u1");
    // provider:read alone does NOT open the write-path; no admin/team/advanced perms.
    expect(resolved.settingsModify).toEqual([]);
    // VIEW chain untouched (206 D-15): settingsSections still resolved by OR —
    // provider:read opens the llm TAB (view), the empty-perms tabs are always visible.
    const settingsVisible = Object.entries(SETTINGS_TAB_PERMISSIONS)
      .filter(
        ([key, perms]) =>
          (perms as string[]).length === 0 ||
          (perms as string[]).some((p) => ["provider:read", "chat:read"].includes(p)),
      )
      .map(([_key]) => _key);
    expect(new Set(resolved.settingsSections)).toEqual(new Set(settingsVisible));
  });

  it("D-10b: provider:write holder (no rows) gets llm — team/security stay out", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({ permissions: ["provider:read", "provider:write"] }),
    );
    const resolved = await resolveUserSections("u1");
    expect(resolved.settingsModify).toEqual(["llm"]);
  });

  it("D-10b: agency:users:manage holder (no rows) gets team only", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({ permissions: ["agency:users:manage", "document:read"] }),
    );
    const resolved = await resolveUserSections("u1");
    expect(resolved.settingsModify).toEqual(["team"]);
  });

  it("D-10c: explicit canModify:false row denies — even with the write permission", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({
        permissions: ["provider:read", "provider:write"],
        visibilities: [{ sectionKey: "llm", visible: true, canModify: false }],
      }),
    );
    const resolved = await resolveUserSections("u1");
    expect(resolved.settingsModify).toEqual([]);
  });

  it("D-10g deny-wins: a canModify:false row on ANY role wins over another role's clean fallback", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "u1",
      roles: [
        {
          role: {
            menuSections: [],
            sectionVisibilities: [{ sectionKey: "llm", visible: true, canModify: false }],
            permissions: [{ permissionName: "provider:read" }],
          },
        },
        {
          role: { menuSections: [], sectionVisibilities: [], permissions: [{ permissionName: "provider:write" }] },
        },
      ],
    });
    const resolved = await resolveUserSections("u1");
    expect(resolved.settingsModify).toEqual([]);
  });

  it("D-04 bypass: an admin:settings holder resolves modify on ALL tabs even with an explicit deny row", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({
        permissions: ["admin:settings"],
        visibilities: [{ sectionKey: "advanced", visible: true, canModify: false }],
      }),
    );
    const resolved = await resolveUserSections("u1");
    expect(resolved.settingsModify.sort()).toEqual([...ALL_TABS].sort());
  });

  it("P-a subtract-only: a canModify:true row WITHOUT the write permission cannot grant (intersection)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({
        permissions: ["chat:read"],
        visibilities: [{ sectionKey: "advanced", visible: true, canModify: true }],
      }),
    );
    const resolved = await resolveUserSections("u1");
    expect(resolved.settingsModify).not.toContain("advanced");
  });

  it("D-02: the response shape is widen-additive — settingsSections/menuSections keep the 206 shape", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({ permissions: ["provider:write"], visibilities: [{ sectionKey: "profile", visible: false, canModify: true }] }),
    );
    const resolved = await resolveUserSections("u1");
    // Subsection extension (2026-10-06): the response widens ADDITIVELY with
    // the resolved sub-keys/modify arrays (the 206/219 keys keep the shape).
    expect(Object.keys(resolved).sort()).toEqual(
      ["menuSections", "settingsModify", "settingsSections", "settingsSubSectionModify", "settingsSubSections"].sort(),
    );
    expect(resolved.settingsSections).toContain("llm"); // provider perms open the tab (206 unchanged)
    // visible:false reveal-guard: the 206 menu-reveal (affirmative override) is NOT fired
    expect(resolved.menuSections).toEqual(["dashboard", "chat"]);
    expect(SETTINGS_SECTION_MODIFY_PERMISSIONS.llm).toEqual(["provider:write"]);
    expect(SETTINGS_SECTION_MODIFY_PERMISSIONS.profile).toEqual([]);
  });

  // ===== Subsection-visibility extension (2026-10-06) =====
  it("SUB lattice: row-true reveals an admin sub-section; row-false hides; the fallback mirrors the old has() gates", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({
        permissions: ["chat:write"],
        visibilities: [
          { sectionKey: "dlp", visible: true, canModify: false },      // REVEAL + the modify deny-win
          { sectionKey: "vectorDB", visible: false, canModify: false }, // explicit HIDE
        ],
      }),
    );
    const r = await resolveUserSections("u1");
    // the explicit reveal beats the permission fallback (the tab-reveal idiom)
    expect(r.settingsSubSections).toContain("dlp");
    // no-row sub-sections follow the permission fallback: always-visible keys
    expect(r.settingsSubSections).toContain("quotaUsage");
    expect(r.settingsSubSections).toContain("chatData");
    // the admin-gated fallback keys stay hidden without perms
    expect(r.settingsSubSections).not.toContain("vectorDB");
    expect(r.settingsSubSections).not.toContain("roles");
    // the deny row: the reveal does NOT hand the modify (subtract-only D-04)
    expect(r.settingsSubSectionModify).not.toContain("dlp");
    // the no-domain self-service sub: modify true (when not denied)
    expect(r.settingsSubSectionModify).toContain("quotaUsage");
    // the modify-domain byte-parity vectorDB→advanced: hidden anyway (no perm)
  });

  it("SUB lattice parent gating: a row-revealed sub stays hidden when the parent tab resolves hidden", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({
        permissions: ["chat:write"],
        visibilities: [
          { sectionKey: "advanced", visible: false, canModify: false }, // the PARENT tab explicit-hide
          { sectionKey: "dlp", visible: true, canModify: true },        // a sub-reveal on a hidden parent
        ],
      }),
    );
    const r = await resolveUserSections("u1");
    // the advanced TAB itself: row false → hidden
    expect(r.settingsSections).not.toContain("advanced");
    // ...and the sub rides the parent: no reveal through a hidden tab
    expect(r.settingsSubSections).not.toContain("dlp");
    expect(r.settingsSubSections).not.toContain("chatData");
  });

  it("SUB lattice modify: the domain fallback = the DOMAIN tab modify (llmEmbedding→advanced byte-parity) + the admin bypass", async () => {
    // provider:write holder: llm domain modify=true; advanced=false →
    // llmEmbedding's DOMAIN is advanced → the sub modify=false there.
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({ permissions: ["provider:write"] }),
    );
    const r = await resolveUserSections("u1");
    expect(r.settingsSubSectionModify).toContain("providers"); // the llm domain ✓
    expect(r.settingsSubSectionModify).not.toContain("llmEmbedding"); // the advanced domain (no write perm)
    // an ADMIN bypasses every sub (the terminal arm)
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(
      userFixture({ permissions: ["admin:settings", "provider:write"] }),
    );
    const adminR = await resolveUserSections("u1");
    expect(adminR.settingsSubSectionModify).toContain("llmEmbedding");
    expect(adminR.settingsSubSectionModify.length).toBeGreaterThan(20);
  });

  it("SUB lattice: the ROLE-level resolve (editor view) returns parentTab + the 34 sub entries", async () => {
    (prisma.role.findUnique as jest.Mock).mockResolvedValue({
      menuSections: [{ menuSection: "dashboard" }],
      sectionVisibilities: [{ sectionKey: "dlp", visible: false, canModify: true }],
      permissions: [{ permissionName: "admin:settings" }],
    });
    const resolved = await resolveRoleSections("r1");
    const subEntry = resolved!.sections.find((s) => s.sectionKey === "dlp")!;
    expect(subEntry).toEqual({
      sectionKey: "dlp",
      visible: false, // the override wins
      source: "override",
      canModify: true, // the row modify ∩ admin-fallback(true for admin:settings)
      modifySource: "override",
      parentTab: "advanced",
    });
    // every canonical sub present, grouped by its parent
    const subs = resolved!.sections.filter((s) => s.parentTab);
    expect(subs.length).toBe(SETTINGS_SUBSECTION_KEYS.length); // 36 (34 mounts + agencyUsers voice + providerKeys… — the canonical map)
    expect(subs.map((s) => s.sectionKey).sort().toString())
      .toBe([...SETTINGS_SUBSECTION_KEYS].sort().toString());
    expect(subs.every((s) => ["profile", "llm", "security", "advanced", "team"].includes(s.parentTab as string))).toBe(true);
  });

  it("fail-closed identity miss: all arrays empty", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    const resolved = await resolveUserSections("gone");
    expect(resolved).toEqual({ menuSections: [], settingsSections: [], settingsModify: [], settingsSubSections: [], settingsSubSectionModify: [] });
  });

  it("D-08 leg: resolveRoleSections tags canModify/modifySource per entry (override|default) and keeps menu entries inert", async () => {
    (prisma.role.findUnique as jest.Mock).mockResolvedValue({
      menuSections: [{ menuSection: "dashboard" }],
      sectionVisibilities: [
        { sectionKey: "llm", visible: true, canModify: false },
        { sectionKey: "team", visible: true, canModify: true },
      ],
      permissions: [{ permissionName: "provider:read" }, { permissionName: "admin:settings" }],
    });
    const resolved = await resolveRoleSections("r1");
    expect(resolved).not.toBeNull();
    const sections = resolved!.sections;
    const llmEntry = sections.find((s) => s.sectionKey === "llm")!;
    expect(llmEntry.canModify).toBe(false); // explicit deny row wins even for fallback-matching role perms
    expect(llmEntry.modifySource).toBe("override");
    // admin:settings role → modify fallback true on every settings tab; the team
    // row is a canModify:true override (confirms, never grants beyond perms).
    const teamEntry = sections.find((s) => s.sectionKey === "team")!;
    expect(teamEntry.canModify).toBe(true);
    expect(teamEntry.modifySource).toBe("override");
    const menuEntry = sections.find((s) => s.sectionKey === "dashboard")!;
    expect(menuEntry.canModify).toBe(false);
    expect(menuEntry.modifySource).toBe("default");
  });

  // ===== Phase 219 (T-02-04) — grep-gates =====
  const fs = require("fs");
  const path = require("path");
  const routesDir = path.join(__dirname, "../routes");

  it("D-09: 18 gate call sites (providers x12 + agency x6); the requireAdmin routers carry ZERO", () => {
    const providers = fs.readFileSync(path.join(routesDir, "providers.ts"), "utf8");
    const agency = fs.readFileSync(path.join(routesDir, "agency.ts"), "utf8");
    // Phase 258 (PROV-07): the twelfth providers call site is `POST /api/providers/probe`,
    // the authenticated dry-run route (`provider:write` + section `llm`).
    expect((providers.match(/assertSectionModify\("llm"\)/g) ?? []).length).toBe(12);
    // Audit fix: every agency sub-user mutation carries the team gate
    // (create + permissions + disable + enable + delete + reset-password).
    expect((agency.match(/assertSectionModify\("team"\)/g) ?? []).length).toBe(6);
    for (const adminRouter of ["settings.ts", "system.ts", "mcp.ts", "connectors.ts", "dlpPatterns.ts", "templates.ts", "htmlSnippets.ts"]) {
      const text = fs.readFileSync(path.join(routesDir, adminRouter), "utf8");
      expect(text.includes("assertSectionModify")).toBe(false);
    }
  });

  // 239 (repo-gate parity): RETIRED against the 238 tree. The `<SubSection>`
  // settings shell this guarded lived in
  // `frontend/src/components/SettingsPage.tsx`, which the replacement commit
  // removed; the new settings UI is a panel/route architecture that derives
  // `readOnly` per settings ENTRY from the server payload
  // (appearance-panel.tsx `readOnlyOf`, quota-presets-panel.tsx
  // `readOnlyKeys`, dlp-panel.tsx `enabledEntry.readOnly`), each with its own
  // suite. Kept skipped rather than deleted so the intent stays visible: the
  // per-entry successor invariant belongs to the phase that re-establishes the
  // settings visibility seam, not to a grep for a component that no longer
  // exists.
  it.skip("D-07: the self-service SubSection call sites never carry readOnly (retired: 238 removed the SubSection shell)", () => {
    const page = fs.readFileSync(path.join(__dirname, "../../../frontend/src/components/SettingsPage.tsx"), "utf8");
    for (const selfSection of ["personalInfo", "customInstructions", "providerKeys", "quotaUsage", "chatData", "appearance", "apiKeys"]) {
      const match = new RegExp('<SubSection id="' + selfSection + '"[^>]*').exec(page) ?? [""];
      expect((match[0] ?? "")).not.toContain("readOnly=");
    }
  });
});

// Phase 282 (WR-08): the two new admin surfaces join the visibility/modify
// lattice so the roles dialog can list and hide them and PUT /roles/:id/visibility
// accepts their keys (unknown keys are rejected with 400).
describe("Phase 282 settings subsections in the visibility/modify lattice (WR-08)", () => {
  it.each(["configurazione-env", "parametri-runtime"])(
    "%s is admin:settings-gated, under advanced, with the advanced modify domain",
    (slug) => {
      expect(SETTINGS_SUBSECTION_PERMISSIONS[slug]).toEqual(["admin:settings"]);
      expect(SETTINGS_SUBSECTION_PARENT[slug]).toBe("advanced");
      expect(SETTINGS_SUBSECTION_MODIFY_DOMAIN[slug]).toBe("advanced");
    },
  );
});

// Phase 290 (DIAG-01, D-02): the admin diagnostics panel joins the same
// visibility/modify lattice.
describe("Phase 290 settings subsection in the visibility/modify lattice (DIAG-01, D-02)", () => {
  it("diagnostica is admin:settings-gated, under advanced, with the advanced modify domain", () => {
    expect(SETTINGS_SUBSECTION_PERMISSIONS["diagnostica"]).toEqual([
      "admin:settings",
    ]);
    expect(SETTINGS_SUBSECTION_PARENT["diagnostica"]).toBe("advanced");
    expect(SETTINGS_SUBSECTION_MODIFY_DOMAIN["diagnostica"]).toBe("advanced");
  });
});
