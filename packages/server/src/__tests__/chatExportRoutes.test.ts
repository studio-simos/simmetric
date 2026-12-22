// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 275 (plan 03) — EXP-04 export route contract.
 *
 * End-to-end route-level pins for workspace and single-chat export:
 *  - two-user isolation: user A never sees user B's private/creator-scoped
 *    chat in the workspace export; the no-role/zero-visible caller gets the
 *    non-enumerating 404 without leaking the workspace name;
 *  - admin privacy: explicit-mode admin without a grant is creator-scoped and
 *    denied on single export, full-mode admin is allowed;
 *  - soft-deleted messages: both queries filter `messages.deletedAt: null`
 *    and order by `createdAt asc, id asc`;
 *  - DLP canonical content: stored placeholders and `metadata.model` round-trip
 *    verbatim with no raw secret in the response;
 *  - single-chat filename `sanitizeFilename(title) + ".json"` and the shared
 *    404 `chat_not_found` envelope for missing/foreign/wrong-workspace chats;
 *  - counts-only `chat.exported` audit on success, nothing on 404 paths.
 */
import "./helpers/setupEnv";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: unknown) => where,
  };
});

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(),
}));

jest.mock("../services/eventLogService", () => ({
  __esModule: true,
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

type TestActor = { id: string; user: Record<string, unknown> };
let currentActor: TestActor = { id: "user-1", user: { id: "user-1", roles: [] } };

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: Request, res: Response, next: NextFunction) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    (req as unknown as { userId: string }).userId = currentActor.id;
    (req as unknown as { user: unknown }).user = currentActor.user;
    next();
  },
  apiKeyMiddleware: (_req: Request, res: Response) => res.status(401).json({ error: "Missing API key" }),
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { organizationId: string }).organizationId = "org-1";
    next();
  },
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireProjectAccess: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireWorkspaceAccess: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireWorkspaceWriteAccess: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireWorkspaceRead: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  resolveWorkspaceRole: jest.fn(),
}));

import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { logEvent } from "../services/eventLogService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import chatExportRoutes from "../routes/chatExport";

const prismaMock = prisma as unknown as {
  workspace: { findUnique: jest.Mock };
  chat: { findMany: jest.Mock; findFirst: jest.Mock; count: jest.Mock };
  userSponsorship: { findMany: jest.Mock };
};

const getSettingMock = getSetting as jest.Mock;
const logEventMock = logEvent as jest.Mock;
const resolveWorkspaceRoleMock = resolveWorkspaceRole as jest.Mock;

const WS_ID = "550e8400-e29b-41d4-a716-4466554400aa";
const OTHER_WS_ID = "550e8400-e29b-41d4-a716-446655440099";
const CHAT_ID = "550e8400-e29b-41d4-a716-4466554400bb";
const CHAT_A_ID = "550e8400-e29b-41d4-a716-4466554400cc";
const CHAT_B_ID = "550e8400-e29b-41d4-a716-4466554400dd";
const CHAT_ADMIN_ID = "550e8400-e29b-41d4-a716-4466554400ee";

const PLAIN_USER = { id: "user-1", roles: [{ role: { name: "user", permissions: [] } }] };
const ADMIN_USER = {
  id: "admin-1",
  roles: [
    {
      role: {
        name: "admin",
        permissions: [{ permissionName: "admin:settings" }],
      },
    },
  ],
};

const EXPECTED_MESSAGE_INCLUDE = {
  where: { deletedAt: null },
  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
};

function hasAdminSettings(user: unknown): boolean {
  const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
    ?.roles;
  return Boolean(
    roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
  );
}

let privacyMode = "explicit";
let grants = new Map<string, "owner" | "editor" | "viewer">();

function asPlain(user: TestActor = { id: "user-1", user: PLAIN_USER }) {
  currentActor = user;
}
function asAdmin() {
  currentActor = { id: "admin-1", user: ADMIN_USER };
}

function chatRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CHAT_ID,
    workspaceId: WS_ID,
    name: "Test Chat",
    createdBy: "user-1",
    deletedAt: null,
    folder: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-02T00:00:00Z"),
    messages: [],
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    role: "user",
    content: "Hello",
    createdAt: new Date("2026-01-01T01:00:00Z"),
    metadata: null,
    ...overrides,
  };
}

const app = express();
app.use(express.json());
app.use("/api/workspaces", chatExportRoutes);

function authed(builder: request.Test): request.Test {
  return builder.set("Authorization", "Bearer test-token");
}

function workspaceExportUrl(workspaceId: string = WS_ID): string {
  return `/api/workspaces/${workspaceId}/chats/export`;
}

function singleExportUrl(chatId: string = CHAT_ID, workspaceId: string = WS_ID): string {
  return `/api/workspaces/${workspaceId}/chats/${chatId}/export`;
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  grants = new Map();
  currentActor = { id: "user-1", user: PLAIN_USER };

  getSettingMock.mockImplementation(async (key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode };
    if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "false" };
    return { value: "" };
  });

  resolveWorkspaceRoleMock.mockImplementation(
    async (
      userId: string,
      workspaceId: string,
      user: unknown,
      opts?: { skipAdminBypass?: boolean },
    ) => {
      if (hasAdminSettings(user) && !opts?.skipAdminBypass) return "admin";
      return grants.get(`${userId}:${workspaceId}`) ?? null;
    },
  );

  logEventMock.mockResolvedValue(undefined);
  prismaMock.userSponsorship.findMany.mockResolvedValue([]);
  prismaMock.workspace.findUnique.mockResolvedValue({ name: "Team Workspace" });
  prismaMock.chat.findMany.mockResolvedValue([]);
  prismaMock.chat.findFirst.mockResolvedValue(null);
  prismaMock.chat.count.mockResolvedValue(0);
});

describe("workspace export — two-user isolation and admin privacy", () => {
  it("user A sees only their creator-scoped chat and never user B's private chat", async () => {
    asPlain();
    prismaMock.chat.count.mockResolvedValue(1);
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({
        id: CHAT_A_ID,
        name: "A private chat",
        createdBy: "user-1",
        messages: [messageRow({ content: "A message" })],
      }),
    ]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    const args = prismaMock.chat.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      workspaceId: WS_ID,
      deletedAt: null,
      createdBy: { in: ["user-1"] },
    });
    expect(args.include.messages).toEqual(EXPECTED_MESSAGE_INCLUDE);
    expect(res.body.chats.map((chat: { id: string }) => chat.id)).toEqual([CHAT_A_ID]);
    expect(res.body.chats[0].title).toBe("A private chat");
    const bodyText = JSON.stringify(res.body);
    expect(bodyText).not.toContain(CHAT_B_ID);
    expect(bodyText).not.toContain("B private chat");
  });

  it("caller with no workspace role and zero visible chats gets the exact non-enumerating 404", async () => {
    asPlain();
    prismaMock.workspace.findUnique.mockResolvedValue({ name: "Secret Workspace" });
    prismaMock.chat.count.mockResolvedValue(0);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(res.text).not.toContain("Secret Workspace");
    expect(prismaMock.chat.findMany).not.toHaveBeenCalled();
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("explicit-mode admin without a grant is creator-scoped and sees no foreign chat", async () => {
    privacyMode = "explicit";
    asAdmin();
    prismaMock.chat.count.mockResolvedValue(1);
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({ id: CHAT_ADMIN_ID, name: "Admin own chat", createdBy: "admin-1" }),
    ]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    const args = prismaMock.chat.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      workspaceId: WS_ID,
      deletedAt: null,
      createdBy: "admin-1",
    });
    const bodyText = JSON.stringify(res.body);
    expect(bodyText).not.toContain(CHAT_B_ID);
    expect(bodyText).not.toContain("B private chat");
  });

  it("explicit-mode admin without a grant and no visible chats gets the non-enumerating 404", async () => {
    privacyMode = "explicit";
    asAdmin();
    prismaMock.chat.count.mockResolvedValue(0);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(prismaMock.chat.findMany).not.toHaveBeenCalled();
  });

  it("full-mode admin receives the unfiltered workspace set", async () => {
    privacyMode = "full";
    asAdmin();
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({ id: CHAT_A_ID, name: "A chat", createdBy: "user-1" }),
      chatRow({ id: CHAT_B_ID, name: "B chat", createdBy: "user-2" }),
    ]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    const args = prismaMock.chat.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ workspaceId: WS_ID, deletedAt: null });
    expect(res.body.chats.map((chat: { id: string }) => chat.id)).toEqual([CHAT_A_ID, CHAT_B_ID]);
  });
});

