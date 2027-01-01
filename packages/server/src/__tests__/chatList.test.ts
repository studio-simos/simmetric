// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 199 (199-04, ECCO-05 §7.9-1 / D-10) — chat-list connector-platform
 * badge unit pins. Wave 0 gap from 199-VALIDATION.md.
 *
 * Postgres-free (prisma mocked per the chatRetention.route.test.ts minimal-app
 * convention): supertest against a minimal Express app mounting ONLY the
 * chatList router with mocked middleware, so the D-10 include extension +
 * nullable connectorPlatform mapping are pinned at the route surface.
 *
 * Phase 274 (plan 04) — shared access adoption pins:
 *  - GET /chats uses chatAccessWhere and preserves the non-enumerating
 *    `{ error: "Workspace not found" }` 404 for a caller with no workspace
 *    role and no creator-scoped chats;
 *  - GET /chats/:chatId/messages answers one byte-identical 404
 *    chat_not_found for absent and inaccessible chats;
 *  - attached-document names are filtered through documentAccessWhere.
 *
 * Pins:
 *  (a) a chat WITH one connectorSession (connector platform "discord")
 *      serializes connectorPlatform === "discord";
 *  (b) a chat with NO connectorSessions serializes connectorPlatform === null
 *      (remaining fields ride unchanged — isPinned/messageCount);
 *  (c) the findMany call carries the extended include (the D-10 join shape
 *      pinned at the call surface);
 *  (d) a "telegram" connector chat serializes "telegram" (the map's other
 *      live platform);
 *  (e) a session row whose connector lost its FK (connector null — the
 *      schema's onDelete: Cascade removes the session with the connector, so
 *      a null connector is a defensive-only shape) serializes null, not a
 *      crash.
 */

import "./helpers/setupEnv";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    workspace: {
      findFirst: jest.fn(),
    },
    workspaceAccess: {
      findFirst: jest.fn(),
    },
    projectAccess: {
      findFirst: jest.fn(),
    },
    userSponsorship: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    user: {
      findUnique: jest.fn(),
    },
    chat: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    chatMessage: {
      findMany: jest.fn(),
    },
    document: {
      findMany: jest.fn(),
    },
  },
  withSoftDelete: (where: unknown) => where,
}));
const mockPrisma = require("../utils/prisma").default;

jest.mock("../middleware/auth", () => ({
  authMiddleware: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock("../middleware/rbac", () => ({
  requireWorkspaceAccess: (_req: Request, _res: Response, next: NextFunction) => next(),
  // accessService imports resolveWorkspaceRole from this module — the mock
  // must export it or the named import resolves undefined.
  resolveWorkspaceRole: jest.fn(),
}));
const mockResolveWorkspaceRole = require("../middleware/rbac").resolveWorkspaceRole as jest.Mock;

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn().mockResolvedValue({ value: "explicit" }),
}));
const mockGetSetting = require("../services/systemConfigService").getSetting as jest.Mock;

function aclRoleArms(userId: string) {
  return [
    {
      roleAccess: { some: { role: "viewer" } },
      workspace: {
        deletedAt: null,
        OR: [
          {
            accessGrants: {
              some: { userId, role: { in: ["owner", "editor", "viewer"] } },
            },
          },
          {
            accessGrants: { none: { userId } },
            project: { accessGrants: { some: { userId } } },
          },
        ],
      },
    },
    {
      roleAccess: { some: { role: "editor" } },
      workspace: {
        deletedAt: null,
        OR: [
          {
            accessGrants: { some: { userId, role: { in: ["owner", "editor"] } } },
          },
          {
            accessGrants: { none: { userId } },
            project: { accessGrants: { some: { userId } } },
          },
        ],
      },
    },
    {
      roleAccess: { some: { role: "owner" } },
      workspace: {
        deletedAt: null,
        accessGrants: { some: { userId, role: "owner" } },
      },
    },
  ];
}

