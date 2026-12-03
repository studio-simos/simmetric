// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 206 (VIS-01, D-14/D-15): DB-driven per-role visibility resolution.
// Per-role: an explicit RoleSectionVisibility row WINS (visible true/false);
// absent rows fall back to the permission-OR defaults (SETTINGS_TAB_PERMISSIONS
// .some() semantics for settings sections; the role's RoleMenuSection rows for
// menu sections) — byte-identical to pre-206 behavior for untouched installs.
// Multi-role users: UNION across roles (any-role-visible wins — Pitfall 5).

import type { NextFunction, Response } from "express";

import { SETTINGS_TAB_PERMISSIONS, SETTINGS_SECTION_MODIFY_PERMISSIONS, SETTINGS_SUBSECTION_PERMISSIONS, SETTINGS_SUBSECTION_PARENT, SETTINGS_SUBSECTION_MODIFY_DOMAIN } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { getEffectivePermissions } from "../utils/auth";
import { logger } from "../utils/logger";

export interface ResolvedSections {
  menuSections: string[];
  settingsSections: string[];
  // Phase 219 (SETP-01, D-02/D-05): tab-keys where the MODIFY flag resolves
  // true for the user — widen additive; the settings/menu keys are untouched.
  // Subtract-only lattice (D-04): admin:settings holders bypass (always true).
  settingsModify: string[];
  // Subsection extension (2026-10-06): the resolved-VISIBLE settings
  // sub-section keys + the resolved-modifiable ones (wired via
  // GET /me/menu-sections; absent on OLD payloads = the client falls back to
  // the in-code permission gates). Parent-tab gating rides inside: a hidden
  // parent never lists its subs.
  settingsSubSections: string[];
  settingsSubSectionModify: string[];
}

/** @latentByDesign — paired type of resolveRoleSections (admin UI consumes the wire shape). */
export interface RoleVisibilityEntry {
  sectionKey: string;
  visible: boolean;
  /** "override" = explicit RoleSectionVisibility row; "default" = resolved fallback. */
  source: "override" | "default";
  /** Phase 219 (D-08): modify flag + its source — menu entries carry an inert flag/default. */
  canModify: boolean;
  modifySource: "override" | "default";
  /**
   * Subsection-visibility extension (2026-10-06): the parent SETTINGS tab —
   * present ONLY on sub-section entries (undefined for menu/tab rows). The
   * editor groups the rows under their parent tab; the sub's resolved
   * visibility is gated behind the parent's.
   */
  parentTab?: string;
}

/**
 * Resolve the effective visibility for ONE role (admin UI view): menu
 * sections (MENU_SECTIONS domain) + settings sections (SETTINGS_TAB_PERMISSIONS
 * domain), each tagged with its source.
 */
export async function resolveRoleSections(roleId: string) {
  const role = await prisma.role.findUnique({
    where: { id: roleId },
    include: { menuSections: true, sectionVisibilities: true, permissions: { select: { permissionName: true } } },
  });
  if (!role) return null;
  const overrides = new Map((role.sectionVisibilities ?? []).map((v) => [v.sectionKey, v.visible]));
  const modifyOverrides = new Map((role.sectionVisibilities ?? []).map((v) => [v.sectionKey, v.canModify]));
  const rolePerms = (role.permissions ?? []).map((p) => p.permissionName);
  const roleIsAdmin = rolePerms.includes("admin:settings"); // utils/auth.ts:69 isAdmin semantics
  const menuKeys = new Set((role.menuSections ?? []).map((m) => m.menuSection));

  const sections: RoleVisibilityEntry[] = [];
  for (const menuKey of [...menuKeys]) {
    const override = overrides.get(menuKey);
    sections.push({
      sectionKey: menuKey,
      visible: override === undefined ? true : override,
      source: override === undefined ? "default" : "override",
      // Menu sections carry an inert modify flag (D-01 — the flag domain is the
      // 6 SETTINGS_TAB_PERMISSIONS keys only; sub-sections inherit, SC-3).
      canModify: false,
      modifySource: "default",
    });
  }
  for (const [key, requiredPerms] of Object.entries(SETTINGS_TAB_PERMISSIONS)) {
    const override = overrides.get(key);
    const modifyOverride = modifyOverrides.get(key);
    // Phase 219 (D-04 subtract-only): a role-level modify resolves to the flag
    // when an explicit row exists, else to the write-permission fallback — but
    // ONLY when the role actually holds a listed write permission (the flag
    // never grants — P-a). admin roles: terminal, modify on all tabs.
    const modifyFallback =
      rolePerms.includes("admin:settings") ||
      (SETTINGS_SECTION_MODIFY_PERMISSIONS[key] ?? []).some((p) => rolePerms.includes(p));
    sections.push({
      sectionKey: key,
      visible: override === undefined ? true : override,
      source: override === undefined ? "default" : "override",
      canModify: modifyOverride === undefined ? modifyFallback : modifyOverride && modifyFallback,
      modifySource: modifyOverride === undefined ? "default" : "override",
    });
  }

  // Subsection-visibility extension (2026-10-06): the 34 SETTINGS_SUBSECTION_
  // PERMISSIONS keys ride the same lattice semantics as the tabs (editor view:
  // row wins, default = true; modify = row ∩ the parent tab's write-fallback).
  // Rows for unknown keys stay inert (the loop iterates the canonical list).
  for (const [subKey, requiredPerms] of Object.entries(SETTINGS_SUBSECTION_PERMISSIONS)) {
    const parentTab = SETTINGS_SUBSECTION_PARENT[subKey] ?? "";
    const parentEntry = sections.find((e) => e.sectionKey === parentTab);
    // the parent tab was pushed JUST above (SETTINGS_TAB_PERMISSIONS covers it) —
    // a missing parent (editor-data corruption) fails-closed: the sub row is
    // suppressed entirely.
    if (!parentTab || !parentEntry || !parentEntry.visible) continue;
    const override = overrides.get(subKey);
    const modifyOverride = modifyOverrides.get(subKey);
    const modifyDomain = SETTINGS_SUBSECTION_MODIFY_DOMAIN[subKey] ?? "";
    const modifyFallback =
      rolePerms.includes("admin:settings") ||
      modifyDomain === "" ||
      (SETTINGS_SECTION_MODIFY_PERMISSIONS[modifyDomain] ?? []).some((p) => rolePerms.includes(p));
    sections.push({
      sectionKey: subKey,
      visible: override === undefined ? true : override,
      source: override === undefined ? "default" : "override",
      canModify: modifyOverride === undefined ? modifyFallback : modifyOverride && modifyFallback,
      modifySource: modifyOverride === undefined ? "default" : "override",
      parentTab,
    });
    void requiredPerms;
  }
  return { sections };
}

