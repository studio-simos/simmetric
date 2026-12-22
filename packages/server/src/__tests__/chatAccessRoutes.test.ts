// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 (plan 04) — route-level access pins for the core chat surfaces:
 * creation (POST /chat and POST /chat/stream), continuation, widget-session
 * continuation and stop.
 *
 * Pins (D-04, D-05, D-06, D-07):
 *  - a supplied inaccessible / soft-deleted chatId returns 404 chat_not_found
 *    and never silently creates a chat;
 *  - an accessible supplied chatId continues without creating;
 *  - an absent chatId creates once with createdBy stamped from the actor;
 *  - the privacy-aware workspace write gate runs on the two JWT entry points
 *    only: an explicit-mode admin without a workspace grant is denied, a
 *    full-mode admin is allowed, a viewer is denied, an editor is allowed;
 *  - the internalWidget delegate path (service account, resolveWorkspaceRole
 *    returning null) creates and continues through handleChatStream and is
 *    never hit by the workspace write gate;
 *  - the widget-session continuation selects only the matching session chat;
 *  - with X-Widget-Session-Id present, a supplied chatId belonging to another
 *    session (or with null widgetSessionId) returns 404 chat_not_found;
 *  - a widget-session continuation on a legacy NULL-createdBy chat returns
 *    404 chat_not_found (D-02 residual gap, fail-closed);
 *  - stop returns 404 for an inaccessible chat and passes an accessible one.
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

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../agent/orchestrator", () => ({
  runAgent: jest.fn(),
  runAgentStreaming: jest.fn(),
}));

jest.mock("../agent/builtinSkills", () => ({}));
jest.mock("../services/templateService", () => ({
  seedTemplates: jest.fn(),
  resolveSystemPrompt: jest.fn(),
  resolveSkills: jest.fn(),
  getTemplateForWorkspace: jest.fn(),
}));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(),
}));
jest.mock("../services/dlpFilter", () => {
  const actual = jest.requireActual("../services/dlpFilter");
  return { ...actual };
});
jest.mock("../filters/plugins/dlp", () => {
  const actual = jest.requireActual("../filters/plugins/dlp");
  return {
    ...actual,
    getAndClearDlpMatches: jest.fn().mockReturnValue([]),
  };
});
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
// Phase 276 (SEARCH-01, D-02): mock the shared search helper so chat writes
// never depend on ftsService constants or $executeRaw.
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/wikiLinkService", () => ({
  resolveWikilinks: jest.fn().mockResolvedValue([]),
  extractWikilinkSlugs: jest.fn().mockReturnValue([]),
}));
jest.mock("../services/widgetAnalyticsService", () => ({ recordWidgetEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/postProcessingService", () => ({
  generateAutoTitle: jest.fn().mockResolvedValue(undefined),
  generateTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
  generateBatchedTitleTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../routes/push", () => {
  const router = jest.requireActual("express").Router();
  return { __esModule: true, default: router, sendPushNotification: jest.fn().mockResolvedValue(undefined) };
});

// Mutable acting user for the JWT entry points / delegate surrogate.
type TestActor = { id: string; user: Record<string, unknown> };
let currentActor: TestActor = { id: "user-1", user: { id: "user-1", roles: [] } };

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: Request, _res: Response, next: NextFunction) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      _res.status(401).json({ error: "Authentication required" });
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
import { runAgent, runAgentStreaming } from "../agent/orchestrator";
import { getSetting } from "../services/systemConfigService";
import { indexChatMessageVector } from "../services/chatSearchService";
import chatRoutes, { handleChatStream } from "../routes/chat";

const resolveWorkspaceRole = require("../middleware/rbac").resolveWorkspaceRole as jest.Mock;

const WS_ID = "550e8400-e29b-41d4-a716-4466554400aa";
const CHAT_ID = "550e8400-e29b-41d4-a716-4466554400bb";
const OTHER_CHAT_ID = "550e8400-e29b-41d4-a716-4466554400cc";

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
const SERVICE_ACCOUNT_USER = { id: "service-account-001", username: "widget-service", roles: [] };

function hasAdminSettings(user: unknown): boolean {
  const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
    ?.roles;
  return Boolean(
    roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
  );
}

let privacyMode = "explicit";
let grants = new Map<string, "owner" | "editor" | "viewer">();

const app = express();
app.use(express.json());
app.use("/api/workspaces", chatRoutes);
// Surrogate of internalWidget.ts's delegate route: authenticates the
// service-account actor and calls the shared handleChatStream core directly
// (no JWT workspace write gate in front of it).
app.post("/api/internal/widget/chat/stream", async (req: Request, res: Response) => {
  (req as unknown as { userId: string }).userId = "service-account-001";
  (req as unknown as { user: unknown }).user = SERVICE_ACCOUNT_USER;
  (req as unknown as { organizationId: string }).organizationId = "org-1";
  await handleChatStream(req, res, WS_ID);
});