describe("soft-deleted message exclusion and deterministic order", () => {
  const firstAt = new Date("2026-01-01T01:00:00Z");
  const secondAt = new Date("2026-01-01T01:00:01Z");

  it("workspace export filters messages by deletedAt null with a createdAt/id tiebreaker", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "viewer");
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({
        id: CHAT_ID,
        createdBy: "user-1",
        messages: [
          messageRow({ role: "user", content: "first", createdAt: firstAt }),
          messageRow({ role: "assistant", content: "second", createdAt: secondAt }),
        ],
      }),
    ]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    const args = prismaMock.chat.findMany.mock.calls[0][0];
    expect(args.include.messages).toEqual(EXPECTED_MESSAGE_INCLUDE);
    expect(
      res.body.chats[0].messages.map((m: { role: string; content: string }) => [m.role, m.content]),
    ).toEqual([
      ["user", "first"],
      ["assistant", "second"],
    ]);
  });

  it("single-chat export filters messages by deletedAt null with a createdAt/id tiebreaker", async () => {
    asPlain();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({
        id: CHAT_ID,
        createdBy: "user-1",
        messages: [
          messageRow({ role: "user", content: "first", createdAt: firstAt }),
          messageRow({ role: "assistant", content: "second", createdAt: secondAt }),
        ],
      }),
    );

    const res = await authed(request(app).get(singleExportUrl()));

    expect(res.status).toBe(200);
    const args = prismaMock.chat.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ id: CHAT_ID, workspaceId: WS_ID, deletedAt: null });
    expect(args.include.messages).toEqual(EXPECTED_MESSAGE_INCLUDE);
    expect(
      res.body.chats[0].messages.map((m: { role: string; content: string }) => [m.role, m.content]),
    ).toEqual([
      ["user", "first"],
      ["assistant", "second"],
    ]);
  });
});

describe("DLP canonical placeholder preservation", () => {
  const rawSecret = "maria.rossi@example.com";
  const rawName = "Maria Rossi";

  it("single-chat export round-trips a stored [PERSON_1] placeholder and metadata.model without raw secrets", async () => {
    asPlain();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({
        id: CHAT_ID,
        name: "DLP Chat",
        createdBy: "user-1",
        messages: [
          messageRow({
            role: "assistant",
            content: "Contact [PERSON_1] for details",
            metadata: JSON.stringify({ model: "gpt-4o" }),
          }),
        ],
      }),
    );

    const res = await authed(request(app).get(singleExportUrl()));

    expect(res.status).toBe(200);
    expect(res.body.chats[0].messages[0].content).toBe("Contact [PERSON_1] for details");
    expect(res.body.chats[0].messages[0].model).toBe("gpt-4o");
    expect(res.text).not.toContain(rawSecret);
    expect(res.text).not.toContain(rawName);
  });

  it("workspace export keeps DLP placeholders masked and carries no raw secret", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "viewer");
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({
        id: CHAT_ID,
        name: "DLP Chat",
        createdBy: "user-1",
        messages: [
          messageRow({
            role: "assistant",
            content: "[PERSON_1] wrote about [EMAIL_1]",
            metadata: JSON.stringify({ model: "claude-3" }),
          }),
        ],
      }),
    ]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    expect(res.body.chats[0].messages[0].content).toBe("[PERSON_1] wrote about [EMAIL_1]");
    expect(res.body.chats[0].messages[0].model).toBe("claude-3");
    expect(res.text).not.toContain(rawSecret);
    expect(res.text).not.toContain(rawName);
  });
});

