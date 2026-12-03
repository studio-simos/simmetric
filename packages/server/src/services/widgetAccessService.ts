// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Widget } from "@prisma/client";
import prisma from "../utils/prisma";
import { isAdmin } from "../utils/auth";

/**
 * Phase 212 (WIDGET-01, D-01): per-widget lead-access resolver — the single
 * server-side chokepoint that decides who may see (and export) a widget's
 * leads. The three lead routes (list, CSV export, detail) and the credits
 * WRITE branch all ride it.
 *
 * Access contract (the 206 lattice over the existing WidgetWorkspace link):
 *   - org admins (isAdmin — the terminal grant) ⇒ allowed
 *   - a user with an owner/editor WorkspaceAccess row on a workspace LINKED
 *     to the widget (via WidgetWorkspace) ⇒ allowed
 *   - the owner of a linked workspace's project (project.createdBy — the
 *     uploads.ts assertWorkspaceAccess isProjectOwner arm) ⇒ allowed
 *   - everyone else ⇒ forbidden
 *
 * Error shapes mirror assertWorkspaceAccess (uploads.ts): a missing or
 * soft-deleted widget is NOT_FOUND (non-enumerating — a foreign-org id
 * 404s exactly like a missing one), and a found widget without a grant is
 * FORBIDDEN. The resolver NEVER writes the response — routes map the
 * result to their byte-identical 404/403 bodies.
 */
export type WidgetLeadAccess =
  | { ok: true; widget: Widget }
  | { ok: false; reason: "not_found" | "forbidden" };

export async function assertWidgetLeadAccess(
  widgetId: string,
  userId: string,
  user: unknown,
): Promise<WidgetLeadAccess> {
  const widget = await prisma.widget.findFirst({
    where: { id: widgetId, deletedAt: null },
  });
  if (!widget) {
    return { ok: false, reason: "not_found" };
  }

  // Terminal grant: org admin.
  if (isAdmin(user)) {
    return { ok: true, widget };
  }

  // Linked-workspace grant: owner/editor access on a linked workspace, or
  // ownership of a linked workspace's project. One include walk loads the
  // links with their project owner; the per-link checks are index-backed.
  const links = await prisma.widgetWorkspace.findMany({
    where: { widgetId },
    select: {
      workspace: {
        select: {
          id: true,
          project: { select: { createdBy: true } },
        },
      },
    },
  });

  for (const link of links) {
    const workspaceId = link.workspace.id;
    if (link.workspace.project?.createdBy === userId) {
      return { ok: true, widget };
    }
    const access = await prisma.workspaceAccess.findFirst({
      where: { userId, workspaceId, role: { in: ["owner", "editor"] } },
      select: { userId: true },
    });
    if (access) {
      return { ok: true, widget };
    }
  }

  return { ok: false, reason: "forbidden" };
}

// ─── Quick 261005-scn (WOWN-01, D-01): per-widget SETTINGS access ──────────
// Distinct access class from assertWidgetLeadAccess (leads ride the
// workspace lattice: owner/editor WorkspaceAccess or project-owner on a
// LINKED workspace); settings ride the WIDGET-lattice identity: the widget's
// creator (proprietario), the widget's direct WidgetUser grants (utenti),
// org admin (terminal). Gates GET/PUT /:id, GET/PUT /:id/workspaces and the
// users-list read. Error doctrine byte-identical: missing/soft-deleted OR
// FOREIGN widget → "not_found" (non-enumerating); a known widget the caller
// cannot touch → "forbidden". The resolver NEVER writes the response.
export type WidgetSettingsAccess =
  | { ok: true; widget: Widget }
  | { ok: false; reason: "not_found" | "forbidden" };

export async function assertWidgetSettingsAccess(
  widgetId: string,
  userId: string,
  user: unknown,
): Promise<WidgetSettingsAccess> {
  const widget = await prisma.widget.findFirst({
    where: { id: widgetId, deletedAt: null },
  });
  if (!widget) {
    return { ok: false, reason: "not_found" };
  }

  // Terminal grant: org admin.
  if (isAdmin(user)) {
    return { ok: true, widget };
  }

  // Owner arm: the widget's creator ("proprietario")—WOWN D-01.
  if (widget.createdBy === userId) {
    return { ok: true, widget };
  }

  // Granted-user arm: a widget_users row (the widget's "utenti" — WOWN D-02:
  // can view + modify settings, never lifecycle).
  const grant = await prisma.widgetUser.findFirst({
    where: { widgetId, userId },
    select: { userId: true },
  });
  if (grant) {
    return { ok: true, widget };
  }

  return { ok: false, reason: "forbidden" };
}

// Quick 261005-scn (WOWN-01, D-02): OWNER-lifecycle access — creator-or-admin
// only. Gates the grant-set WRITE (PUT /:id/users — only the owner selects
// the widget's users) and widget DELETION (granted users edit settings,
// never lifecycle). Same error doctrine as the resolver above.
export async function assertWidgetOwnerAccess(
  widgetId: string,
  userId: string,
  user: unknown,
): Promise<WidgetSettingsAccess> {
  const widget = await prisma.widget.findFirst({
    where: { id: widgetId, deletedAt: null },
  });
  if (!widget) {
    return { ok: false, reason: "not_found" };
  }
  if (isAdmin(user)) {
    return { ok: true, widget };
  }
  if (widget.createdBy === userId) {
    return { ok: true, widget };
  }
  return { ok: false, reason: "forbidden" };
}