function asUser(id: string, user: Record<string, unknown>): TestActor {
  return { id, user };
}

function postChat(body: Record<string, unknown>, actor: TestActor = currentActor) {
  currentActor = actor;
  return request(app)
    .post(`/api/workspaces/${WS_ID}/chat`)
    .set("Authorization", "Bearer test-token")
    .send(body);
}

function postChatStream(body: Record<string, unknown>, actor: TestActor = currentActor) {
  currentActor = actor;
  return request(app)
    .post(`/api/workspaces/${WS_ID}/chat/stream`)
    .set("Authorization", "Bearer test-token")
    .send(body);
}

function postStop(chatId: string, actor: TestActor = currentActor) {
  currentActor = actor;
  return request(app)
    .post(`/api/workspaces/${WS_ID}/chat/${chatId}/stop`)
    .set("Authorization", "Bearer test-token");
}

function postDelegate(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  let reqBuilder = request(app).post("/api/internal/widget/chat/stream");
  for (const [k, v] of Object.entries(headers)) {
    reqBuilder = reqBuilder.set(k, v);
  }
  return reqBuilder.send(body);
}

function agentResult() {
  return {
    response: "ok",
    sources: [],
    toolCalls: [],
    iterations: 1,
    tokenUsage: null,
    providerType: "ollama",
    resolvedModel: "gemma:latest",
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  grants = new Map();
  currentActor = asUser("user-1", PLAIN_USER);

  (getSetting as jest.Mock).mockImplementation(async (key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode };
    if (key === "DLP_BYPASS_ROLES") return { value: "false" };
    return { value: "false" };
  });

  resolveWorkspaceRole.mockImplementation(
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

  (runAgent as jest.Mock).mockResolvedValue(agentResult());
  (runAgentStreaming as jest.Mock).mockImplementation(
    async (_p: unknown, onToken: (t: string) => void) => {
      onToken("ok");
      return agentResult();
    },
  );

  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.chat.create as jest.Mock).mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
    id: CHAT_ID,
    workspaceId: WS_ID,
    providerId: null,
    model: null,
    deletedAt: null,
    archiveId: null,
    ...data,
  }));
  (prisma.chatMessage.create as jest.Mock).mockImplementation(
    ({ data }: { data: Record<string, unknown> }) => ({
      id: `${String(data.role ?? "msg")}-msg-1`,
    }),
  );
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.document.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.archive.findMany as jest.Mock).mockResolvedValue([]);
});

describe("chat creation/continuation — supplied chatId rule (D-05)", () => {
  it("an absent supplied chatId returns 404 chat_not_found and does NOT create a chat", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await postChat({ message: "hello", chatId: OTHER_CHAT_ID }, actor);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("a soft-deleted supplied chatId returns 404 chat_not_found and does NOT create a chat (streaming)", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: OTHER_CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "user-1",
      deletedAt: new Date("2026-01-01T00:00:00Z"),
      widgetSessionId: null,
    });

    const res = await postChatStream({ message: "hello", chatId: OTHER_CHAT_ID }, actor);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
    expect(runAgentStreaming).not.toHaveBeenCalled();
  });

  it("an accessible supplied chatId continues without creating (streaming, full-row lookup)", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: OTHER_CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "someone-else",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: null,
    });

    const res = await postChatStream({ message: "continue", chatId: OTHER_CHAT_ID }, actor);

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${OTHER_CHAT_ID}"`);
    expect(prisma.chat.create).not.toHaveBeenCalled();
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(lookup).toEqual({ where: { id: OTHER_CHAT_ID, workspaceId: WS_ID } });
  });

  it("an absent chatId creates once with createdBy stamped from the authenticated actor", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);

    const res = await postChat({ message: "first" }, actor);

    expect(res.status).toBe(200);
    expect(prisma.chat.create).toHaveBeenCalledTimes(1);
    const createArg = (prisma.chat.create as jest.Mock).mock.calls[0][0];
    expect(createArg.data.createdBy).toBe("user-1");
    // Phase 276 (SEARCH-01, D-02): the created user and assistant rows are
    // indexed via the shared helper with their created ids.
    expect(indexChatMessageVector).toHaveBeenCalledWith("user-msg-1");
    expect(indexChatMessageVector).toHaveBeenCalledWith("assistant-msg-1");
  });
});