function documentAccessWhereLiteral(
  userId: string,
  creator: string | { in: string[] },
) {
  return {
    deletedAt: null,
    OR: [
      { workspace: { project: { createdBy: creator } } },
      {
        AND: [
          { aclMode: { not: "roles" } },
          {
            OR: [
              { workspace: { accessGrants: { some: { userId } } } },
              { workspace: { project: { accessGrants: { some: { userId } } } } },
            ],
          },
        ],
      },
      { AND: [{ aclMode: "roles" }, { OR: aclRoleArms(userId) }] },
    ],
  };
}

function matchChatListWorkspaceWhere(ws: any, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchChatListWorkspaceWhere(ws, m))) return false;
  if (where.deletedAt === null && ws.deletedAt !== null) return false;
  if (where.accessGrants?.some) {
    const some = where.accessGrants.some;
    const ok = (ws.accessGrants ?? []).some((g: any) => {
      if (g.userId !== some.userId) return false;
      if (some.role === undefined) return true;
      if (typeof some.role === "string") return g.role === some.role;
      if (Array.isArray(some.role.in)) return some.role.in.includes(g.role);
      return false;
    });
    if (!ok) return false;
  }
  if (where.accessGrants?.none) {
    if ((ws.accessGrants ?? []).some((g: any) => g.userId === where.accessGrants.none.userId)) {
      return false;
    }
  }
  if (where.project?.createdBy !== undefined) {
    const cb = where.project.createdBy;
    if (typeof cb === "string") {
      if (ws.project.createdBy !== cb) return false;
    } else if (cb && Array.isArray(cb.in)) {
      if (!cb.in.includes(ws.project.createdBy)) return false;
    } else {
      return false;
    }
  }
  if (where.project?.accessGrants?.some) {
    const some = where.project.accessGrants.some;
    if (!(ws.project.accessGrants ?? []).some((g: any) => g.userId === some.userId)) {
      return false;
    }
  }
  if (where.OR && !where.OR.some((arm: any) => matchChatListWorkspaceWhere(ws, arm))) return false;
  return true;
}

function matchChatListDocumentWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchChatListDocumentWhere(row, m))) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId) return false;
  if (where.id !== undefined) {
    if (typeof where.id === "string") {
      if (row.id !== where.id) return false;
    } else if (Array.isArray(where.id.in)) {
      if (!where.id.in.includes(row.id)) return false;
    }
  }
  if (where.aclMode !== undefined) {
    if (typeof where.aclMode === "string") {
      if (row.aclMode !== where.aclMode) return false;
    } else if (where.aclMode.not !== undefined && row.aclMode === where.aclMode.not) {
      return false;
    }
  }
  if (where.roleAccess?.some?.role !== undefined) {
    if (!(row.roleAccess ?? []).some((r: any) => r.role === where.roleAccess.some.role)) {
      return false;
    }
  }
  if (where.workspace !== undefined && !matchChatListWorkspaceWhere(row.workspace, where.workspace)) {
    return false;
  }
  if (where.OR && !where.OR.some((arm: any) => matchChatListDocumentWhere(row, arm))) return false;
  return true;
}

import chatListRoutes from "../routes/chatList";
import { decodeCursor, encodeCursor } from "../utils/httpError";

const WS_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const USER_ID = "user-199-04";
const ADMIN_USER = {
  id: USER_ID,
  roles: [
    {
      role: {
        name: "admin",
        permissions: [{ permissionName: "admin:settings" }],
      },
    },
  ],
};
const PLAIN_USER = { id: USER_ID, roles: [] };

let workspaceRole: string | null = "editor";

function buildApp(user: Record<string, unknown> = PLAIN_USER) {
  const app = express();
  app.use(express.json());
  // The route reads req.userId!/req.user/req.organizationId — seed them the
  // way authMiddleware/tenantContextMiddleware would.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { userId: string }).userId = USER_ID;
    (req as unknown as { user: unknown }).user = user;
    (req as unknown as { organizationId: string }).organizationId = "org-1";
    next();
  });
  app.use("/api/workspaces", chatListRoutes);
  return app;
}

const baseChat = {
  id: "chat-1",
  name: "Support chat",
  workspaceId: WS_ID,
  updatedAt: new Date("2026-09-23T09:00:00Z"),
  createdAt: new Date("2026-09-23T08:00:00Z"),
  _count: { messages: 3 },
  pins: [],
};

