// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for the shared access module (Phase 274, D-04/D-07/D-10).
 *
 * Covers:
 *  - ADMIN_PRIVACY_MODE parsing: full/explicit/none, empty sentinel → silent
 *    explicit, unknown/missing/thrown → explicit + warn
 *  - resolveAccessContext: admin bypass only in full; DB-loaded service-account path
 *  - resolveChatWorkspaceRole/canAccessWorkspace: skipAdminBypass driven by mode
 *  - canAccessChat: workspace role, creator scope (incl. agency), soft-deleted,
 *    wrong workspace, service-account self-scope, NULL-createdBy denial
 *  - chatAccessWhere: role branch vs creator branch (admin terminal literal)
 *  - assertDocumentAccess: creator/WorkspaceAccess/ProjectAccess parity,
 *    minWorkspaceRole grading, includeChunks, full-mode admin bypass
 *  - documentAccessWhere: OR arms and full bypass
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: <T extends object>(where: T): T => where,
  };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../middleware/rbac", () => ({
  resolveWorkspaceRole: jest.fn(),
}));

import type { AdminPrivacyMode } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getSetting } from "../services/systemConfigService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import {
  readAdminPrivacyMode,
  resolveAccessContext,
  resolveChatWorkspaceRole,
  canAccessWorkspace,
  canAccessChat,
  chatAccessWhere,
  assertDocumentAccess,
  documentAccessWhere,
  type AccessContext,
} from "../services/accessService";

const USER_ID = "user-1";
const ADMIN_ID = "admin-1";
const SERVICE_ACCOUNT_ID = "svc-1";
const SUB_USER_ID = "sub-1";
const WORKSPACE_ID = "ws-1";
const PROJECT_ID = "proj-1";

const adminUser = {
  id: ADMIN_ID,
  roles: [{ role: { permissions: [{ permissionName: "admin:settings" }] } }],
};
const regularUser = {
  id: USER_ID,
  roles: [
    {
      role: {
        permissions: [
          { permissionName: "chat:write" },
          { permissionName: "document:read" },
        ],
      },
    },
  ],
};
const serviceAccountUser = {
  id: SERVICE_ACCOUNT_ID,
  username: "widget-service",
  roles: [],
};

const mockedGetSetting = getSetting as jest.Mock;
const mockedResolveRole = resolveWorkspaceRole as jest.Mock;

function setMode(value: string): void {
  mockedGetSetting.mockResolvedValue({
    key: "ADMIN_PRIVACY_MODE",
    value,
    readOnly: false,
  });
}

async function ctxFor(
  mode: AdminPrivacyMode,
  userId: string,
  user: unknown,
): Promise<AccessContext> {
  setMode(mode);
  return resolveAccessContext({ userId, user, organizationId: "org-1" });
}

function regularCtx(mode: AdminPrivacyMode = "explicit"): Promise<AccessContext> {
  return ctxFor(mode, USER_ID, regularUser);
}

function adminCtx(mode: AdminPrivacyMode = "full"): Promise<AccessContext> {
  return ctxFor(mode, ADMIN_ID, adminUser);
}

async function serviceCtx(mode: AdminPrivacyMode = "explicit"): Promise<AccessContext> {
  setMode(mode);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(serviceAccountUser);
  return resolveAccessContext({ userId: SERVICE_ACCOUNT_ID, organizationId: "org-1" });
}

beforeEach(() => {
  jest.clearAllMocks();
  setMode("explicit");
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.document.findFirst as jest.Mock).mockResolvedValue(undefined);
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
  mockedResolveRole.mockResolvedValue(null);
});