describe("single-chat export — sanitized filename and non-enumerating 404", () => {
  it("returns 200 with Content-Disposition equal to sanitizeFilename(title) + .json", async () => {
    asPlain();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, name: "My Chat!", createdBy: "user-1", messages: [messageRow()] }),
    );

    const res = await authed(request(app).get(singleExportUrl()));

    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="My_Chat_.json"');
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("returns 404 chat_not_found for a foreign chat without calling logEvent", async () => {
    asPlain();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, name: "B Private Title", createdBy: "user-2", messages: [messageRow()] }),
    );

    const res = await authed(request(app).get(singleExportUrl()));

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(res.text).not.toContain("B Private Title");
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("returns 404 chat_not_found for a missing chat", async () => {
    asPlain();
    prismaMock.chat.findFirst.mockResolvedValue(null);

    const res = await authed(request(app).get(singleExportUrl()));

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("returns 404 chat_not_found for a chat from another workspace", async () => {
    asPlain();
    prismaMock.workspace.findUnique.mockResolvedValue({ name: "Other WS" });
    // The row belongs to WS_ID while the request targets OTHER_WS_ID: the
    // service's canAccessChat workspace guard must reject it.
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, workspaceId: WS_ID, createdBy: "user-1", messages: [messageRow()] }),
    );

    const res = await authed(request(app).get(singleExportUrl(CHAT_ID, OTHER_WS_ID)));

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prismaMock.chat.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CHAT_ID, workspaceId: OTHER_WS_ID, deletedAt: null },
      }),
    );
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("explicit-mode admin without a grant is denied; full-mode admin is allowed", async () => {
    privacyMode = "explicit";
    asAdmin();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, createdBy: "someone-else", messages: [messageRow()] }),
    );

    const denied = await authed(request(app).get(singleExportUrl()));
    expect(denied.status).toBe(404);
    expect(denied.body.error.code).toBe("chat_not_found");
    expect(logEventMock).not.toHaveBeenCalled();

    privacyMode = "full";
    const allowed = await authed(request(app).get(singleExportUrl()));
    expect(allowed.status).toBe(200);
    expect(allowed.body.chats[0].id).toBe(CHAT_ID);
  });
});