const accessibleChatRow = {
  id: "chat-1",
  workspaceId: WS_ID,
  createdBy: USER_ID,
  deletedAt: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  workspaceRole = "editor";
  // Mirror the real resolveWorkspaceRole privacy-aware admin tier: admin
  // bypass applies only when skipAdminBypass is not set.
  mockResolveWorkspaceRole.mockImplementation(
    async (
      userId: string,
      workspaceId: string,
      user: unknown,
      opts?: { skipAdminBypass?: boolean },
    ) => {
      const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
        ?.roles;
      const isAdminUser = Boolean(
        roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
      );
      if (isAdminUser) {
        if (!opts?.skipAdminBypass) return "admin";
        // explicit/none: the admin needs a real workspace grant.
        const grant = await mockPrisma.workspaceAccess.findFirst({
          where: { userId, workspaceId },
        });
        return grant?.role ?? null;
      }
      return workspaceRole;
    },
  );
  (mockPrisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  mockGetSetting.mockResolvedValue({ value: "explicit" });
  (mockPrisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (mockPrisma.chat.count as jest.Mock).mockResolvedValue(0);
  (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue(accessibleChatRow);
  (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([]);
});

describe("GET /api/workspaces/:workspaceId/chats — connectorPlatform badge (D-10)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockPrisma.chat.findMany as jest.Mock).mockReset();
  });

  it("(c) the findMany include carries connectorSessions.connector.platform (the zero-migration join)", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([]);

    const app = buildApp();
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(mockPrisma.chat.findMany).toHaveBeenCalledTimes(1);
    const arg = (mockPrisma.chat.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({ workspaceId: WS_ID, deletedAt: null });
    expect(arg.include).toEqual(
      expect.objectContaining({
        _count: { select: { messages: true } },
        pins: expect.objectContaining({ where: { userId: USER_ID } }),
        connectorSessions: {
          include: { connector: { select: { platform: true } } },
        },
      }),
    );
  });

  it("(a) a chat with one connectorSession serializes connectorPlatform 'discord'", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      {
        ...baseChat,
        connectorSessions: [{ connector: { platform: "discord" } }],
      },
    ]);

    const app = buildApp();
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].connectorPlatform).toBe("discord");
  });

  it("(d) a telegram connector chat serializes connectorPlatform 'telegram'", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      {
        ...baseChat,
        connectorSessions: [{ connector: { platform: "telegram" } }],
      },
    ]);

    const app = buildApp();
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(res.body[0].connectorPlatform).toBe("telegram");
  });

  it("(b) a plain chat (no connectorSessions) serializes connectorPlatform null with the other fields riding unchanged", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      { ...baseChat, pins: [{ userId: USER_ID }] },
    ]);

    const app = buildApp();
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    const row = res.body[0];
    expect(row.connectorPlatform).toBeNull();
    // (d) the remaining response fields ride unchanged — isPinned,
    // messageCount, identity, timestamps.
    expect(row.isPinned).toBe(true);
    expect(row.messageCount).toBe(3);
    expect(row.id).toBe("chat-1");
    expect(row.name).toBe("Support chat");
    expect(row.workspaceId).toBe(WS_ID);
  });

  it("(e) a connectorSession with a null connector (defensive shape) serializes null — no crash", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      {
        ...baseChat,
        connectorSessions: [{ connector: null }],
      },
    ]);

    const app = buildApp();
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(res.body[0].connectorPlatform).toBeNull();
  });
});