describe("readAdminPrivacyMode", () => {
  it.each<[string, AdminPrivacyMode]>([
    ["full", "full"],
    ["explicit", "explicit"],
    ["none", "none"],
  ])("parses valid %s", async (value, expected) => {
    setMode(value);
    await expect(readAdminPrivacyMode("org-1")).resolves.toBe(expected);
    expect(getSetting).toHaveBeenCalledWith("ADMIN_PRIVACY_MODE", "org-1");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("fails closed to explicit on the empty sentinel without warning", async () => {
    setMode("");
    await expect(readAdminPrivacyMode()).resolves.toBe("explicit");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("fails closed to explicit on an unknown value and warns", async () => {
    setMode("banana");
    await expect(readAdminPrivacyMode()).resolves.toBe("explicit");
    expect(logger.warn).toHaveBeenCalled();
  });

  it("fails closed when getSetting throws and warns", async () => {
    mockedGetSetting.mockRejectedValue(new Error("config unreadable"));
    await expect(readAdminPrivacyMode("org-1")).resolves.toBe("explicit");
    expect(logger.warn).toHaveBeenCalled();
  });

  it("fails closed when getSetting returns an undefined entry", async () => {
    mockedGetSetting.mockResolvedValue(undefined);
    await expect(readAdminPrivacyMode()).resolves.toBe("explicit");
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe("resolveAccessContext", () => {
  it("full-mode admin gets bypassAdmin true and the terminal admin scope", async () => {
    const ctx = await adminCtx("full");
    expect(ctx.mode).toBe("full");
    expect(ctx.isAdmin).toBe(true);
    expect(ctx.bypassAdmin).toBe(true);
    expect(ctx.isServiceAccount).toBe(false);
    expect(ctx.scope).toEqual({ visibleUserIds: null });
  });

  it.each<AdminPrivacyMode>(["explicit", "none"])(
    "%s-mode admin does not bypass grants",
    async (mode) => {
      const ctx = await adminCtx(mode);
      expect(ctx.mode).toBe(mode);
      expect(ctx.isAdmin).toBe(true);
      expect(ctx.bypassAdmin).toBe(false);
    },
  );

  it("non-admin never gets bypassAdmin, even in full mode", async () => {
    const ctx = await regularCtx("full");
    expect(ctx.mode).toBe("full");
    expect(ctx.isAdmin).toBe(false);
    expect(ctx.bypassAdmin).toBe(false);
  });

  it("loads the DB user row when actor.user is absent (service-account path)", async () => {
    const ctx = await serviceCtx("full");
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: SERVICE_ACCOUNT_ID },
      select: {
        username: true,
        email: true,
        roles: {
          select: {
            role: {
              select: {
                permissions: { select: { permissionName: true } },
              },
            },
          },
        },
        permissionOverrides: { select: { permissionName: true } },
      },
    });
    expect(ctx.isAdmin).toBe(false);
    expect(ctx.bypassAdmin).toBe(false);
    expect(ctx.isServiceAccount).toBe(true);
    expect(ctx.scope.visibleUserIds).toEqual([SERVICE_ACCOUNT_ID]);
  });

  it("DB-loaded admin resolves isAdmin true and bypassAdmin only in full", async () => {
    setMode("full");
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const fullCtx = await resolveAccessContext({ userId: ADMIN_ID });
    expect(fullCtx.isAdmin).toBe(true);
    expect(fullCtx.bypassAdmin).toBe(true);

    setMode("explicit");
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const explicitCtx = await resolveAccessContext({ userId: ADMIN_ID });
    expect(explicitCtx.isAdmin).toBe(true);
    expect(explicitCtx.bypassAdmin).toBe(false);
  });

  it("non-admin scope includes sponsored sub-users (agency visibleSet)", async () => {
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: SUB_USER_ID },
    ]);
    const ctx = await regularCtx("explicit");
    expect(ctx.scope.visibleUserIds).toEqual([USER_ID, SUB_USER_ID]);
  });
});

describe("resolveChatWorkspaceRole", () => {
  it("passes skipAdminBypass false for a full-mode admin", async () => {
    const ctx = await adminCtx("full");
    mockedResolveRole.mockResolvedValue("admin");
    await expect(resolveChatWorkspaceRole(ctx, WORKSPACE_ID)).resolves.toBe("admin");
    expect(mockedResolveRole).toHaveBeenCalledWith(
      ADMIN_ID,
      WORKSPACE_ID,
      ctx.actor.user,
      { skipAdminBypass: false },
    );
  });

  it.each<AdminPrivacyMode>(["explicit", "none"])(
    "passes skipAdminBypass true for a %s-mode admin",
    async (mode) => {
      const ctx = await adminCtx(mode);
      mockedResolveRole.mockResolvedValue(null);
      await expect(resolveChatWorkspaceRole(ctx, WORKSPACE_ID)).resolves.toBeNull();
      expect(mockedResolveRole).toHaveBeenCalledWith(
        ADMIN_ID,
        WORKSPACE_ID,
        ctx.actor.user,
        { skipAdminBypass: true },
      );
    },
  );

  it("passes skipAdminBypass true for a non-admin even in full mode", async () => {
    const ctx = await regularCtx("full");
    mockedResolveRole.mockResolvedValue(null);
    await expect(resolveChatWorkspaceRole(ctx, WORKSPACE_ID)).resolves.toBeNull();
    expect(mockedResolveRole).toHaveBeenCalledWith(
      USER_ID,
      WORKSPACE_ID,
      ctx.actor.user,
      { skipAdminBypass: true },
    );
  });
});

describe("canAccessWorkspace", () => {
  it("returns false when the role resolves null", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue(null);
    await expect(canAccessWorkspace(ctx, WORKSPACE_ID)).resolves.toBe(false);
  });

  it("default viewer accepts any resolved role", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue("viewer");
    await expect(canAccessWorkspace(ctx, WORKSPACE_ID)).resolves.toBe(true);
  });

  it("editor requires owner/editor/admin", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValueOnce("viewer");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "editor" }),
    ).resolves.toBe(false);

    mockedResolveRole.mockResolvedValueOnce("editor");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "editor" }),
    ).resolves.toBe(true);

    mockedResolveRole.mockResolvedValueOnce("owner");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "editor" }),
    ).resolves.toBe(true);
  });

  it("owner requires owner/admin", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValueOnce("editor");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "owner" }),
    ).resolves.toBe(false);

    mockedResolveRole.mockResolvedValueOnce("owner");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "owner" }),
    ).resolves.toBe(true);

    mockedResolveRole.mockResolvedValueOnce("admin");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "owner" }),
    ).resolves.toBe(true);
  });

  it("adminBypass false forces skipAdminBypass true even for a full-mode admin", async () => {
    const ctx = await adminCtx("full");
    mockedResolveRole.mockResolvedValue(null);
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { adminBypass: false }),
    ).resolves.toBe(false);
    expect(mockedResolveRole).toHaveBeenCalledWith(
      ADMIN_ID,
      WORKSPACE_ID,
      ctx.actor.user,
      { skipAdminBypass: true },
    );
  });

  it("explicit-mode admin is denied without a grant and accepted with one", async () => {
    const ctx = await adminCtx("explicit");
    mockedResolveRole.mockResolvedValueOnce(null);
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "editor" }),
    ).resolves.toBe(false);

    mockedResolveRole.mockResolvedValueOnce("owner");
    await expect(
      canAccessWorkspace(ctx, WORKSPACE_ID, { minRole: "editor" }),
    ).resolves.toBe(true);
  });
});

