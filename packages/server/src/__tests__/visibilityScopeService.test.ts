// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 213 (VIS-07, D-05/D-06) — visibilityScopeService unit matrix.
 *
 * The service is the ONE shared primitive (D-05): admin → null sentinel
 * without a query; everyone else → ONE UserSponsorship findMany projected
 * to IDs, self always element 0 (depth-1 by construction, DELEG-01).
 *
 * Pins:
 * 1. admin short-circuits BEFORE prisma — userSponsorship.findMany NOT called
 * 2. sponsor arg pin: where { sponsorId, deletedAt: null } + select
 *    { subUserId: true } — NO disabledAt in the where (disabled-stay pin,
 *    206 D-05)
 * 3. zero rows → [actorId] (self-only floor)
 * 4. permissionOverrides do NOT flip isAdmin (overrides ≠ admin:settings)
 * 5. self-inclusion: actorId is element 0 of every non-null set
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => {
    const prisma: Record<string, any> = {
      userSponsorship: {
        findMany: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
    };
    return prisma;
  };
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});

import prisma from "../utils/prisma";
import { getVisibilityScope, loadVisibilityScope } from "../services/visibilityScopeService";

const p = prisma as unknown as Record<string, any>;

// Fixtures replicate the getEffectivePermissions payload shape
// (utils/auth.ts:41-79): roles[].role.permissions[] + optional
// permissionOverrides[].
const adminFixture = {
  id: "user-admin-1",
  roles: [
    {
      role: {
        name: "admin",
        isDefault: true,
        permissions: [{ permissionName: "admin:settings" }],
      },
    },
  ],
};

const sponsorFixture = {
  id: "user-sponsor-1",
  roles: [
    {
      role: {
        name: "Web Agency",
        isDefault: false,
        permissions: [{ permissionName: "agency:users:manage" }, { permissionName: "chat:write" }],
      },
    },
  ],
};

const overrideFixture = {
  id: "user-override-1",
  roles: [
    {
      role: {
        name: "user",
        isDefault: true,
        permissions: [{ permissionName: "chat:write" }],
      },
    },
  ],
  // Delegated grant via UserPermissionOverride (206 D-09) — NOT admin:settings,
  // so the admin arm must NOT fire.
  permissionOverrides: [{ permissionName: "eventlog:read" }],
};

const plainFixture = {
  id: "user-plain-1",
  roles: [
    {
      role: {
        name: "user",
        isDefault: true,
        permissions: [{ permissionName: "chat:read" }],
      },
    },
  ],
};

beforeEach(() => {
  jest.resetAllMocks();
});

describe("getVisibilityScope (Phase 213 D-05/D-06)", () => {
  it("admin resolves { visibleUserIds: null } WITHOUT touching prisma (terminal arm first)", async () => {
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);

    const scope = await getVisibilityScope("user-admin-1", adminFixture);

    expect(scope).toEqual({ visibleUserIds: null });
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("sponsor resolves [self, ...subUserIds] with the exact sponsorship arg pin (no disabledAt — disabled-stay, 206 D-05)", async () => {
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: "sub-user-1" },
      { subUserId: "sub-user-2" },
    ]);

    const scope = await getVisibilityScope("user-sponsor-1", sponsorFixture);

    expect(scope).toEqual({ visibleUserIds: ["user-sponsor-1", "sub-user-1", "sub-user-2"] });
    // ARG PIN: the listSubUsers where-clause projected to IDs — deletedAt:
    // null drops tombstones; the where carries NO disabledAt filter (206 D-05
    // pause semantics: disabled sub-users STAY in the visibleSet).
    expect(p.userSponsorship.findMany).toHaveBeenCalledWith({
      where: { sponsorId: "user-sponsor-1", deletedAt: null },
      select: { subUserId: true },
    });
    const callArg = (p.userSponsorship.findMany as jest.Mock).mock.calls[0][0];
    expect(JSON.stringify(callArg)).not.toContain("disabledAt");
  });

  it("sponsor with zero sponsorship rows resolves self-only [actorId] (self-only floor)", async () => {
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);

    const scope = await getVisibilityScope("user-sponsor-1", sponsorFixture);

    expect(scope).toEqual({ visibleUserIds: ["user-sponsor-1"] });
  });

  it("a delegated permissionOverride does NOT flip isAdmin — non-admin resolves the sponsorship arm (206 D-09 pin)", async () => {
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([{ subUserId: "sub-1" }]);

    const scope = await getVisibilityScope("user-override-1", overrideFixture);

    // Overrides carry eventlog:read, not admin:settings → NOT admin → the
    // sponsorship arm ran (admin would have returned null WITHOUT a query).
    expect(scope).toEqual({ visibleUserIds: ["user-override-1", "sub-1"] });
    expect(p.userSponsorship.findMany).toHaveBeenCalledTimes(1);
  });

  it("self-inclusion pin: actorId is element 0 of every non-null visibleSet", async () => {
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: "sub-1" },
      { subUserId: "sub-2" },
    ]);

    const sponsorScope = await getVisibilityScope("user-sponsor-1", sponsorFixture);
    expect(sponsorScope.visibleUserIds![0]).toBe("user-sponsor-1");

    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    const plainScope = await getVisibilityScope("user-plain-1", plainFixture);
    expect(plainScope.visibleUserIds![0]).toBe("user-plain-1");
  });
});

describe("loadVisibilityScope (CR-01 helper)", () => {
  it("admin roles payload resolves { visibleUserIds: null } without userSponsorship query", async () => {
    (p.user.findUnique as jest.Mock).mockResolvedValue(adminFixture);

    const scope = await loadVisibilityScope("user-admin-1");

    expect(scope).toEqual({ visibleUserIds: null });
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("plain roles payload resolves [actorId, ...subIds] from userSponsorship.findMany", async () => {
    (p.user.findUnique as jest.Mock).mockResolvedValue(plainFixture);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: "sub-user-1" },
      { subUserId: "sub-user-2" },
    ]);

    const scope = await loadVisibilityScope("user-plain-1");

    expect(scope).toEqual({ visibleUserIds: ["user-plain-1", "sub-user-1", "sub-user-2"] });
    expect(p.userSponsorship.findMany).toHaveBeenCalledWith({
      where: { sponsorId: "user-plain-1", deletedAt: null },
      select: { subUserId: true },
    });
  });

  it("null user payload resolves self-only [actorId]", async () => {
    (p.user.findUnique as jest.Mock).mockResolvedValue(null);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);

    const scope = await loadVisibilityScope("user-missing-1");

    expect(scope).toEqual({ visibleUserIds: ["user-missing-1"] });
  });
});