describe("GET /chats — shared access filter and non-enumerating workspace 404 (D-04, D-05)", () => {
  it("a caller with no workspace role and no creator-scoped chats gets 404 { error: 'Workspace not found' }", async () => {
    workspaceRole = null;
    (mockPrisma.chat.count as jest.Mock).mockResolvedValue(0);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(mockPrisma.chat.count).toHaveBeenCalledWith({
      where: {
        workspaceId: WS_ID,
        deletedAt: null,
        createdBy: { in: [USER_ID] },
      },
    });
    expect(mockPrisma.chat.findMany).not.toHaveBeenCalled();
  });

  it("a caller with no workspace role and creator-scoped chats gets 200 with the creator-arm where", async () => {
    workspaceRole = null;
    (mockPrisma.chat.count as jest.Mock).mockResolvedValue(1);
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      { ...baseChat, createdBy: USER_ID, connectorSessions: [] },
    ]);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const arg = (mockPrisma.chat.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      workspaceId: WS_ID,
      deletedAt: null,
      createdBy: { in: [USER_ID] },
    });
  });

  it("a member (workspace role non-null) sees all workspace chats without the count probe", async () => {
    workspaceRole = "viewer";
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      { ...baseChat, connectorSessions: [] },
    ]);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(mockPrisma.chat.count).not.toHaveBeenCalled();
    const arg = (mockPrisma.chat.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({ workspaceId: WS_ID, deletedAt: null });
  });

  it("full-mode admin is unfiltered (no count probe, workspace-wide where)", async () => {
    workspaceRole = null;
    mockGetSetting.mockResolvedValue({ value: "full" });
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(buildApp(ADMIN_USER)).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    expect(mockPrisma.chat.count).not.toHaveBeenCalled();
    const arg = (mockPrisma.chat.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({ workspaceId: WS_ID, deletedAt: null });
  });

  it("explicit-mode admin without a grant gets the creator-arm filter (404 when no creator-scoped chats)", async () => {
    workspaceRole = null;
    mockGetSetting.mockResolvedValue({ value: "explicit" });
    (mockPrisma.chat.count as jest.Mock).mockResolvedValue(0);

    const res = await request(buildApp(ADMIN_USER)).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    // Admin terminal scope → creatorArm returns the literal self id (never in:).
    expect(mockPrisma.chat.count).toHaveBeenCalledWith({
      where: {
        workspaceId: WS_ID,
        deletedAt: null,
        createdBy: USER_ID,
      },
    });
    expect(mockPrisma.chat.findMany).not.toHaveBeenCalled();
  });

  it("none-mode admin without a grant mirrors explicit: 404 and identical body", async () => {
    workspaceRole = null;
    (mockPrisma.chat.count as jest.Mock).mockResolvedValue(0);

    mockGetSetting.mockResolvedValue({ value: "explicit" });
    const explicit = await request(buildApp(ADMIN_USER)).get(`/api/workspaces/${WS_ID}/chats`);
    mockGetSetting.mockResolvedValue({ value: "none" });
    const none = await request(buildApp(ADMIN_USER)).get(`/api/workspaces/${WS_ID}/chats`);

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(mockPrisma.chat.findMany).not.toHaveBeenCalled();
    // Both modes run the same admin creator-arm count probe.
    expect((mockPrisma.chat.count as jest.Mock).mock.calls[1][0]).toEqual({
      where: {
        workspaceId: WS_ID,
        deletedAt: null,
        createdBy: USER_ID,
      },
    });
  });

  it("owner non-admin and viewer-granted admin see the same workspace-wide list in explicit and none", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([
      { ...baseChat, connectorSessions: [] },
    ]);

    workspaceRole = "owner";
    const owner = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats`);
    expect(owner.status).toBe(200);
    expect(mockPrisma.chat.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: { workspaceId: WS_ID, deletedAt: null } }),
    );

    workspaceRole = null;
    (mockPrisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: USER_ID,
      workspaceId: WS_ID,
      role: "viewer",
    });
    let callIndex = 1;
    for (const mode of ["explicit", "none"] as const) {
      mockGetSetting.mockResolvedValue({ value: mode });
      const granted = await request(buildApp(ADMIN_USER)).get(`/api/workspaces/${WS_ID}/chats`);
      expect(granted.status).toBe(200);
      expect(granted.body).toEqual(owner.body);
      callIndex += 1;
      expect(mockPrisma.chat.findMany).toHaveBeenNthCalledWith(
        callIndex,
        expect.objectContaining({ where: { workspaceId: WS_ID, deletedAt: null } }),
      );
    }
    expect(mockPrisma.chat.count).not.toHaveBeenCalled();
  });
});

describe("GET /messages — shared chat access gate and document filter (D-04, D-05, D-10)", () => {
  it("returns a byte-identical 404 chat_not_found for absent and inaccessible chats", async () => {
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const absent = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-missing/messages`);
    expect(absent.status).toBe(404);
    expect(absent.body.error.code).toBe("chat_not_found");

    // Inaccessible: no workspace role, chat owned by someone else.
    workspaceRole = null;
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-foreign",
      workspaceId: WS_ID,
      createdBy: "someone-else",
      deletedAt: null,
    });
    const inaccessible = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-foreign/messages`,
    );
    expect(inaccessible.status).toBe(404);
    expect(inaccessible.body).toEqual(absent.body);
    expect(mockPrisma.chatMessage.findMany).not.toHaveBeenCalled();
    // The lookup reads a full row (no narrow select) so createdBy/deletedAt
    // are available to canAccessChat.
    const arg = (mockPrisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.select).toBeUndefined();
  });

  it("soft-deleted chat returns the same 404 chat_not_found", async () => {
    workspaceRole = null;
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-deleted",
      workspaceId: WS_ID,
      createdBy: USER_ID,
      deletedAt: new Date("2026-01-01T00:00:00Z"),
    });

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-deleted/messages`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(mockPrisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("attached document names are filtered through documentAccessWhere", async () => {
    workspaceRole = "editor";
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      {
        id: "m1",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        attachedDocumentId: "d1",
        metadata: null,
      },
    ]);
    (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([{ id: "d1", name: "Manual.pdf" }]);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-1/messages`);

    expect(res.status).toBe(200);
    expect(res.body[0].attachedDocumentName).toBe("Manual.pdf");
    const arg = (mockPrisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      ...documentAccessWhereLiteral(USER_ID, { in: [USER_ID] }),
      id: { in: ["d1"] },
      workspaceId: WS_ID,
    });
  });

  it("silently drops ACL-restricted attached ids from the names while accessible ids remain (Phase 278 D-07)", async () => {
    workspaceRole = "editor";
    const base = {
      deletedAt: null,
      workspaceId: WS_ID,
      roleAccess: [],
      workspace: {
        deletedAt: null,
        project: { createdBy: "someone-else" },
        accessGrants: [{ userId: USER_ID, role: "viewer" }],
      },
    };
    const accessible = {
      ...base,
      id: "d1",
      name: "Accessible.pdf",
      aclMode: "workspace",
    };
    const restricted = {
      ...base,
      id: "d2",
      name: "Restricted.pdf",
      aclMode: "roles",
    };
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      {
        id: "m1",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        attachedDocumentId: null,
        metadata: JSON.stringify({ attachedDocumentIds: ["d1", "d2"] }),
      },
    ]);
    (mockPrisma.document.findMany as jest.Mock).mockImplementation(async ({ where }: any) =>
      [accessible, restricted].filter((row) => matchChatListDocumentWhere(row, where)),
    );

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-1/messages`);

    expect(res.status).toBe(200);
    expect(res.body[0].attachedDocumentIds).toEqual(["d1", "d2"]);
    expect(res.body[0].attachedDocumentNames).toEqual(["Accessible.pdf", null]);
    expect(res.body[0].attachedDocumentName).toBe("Accessible.pdf");
  });

  it("explicit and none-mode admins without a grant get the same 404 chat_not_found", async () => {
    workspaceRole = null;
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-foreign",
      workspaceId: WS_ID,
      createdBy: "someone-else",
      deletedAt: null,
    });

    mockGetSetting.mockResolvedValue({ value: "explicit" });
    const explicit = await request(buildApp(ADMIN_USER)).get(
      `/api/workspaces/${WS_ID}/chats/chat-foreign/messages`,
    );
    mockGetSetting.mockResolvedValue({ value: "none" });
    const none = await request(buildApp(ADMIN_USER)).get(
      `/api/workspaces/${WS_ID}/chats/chat-foreign/messages`,
    );

    expect(explicit.status).toBe(404);
    expect(explicit.body.error.code).toBe("chat_not_found");
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(mockPrisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("owner non-admin and viewer-granted admin read messages in explicit and none", async () => {
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: WS_ID,
      createdBy: "someone-else",
      deletedAt: null,
    });
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z"), attachedDocumentId: null, metadata: null },
    ]);
    (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([]);

    workspaceRole = "owner";
    const owner = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-1/messages`);
    expect(owner.status).toBe(200);

    workspaceRole = null;
    (mockPrisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: USER_ID,
      workspaceId: WS_ID,
      role: "viewer",
    });
    for (const mode of ["explicit", "none"] as const) {
      mockGetSetting.mockResolvedValue({ value: mode });
      const granted = await request(buildApp(ADMIN_USER)).get(
        `/api/workspaces/${WS_ID}/chats/chat-1/messages`,
      );
      expect(granted.status).toBe(200);
      expect(granted.body).toEqual(owner.body);
    }
  });
});

describe("unbounded-query safety caps (no pagination)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("legacy chat listing is capped at 1000 and keeps updatedAt desc", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats`);

    expect(res.status).toBe(200);
    const arg = (mockPrisma.chat.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.take).toBe(1000);
    expect(arg.orderBy).toEqual([{ updatedAt: "desc" }, { id: "desc" }]);
  });

  it("envelope mode keeps the requested limit", async () => {
    (mockPrisma.chat.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats?limit=10`);

    expect(res.status).toBe(200);
    const arg = (mockPrisma.chat.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.take).toBe(10);
  });

  it("message listing is capped at 5000 and returned ascending (newest kept)", async () => {
    // The DB answers newest-first (the route asks desc + take, then reverses).
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      { id: "m2", createdAt: new Date("2026-01-02T00:00:00Z"), attachedDocumentId: null, metadata: null },
      { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z"), attachedDocumentId: null, metadata: null },
    ]);
    (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-1/messages`);

    expect(res.status).toBe(200);
    // No params → the legacy bare array shape is unchanged.
    expect(Array.isArray(res.body)).toBe(true);
    const arg = (mockPrisma.chatMessage.findMany as jest.Mock).mock.calls[0][0];
    // Workspace binding: the chat must belong to the URL's workspace (IDOR pin).
    expect(arg.where).toEqual({
      chatId: "chat-1",
      chat: { workspaceId: WS_ID, deletedAt: null },
      // Retention-reaped (soft-deleted) rows must stay out of the listing.
      deletedAt: null,
    });
    expect(arg.take).toBe(5000);
    expect(arg.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    // Reversed back to the ascending contract this endpoint has always had.
    expect(res.body.map((m: { id: string }) => m.id)).toEqual(["m1", "m2"]);
  });
});