describe("canAccessChat", () => {
  const baseChat = {
    id: "chat-1",
    workspaceId: WORKSPACE_ID,
    createdBy: "other-user",
    deletedAt: null,
  };

  it("grants access via workspace role", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue("viewer");
    await expect(canAccessChat(ctx, baseChat, WORKSPACE_ID)).resolves.toBe(true);
  });

  it("denies when there is no role and the creator is outside scope", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue(null);
    await expect(canAccessChat(ctx, baseChat, WORKSPACE_ID)).resolves.toBe(false);
  });

  it("grants access via creator branch including agency visibleSet", async () => {
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: SUB_USER_ID },
    ]);
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue(null);
    await expect(
      canAccessChat(ctx, { ...baseChat, createdBy: SUB_USER_ID }, WORKSPACE_ID),
    ).resolves.toBe(true);
  });

  it("grants the service account access to its own chat (self scope)", async () => {
    const ctx = await serviceCtx("explicit");
    mockedResolveRole.mockResolvedValue(null);
    await expect(
      canAccessChat(
        ctx,
        { ...baseChat, createdBy: SERVICE_ACCOUNT_ID },
        WORKSPACE_ID,
      ),
    ).resolves.toBe(true);
  });

  it("denies a NULL-createdBy chat to a role-less service account (D-02 residual gap)", async () => {
    const ctx = await serviceCtx("explicit");
    mockedResolveRole.mockResolvedValue(null);
    await expect(
      canAccessChat(ctx, { ...baseChat, createdBy: null }, WORKSPACE_ID),
    ).resolves.toBe(false);
  });

  it("denies a soft-deleted chat even when a role would grant it", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue("admin");
    await expect(
      canAccessChat(
        ctx,
        { ...baseChat, deletedAt: new Date("2026-01-01T00:00:00Z") },
        WORKSPACE_ID,
      ),
    ).resolves.toBe(false);
  });

  it("denies a chat belonging to a different workspace", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue("admin");
    await expect(
      canAccessChat(ctx, { ...baseChat, workspaceId: "ws-other" }, WORKSPACE_ID),
    ).resolves.toBe(false);
  });

  it("denies an absent chat", async () => {
    const ctx = await regularCtx();
    await expect(canAccessChat(ctx, null, WORKSPACE_ID)).resolves.toBe(false);
    await expect(canAccessChat(ctx, undefined, WORKSPACE_ID)).resolves.toBe(false);
  });
});

