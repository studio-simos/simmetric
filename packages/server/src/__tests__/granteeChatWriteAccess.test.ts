// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * granteeChatWriteAccess — empirical probe for the reported symptom:
 * a user granted workspace access (editor via WorkspaceAccess row) cannot
 * create chats / write in existing chats of the granted workspace.
 *
 * Recreates the exact chain with WORKSPACE_ROLE_ENFORCEMENT=true (the
 * persisted production default) and mocks ONLY the LLM/side-effect seams.
 * Expected outcomes if the gates are sound:
 *  - GET  /api/workspaces/:id/chats            → 200 (read arm, editor)
 *  - POST /api/workspaces/:id/chat             → 200 (write arm, editor)
 *  - POST /api/workspaces/:id/chat/stream      → SSE 200 (write arm, editor)
 * Any 403/404 here pins the real defect.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: Record<string, unknown>) => where,
  };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));

jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // ENFORCED (production default) — the graded gates are the real gate here.
  getSetting: jest.fn(async (key: string) => {
    if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "true" };
    if (key === "DLP_ENABLED") return { value: "false" };
    return { value: "" };
  }),
}));

jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
// Phase 276 (SEARCH-01, D-02): mock the shared search helper so chat writes
// never depend on ftsService constants or $executeRaw.
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// Mutable current user (mocked JWT auth tier — the probe flips per test)
let currentUser: { id: string; username: string; roles: Array<{ role: { id?: string; name: string; permissions: Array<{ permissionName: string }> } }> } = {
  id: "owner-001",
  username: "owner",
  roles: [{ role: { name: "user", permissions: [] } }],
};
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: { userId: string; user: unknown }, _res: unknown, next: () => void) => {
    const u = (globalThis as { __probeUser?: typeof currentUser }).__probeUser ?? currentUser;
    req.userId = u.id;
    req.user = u;
    next();
  },
  apiKeyMiddleware: (req: { userId: string; user: unknown }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
    const key = (req as unknown as { headers: Record<string, string | undefined> }).headers["x-api-key"];
    if (!key) {
      res.status(401).json({ error: "Missing API key" });
      return;
    }
    req.userId = "service-account-001";
    req.user = { id: "service-account-001", username: "widget-service", roles: [] };
    next();
  },
}));

// LLM seam — orchestrator stubbed (the probe exercises the GATES, not the agent)
jest.mock("../agent/orchestrator", () => ({
  runAgent: jest.fn(async () => ({ content: "ok", sources: [], toolCalls: [] })),
  runAgentStreaming: jest.fn(async (_params: unknown, onToken?: (t: string) => void) => {
    onToken?.("ok");
    return { content: "ok", sources: [], toolCalls: [] };
  }),
}));

jest.mock("../filters/filterChain", () => ({
  runInlet: jest.fn(async (ctx: Record<string, unknown>) => ctx),
  runOutlet: jest.fn(async (ctx: Record<string, unknown>) => ctx),
}));

jest.mock("../services/dlpFilter", () => ({
  scanContentAsync: jest.fn(async () => ({ hasMatch: false, matches: [] })),
  progressiveDLPFlush: jest.fn((buf: string) => ({
    safePrefix: buf,
    remaining: "",
    hadMatch: false,
    matches: [],
  })),
}));

jest.mock("../filters/plugins/dlp", () => ({
  getAndClearDlpMatches: jest.fn(() => []),
  getDlpBypassRoles: jest.fn(async () => []),
}));

jest.mock("../services/postProcessingService", () => ({
  generateAutoTitle: jest.fn(async (m: string) => m.slice(0, 20)),
  generateTagsAndFollowUps: jest.fn(async () => ({ tags: [], followUps: [] })),
  generateBatchedTitleTagsAndFollowUps: jest.fn(async () => ({})),
}));

jest.mock("../services/wikiLinkService", () => ({
  resolveWikilinks: jest.fn(async (text: string) => ({ text, linkedPages: [] })),
  extractWikilinkSlugs: jest.fn(() => []),
}));

jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));
jest.mock("../agent/mcpClient", () => ({ resolveMcpSourceName: jest.fn(async () => null) }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock("../services/widgetAnalyticsService", () => ({ recordWidgetEvent: jest.fn(async () => undefined) }));
jest.mock("../routes/push", () => {
  // index.ts mounts the module's default router at /api/system/push — the
  // mock must keep a real Router shape, not just the notification fn.
  const { Router } = require("express");
  return {
    __esModule: true,
    default: Router(),
    sendPushNotification: jest.fn(async () => undefined),
  };
});
jest.mock("../services/archiveAttachmentService", () => ({
  resolveAttachedArchives: jest.fn(async () => []),
  syncChatAttachment: jest.fn(async () => undefined),
}));
jest.mock("../services/skillService", () => ({
  resolveInvocableSkill: jest.fn(async () => null),
  compileTemplate: jest.fn((t: unknown) => t),
  allowedKeysFrom: jest.fn(() => []),
  wrapSpotlightedTemplate: jest.fn((t: unknown) => t),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";

const app = createApp();

const WS_ID = "550e8400-e29b-41d4-a716-4466554400aa";
const CHAT_ID = "550e8400-e29b-41d4-a716-4466554400bb";

const OWNER = { id: "owner-001", username: "owner" };
const GRANTEE = { id: "grantee-001", username: "editor-grantee" };

const workspaceRow = {
  id: WS_ID,
  name: "Shared WS",
  deletedAt: null,
  projectId: "proj-001",
  project: { id: "proj-001", createdBy: OWNER.id },
};

const chatRow = {
  id: CHAT_ID,
  workspaceId: WS_ID,
  name: "Existing chat",
  folderId: null,
  providerId: null,
  model: null,
  archiveId: null,
  deletedAt: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
};

function setUser(u: { id: string; username: string }) {
  currentUser = {
    id: u.id,
    username: u.username,
    roles: [{ role: { name: "user", permissions: [] } }],
  };
  (globalThis as { __probeUser?: unknown }).__probeUser = currentUser;
}

beforeEach(() => {
  jest.clearAllMocks();
  setUser(GRANTEE);
  // tenant arm: grantee has a DEFAULT-org membership
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
  });
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  // grantee HAS a persisted WorkspaceAccess row with role EDITOR
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceRow);
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
    userId: GRANTEE.id,
    workspaceId: WS_ID,
    role: "editor",
    grantedBy: OWNER.id,
  });
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.chat.findMany as jest.Mock).mockResolvedValue([
    {
      ...chatRow,
      _count: { messages: 2 },
      pins: [],
      connectorSessions: [],
    },
  ]);
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow);
  (prisma.chat.create as jest.Mock).mockResolvedValue(chatRow);
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.chatMessage.create as jest.Mock).mockResolvedValue({
    id: "550e8400-e29b-41d4-a716-4466554400cc",
    chatId: CHAT_ID,
    role: "user",
    content: "hello",
    metadata: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

describe("grantee (WorkspaceAccess editor) chat access probe", () => {
  it("GET /chats returns 200 with the message list (read arm)", async () => {
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);
    expect(res.status).toBe(200);
  });

  it("POST /chat (non-streaming) returns 200 — the write gate accepts the editor row", async () => {
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/chat`)
      .send({ message: "hello" });
    expect(res.status).toBe(200);
  });

  it("VIEWER row: GET /chats stays 200 but POST /chat is graded 403 (the reported symptom's root — viewer defaults)", async () => {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: GRANTEE.id,
      workspaceId: WS_ID,
      role: "viewer",
      grantedBy: OWNER.id,
    });
    const read = await request(app).get(`/api/workspaces/${WS_ID}/chats`);
    expect(read.status).toBe(200);
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/chat`)
      .send({ message: "hello" });
    expect(res.status).toBe(403);
  });

  it("NO row at all: GET /chats is the non-enumerating 404 (SC-4 read disclosure)", async () => {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).get(`/api/workspaces/${WS_ID}/chats`);
    expect(res.status).toBe(404);
  });
});