describe("GET /messages — opt-in cursor pagination (envelope mode)", () => {
  const rowsDesc = [
    { id: "m4", createdAt: new Date("2026-01-04T00:00:00Z"), attachedDocumentId: null, metadata: null },
    { id: "m3", createdAt: new Date("2026-01-03T00:00:00Z"), attachedDocumentId: null, metadata: null },
    { id: "m2", createdAt: new Date("2026-01-02T00:00:00Z"), attachedDocumentId: null, metadata: null },
    { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z"), attachedDocumentId: null, metadata: null },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    (mockPrisma.chatMessage.findMany as jest.Mock).mockReset();
    (mockPrisma.document.findMany as jest.Mock).mockReset();
    (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([]);
  });

  it("returns the newest page of `limit` rows, ascending, with the oldest row's cursor", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue(rowsDesc);

    const res = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-1/messages?limit=3`,
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: expect.any(Array) });
    // Newest three (m4, m3, m2) reversed to the ascending client contract.
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(["m2", "m3", "m4"]);
    // take+1 is how the route learns an older page exists.
    const arg = (mockPrisma.chatMessage.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      chatId: "chat-1",
      chat: { workspaceId: WS_ID, deletedAt: null },
      // Retention-reaped (soft-deleted) rows must stay out of the listing.
      deletedAt: null,
    });
    expect(arg.take).toBe(4);
    expect(arg.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    // The cursor names the OLDEST returned row (m2), not the look-ahead row.
    expect(res.body.nextCursor).toBe(
      encodeCursor(new Date("2026-01-02T00:00:00Z"), "m2"),
    );
    expect(decodeCursor(res.body.nextCursor)).toEqual({
      timestamp: "2026-01-02T00:00:00.000Z",
      id: "m2",
    });
  });

  it("returns nextCursor null when no older page exists", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue(rowsDesc.slice(0, 3));

    const res = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-1/messages?limit=3`,
    );

    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(["m2", "m3", "m4"]);
    expect(res.body.nextCursor).toBeNull();
  });

  it("the second page (via nextCursor) queries strictly older rows", async () => {
    const cursor = encodeCursor(new Date("2026-01-02T00:00:00Z"), "m2");
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z"), attachedDocumentId: null, metadata: null },
    ]);

    const res = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-1/messages?limit=3&before=${encodeURIComponent(cursor)}`,
    );

    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(["m1"]);
    expect(res.body.nextCursor).toBeNull();
    const arg = (mockPrisma.chatMessage.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.take).toBe(4);
    expect(arg.where).toMatchObject({
      chatId: "chat-1",
      chat: { workspaceId: WS_ID, deletedAt: null },
    });
    expect(arg.where.AND).toEqual([
      {
        OR: [
          { createdAt: { lt: new Date("2026-01-02T00:00:00Z") } },
          {
            AND: [
              { createdAt: new Date("2026-01-02T00:00:00Z") },
              { id: { lt: "m2" } },
            ],
          },
        ],
      },
    ]);
  });

  it("rejects an undecodable cursor with 400 invalid_cursor before querying", async () => {
    const res = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-1/messages?before=not-a-real-cursor`,
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_cursor");
    expect(mockPrisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("rejects an out-of-range limit with 400 invalid_query", async () => {
    const res = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-1/messages?limit=0`,
    );

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_query");
    expect(mockPrisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("envelope mode keeps the attached-document name and metadata parsing", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      {
        id: "m2",
        createdAt: new Date("2026-01-02T00:00:00Z"),
        attachedDocumentId: "d1",
        metadata: JSON.stringify({ modelUsed: "m" }),
      },
      {
        id: "m1",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        attachedDocumentId: null,
        metadata: null,
      },
    ]);
    (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([
      { id: "d1", name: "Manuale.pdf" },
    ]);

    const res = await request(buildApp()).get(
      `/api/workspaces/${WS_ID}/chats/chat-1/messages?limit=10`,
    );

    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(["m1", "m2"]);
    expect(res.body.items[0]).toMatchObject({ metadata: null, attachedDocumentName: null });
    expect(res.body.items[1]).toMatchObject({
      metadata: { modelUsed: "m" },
      attachedDocumentName: "Manuale.pdf",
    });
  });
});

// Audit fix: single-chat endpoint for deep-link resolution beyond the paged
// sidebar list (100 chats per page).
describe("GET /chats/:chatId — single chat summary (deep-link resolution)", () => {
  it("returns the 404 chat_not_found envelope for an absent chat", async () => {
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-missing`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
  });

  it("returns the chat summary with the list-shaped derived fields", async () => {
    workspaceRole = "editor";
    (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-old",
      name: "Older chat",
      workspaceId: WS_ID,
      createdBy: USER_ID,
      deletedAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-02T00:00:00Z"),
      _count: { messages: 7 },
      pins: [{ id: "pin-1" }],
      connectorSessions: [{ connector: { platform: "telegram" } }],
    });

    const res = await request(buildApp()).get(`/api/workspaces/${WS_ID}/chats/chat-old`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: "chat-old",
      name: "Older chat",
      isPinned: true,
      messageCount: 7,
      connectorPlatform: "telegram",
    });
    // Internal include artifacts never cross the boundary.
    expect(res.body).not.toHaveProperty("_count");
    expect(res.body).not.toHaveProperty("pins");
    expect(res.body).not.toHaveProperty("connectorSessions");
  });
});