describe("chatAccessWhere", () => {
  it("returns the workspace + soft-delete filter when a role resolves", async () => {
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue("viewer");
    await expect(chatAccessWhere(ctx, WORKSPACE_ID)).resolves.toEqual({
      workspaceId: WORKSPACE_ID,
      deletedAt: null,
    });
  });

  it("uses the creatorArm literal for an admin terminal scope", async () => {
    const ctx = await adminCtx("full");
    mockedResolveRole.mockResolvedValue(null);
    await expect(chatAccessWhere(ctx, WORKSPACE_ID)).resolves.toEqual({
      workspaceId: WORKSPACE_ID,
      deletedAt: null,
      createdBy: ADMIN_ID,
    });
  });

  it("uses the visibleSet in-array for a non-admin creator branch", async () => {
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: SUB_USER_ID },
    ]);
    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue(null);
    await expect(chatAccessWhere(ctx, WORKSPACE_ID)).resolves.toEqual({
      workspaceId: WORKSPACE_ID,
      deletedAt: null,
      createdBy: { in: [USER_ID, SUB_USER_ID] },
    });
  });
});

describe("assertDocumentAccess", () => {
  const doc = {
    id: "doc-1",
    workspaceId: WORKSPACE_ID,
    name: "doc",
    deletedAt: null,
    workspace: {
      id: WORKSPACE_ID,
      projectId: PROJECT_ID,
      project: { id: PROJECT_ID, createdBy: USER_ID },
    },
  };

  it("returns null when the document is absent", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(null);
    await expect(assertDocumentAccess(ctx, "missing")).resolves.toBeNull();
    expect(prisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
  });

  it("full-mode admin bypasses the grant checks", async () => {
    const ctx = await adminCtx("full");
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(foreignDoc);
    expect(prisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
    expect(prisma.projectAccess.findFirst).not.toHaveBeenCalled();
  });

  it("grants access via creator scope", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(doc);
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(doc);
    expect(prisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
  });

  it("grants access via a WorkspaceAccess grant", async () => {
    const ctx = await regularCtx();
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({ role: "viewer" });
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(foreignDoc);
    expect(prisma.workspaceAccess.findFirst).toHaveBeenCalledWith({
      where: { userId: USER_ID, workspaceId: WORKSPACE_ID },
    });
  });

  it("grants access via a ProjectAccess grant", async () => {
    const ctx = await regularCtx();
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue({ projectId: PROJECT_ID });
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(foreignDoc);
    expect(prisma.projectAccess.findFirst).toHaveBeenCalledWith({
      where: { userId: USER_ID, projectId: PROJECT_ID },
    });
  });

  it("minWorkspaceRole editor filters the grant role and denies a viewer grant", async () => {
    const ctx = await regularCtx();
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(
      assertDocumentAccess(ctx, "doc-1", { minWorkspaceRole: "editor" }),
    ).resolves.toBeNull();
    expect(prisma.workspaceAccess.findFirst).toHaveBeenCalledWith({
      where: {
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        role: { in: ["owner", "editor"] },
      },
    });
  });

  it("minWorkspaceRole editor accepts an owner/editor grant", async () => {
    const ctx = await regularCtx();
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({ role: "editor" });
    await expect(
      assertDocumentAccess(ctx, "doc-1", { minWorkspaceRole: "editor" }),
    ).resolves.toEqual(foreignDoc);
  });

  it("minWorkspaceRole owner filters the grant role to owner", async () => {
    const ctx = await regularCtx();
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(
      assertDocumentAccess(ctx, "doc-1", { minWorkspaceRole: "owner" }),
    ).resolves.toBeNull();
    expect(prisma.workspaceAccess.findFirst).toHaveBeenCalledWith({
      where: { userId: USER_ID, workspaceId: WORKSPACE_ID, role: "owner" },
    });
  });

  it("includeChunks requests chunks in the lookup", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...doc,
      chunks: [],
    });
    await assertDocumentAccess(ctx, "doc-1", { includeChunks: true });
    expect(prisma.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          workspace: { include: { project: true } },
          chunks: true,
        },
      }),
    );
  });

  it("explicit-mode admin without grants is denied", async () => {
    const ctx = await adminCtx("explicit");
    const foreignDoc = {
      ...doc,
      workspace: {
        ...doc.workspace,
        project: { id: PROJECT_ID, createdBy: "someone-else" },
      },
    };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });
});