describe("chat.exported audit — counts only, absent on failures", () => {
  it("workspace export logs exact counts-only metadata with no title or content", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "viewer");
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({
        id: CHAT_A_ID,
        name: "Secret Title One",
        createdBy: "user-1",
        messages: [
          messageRow({ content: "Secret content one" }),
          messageRow({ role: "assistant", content: "Secret content two" }),
        ],
      }),
      chatRow({
        id: CHAT_B_ID,
        name: "Secret Title Two",
        createdBy: "user-2",
        messages: [messageRow({ content: "Secret content three" })],
      }),
    ]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    expect(logEventMock).toHaveBeenCalledTimes(1);
    expect(logEventMock).toHaveBeenCalledWith("chat", WS_ID, "chat.exported", "user-1", {
      chatCount: 2,
      messageCount: 3,
    });
    const metadata = logEventMock.mock.calls[0][4];
    expect(Object.keys(metadata).sort()).toEqual(["chatCount", "messageCount"]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("Secret Title One");
    expect(serialized).not.toContain("Secret Title Two");
    expect(serialized).not.toContain("Secret content");
  });

  it("single-chat export logs exact counts-only metadata with no title or content", async () => {
    asPlain();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({
        id: CHAT_ID,
        name: "Secret Single Title",
        createdBy: "user-1",
        messages: [
          messageRow({ content: "Secret single content" }),
          messageRow({ role: "assistant", content: "Secret single reply" }),
        ],
      }),
    );

    const res = await authed(request(app).get(singleExportUrl()));

    expect(res.status).toBe(200);
    expect(logEventMock).toHaveBeenCalledTimes(1);
    expect(logEventMock).toHaveBeenCalledWith("chat", CHAT_ID, "chat.exported", "user-1", {
      chatCount: 1,
      messageCount: 2,
    });
    const metadata = logEventMock.mock.calls[0][4];
    expect(Object.keys(metadata).sort()).toEqual(["chatCount", "messageCount"]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("Secret Single Title");
    expect(serialized).not.toContain("Secret single content");
    expect(serialized).not.toContain("Secret single reply");
  });

  it("404 paths (missing workspace, zero visible chats, missing/foreign single chat) log nothing", async () => {
    asPlain();

    prismaMock.workspace.findUnique.mockResolvedValueOnce(null);
    const missingWs = await authed(request(app).get(workspaceExportUrl()));
    expect(missingWs.status).toBe(404);
    expect(logEventMock).not.toHaveBeenCalled();

    logEventMock.mockClear();
    prismaMock.chat.count.mockResolvedValueOnce(0);
    const noVisible = await authed(request(app).get(workspaceExportUrl()));
    expect(noVisible.status).toBe(404);
    expect(logEventMock).not.toHaveBeenCalled();

    logEventMock.mockClear();
    prismaMock.chat.findFirst.mockResolvedValueOnce(null);
    const missingChat = await authed(request(app).get(singleExportUrl()));
    expect(missingChat.status).toBe(404);
    expect(logEventMock).not.toHaveBeenCalled();

    logEventMock.mockClear();
    prismaMock.chat.findFirst.mockResolvedValueOnce(
      chatRow({ id: CHAT_ID, createdBy: "user-2", messages: [messageRow()] }),
    );
    const foreignChat = await authed(request(app).get(singleExportUrl()));
    expect(foreignChat.status).toBe(404);
    expect(logEventMock).not.toHaveBeenCalled();
  });
});

describe("EXP-01/EXP-02 server behavior — empty workspace export", () => {
  it("empty workspace export is a valid file with chats: [] and zero-count audit", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "viewer");
    prismaMock.workspace.findUnique.mockResolvedValue({ name: "Empty Workspace" });
    prismaMock.chat.findMany.mockResolvedValue([]);

    const res = await authed(request(app).get(workspaceExportUrl()));

    expect(res.status).toBe(200);
    expect(res.body.version).toBe("1.0");
    expect(res.body.workspace).toEqual({ name: "Empty Workspace" });
    expect(res.body.chats).toEqual([]);
    expect(res.headers["content-disposition"]).toContain(".json");
    expect(logEventMock).toHaveBeenCalledWith("chat", WS_ID, "chat.exported", "user-1", {
      chatCount: 0,
      messageCount: 0,
    });
  });
});

