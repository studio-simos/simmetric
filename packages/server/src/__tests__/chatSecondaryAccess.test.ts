// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 (plan 05) — secondary chat surface access pins.
 *
 * Route-level pins (D-04, D-05, D-07) for chatCrud mutations/messages and
 * archive linking:
 *  - rename/model/archive/move/pin/unpin/delete and message edit/delete return
 *    the non-enumerating 404 `{ error: "Chat not found" }` for an absent,
 *    foreign, soft-deleted or inaccessible chat;
 *  - the archive route checks canAccessChat BEFORE linkArchive;
 *  - explicit-mode admin without a workspace grant is denied, full-mode admin
 *    is allowed;
 *  - accessible chats keep their existing response shapes;
 *  - chat lookups carry createdBy and deletedAt (no narrow select).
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
  // Phase 291 (291-04): routes/chatCrud.ts computes the SHOW_SERVER_ERRORS
  // edit gate per request; default-off keeps the legacy edit body.
  isShowServerErrorsEnabled: jest.fn(async () => false),
}));

type TestActor = { id: string; user: Record<string, unknown> };
let currentActor: TestActor = { id: "user-1", user: { id: "user-1", roles: [] } };
let workspaceNotMember = false;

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
  requireWorkspaceAccess: (_req: Request, res: Response, next: NextFunction) => {
    if (workspaceNotMember) {
      res.status(403).json({ error: "Access denied" });
      return;
    }
    next();
  },
  requireWorkspaceWriteAccess: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireWorkspaceRead: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  resolveWorkspaceRole: jest.fn(),
}));

jest.mock("../services/chatArchiveService", () => ({
  linkArchive: jest.fn(),
}));

// Phase 276 (SEARCH-01, D-02): mock the shared search helper so chat writes
// never depend on ftsService constants or $executeRaw.
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/tokenUsageAggregationService", () => ({
  getChatCost: jest.fn(),
  getWorkspaceCostSince: jest.fn(),
}));

import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { linkArchive } from "../services/chatArchiveService";
import { indexChatMessageVector } from "../services/chatSearchService";
import { getChatCost, getWorkspaceCostSince } from "../services/tokenUsageAggregationService";
import chatCrudRoutes from "../routes/chatCrud";
import chatExportRoutes from "../routes/chatExport";
import chatTokensRoutes from "../routes/chatTokens";
import chatCostRoutes from "../routes/chatCost";

const getChatCostMock = getChatCost as jest.Mock;
const getWorkspaceCostSinceMock = getWorkspaceCostSince as jest.Mock;

const resolveWorkspaceRoleMock = resolveWorkspaceRole as jest.Mock;
const linkArchiveMock = linkArchive as jest.Mock;
const getSettingMock = getSetting as jest.Mock;

const WS_ID = "550e8400-e29b-41d4-a716-4466554400aa";
const CHAT_ID = "550e8400-e29b-41d4-a716-4466554400bb";
const MSG_ID = "550e8400-e29b-41d4-a716-4466554400dd";
const ARCHIVE_ID = "550e8400-e29b-41d4-a716-4466554400ee";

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
const PLAIN_USER = { id: "user-1", roles: [{ role: { name: "user", permissions: [] } }] };

function hasAdminSettings(user: unknown): boolean {
  const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
    ?.roles;
  return Boolean(
    roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
  );
}

let privacyMode = "explicit";
let grants = new Map<string, "owner" | "editor" | "viewer">();

function asPlain() {
  currentActor = { id: "user-1", user: PLAIN_USER };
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
    folderId: null,
    providerId: null,
    model: null,
    archiveId: null,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: MSG_ID,
    chatId: CHAT_ID,
    organizationId: "org-1",
    role: "user",
    content: "Hello",
    metadata: null,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    ...overrides,
  };
}

const app = express();
app.use(express.json());
app.use("/api/workspaces", chatCrudRoutes);
app.use("/api/workspaces", chatExportRoutes);
app.use("/api/workspaces", chatTokensRoutes);
app.use("/api/workspaces", chatCostRoutes);

function authed(builder: request.Test): request.Test {
  return builder.set("Authorization", "Bearer test-token");
}

/**
 * Every chat lookup must carry real createdBy + deletedAt values: either no
 * `select` (full row) or a select that includes both fields. A mock ignoring
 * `select` would otherwise hide a narrow-select regression.
 */