describe("Phase 278 — document role ACL (assertDocumentAccess)", () => {
  const foreignDoc = {
    id: "doc-1",
    workspaceId: WORKSPACE_ID,
    name: "doc",
    deletedAt: null,
    aclMode: "workspace",
    workspace: {
      id: WORKSPACE_ID,
      projectId: PROJECT_ID,
      project: { id: PROJECT_ID, createdBy: "someone-else" },
    },
  };
  const rolesDoc = { ...foreignDoc, aclMode: "roles" };

  async function grantWorkspace() {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      role: "viewer",
    });
  }

  it("workspace mode ignores ACL rows and allows an existing grant", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(foreignDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "owner" }]);

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(foreignDoc);
    expect(prisma.documentRoleAccess.findMany).not.toHaveBeenCalled();
  });

  it("roles mode with zero ACL rows fails closed for a granted non-creator", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
    mockedResolveRole.mockResolvedValue("owner");

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });

  it("roles + viewer row admits viewer, editor and owner", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "viewer" }]);

    for (const role of ["viewer", "editor", "owner"] as const) {
      const ctx = await regularCtx();
      mockedResolveRole.mockResolvedValue(role);
      await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(rolesDoc);
    }
  });

  it("roles + editor row admits editor/owner and denies viewer", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "editor" }]);

    const ctx = await regularCtx();
    mockedResolveRole.mockResolvedValue("viewer");
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();

    for (const role of ["editor", "owner"] as const) {
      mockedResolveRole.mockResolvedValue(role);
      await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(rolesDoc);
    }
  });

  it("roles + owner row admits owner only", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "owner" }]);

    const ctx = await regularCtx();
    for (const role of ["viewer", "editor"] as const) {
      mockedResolveRole.mockResolvedValue(role);
      await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
    }
    mockedResolveRole.mockResolvedValue("owner");
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(rolesDoc);
  });

  it("ProjectAccess behaves as editor for ACL rank matching", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue({ projectId: PROJECT_ID });
    mockedResolveRole.mockResolvedValue("editor");
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "editor" }]);

    const ctx = await regularCtx();
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(rolesDoc);

    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "owner" }]);
    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });

  it("creator is allowed even with an empty roles ACL", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...rolesDoc,
      workspace: {
        ...rolesDoc.workspace,
        project: { id: PROJECT_ID, createdBy: USER_ID },
      },
    });
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeTruthy();
    expect(mockedResolveRole).not.toHaveBeenCalled();
  });

  it("full-mode admin bypasses the ACL even with empty roles", async () => {
    const ctx = await adminCtx("full");
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(rolesDoc);
    expect(prisma.workspaceAccess.findFirst).not.toHaveBeenCalled();
    expect(prisma.documentRoleAccess.findMany).not.toHaveBeenCalled();
  });

  it("explicit-mode admin with a workspace viewer grant is filtered by the ACL like any grantee", async () => {
    const ctx = await adminCtx("explicit");
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      role: "viewer",
    });
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "editor" }]);
    mockedResolveRole.mockResolvedValue("viewer");

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
    expect(mockedResolveRole).toHaveBeenCalledWith(ADMIN_ID, WORKSPACE_ID, ctx.actor.user, {
      skipAdminBypass: true,
    });
  });

  it("a null effective role denies even when a matching ACL row exists", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "viewer" }]);
    mockedResolveRole.mockResolvedValue(null);

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });

  it.each(["admin", "bogus", "Viewer"])(
    "ignores an unknown persisted ACL row role (%s)",
    async (role) => {
      const ctx = await regularCtx();
      (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
      await grantWorkspace();
      (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role }]);
      mockedResolveRole.mockResolvedValue("owner");

      await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
    },
  );

  it("denies an admin-typed effective role in the ACL check (admin is not an ACL role)", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "viewer" }]);
    mockedResolveRole.mockResolvedValue("admin");

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });

  it("dual-grant WorkspaceAccess viewer + ProjectAccess is denied an editor-row ACL document", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({ role: "viewer" });
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue({ projectId: PROJECT_ID });
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "editor" }]);
    // resolveWorkspaceRole: WorkspaceAccess row shadows ProjectAccess → viewer.
    mockedResolveRole.mockResolvedValue("viewer");

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });

  it("dual-grant WorkspaceAccess editor + ProjectAccess is allowed an editor-row ACL document", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({ role: "editor" });
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue({ projectId: PROJECT_ID });
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "editor" }]);
    mockedResolveRole.mockResolvedValue("editor");

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toEqual(rolesDoc);
  });

  it("soft-deleted workspace denies even with a present grant and viewer ACL row", async () => {
    const ctx = await regularCtx();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(rolesDoc);
    await grantWorkspace();
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "viewer" }]);
    // resolveWorkspaceRole scopes soft-deleted workspaces out → null.
    mockedResolveRole.mockResolvedValue(null);

    await expect(assertDocumentAccess(ctx, "doc-1")).resolves.toBeNull();
  });
});