/**
 * Resolve the effective visibility for a USER (union across roles).
 * This is the server-side enforcement point (VIS-01 "enforced server-side"):
 * the frontend renders what the server resolved — it never recomputes the
 * permission-OR defaults when the payload is present.
 */
export async function resolveUserSections(userId: string): Promise<ResolvedSections> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      roles: {
        include: {
          role: {
            include: {
              menuSections: true,
              sectionVisibilities: true,
              // getEffectivePermissions needs the permission rows (OR defaults)
              permissions: { select: { permissionName: true } },
            },
          },
        },
      },
    },
  });
  if (!user) {
    // Fail-closed identity miss (roles.ts stale-cache precedent: 401 upstream).
    logger.warn(`[visibilityService] user not found: ${userId}`);
    // fail-closed identity miss: NOTHING visible/modifiable (incl. the subs)
    return { menuSections: [], settingsSections: [], settingsModify: [], settingsSubSections: [], settingsSubSectionModify: [] };
  }

  const permissions = getEffectivePermissions(user);
  const menuSet = new Set<string>();
  const settingsSet = new Set<string>();
  // Phase 219 (D-10): deny-wins ledger — a single explicit canModify:false row
  // on ANY role denies the tab (fail-closed; the explicit-deny-wins rule is a
  // 219 semantics shift vs the 206 OR for VIEW — documented asymmetry).
  const modifyDenied = new Set<string>();
  // Subsection-visibility extension (2026-10-06): per-sub SETS — the resolved
  // visible sub-keys + the deny-wins per-sub modify ledger (SHARED with the
  // tabs: the same sectionVisibilities rows feeding modifyDenied — the per-sub
  // canModify:false rows land in the SAME ledger).
  const subSet = new Set<string>();

  for (const userRole of user.roles) {
    const role = userRole.role;
    const overrides = new Map((role.sectionVisibilities ?? []).map((v) => [v.sectionKey, v.visible]));
    const menuKeys = new Set((role.menuSections ?? []).map((m) => m.menuSection));

    for (const row of role.sectionVisibilities ?? []) {
      if (row.canModify === false) modifyDenied.add(row.sectionKey);
    }

    // MENU domain: DB menu-section rows are the default source (already
    // seeded per-role at boot); an explicit visibility row overrides.
    for (const key of menuKeys) {
      const override = overrides.get(key);
      if (override === false) continue;
      menuSet.add(key);
    }
    for (const [key, visible] of overrides) {
      // Affirmative admin override can REVEAL a section the role's menu rows omit.
      if (visible === true && !menuKeys.has(key)) menuSet.add(key);
    }

    // SETTINGS domain: explicit row wins; absent → permission-OR default.
    for (const [key, requiredPerms] of Object.entries(SETTINGS_TAB_PERMISSIONS)) {
      const override = overrides.get(key);
      if (override === true) {
        settingsSet.add(key);
        continue;
      }
      if (override === false) continue;
      if (requiredPerms.length === 0 || requiredPerms.some((p) => permissions.includes(p))) {
        settingsSet.add(key);
      }
    }

    // SUB-SECTION domain (2026-10-06): same three-layer semantics as the
    // tabs — row TRUE reveals (within the parent's own reality), row FALSE
    // hides, absent row → the permission-OR fallback (mirroring verbatim the
    // hard-coded show={has(...)} gates that preceded this extension). The
    // parent tab gates everything (its own row/permissions resolve first).
    for (const [subKey, requiredPerms] of Object.entries(SETTINGS_SUBSECTION_PERMISSIONS)) {
      const parentTab = SETTINGS_SUBSECTION_PARENT[subKey] ?? "";
      if (settingsSet.has(parentTab) === false) continue; // parent hidden → subs hidden
      const override = overrides.get(subKey);
      if (override === true) {
        subSet.add(subKey);
      } else if (override === undefined) {
        if (requiredPerms.length === 0 || requiredPerms.some((p) => permissions.includes(p))) {
          subSet.add(subKey);
        }
      }
      // override === false → hidden: add nothing
    }
  }

  // Phase 219 (SETP-01, D-03/D-04): the MODIFY resolution — fallback from
  // SETTINGS_SECTION_MODIFY_PERMISSIONS, subtracted by explicit deny rows
  // (deny-wins across roles, D-10), AND intersected with the effective write
  // permission (the flag never grants — subtract-only D-04; admin bypass:
  // admin:settings holders are terminal — modify true on all tabs).
  const modifySet = new Set<string>();
  const userIsAdmin = permissions.includes("admin:settings"); // utils/auth.ts:69 isAdmin semantics
  for (const [key, requiredPerms] of Object.entries(SETTINGS_SECTION_MODIFY_PERMISSIONS)) {
    if (userIsAdmin) {
      modifySet.add(key); // D-04 bypass
      continue;
    }
    const denied = modifyDenied.has(key);
    const writePerm = (requiredPerms ?? []).some((p) => permissions.includes(p));
    if (!denied && writePerm) modifySet.add(key);
  }
  // SUB-SECTION modify (2026-10-06): deny-wins per-sub row (canModify:false on
  // any role denies) INTERSECTED with the parent-tab modify reality (the tab
  // deny rows and the tab fallback both gate the subs — the readOnly
  // expressions today resolve through modifyFor(parentTab)); the admin
  // bypass covers the subs like the tabs. The sub modify CANNOT exceed the
  // parent: a hidden/locked parent locks its subs by construction.
  const subModifySet = new Set<string>();
  for (const subKey of Object.keys(SETTINGS_SUBSECTION_PERMISSIONS)) {
    if (!subSet.has(subKey)) continue; // hidden → not modifiable either
    if (userIsAdmin) {
      subModifySet.add(subKey); // D-04 bypass (mirrors the tab arm)
      continue;
    }
    if (modifyDenied.has(subKey)) continue; // explicit per-sub deny wins (the shared ledger)
    // BYTE-PARITY: the modify fallback = the mount's own readOnly DOMAIN (the
    // readOnly={ !modifyFor("X") } argument verbatim — llmEmbedding sits on
    // the llm tab but its write-gate is the advanced resolution); no-domain
    // subs (self-service / internally-gated panels) = always modifiable when
    // shown — the deny rows are their only lock.
    const modifyDomain = SETTINGS_SUBSECTION_MODIFY_DOMAIN[subKey] ?? "";
    if (modifyDomain === "") {
      subModifySet.add(subKey);
      continue;
    }
    if (!modifySet.has(modifyDomain)) continue; // the locked/denied domain locks the sub
    const fallbackPerms = SETTINGS_SECTION_MODIFY_PERMISSIONS[modifyDomain] ?? [];
    if ((fallbackPerms ?? []).length === 0 || fallbackPerms.some((p) => permissions.includes(p))) {
      subModifySet.add(subKey);
    }
  }

  return {
    menuSections: [...menuSet],
    settingsSections: [...settingsSet],
    settingsModify: [...modifySet],
    // Subsection extension (2026-10-06) — additive response fields (the
    // consumers fall back to the constants when absent).
    settingsSubSections: [...subSet],
    settingsSubSectionModify: [...subModifySet],
  };
}

