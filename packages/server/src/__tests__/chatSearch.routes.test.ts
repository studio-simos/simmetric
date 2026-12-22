// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 276 (plan 03, SEARCH-02, D-05/D-06) — route contract tests for
 * GET /api/workspaces/:workspaceId/chats/search with mocked Prisma / service.
 *
 * Pins:
 *  - auth -> tenant middleware chain on the router;
 *  - 400 invalid_query (canonical sendError envelope) for q < 2, q > 500,
 *    limit 0 and limit 51 when access is granted;
 *  - non-enumerating 404 `{ error: "Workspace not found" }` when the caller
 *    has no workspace role and zero visible chats;
 *  - role-null caller with visible chats forwards role: null and the
 *    resolved access context to searchChatMessages;
 *  - success envelope `{ results }` with default limit 20 and explicit limit;
 *  - thrown service error maps to the canonical 500 envelope.
 */

import "./helpers/setupEnv";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    workspace: { findFirst: jest.fn() },
    workspaceAccess: { findFirst: jest.fn() },
    projectAccess: { findFirst: jest.fn() },
    userSponsorship: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findUnique: jest.fn() },
    chat: { count: jest.fn().mockResolvedValue(0) },
  },
  withSoftDelete: (where: unknown) => where,
}));
const mockPrisma = require("../utils/prisma").default;

jest.mock("../middleware/auth", () => ({
  authMiddleware: jest.fn((_req: Request, _res: Response, next: NextFunction) => next()),
}));
jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: jest.fn((_req: Request, _res: Response, next: NextFunction) => next()),
}));

jest.mock("../middleware/rbac", () => ({
  requireWorkspaceAccess: (_req: Request, _res: Response, next: NextFunction) => next(),
  // accessService imports resolveWorkspaceRole from this module.
  resolveWorkspaceRole: jest.fn(),
}));
const mockResolveWorkspaceRole = require("../middleware/rbac").resolveWorkspaceRole as jest.Mock;

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn().mockResolvedValue({ value: "explicit" }),
}));
const mockGetSetting = require("../services/systemConfigService").getSetting as jest.Mock;

jest.mock("../services/chatSearchService", () => ({
  searchChatMessages: jest.fn(),
}));
const mockSearchChatMessages = require("../services/chatSearchService").searchChatMessages as jest.Mock;

import chatSearchRoutes from "../routes/chatSearch";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";

const WS_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const USER_ID = "user-276-03";
const PLAIN_USER = { id: USER_ID, roles: [] };
const RESULT_ROW = {
  chatId: "chat-1",
  chatTitle: "Support chat",
  messageId: "msg-1",
  role: "user",
  snippet: "hello search term",
  createdAt: "2026-12-22T10:00:00.000Z",
  match: "content",
};

let workspaceRole: string | null = "editor";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { userId: string }).userId = USER_ID;
    (req as unknown as { user: unknown }).user = PLAIN_USER;
    (req as unknown as { organizationId: string }).organizationId = "org-276";
    next();
  });
  app.use("/api/workspaces", chatSearchRoutes);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  workspaceRole = "editor";
  mockGetSetting.mockResolvedValue({ value: "explicit" });
  (mockPrisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (mockPrisma.chat.count as jest.Mock).mockResolvedValue(0);
  mockSearchChatMessages.mockResolvedValue([RESULT_ROW]);
  mockResolveWorkspaceRole.mockImplementation(async () => workspaceRole);
});

describe("GET /api/workspaces/:workspaceId/chats/search — auth and tenant chain", () => {
  it("runs authMiddleware then tenantContextMiddleware", async () => {
    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "hello" });

    expect(res.status).toBe(200);
    expect(authMiddleware).toHaveBeenCalled();
    expect(tenantContextMiddleware).toHaveBeenCalled();
  });
});

describe("GET /api/workspaces/:workspaceId/chats/search — query validation (400)", () => {
  it.each([
    ["q shorter than 2 characters", { q: "a" }],
    ["q longer than 500 characters", { q: "x".repeat(501) }],
    ["limit 0", { q: "hello", limit: "0" }],
    ["limit 51", { q: "hello", limit: "51" }],
  ])("returns 400 invalid_query for %s", async (_label, query) => {
    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query(query);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_query");
    expect(res.body.error.message).toBe("Invalid query parameters");
    expect(res.body.error.details).toBeDefined();
    expect(mockSearchChatMessages).not.toHaveBeenCalled();
  });
});

describe("GET /api/workspaces/:workspaceId/chats/search — access (404)", () => {
  it("returns the non-enumerating 404 when role is null and visible chat count is 0", async () => {
    workspaceRole = null;
    (mockPrisma.chat.count as jest.Mock).mockResolvedValue(0);

    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "hello" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(mockPrisma.chat.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        workspaceId: WS_ID,
        deletedAt: null,
        createdBy: { in: [USER_ID] },
      }),
    });
    expect(mockSearchChatMessages).not.toHaveBeenCalled();
  });

  it("calls searchChatMessages with role: null and the resolved ctx when visible chats exist", async () => {
    workspaceRole = null;
    (mockPrisma.chat.count as jest.Mock).mockResolvedValue(2);

    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "hello" });

    expect(res.status).toBe(200);
    expect(mockSearchChatMessages).toHaveBeenCalledTimes(1);
    expect(mockSearchChatMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WS_ID,
        organizationId: "org-276",
        role: null,
        query: "hello",
        limit: 20,
        ctx: expect.objectContaining({
          actor: expect.objectContaining({ userId: USER_ID, organizationId: "org-276" }),
          scope: { visibleUserIds: [USER_ID] },
          mode: "explicit",
        }),
      }),
    );
  });
});

describe("GET /api/workspaces/:workspaceId/chats/search — success envelope", () => {
  it("returns { results } with default limit 20", async () => {
    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "hello" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ results: [RESULT_ROW] });
    expect(mockSearchChatMessages).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 20, query: "hello", role: "editor" }),
    );
  });

  it("forwards an explicit limit", async () => {
    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "hello", limit: "5" });

    expect(res.status).toBe(200);
    expect(mockSearchChatMessages).toHaveBeenCalledWith(expect.objectContaining({ limit: 5 }));
  });

  it("trims q via the schema before calling the service", async () => {
    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "  hello world  " });

    expect(res.status).toBe(200);
    expect(mockSearchChatMessages).toHaveBeenCalledWith(
      expect.objectContaining({ query: "hello world" }),
    );
  });
});

describe("GET /api/workspaces/:workspaceId/chats/search — error handling", () => {
  it("maps a thrown service error to the canonical 500 envelope", async () => {
    mockSearchChatMessages.mockRejectedValueOnce(new Error("db exploded"));

    const res = await request(buildApp())
      .get(`/api/workspaces/${WS_ID}/chats/search`)
      .query({ q: "hello" });

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(res.body.error.message).toBe("Internal server error");
    expect(JSON.stringify(res.body)).not.toContain("db exploded");
  });
});