describe("documentAccessWhere", () => {
  it("full-mode admin bypasses the OR arms", async () => {
    const ctx = await adminCtx("full");
    expect(documentAccessWhere(ctx)).toEqual({ deletedAt: null });
  });

  it("non-admin gets the three OR arms with the visibleSet creator arm", async () => {
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([
      { subUserId: SUB_USER_ID },
    ]);
    const ctx = await regularCtx();
    expect(documentAccessWhere(ctx)).toEqual({
      deletedAt: null,
      OR: [
        { workspace: { project: { createdBy: { in: [USER_ID, SUB_USER_ID] } } } },
        { workspace: { accessGrants: { some: { userId: USER_ID } } } },
        { workspace: { project: { accessGrants: { some: { userId: USER_ID } } } } },
      ],
    });
  });

  it("explicit-mode admin gets the OR arms with the terminal literal creator arm", async () => {
    const ctx = await adminCtx("explicit");
    expect(documentAccessWhere(ctx)).toEqual({
      deletedAt: null,
      OR: [
        { workspace: { project: { createdBy: ADMIN_ID } } },
        { workspace: { accessGrants: { some: { userId: ADMIN_ID } } } },
        { workspace: { project: { accessGrants: { some: { userId: ADMIN_ID } } } } },
      ],
    });
  });
});