// Phase 219 (SETP-02, D-04/D-05): section-modify gate — the SERVER arm of the
// double gate. Runs AFTER the route's existing permission gates (order chain
// 185: auth → tenant → rbac → section-gate) and answers `403 { error, section }`
// (216 D-11 family precedent: keyed-in-giù errori) when the actor's resolved
// modify excludes the section. Substract-only by construction: the resolver
// (resolveUserSections) can never grant beyond the write-path constants, and
// admin:settings holders resolve modify=true on all tabs (terminal bypass).
// The prisma read inside is FRESH (never the auth-cache payload) so a just-saved
// visibility toggle binds immediately (Pitfall-3 cache kill precedent).
export function assertSectionModify(
  sectionKey: string,
): (req: { userId?: string }, res: Response, next: NextFunction) => Promise<void> {
  return async (req, res, next) => {
    try {
      const userId = req.userId;
      let allowed = false;
      if (userId) {
        const resolved = await resolveUserSections(userId);
        allowed = resolved.settingsModify.includes(sectionKey);
      }
      if (!allowed) {
        res.status(403).json({ error: "Section modify denied", section: sectionKey });
        return;
      }
      next();
    } catch (err: unknown) {
      logger.warn(
        `[visibilityService] section guard failed (${sectionKey}): ${err instanceof Error ? err.message : String(err)}`,
      );
      res.status(403).json({ error: "Section modify denied", section: sectionKey });
    }
  };
}