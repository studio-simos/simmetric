// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck

/**
 * Phase 212 (WIDGET-01, D-01) — widgetAccessService resolver matrix.
 *
 * Pins the per-widget lead-access contract: org-admin terminal grant,
 * owner/editor WorkspaceAccess on a LINKED workspace, linked-project
 * ownership, viewer-role denial, no-links denial, and the non-enumerating
 * not_found shape (a foreign-org id 404s exactly like a missing widget).
 *
 * Mock surface: TDZ-safe prisma factory (uploadDraftReaperJob.test.ts
 * precedent) + a controllable isAdmin.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    widget: { findFirst: jest.fn() },
    widgetWorkspace: { findMany: jest.fn() },
    workspaceAccess: { findFirst: jest.fn() },
  },
  withSoftDelete: (where: unknown) => where,
}));
const mockPrisma = require("../utils/prisma").default;

jest.mock("../utils/auth", () => ({
  __esModule: true,
  isAdmin: jest.fn((u: unknown) => !!(u && (u as any).isAdmin === true)),
}));
const mockIsAdmin = require("../utils/auth").isAdmin;

import { assertWidgetLeadAccess } from "../services/widgetAccessService";

const WIDGET_ID = "widget-1";
const USER_ID = "user-granted";
const FOREIGN_ID = "widget-foreign";
const adminUser = { id: "admin-1", isAdmin: true };
const plainUser = { id: USER_ID, isAdmin: false };

const widgetRow = { id: WIDGET_ID, deletedAt: null, organizationId: "org-a" };
const link = (overrides: Record<string, unknown> = {}) => ({
  workspace: { id: "ws-1", project: { createdBy: "someone-else" }, ...overrides },
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("assertWidgetLeadAccess — Phase 212 (WIDGET-01, D-01)", () => {
  it("missing widget → not_found (non-enumerating: same shape as a foreign-org id)", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(null);

    const result = await assertWidgetLeadAccess("missing-id", USER_ID, plainUser);

    expect(result).toEqual({ ok: false, reason: "not_found" });
    // A foreign-org id takes the SAME path — one findFirst, no link probing.
    const foreign = await assertWidgetLeadAccess(FOREIGN_ID, USER_ID, plainUser);
    expect(foreign).toEqual({ ok: false, reason: "not_found" });
    expect(mockPrisma.widget.findFirst).toHaveBeenCalledTimes(2);
    expect(mockPrisma.widgetWorkspace.findMany).not.toHaveBeenCalled();
  });

  it("soft-deleted widget → not_found", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(null); // findFirst({deletedAt:null}) never returns soft-deleted rows

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, plainUser);
    expect(result).toEqual({ ok: false, reason: "not_found" });
  });

  it("org admin → allowed WITHOUT link queries (terminal grant)", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(widgetRow);
    mockIsAdmin.mockReturnValueOnce(true);

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, adminUser);

    expect(result).toEqual({ ok: true, widget: widgetRow });
    expect(mockPrisma.widgetWorkspace.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
  });

  it("linked-workspace EDITOR → allowed", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(widgetRow);
    mockIsAdmin.mockReturnValue(false);
    mockPrisma.widgetWorkspace.findMany.mockResolvedValue([link()]);
    mockPrisma.workspaceAccess.findFirst.mockResolvedValueOnce({ userId: USER_ID });

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, plainUser);

    expect(result).toEqual({ ok: true, widget: widgetRow });
    // The access query filters owner/editor roles (viewer rows must not pass).
    expect(mockPrisma.workspaceAccess.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: USER_ID,
          workspaceId: "ws-1",
          role: { in: ["owner", "editor"] },
        }),
      }),
    );
  });

  it("linked-workspace VIEWER → forbidden (role filter excludes viewer)", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(widgetRow);
    mockIsAdmin.mockReturnValue(false);
    mockPrisma.widgetWorkspace.findMany.mockResolvedValue([link()]);
    mockPrisma.workspaceAccess.findFirst.mockResolvedValue(null);

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, plainUser);

    expect(result).toEqual({ ok: false, reason: "forbidden" });
  });

  it("linked-project OWNER (project.createdBy) → allowed without a workspaceAccess row", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(widgetRow);
    mockIsAdmin.mockReturnValue(false);
    mockPrisma.widgetWorkspace.findMany.mockResolvedValue([
      link({ project: { createdBy: USER_ID } }),
    ]);

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, plainUser);

    expect(result).toEqual({ ok: true, widget: widgetRow });
    expect(mockPrisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
  });

  it("widget with ZERO linked workspaces → forbidden for non-admins", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(widgetRow);
    mockIsAdmin.mockReturnValue(false);
    mockPrisma.widgetWorkspace.findMany.mockResolvedValue([]);

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, plainUser);

    expect(result).toEqual({ ok: false, reason: "forbidden" });
  });

  it("second linked workspace grants after the first denies (multi-link walk)", async () => {
    mockPrisma.widget.findFirst.mockResolvedValue(widgetRow);
    mockIsAdmin.mockReturnValue(false);
    mockPrisma.widgetWorkspace.findMany.mockResolvedValue([
      link(), // ws-1: not the project owner, no access row
      link({ project: { createdBy: USER_ID } }), // ws-2: project owner
    ]);
    mockPrisma.workspaceAccess.findFirst.mockResolvedValue(null);

    const result = await assertWidgetLeadAccess(WIDGET_ID, USER_ID, plainUser);

    expect(result).toEqual({ ok: true, widget: widgetRow });
  });
});