function assertLookupCarriesAccessFields(arg: { select?: Record<string, unknown> }): void {
  if (arg.select === undefined) return;
  expect(arg.select.createdBy).toBe(true);
  expect(arg.select.deletedAt).toBe(true);
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  grants = new Map();
  workspaceNotMember = false;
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

  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.chat.update as jest.Mock).mockImplementation(async (args: { data: Record<string, unknown> }) =>
    chatRow(args.data),
  );
  (prisma.chatPin.create as jest.Mock).mockResolvedValue({ userId: "user-1", chatId: CHAT_ID });
  (prisma.chatPin.delete as jest.Mock).mockResolvedValue({ userId: "user-1", chatId: CHAT_ID });
  (prisma.chatFolder.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.chatMessage.delete as jest.Mock).mockResolvedValue(messageRow());
  (prisma.chatMessage.update as jest.Mock).mockResolvedValue(messageRow());
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({ name: "WS" });
  (prisma.chat.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.chat.count as jest.Mock).mockResolvedValue(0);
  (prisma.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({
    _sum: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  });
  getChatCostMock.mockReset();
  getChatCostMock.mockResolvedValue({
    totalByCurrency: { USD: 0.1 },
    billedByCurrency: { USD: 0.1 },
    breakdown: [],
  });
  getWorkspaceCostSinceMock.mockReset();
  getWorkspaceCostSinceMock.mockResolvedValue({
    totalByCurrency: { USD: 0.1 },
    billedByCurrency: { USD: 0.1 },
  });
  linkArchiveMock.mockReset();
});