describe("Phase 277 (RBAC-03) — mode x surface matrix: none and granted-admin/owner rows", () => {
  function stableBody(body: Record<string, unknown>) {
    const { exportDate: _exportDate, ...rest } = body;
    return rest;
  }

  it("workspace export: admin without a grant is creator-scoped identically in explicit and none", async () => {
    asAdmin();
    prismaMock.chat.count.mockResolvedValue(1);
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({ id: CHAT_ADMIN_ID, name: "Admin own chat", createdBy: "admin-1" }),
    ]);

    const responses: Array<{ status: number; body: unknown }> = [];
    const wheres: unknown[] = [];
    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(workspaceExportUrl()));
      responses.push({ status: res.status, body: res.body });
      wheres.push(prismaMock.chat.findMany.mock.calls.at(-1)![0].where);
    }

    expect(responses[0]!.status).toBe(200);
    expect(responses[1]!.status).toBe(responses[0]!.status);
    expect(stableBody(responses[1]!.body as Record<string, unknown>)).toEqual(
      stableBody(responses[0]!.body as Record<string, unknown>),
    );
    expect(wheres[0]).toEqual({
      workspaceId: WS_ID,
      deletedAt: null,
      createdBy: "admin-1",
    });
    expect(wheres[1]).toEqual(wheres[0]);
  });

  it("workspace export: admin without a grant gets the same non-enumerating 404 in explicit and none", async () => {
    asAdmin();
    prismaMock.chat.count.mockResolvedValue(0);

    privacyMode = "explicit";
    const explicit = await authed(request(app).get(workspaceExportUrl()));
    privacyMode = "none";
    const none = await authed(request(app).get(workspaceExportUrl()));

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(prismaMock.chat.findMany).not.toHaveBeenCalled();
  });

  it("workspace export: viewer-granted admin sees the workspace set in full, explicit and none (same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({ id: CHAT_A_ID, name: "A chat", createdBy: "user-1" }),
      chatRow({ id: CHAT_B_ID, name: "B chat", createdBy: "user-2" }),
    ]);

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(workspaceExportUrl()));
      expect(res.status).toBe(200);
      expect(prismaMock.chat.findMany.mock.calls.at(-1)![0].where).toEqual({
        workspaceId: WS_ID,
        deletedAt: null,
      });
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(stableBody(adminBodies[i] as Record<string, unknown>)).toEqual(
        stableBody(adminBodies[0] as Record<string, unknown>),
      );
    }
    expect(adminBodies[0]).toMatchObject({
      chats: [{ id: CHAT_A_ID }, { id: CHAT_B_ID }],
    });

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await authed(request(app).get(workspaceExportUrl()));
      expect(ownerRes.status).toBe(200);
      expect(prismaMock.chat.findMany.mock.calls.at(-1)![0].where).toEqual({
        workspaceId: WS_ID,
        deletedAt: null,
      });
      expect(ownerRes.body.chats.map((chat: { id: string }) => chat.id)).toEqual([
        CHAT_A_ID,
        CHAT_B_ID,
      ]);
    }
  });

  it("workspace export: owner non-admin reads the workspace set in full, explicit and none", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "owner");
    prismaMock.chat.findMany.mockResolvedValue([
      chatRow({ id: CHAT_A_ID, name: "A chat", createdBy: "user-1" }),
      chatRow({ id: CHAT_B_ID, name: "B chat", createdBy: "user-2" }),
    ]);

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(workspaceExportUrl()));
      expect(res.status).toBe(200);
      expect(res.body.chats.map((chat: { id: string }) => chat.id)).toEqual([
        CHAT_A_ID,
        CHAT_B_ID,
      ]);
    }
  });

  it("single export: admin without a grant returns the same 404 Chat not found as a missing chat in explicit and none", async () => {
    asAdmin();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, name: "Secret Title", createdBy: "someone-else", messages: [messageRow()] }),
    );

    privacyMode = "explicit";
    const explicit = await authed(request(app).get(singleExportUrl()));
    privacyMode = "none";
    const none = await authed(request(app).get(singleExportUrl()));
    prismaMock.chat.findFirst.mockResolvedValue(null);
    const missing = await authed(request(app).get(singleExportUrl()));

    expect(explicit.status).toBe(404);
    expect(explicit.body.error.code).toBe("chat_not_found");
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(missing.status).toBe(explicit.status);
    expect(missing.body).toEqual(explicit.body);
  });

  it("single export: viewer-granted admin exports in full, explicit and none (same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, createdBy: "someone-else", messages: [messageRow()] }),
    );

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(singleExportUrl()));
      expect(res.status).toBe(200);
      expect(res.body.chats[0].id).toBe(CHAT_ID);
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(stableBody(adminBodies[i] as Record<string, unknown>)).toEqual(
        stableBody(adminBodies[0] as Record<string, unknown>),
      );
    }

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await authed(request(app).get(singleExportUrl()));
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body.chats[0].id).toBe(CHAT_ID);
    }
  });

  it("single export: owner non-admin exports in full, explicit and none", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "owner");
    prismaMock.chat.findFirst.mockResolvedValue(
      chatRow({ id: CHAT_ID, createdBy: "someone-else", messages: [messageRow()] }),
    );

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(singleExportUrl()));
      expect(res.status).toBe(200);
      expect(res.body.chats[0].id).toBe(CHAT_ID);
    }
  });
});