describe("privacy-aware workspace write gate on the two JWT entry points (D-07)", () => {
  it("explicit-mode admin without a workspace grant is denied on POST /chat (404 Workspace not found)", async () => {
    privacyMode = "explicit";
    const admin = asUser("admin-1", ADMIN_USER);

    const res = await postChat({ message: "hello" }, admin);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(prisma.chat.create).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("explicit-mode admin without a workspace grant is denied on POST /chat/stream (404 Workspace not found)", async () => {
    privacyMode = "explicit";
    const admin = asUser("admin-1", ADMIN_USER);

    const res = await postChatStream({ message: "hello" }, admin);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(prisma.chat.create).not.toHaveBeenCalled();
    expect(runAgentStreaming).not.toHaveBeenCalled();
  });

  it("none-mode admin without a grant mirrors explicit on POST /chat and POST /chat/stream (404 Workspace not found)", async () => {
    const admin = asUser("admin-1", ADMIN_USER);

    privacyMode = "explicit";
    const explicitChat = await postChat({ message: "hello" }, admin);
    const explicitStream = await postChatStream({ message: "hello" }, admin);
    privacyMode = "none";
    const noneChat = await postChat({ message: "hello" }, admin);
    const noneStream = await postChatStream({ message: "hello" }, admin);

    expect(explicitChat.status).toBe(404);
    expect(explicitChat.body).toEqual({ error: "Workspace not found" });
    expect(noneChat.status).toBe(explicitChat.status);
    expect(noneChat.body).toEqual(explicitChat.body);
    expect(explicitStream.status).toBe(404);
    expect(explicitStream.body).toEqual({ error: "Workspace not found" });
    expect(noneStream.status).toBe(explicitStream.status);
    expect(noneStream.body).toEqual(explicitStream.body);
    expect(prisma.chat.create).not.toHaveBeenCalled();
    expect(runAgent).not.toHaveBeenCalled();
    expect(runAgentStreaming).not.toHaveBeenCalled();
  });

  it("an editor-granted admin is allowed in explicit and none (and streams in none)", async () => {
    grants.set(`admin-1:${WS_ID}`, "editor");
    const admin = asUser("admin-1", ADMIN_USER);

    privacyMode = "explicit";
    const explicit = await postChat({ message: "hello" }, admin);
    privacyMode = "none";
    const none = await postChat({ message: "hello" }, admin);
    const noneStream = await postChatStream({ message: "hello" }, admin);

    expect(explicit.status).toBe(200);
    expect(none.status).toBe(200);
    expect(noneStream.status).toBe(200);
    expect(prisma.chat.create).toHaveBeenCalledTimes(3);
  });

  it("an owner non-admin is allowed in explicit and none", async () => {
    grants.set(`user-1:${WS_ID}`, "owner");
    const actor = asUser("user-1", PLAIN_USER);

    privacyMode = "explicit";
    const explicit = await postChat({ message: "hello" }, actor);
    privacyMode = "none";
    const none = await postChat({ message: "hello" }, actor);

    expect(explicit.status).toBe(200);
    expect(none.status).toBe(200);
    expect(prisma.chat.create).toHaveBeenCalledTimes(2);
  });

  it("full-mode admin is allowed to create without a workspace grant", async () => {
    privacyMode = "full";
    const admin = asUser("admin-1", ADMIN_USER);

    const res = await postChat({ message: "hello" }, admin);

    expect(res.status).toBe(200);
    expect(prisma.chat.create).toHaveBeenCalledTimes(1);
    expect((prisma.chat.create as jest.Mock).mock.calls[0][0].data.createdBy).toBe("admin-1");
  });

  it("a viewer grant is rejected by the editor+ write grade", async () => {
    grants.set(`user-1:${WS_ID}`, "viewer");
    const actor = asUser("user-1", PLAIN_USER);

    const res = await postChat({ message: "hello" }, actor);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("an editor grant is allowed (editor+ write grade preserved for non-admin members)", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);

    const res = await postChat({ message: "hello" }, actor);

    expect(res.status).toBe(200);
    expect(prisma.chat.create).toHaveBeenCalledTimes(1);
  });
});

describe("internalWidget delegate path — no workspace write gate (D-06)", () => {
  it("service account with no workspace role creates a widget chat through handleChatStream", async () => {
    privacyMode = "explicit";
    // resolveWorkspaceRole returns null for the service account (no grant, non-admin).
    const res = await postDelegate({ message: "hi" });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    expect(prisma.chat.create).toHaveBeenCalledTimes(1);
    expect((prisma.chat.create as jest.Mock).mock.calls[0][0].data.createdBy).toBe("service-account-001");
  });

  it("service account continues its own chat through handleChatStream", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "service-account-001",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: null,
    });

    const res = await postDelegate({ message: "continue", chatId: CHAT_ID });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("widget-session continuation selects only the matching session/workspace chat", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "service-account-001",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: "sess-1",
    });

    const res = await postDelegate({ message: "second" }, { "X-Widget-Session-Id": "sess-1" });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    expect(prisma.chat.create).not.toHaveBeenCalled();
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(lookup).toEqual({
      where: { widgetSessionId: "sess-1", workspaceId: WS_ID, deletedAt: null },
      orderBy: { updatedAt: "desc" },
    });
  });

  it("widget-session continuation ignores soft-deleted chats and creates a fresh chat instead of pinning 404", async () => {
    // The query filters deletedAt: null, so a soft-deleted latest chat is not
    // returned; the one-thread-per-session contract creates a fresh chat.
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await postDelegate({ message: "after delete" }, { "X-Widget-Session-Id": "sess-1" });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    expect(prisma.chat.create).toHaveBeenCalledTimes(1);
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(lookup.where).toEqual({
      widgetSessionId: "sess-1",
      workspaceId: WS_ID,
      deletedAt: null,
    });
  });

  it("with X-Widget-Session-Id, a supplied chatId of another session returns 404 chat_not_found and does not create", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "service-account-001",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: "sess-2",
    });

    const res = await postDelegate(
      { message: "hijack", chatId: CHAT_ID },
      { "X-Widget-Session-Id": "sess-1" },
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
    expect(runAgentStreaming).not.toHaveBeenCalled();
  });

  it("with X-Widget-Session-Id, a supplied chatId with null widgetSessionId returns 404 chat_not_found", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "service-account-001",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: null,
    });

    const res = await postDelegate(
      { message: "hijack", chatId: CHAT_ID },
      { "X-Widget-Session-Id": "sess-1" },
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("widget-session continuation on a legacy NULL-createdBy chat returns 404 chat_not_found (D-02 residual gap)", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: null,
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: "sess-1",
    });

    const res = await postDelegate({ message: "legacy" }, { "X-Widget-Session-Id": "sess-1" });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it.each(["explicit", "none"] as const)(
    "%s-mode service account creates a widget chat through handleChatStream",
    async (mode) => {
      privacyMode = mode;
      const res = await postDelegate({ message: "hi" });

      expect(res.status).toBe(200);
      expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
      expect(prisma.chat.create).toHaveBeenCalledTimes(1);
      expect((prisma.chat.create as jest.Mock).mock.calls[0][0].data.createdBy).toBe("service-account-001");
    },
  );

  it.each(["explicit", "none"] as const)(
    "%s-mode service account continues its own chat through handleChatStream",
    async (mode) => {
      privacyMode = mode;
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
        id: CHAT_ID,
        workspaceId: WS_ID,
        createdBy: "service-account-001",
        deletedAt: null,
        providerId: null,
        model: null,
        widgetSessionId: null,
      });

      const res = await postDelegate({ message: "continue", chatId: CHAT_ID });

      expect(res.status).toBe(200);
      expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
      expect(prisma.chat.create).not.toHaveBeenCalled();
    },
  );

  it("none-mode widget-session continuation selects only the matching session chat", async () => {
    privacyMode = "none";
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "service-account-001",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: "sess-1",
    });

    const res = await postDelegate({ message: "second" }, { "X-Widget-Session-Id": "sess-1" });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    expect(prisma.chat.create).not.toHaveBeenCalled();
    expect((prisma.chat.findFirst as jest.Mock).mock.calls[0][0]).toEqual({
      where: { widgetSessionId: "sess-1", workspaceId: WS_ID, deletedAt: null },
      orderBy: { updatedAt: "desc" },
    });
  });

  it("none-mode widget-session continuation rejects a chatId of another session with 404 chat_not_found", async () => {
    privacyMode = "none";
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "service-account-001",
      deletedAt: null,
      providerId: null,
      model: null,
      widgetSessionId: "sess-2",
    });

    const res = await postDelegate(
      { message: "hijack", chatId: CHAT_ID },
      { "X-Widget-Session-Id": "sess-1" },
    );

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });
});

describe("POST /:workspaceId/chat/:chatId/stop — shared chat access (D-05)", () => {
  it("returns 404 chat_not_found for an inaccessible (soft-deleted) chat", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "user-1",
      deletedAt: new Date("2026-01-01T00:00:00Z"),
    });

    const res = await postStop(CHAT_ID, actor);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "chat_not_found" });
  });

  it("returns 404 chat_not_found for an absent chat", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await postStop(CHAT_ID, actor);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "chat_not_found" });
  });

  it("passes an accessible chat through to the active-run abort lookup (full-row lookup, no select)", async () => {
    grants.set(`user-1:${WS_ID}`, "editor");
    const actor = asUser("user-1", PLAIN_USER);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WS_ID,
      createdBy: "someone-else",
      deletedAt: null,
    });

    const res = await postStop(CHAT_ID, actor);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ aborted: false });
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(lookup).toEqual({ where: { id: CHAT_ID, workspaceId: WS_ID } });
  });
});