describe("chatCrud — non-enumerating 404 for absent, foreign and soft-deleted chats", () => {
  it.each([
    ["rename", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`)).send({ name: "New" })],
    ["model", () => authed(request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`)).send({ model: "gpt-4o" })],
    ["move", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/move`)).send({ folderId: null })],
    ["pin", () => authed(request(app).post(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`))],
    ["unpin", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`))],
    ["delete chat", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`))],
    ["delete message", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`))],
    ["edit message", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`)).send({ content: "Edited" })],
  ])("%s returns 404 for an absent chat", async (_label, run) => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await run();

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
  });

  it.each([
    ["rename", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`)).send({ name: "New" })],
    ["model", () => authed(request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`)).send({ model: "gpt-4o" })],
    ["move", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/move`)).send({ folderId: null })],
    ["pin", () => authed(request(app).post(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`))],
    ["unpin", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`))],
    ["delete chat", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`))],
    ["delete message", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`))],
    ["edit message", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`)).send({ content: "Edited" })],
  ])("%s returns 404 for a foreign (inaccessible) chat", async (_label, run) => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));

    const res = await run();

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
  });

  it("returns 404 for a soft-deleted chat even for its creator", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "user-1", deletedAt: new Date("2026-01-02") }),
    );

    const res = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`),
    ).send({ model: "gpt-4o" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.chat.update).not.toHaveBeenCalled();
  });
});

describe("chatCrud — accessible responses and privacy-mode admin handling", () => {
  it("rename returns the updated chat for a granted member (existing shape)", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "editor");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));
    (prisma.chat.update as jest.Mock).mockResolvedValue(chatRow({ name: "Renamed" }));

    const res = await authed(
      request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`),
    ).send({ name: "Renamed" });

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(CHAT_ID);
    expect(res.body.name).toBe("Renamed");
    expect(prisma.chat.findFirst).toHaveBeenCalledWith({
      where: { id: CHAT_ID, workspaceId: WS_ID },
    });
  });

  it("a creator without a workspace grant keeps access (D-04 creator arm)", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "user-1" }));
    (prisma.chat.update as jest.Mock).mockResolvedValue(chatRow({ model: "gpt-4o", providerId: null }));

    const res = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`),
    ).send({ model: "gpt-4o" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ providerId: null, model: "gpt-4o" });
  });

  it("explicit-mode admin without a workspace grant is denied (404)", async () => {
    privacyMode = "explicit";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));

    const res = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`),
    ).send({ model: "gpt-4o" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.chat.update).not.toHaveBeenCalled();
  });

  it("full-mode admin is allowed without a workspace grant", async () => {
    privacyMode = "full";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));
    (prisma.chat.update as jest.Mock).mockResolvedValue(chatRow({ model: "gpt-4o", providerId: null }));

    const res = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`),
    ).send({ model: "gpt-4o" });

    expect(res.status).toBe(200);
    expect(res.body.model).toBe("gpt-4o");
  });

  it("move/pin/unpin/delete keep their existing success shapes", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "editor");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));
    (prisma.chat.update as jest.Mock).mockResolvedValue(chatRow({ folderId: null }));

    const moveRes = await authed(
      request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/move`),
    ).send({ folderId: null });
    expect(moveRes.status).toBe(200);
    expect(moveRes.body.folderId).toBeNull();

    const pinRes = await authed(
      request(app).post(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`),
    );
    expect(pinRes.status).toBe(200);
    expect(pinRes.body).toEqual({ pinned: true });

    const unpinRes = await authed(
      request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`),
    );
    expect(unpinRes.status).toBe(200);
    expect(unpinRes.body).toEqual({ pinned: false });

    const deleteRes = await authed(
      request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`),
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body).toEqual({ id: CHAT_ID, status: "deleted" });
  });

  it("message edit and delete keep their shapes and the cross-org 404 assertion", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "editor");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));
    (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue(messageRow());
    (prisma.chatMessage.update as jest.Mock).mockResolvedValue(messageRow({ content: "Edited" }));

    const editRes = await authed(
      request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`),
    ).send({ content: "Edited" });
    expect(editRes.status).toBe(200);
    expect(editRes.body.content).toBe("Edited");
    expect(editRes.body.metadata).toBeNull();
    // Phase 276 (SEARCH-01, D-02): the edited message is re-indexed via the
    // shared helper with the updated message id.
    expect(indexChatMessageVector).toHaveBeenCalledWith(MSG_ID);

    const deleteRes = await authed(
      request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`),
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body).toEqual({ id: MSG_ID, status: "deleted" });

    (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue(
      messageRow({ organizationId: "org-other" }),
    );
    const crossOrgRes = await authed(
      request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`),
    );
    expect(crossOrgRes.status).toBe(404);
    expect(crossOrgRes.body).toEqual({ error: "Message not found" });
  });

  it("chat lookups carry createdBy and deletedAt (no narrow select)", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "user-1" }));

    const res = await authed(
      request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`),
    ).send({ name: "Renamed" });

    expect(res.status).toBe(200);
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    assertLookupCarriesAccessFields(lookup);
    expect(lookup.select).toBeUndefined();
  });
});

describe("chatCrud archive — canAccessChat runs before linkArchive", () => {
  it("denies an inaccessible chat with 404 and never calls linkArchive", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));

    const res = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
    ).send({ archiveId: ARCHIVE_ID });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(linkArchiveMock).not.toHaveBeenCalled();
  });

  it("delegates to linkArchive for an accessible chat and keeps the existing shape", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "user-1" }));
    linkArchiveMock.mockResolvedValue({ chat: chatRow({ archiveId: ARCHIVE_ID }) });

    const res = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
    ).send({ archiveId: ARCHIVE_ID });

    expect(res.status).toBe(200);
    expect(res.body.archiveId).toBe(ARCHIVE_ID);
    expect(linkArchiveMock).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      archiveId: ARCHIVE_ID,
      workspaceId: WS_ID,
      userId: "user-1",
    });
  });

  it("explicit-mode admin without a grant is denied before linkArchive; full-mode admin is allowed", async () => {
    privacyMode = "explicit";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow({ createdBy: "someone-else" }));

    const denied = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
    ).send({ archiveId: ARCHIVE_ID });
    expect(denied.status).toBe(404);
    expect(denied.body).toEqual({ error: "Chat not found" });
    expect(linkArchiveMock).not.toHaveBeenCalled();

    privacyMode = "full";
    linkArchiveMock.mockResolvedValue({ chat: chatRow({ archiveId: ARCHIVE_ID }) });
    const allowed = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
    ).send({ archiveId: ARCHIVE_ID });
    expect(allowed.status).toBe(200);
    expect(allowed.body.archiveId).toBe(ARCHIVE_ID);
    expect(linkArchiveMock).toHaveBeenCalledTimes(1);
  });
});

describe("chatExport — shared access on workspace and single-chat export", () => {
  function exportableChat(overrides: Record<string, unknown> = {}) {
    return chatRow({
      folder: null,
      messages: [
        { role: "user", content: "Hello", createdAt: new Date("2026-01-01"), metadata: null },
      ],
      ...overrides,
    });
  }

  it("single export returns 404 Chat not found for an absent chat", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
  });

  it("single export maps a missing workspace to the same non-enumerating 404 (not 500)", async () => {
    asPlain();
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValueOnce(null);

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
  });

  it("single export returns 404 Chat not found for an inaccessible (foreign) chat and keeps a full-row lookup", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      exportableChat({ createdBy: "someone-else" }),
    );

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    assertLookupCarriesAccessFields(lookup);
    expect(lookup.select).toBeUndefined();
  });

  it("single export returns the existing shape for a creator without a workspace grant", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      exportableChat({ createdBy: "user-1" }),
    );

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );

    expect(res.status).toBe(200);
    expect(res.body.chats[0].id).toBe(CHAT_ID);
    expect(res.body.chats[0].messages[0].content).toBe("Hello");
    expect(res.headers["content-disposition"]).toContain(".json");
  });

  it("single export: explicit-mode admin without a grant is denied; full-mode admin is allowed", async () => {
    privacyMode = "explicit";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      exportableChat({ createdBy: "someone-else" }),
    );

    const denied = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );
    expect(denied.status).toBe(404);
    expect(denied.body.error.code).toBe("chat_not_found");

    privacyMode = "full";
    const allowed = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body.chats[0].id).toBe(CHAT_ID);
  });

  it("workspace export filters chats through chatAccessWhere for a granted member", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "viewer");

    const res = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));

    expect(res.status).toBe(200);
    expect(prisma.chat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: WS_ID, deletedAt: null } }),
    );
  });

  it("workspace export: explicit-mode admin without a grant filters to the creator arm", async () => {
    privacyMode = "explicit";
    asAdmin();
    // The admin has visible chats in the creator arm (chatList parity).
    (prisma.chat.count as jest.Mock).mockResolvedValueOnce(1);

    const res = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));

    expect(res.status).toBe(200);
    expect(prisma.chat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: WS_ID, deletedAt: null, createdBy: "admin-1" },
      }),
    );
  });

  it("workspace export: callers with no workspace relationship get the non-enumerating 404 (no workspace.name leak)", async () => {
    privacyMode = "explicit";
    asPlain();
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({ name: "Secret Workspace" });
    (prisma.chat.count as jest.Mock).mockResolvedValueOnce(0);

    const res = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(res.text).not.toContain("Secret Workspace");
    expect(prisma.chat.findMany).not.toHaveBeenCalled();
  });

  it("workspace export: full-mode admin is unfiltered by creator; non-member plain user is scoped to self", async () => {
    privacyMode = "full";
    asAdmin();
    const adminRes = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));
    expect(adminRes.status).toBe(200);
    expect(prisma.chat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: WS_ID, deletedAt: null } }),
    );

    privacyMode = "explicit";
    asPlain();
    (prisma.chat.count as jest.Mock).mockResolvedValueOnce(1);
    const plainRes = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));
    expect(plainRes.status).toBe(200);
    expect(prisma.chat.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { workspaceId: WS_ID, deletedAt: null, createdBy: { in: ["user-1"] } },
      }),
    );
  });
});

describe("chatTokens and chatCost — shared access on per-chat routes", () => {
  function tokenLookup() {
    const calls = (prisma.chat.findFirst as jest.Mock).mock.calls;
    return calls[calls.length - 1][0];
  }

  it("per-chat tokens returns 404 Chat not found for an absent chat", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.workspaceTokenUsage.findMany).not.toHaveBeenCalled();
  });

  it("per-chat tokens returns 404 for an inaccessible (foreign) chat and selects createdBy/deletedAt", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.workspaceTokenUsage.findMany).not.toHaveBeenCalled();
    const lookup = tokenLookup();
    expect(lookup.where).toEqual({ id: CHAT_ID, workspaceId: WS_ID, deletedAt: null });
    expect(lookup.select).toEqual(
      expect.objectContaining({ createdBy: true, deletedAt: true, workspaceId: true }),
    );
    expect(lookup.select).not.toEqual({ id: true });
  });

  it("per-chat tokens returns the existing aggregation shape for a creator without a grant", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "user-1" }),
    );
    (prisma.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([
      { id: "usage-1", promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    ]);

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      totalInput: 10,
      totalOutput: 5,
      total: 15,
      perMessage: [{ id: "usage-1", role: "assistant", input: 10, output: 5, total: 15 }],
    });
  });

  it("per-chat tokens: explicit-mode admin without a grant is denied; full-mode admin is allowed", async () => {
    privacyMode = "explicit";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const denied = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );
    expect(denied.status).toBe(404);
    expect(denied.body).toEqual({ error: "Chat not found" });

    privacyMode = "full";
    const allowed = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body.total).toBe(0);
  });

  it("workspace-wide /tokens/today denies a plain user without a workspace grant (404)", async () => {
    asPlain();

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/tokens/today`),
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(prisma.workspaceTokenUsage.aggregate).not.toHaveBeenCalled();
  });

  it("workspace-wide /tokens/today denies an explicit-mode admin without a grant; full-mode admin is allowed", async () => {
    asAdmin();
    privacyMode = "explicit";

    const denied = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/tokens/today`),
    );
    expect(denied.status).toBe(404);
    expect(denied.body).toEqual({ error: "Workspace not found" });
    expect(prisma.workspaceTokenUsage.aggregate).not.toHaveBeenCalled();

    privacyMode = "full";
    const allowed = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/tokens/today`),
    );
    expect(allowed.status).toBe(200);
    expect(prisma.workspaceTokenUsage.aggregate).toHaveBeenCalledTimes(1);
  });

  it("per-chat cost returns 404 Chat not found for an absent chat", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(getChatCostMock).not.toHaveBeenCalled();
  });

  it("per-chat cost returns 404 for an inaccessible (foreign) chat and selects createdBy/deletedAt", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(getChatCostMock).not.toHaveBeenCalled();
    const lookup = tokenLookup();
    expect(lookup.where).toEqual({ id: CHAT_ID, workspaceId: WS_ID, deletedAt: null });
    expect(lookup.select).toEqual(
      expect.objectContaining({ createdBy: true, deletedAt: true, workspaceId: true }),
    );
    expect(lookup.select).not.toEqual({ id: true });
  });

  it("per-chat cost returns the existing shape for a granted member", async () => {
    asPlain();
    grants.set(`user-1:${WS_ID}`, "viewer");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );

    expect(res.status).toBe(200);
    expect(res.body.totalByCurrency).toEqual({ USD: 0.1 });
    expect(res.body.billedByCurrency).toEqual({ USD: 0.1 });
    expect(res.body.breakdown).toEqual([]);
    expect(getChatCostMock).toHaveBeenCalledWith({
      organizationId: "org-1",
      workspaceId: WS_ID,
      chatId: CHAT_ID,
      visibleUserIds: null,
    });
  });

  it("per-chat cost: explicit-mode admin without a grant is denied; full-mode admin is allowed", async () => {
    privacyMode = "explicit";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const denied = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );
    expect(denied.status).toBe(404);
    expect(denied.body).toEqual({ error: "Chat not found" });
    expect(getChatCostMock).not.toHaveBeenCalled();

    privacyMode = "full";
    const allowed = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );
    expect(allowed.status).toBe(200);
    expect(getChatCostMock).toHaveBeenCalledTimes(1);
  });

  it("workspace-wide /cost/today denies a plain user without a workspace grant (404)", async () => {
    asPlain();

    const res = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/cost/today`),
    );

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(getWorkspaceCostSinceMock).not.toHaveBeenCalled();
  });

  it("workspace-wide /cost/today denies an explicit-mode admin without a grant; full-mode admin is allowed", async () => {
    asAdmin();
    privacyMode = "explicit";

    const denied = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/cost/today`),
    );
    expect(denied.status).toBe(404);
    expect(denied.body).toEqual({ error: "Workspace not found" });
    expect(getWorkspaceCostSinceMock).not.toHaveBeenCalled();

    privacyMode = "full";
    const allowed = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/cost/today`),
    );
    expect(allowed.status).toBe(200);
    expect(getWorkspaceCostSinceMock).toHaveBeenCalledTimes(1);
  });
});

describe("Phase 277 (RBAC-03) — mode x surface matrix: none and granted-admin/owner rows", () => {
  const crudOps: Array<[string, () => request.Test]> = [
    ["rename", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`)).send({ name: "New" })],
    ["model", () => authed(request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/model`)).send({ model: "gpt-4o" })],
    ["move", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/move`)).send({ folderId: null })],
    ["pin", () => authed(request(app).post(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`))],
    ["unpin", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/pin`))],
    ["delete chat", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`))],
    ["delete message", () => authed(request(app).delete(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`))],
    ["edit message", () => authed(request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MSG_ID}`)).send({ content: "Edited" })],
  ];

  function exportableChat(overrides: Record<string, unknown> = {}) {
    return chatRow({
      folder: null,
      messages: [
        { role: "user", content: "Hello", createdAt: new Date("2026-01-01"), metadata: null },
      ],
      ...overrides,
    });
  }

  function stableBody(body: Record<string, unknown>) {
    const { exportDate: _exportDate, ...rest } = body;
    return rest;
  }

  it.each(crudOps)(
    "%s: none-mode admin without a grant mirrors explicit 404 Chat not found",
    async (_label, run) => {
      asAdmin();
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
        chatRow({ createdBy: "someone-else" }),
      );

      privacyMode = "explicit";
      const explicit = await run();
      privacyMode = "none";
      const none = await run();

      expect(explicit.status).toBe(404);
      expect(explicit.body).toEqual({ error: "Chat not found" });
      expect(none.status).toBe(explicit.status);
      expect(none.body).toEqual(explicit.body);
      expect(prisma.chat.update).not.toHaveBeenCalled();
      expect(prisma.chatMessage.update).not.toHaveBeenCalled();
      expect(prisma.chatMessage.delete).not.toHaveBeenCalled();
    },
  );

  it("archive: none-mode admin without a grant mirrors explicit 404 and never calls linkArchive", async () => {
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    privacyMode = "explicit";
    const explicit = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
    ).send({ archiveId: ARCHIVE_ID });
    privacyMode = "none";
    const none = await authed(
      request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
    ).send({ archiveId: ARCHIVE_ID });

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(linkArchiveMock).not.toHaveBeenCalled();
  });

  it("viewer-granted admin reaches the owner result on CRUD and archive in full, explicit and none", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    (prisma.chat.update as jest.Mock).mockResolvedValue(chatRow({ name: "Renamed" }));
    linkArchiveMock.mockResolvedValue({ chat: chatRow({ archiveId: ARCHIVE_ID }) });

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const renameRes = await authed(
        request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`),
      ).send({ name: "Renamed" });
      expect(renameRes.status).toBe(200);
      expect(renameRes.body.name).toBe("Renamed");

      const archiveRes = await authed(
        request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
      ).send({ archiveId: ARCHIVE_ID });
      expect(archiveRes.status).toBe(200);
      expect(archiveRes.body.archiveId).toBe(ARCHIVE_ID);
    }

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRename = await authed(
        request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`),
      ).send({ name: "Renamed" });
      expect(ownerRename.status).toBe(200);
      expect(ownerRename.body.name).toBe("Renamed");

      const ownerArchive = await authed(
        request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
      ).send({ archiveId: ARCHIVE_ID });
      expect(ownerArchive.status).toBe(200);
      expect(ownerArchive.body.archiveId).toBe(ARCHIVE_ID);
    }
  });

  it("owner non-admin keeps CRUD and archive access in full, explicit and none", async () => {
    grants.set(`user-1:${WS_ID}`, "owner");
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    (prisma.chat.update as jest.Mock).mockResolvedValue(chatRow({ name: "Renamed" }));
    linkArchiveMock.mockResolvedValue({ chat: chatRow({ archiveId: ARCHIVE_ID }) });

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const renameRes = await authed(
        request(app).put(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}`),
      ).send({ name: "Renamed" });
      expect(renameRes.status).toBe(200);
      expect(renameRes.body.name).toBe("Renamed");

      const archiveRes = await authed(
        request(app).patch(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/archive`),
      ).send({ archiveId: ARCHIVE_ID });
      expect(archiveRes.status).toBe(200);
      expect(archiveRes.body.archiveId).toBe(ARCHIVE_ID);
    }
  });

  it("single export: none-mode admin without a grant mirrors explicit 404 Chat not found", async () => {
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      exportableChat({ createdBy: "someone-else" }),
    );

    privacyMode = "explicit";
    const explicit = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );
    privacyMode = "none";
    const none = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
    );

    expect(explicit.status).toBe(404);
    expect(explicit.body.error.code).toBe("chat_not_found");
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
  });

  it("single export: viewer-granted admin exports in full, explicit and none(same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      exportableChat({ createdBy: "someone-else" }),
    );

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
      );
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
      const ownerRes = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
      );
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body.chats[0].id).toBe(CHAT_ID);
    }
  });

  it("single export: owner non-admin exports in full, explicit and none", async () => {
    grants.set(`user-1:${WS_ID}`, "owner");
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      exportableChat({ createdBy: "someone-else" }),
    );

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/export`),
      );
      expect(res.status).toBe(200);
      expect(res.body.chats[0].id).toBe(CHAT_ID);
    }
  });

  it("workspace export: none-mode admin without a grant mirrors explicit 404 Workspace not found", async () => {
    asAdmin();
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({ name: "Secret Workspace" });
    (prisma.chat.count as jest.Mock).mockResolvedValue(0);

    privacyMode = "explicit";
    const explicit = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));
    privacyMode = "none";
    const none = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(prisma.chat.findMany).not.toHaveBeenCalled();
  });

  it("workspace export: viewer-granted admin reads the workspace set in full, explicit and none(same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    (prisma.chat.findMany as jest.Mock).mockResolvedValue([
      exportableChat({ createdBy: "someone-else" }),
    ]);

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));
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
      const ownerRes = await authed(request(app).get(`/api/workspaces/${WS_ID}/chats/export`));
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body.chats[0].id).toBe(CHAT_ID);
    }
  });

  it("per-chat tokens: none-mode admin without a grant mirrors explicit 404 Chat not found", async () => {
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    privacyMode = "explicit";
    const explicit = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );
    privacyMode = "none";
    const none = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
    );

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(prisma.workspaceTokenUsage.findMany).not.toHaveBeenCalled();
  });

  it("per-chat tokens: viewer-granted admin reads tokens in full, explicit and none(same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    (prisma.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([
      { id: "usage-1", promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    ]);

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
      );
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(15);
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(adminBodies[i]).toEqual(adminBodies[0]);
    }

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/tokens`),
      );
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body).toEqual(adminBodies[0]);
    }
  });

  it("workspace /tokens/today: none-mode admin without a grant mirrors explicit 404 Workspace not found", async () => {
    asAdmin();

    privacyMode = "explicit";
    const explicit = await authed(request(app).get(`/api/workspaces/${WS_ID}/tokens/today`));
    privacyMode = "none";
    const none = await authed(request(app).get(`/api/workspaces/${WS_ID}/tokens/today`));

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(prisma.workspaceTokenUsage.aggregate).not.toHaveBeenCalled();
  });

  it("workspace /tokens/today: viewer-granted admin reads tokens in full, explicit and none(same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    (prisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(`/api/workspaces/${WS_ID}/tokens/today`));
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(15);
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(adminBodies[i]).toEqual(adminBodies[0]);
    }

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await authed(request(app).get(`/api/workspaces/${WS_ID}/tokens/today`));
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body).toEqual(adminBodies[0]);
    }
  });

  it("per-chat cost: none-mode admin without a grant mirrors explicit 404 Chat not found", async () => {
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    privacyMode = "explicit";
    const explicit = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );
    privacyMode = "none";
    const none = await authed(
      request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
    );

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(getChatCostMock).not.toHaveBeenCalled();
  });

  it("per-chat cost: viewer-granted admin reads cost in full, explicit and none(same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
      );
      expect(res.status).toBe(200);
      expect(res.body.totalByCurrency).toEqual({ USD: 0.1 });
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(adminBodies[i]).toEqual(adminBodies[0]);
    }

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await authed(
        request(app).get(`/api/workspaces/${WS_ID}/chats/${CHAT_ID}/cost`),
      );
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body).toEqual(adminBodies[0]);
    }
  });

  it("workspace /cost/today: none-mode admin without a grant mirrors explicit 404 Workspace not found", async () => {
    asAdmin();

    privacyMode = "explicit";
    const explicit = await authed(request(app).get(`/api/workspaces/${WS_ID}/cost/today`));
    privacyMode = "none";
    const none = await authed(request(app).get(`/api/workspaces/${WS_ID}/cost/today`));

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(getWorkspaceCostSinceMock).not.toHaveBeenCalled();
  });

  it("workspace /cost/today: viewer-granted admin reads cost in full, explicit and none(same as owner)", async () => {
    grants.set(`admin-1:${WS_ID}`, "viewer");
    asAdmin();

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await authed(request(app).get(`/api/workspaces/${WS_ID}/cost/today`));
      expect(res.status).toBe(200);
      expect(res.body.totalByCurrency).toEqual({ USD: 0.1 });
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(adminBodies[i]).toEqual(adminBodies[0]);
    }

    grants = new Map([[`user-1:${WS_ID}`, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await authed(request(app).get(`/api/workspaces/${WS_ID}/cost/today`));
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body).toEqual(adminBodies[0]);
    }
  });
});
