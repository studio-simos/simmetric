// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 222 (PRIVIND, D-06/D-07) — the SCOPED privacy-ledger reads: the chat
 * arm rides the workspace-membership arm (byte-identical "Chat not found"
 * 404), the document arm mirrors the GET /:documentId visibleSet tri-check
 * (non-oracle 404). The admin permission privacy:ledger:read is NEVER used
 * here (grep-gated; P-prohibition 5). Plus the D-03 user-row additive merge.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma, withSoftDelete: (w: unknown) => w };
});

const PLAIN_USER = { id: "user-001", roles: [] };
const ADMIN_USER = {
  id: "admin-001",
  roles: [{ role: { name: "admin", permissions: [{ permissionName: "admin:settings" }] } }],
};
let currentActor: { id: string; user: Record<string, unknown> } = {
  id: "user-001",
  user: PLAIN_USER,
};

jest.mock("../middleware/auth", () => ({
  __esModule: true,
  authMiddleware: (req: { userId?: string; user?: unknown; organizationId?: string }, _res: unknown, next: () => void) => {
    req.userId = currentActor.id;
    req.user = currentActor.user;
    req.organizationId = "org-default";
    void _res;
    next();
  },
  apiKeyMiddleware: (req: { userId?: string }, _res: unknown, next: () => void) => {
    req.userId = "service-account";
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  __esModule: true,
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const denyWorkspaceAccess = { deny: false };
jest.mock("../middleware/rbac", () => ({
  __esModule: true,
  // The REAL requireWorkspaceAccess is a bare (req,res,next) middleware
  // (chatList usage) — the mock must BE one, not a factory, or express
  // discards the returned arrow and the request hangs.
  requireWorkspaceAccess: (req: unknown, res: { status(n: number): { json(o: unknown): void }; json(o: unknown): void }, next: () => void) => {
    void req;
    if (denyWorkspaceAccess.deny) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  },
  requireWorkspaceWriteAccess: () => (_req: unknown, res: { status(n: number): { json(o: unknown): void }; json(o: unknown): void }, next: () => void) => {
    void res;
    if (denyWorkspaceAccess.deny) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  },
  requirePermission: (perm: unknown) => (_req: unknown, res: { status(n: number): { json(o: unknown): void }; json(o: unknown): void }, next: () => void) => {
    void res;
    void perm;
    if (denyWorkspaceAccess.deny) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  },
  // Phase 274 (D-04/D-07): the shared accessService resolves workspace roles
  // through this single resolver — the suite drives grants and admin bypass.
  resolveWorkspaceRole: jest.fn(),
} as never));

jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(),
}));

// Phase 276 (SEARCH-01, D-02): mock the shared search helper so chat writes
// never depend on ftsService constants or $executeRaw.
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));

const mockScope = { scope: { visibleUserIds: null as string[] | null } };
jest.mock("../services/visibilityScopeService", () => {
  const actual = jest.requireActual("../services/visibilityScopeService");
  return {
    __esModule: true,
    creatorArm: (actual as { creatorArm: unknown }).creatorArm,
    isCreatorInScope: (actual as { isCreatorInScope: unknown }).isCreatorInScope,
    // Mocked resolution — tests drive the terminal arm.
    getVisibilityScope: jest.fn(() => mockScope.scope),
    resolveVisibilityScope: jest.fn(() => mockScope.scope),
  } as never;
});

import request from "supertest";
import express from "express";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { chatPrivacyLedgerRoutes, documentPrivacyLedgerRoutes } from "../routes/chatPrivacyLedger";
import { mergePrivacyIntoLatestUserMessage } from "../services/privacyLedgerService";

const getSettingMock = getSetting as jest.Mock;
const resolveWorkspaceRoleMock = resolveWorkspaceRole as jest.Mock;

let privacyMode = "explicit";
let grants = new Map<string, "owner" | "editor" | "viewer">();

function isAdminUser(user: unknown): boolean {
  const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
    ?.roles;
  return Boolean(
    roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
  );
}

function asPlain(): void {
  currentActor = { id: "user-001", user: PLAIN_USER };
}
function asAdmin(): void {
  currentActor = { id: "admin-001", user: ADMIN_USER };
}

/**
 * Every chat lookup must carry real createdBy + deletedAt values: either no
 * `select` (full row) or a select that includes both fields. A mock ignoring
 * `select` would otherwise hide a narrow-select regression.
 */
function assertChatLookupCarriesAccessFields(arg: { select?: Record<string, unknown> }): void {
  if (arg.select === undefined) return;
  expect(arg.select.createdBy).toBe(true);
  expect(arg.select.deletedAt).toBe(true);
}

function buildChatApp(): express.Express {
  const app = express();
  app.use("/api/workspaces", chatPrivacyLedgerRoutes);
  return app;
}

function buildDocApp(): express.Express {
  const app = express();
  app.use("/api", documentPrivacyLedgerRoutes);
  return app;
}

function setupAccessMocks(): void {
  privacyMode = "explicit";
  grants = new Map();
  asPlain();
  mockScope.scope = { visibleUserIds: null };
  getSettingMock.mockImplementation(async (key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode };
    return { value: "" };
  });
  resolveWorkspaceRoleMock.mockImplementation(
    async (
      userId: string,
      workspaceId: string,
      user: unknown,
      opts?: { skipAdminBypass?: boolean },
    ) => {
      if (isAdminUser(user) && !opts?.skipAdminBypass) return "admin";
      return grants.get(`${userId}:${workspaceId}`) ?? null;
    },
  );
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
}

describe("GET /:workspaceId/chats/:chatId/privacy-ledger (PRIVIND-03 D-06/D-07)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupAccessMocks();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-001",
      deletedAt: null,
    });
    (prisma.privacyLedger.findMany as jest.Mock).mockResolvedValue([
      { id: "pl-1", kind: "online", pipeline: "chat", payload: "prompt [REDACTED]", createdAt: new Date("2026-10-07T00:00:00Z") },
    ]);
    (prisma.privacyLedger.count as jest.Mock).mockResolvedValue(1);
  });

  it("chat in workspace → 200 {logs,total} + where carries the chatId (lookup selects access fields)", async () => {
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.logs[0].payload).toBe("prompt [REDACTED]");
    const where = (prisma.privacyLedger.findMany as jest.Mock).mock.calls[0]![0].where;
    expect(where).toMatchObject({ chatId: "chat-1" });
    assertChatLookupCarriesAccessFields((prisma.chat.findFirst as jest.Mock).mock.calls[0]![0]);
  });

  it("absent, foreign and inaccessible chats → byte-identical 'Chat not found' 404 (non-oracle)", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const resAbsent = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-404/privacy-ledger");

    (prisma.chat.findFirst as jest.Mock).mockResolvedValueOnce({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "someone-else",
      deletedAt: null,
    });
    const resForeign = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");

    expect(resAbsent.status).toBe(404);
    expect(resForeign.status).toBe(404);
    expect(resAbsent.body).toEqual({ error: "Chat not found" });
    expect(resForeign.body).toEqual({ error: "Chat not found" });
    expect(resForeign.body).toEqual(resAbsent.body);
  });

  it("soft-deleted chat is denied even for its creator", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-001",
      deletedAt: new Date("2026-01-02"),
    });
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
  });

  it("granted workspace member reads a chat created by someone else", async () => {
    grants.set("user-001:ws-1", "viewer");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "someone-else",
      deletedAt: null,
    });
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    expect(res.status).toBe(200);
  });

  it("explicit-mode admin without a grant → 404 'Chat not found' (D-07 fail-closed)", async () => {
    asAdmin();
    privacyMode = "explicit";
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-001",
      deletedAt: null,
    });
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
  });

  it("none-mode admin without a grant mirrors explicit: 404 'Chat not found' with identical body", async () => {
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-001",
      deletedAt: null,
    });

    privacyMode = "explicit";
    const explicit = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    privacyMode = "none";
    const none = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
  });

  it("viewer-granted admin reads the chat ledger in explicit and none", async () => {
    asAdmin();
    grants.set("admin-001:ws-1", "viewer");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-001",
      deletedAt: null,
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
    }
  });

  it("owner non-admin reads the chat ledger in explicit and none", async () => {
    grants.set("user-001:ws-1", "owner");
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "someone-else",
      deletedAt: null,
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
      expect(res.status).toBe(200);
    }
  });

  it("full-mode admin bypasses the workspace grant and reads the chat", async () => {
    asAdmin();
    privacyMode = "full";
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-001",
      deletedAt: null,
    });
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    expect(res.status).toBe(200);
  });

  it("malformed from/to → 400 (never a silent ignore)", async () => {
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger?from=not-a-date");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("from");
  });

  it("the ledger admin permission is never a guard on the SCOPED reads (prohibition pin)", async () => {
    // The scoped guards ride the surface arms (workspace access / document
    // tri-check / archive:read / status parity) — the ledger admin permission
    // stays EXCLUSIVELY on the admin history route (P-prohibition 5). Pin
    // reads CODE only (comments excluded; the ocr arm's archive:read is
    // another permission, never the admin ledger one).
    const src = require("fs").readFileSync(require.resolve("../routes/chatPrivacyLedger"), "utf8");
    // The actual guard pattern — the admin ledger permission as a
    // requirePermission argument. JSDoc prose never guards anything.
    expect(src).not.toMatch(/requirePermission\(\s*["']privacy:ledger:read["']\s*\)/);
  });
});

describe("GET /api/documents/:documentId/privacy-ledger (222-01-02 D-09)", () => {
  const DOC = {
    id: "doc-1",
    workspaceId: "ws-1",
    workspace: { projectId: "proj-1", project: { createdBy: "user-001" } },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    setupAccessMocks();
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(DOC);
    (prisma.privacyLedger.findMany as jest.Mock).mockResolvedValue([
      { id: "pl-2", kind: "online", pipeline: "ocr", payload: "[REDACTED]", createdAt: new Date("2026-10-07T00:00:00Z") },
    ]);
    (prisma.privacyLedger.count as jest.Mock).mockResolvedValue(1);
  });

  it("creator in scope → 200 filtered by documentId", async () => {
    const res = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
    expect(res.status).toBe(200);
    const where = (prisma.privacyLedger.findMany as jest.Mock).mock.calls[0]![0].where;
    expect(where).toMatchObject({ documentId: "doc-1" });
  });

  it("absent, foreign and inaccessible documents → identical document_not_found 404", async () => {
    mockScope.scope = { visibleUserIds: ["user-999"] };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...DOC,
      workspace: { projectId: "proj-1", project: { createdBy: "creator-777" } },
    });
    const resForeign = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(null);
    const resAbsent = await request(buildDocApp()).get("/api/documents/doc-absent/privacy-ledger");
    expect(resForeign.status).toBe(404);
    expect(resAbsent.status).toBe(404);
    // documents' sendError shape — { error: { code, message } } — byte-aligned
    // to its surface (chat arm keeps the chatCrud { error } shape).
    expect((resForeign.body.error as { code: string; message: string } | undefined)?.message).toBe("Document not found");
    expect(resForeign.body).toEqual(resAbsent.body);
  });

  it("visibleSet membership (depth-1 sponsor view) reads the sub-user document", async () => {
    mockScope.scope = { visibleUserIds: ["child-1"] };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...DOC,
      workspace: { projectId: "proj-1", project: { createdBy: "child-1" } },
    });
    const res = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
    expect(res.status).toBe(200);
  });

  it("explicit-mode admin without a grant → 404 document_not_found (D-07/D-10)", async () => {
    asAdmin();
    privacyMode = "explicit";
    const res = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
    expect(res.status).toBe(404);
    expect((res.body.error as { code: string; message: string } | undefined)?.message).toBe("Document not found");
  });

  it("none-mode admin without a grant mirrors explicit: identical 404 document_not_found", async () => {
    asAdmin();

    privacyMode = "explicit";
    const explicit = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
    privacyMode = "none";
    const none = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");

    expect(explicit.status).toBe(404);
    expect((explicit.body.error as { code: string }).code).toBe("document_not_found");
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
  });

  it("viewer-granted admin reads the document ledger in explicit and none", async () => {
    asAdmin();
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: "admin-001",
      workspaceId: "ws-1",
      role: "viewer",
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
    }
  });

  it("owner non-admin reads the document ledger in explicit and none", async () => {
    mockScope.scope = { visibleUserIds: ["user-001"] };

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
      expect(res.status).toBe(200);
    }
  });

  it("full-mode admin bypasses the grant checks and reads the document", async () => {
    asAdmin();
    privacyMode = "full";
    mockScope.scope = { visibleUserIds: null };
    const res = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
    expect(res.status).toBe(200);
  });
});

describe("mergePrivacyIntoLatestUserMessage (D-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("merges privacy additively into the latest user row (keeps existing keys)", async () => {
    (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue({
      id: "um-1",
      metadata: JSON.stringify({ attachedDocumentId: "doc-9", attachedDocumentName: "b.pdf" }),
    });
    (prisma.chatMessage.update as jest.Mock).mockResolvedValue({});
    await mergePrivacyIntoLatestUserMessage("chat-1", { online: true, counted: 2 });
    expect(prisma.chatMessage.update).toHaveBeenCalledWith({
      where: { id: "um-1" },
      data: {
        metadata: JSON.stringify({
          attachedDocumentId: "doc-9",
          attachedDocumentName: "b.pdf",
          privacy: { online: true, counted: 2 },
        }),
      },
    });
  });

  it("undefined summary (zero rows) → NO write, no badge invented", async () => {
    await mergePrivacyIntoLatestUserMessage("chat-1", undefined);
    expect(prisma.chatMessage.findFirst).not.toHaveBeenCalled();
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
  });

  it("corrupted metadata JSON → repaired write (never a throw)", async () => {
    (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue({ id: "um-2", metadata: "{not-json" });
    (prisma.chatMessage.update as jest.Mock).mockResolvedValue({});
    await mergePrivacyIntoLatestUserMessage("chat-1", { online: false, counted: 1 });
    expect(prisma.chatMessage.update).toHaveBeenCalledWith({
      where: { id: "um-2" },
      data: { metadata: JSON.stringify({ privacy: { online: false, counted: 1 } }) },
    });
  });

  it("no user rows → silent no-op", async () => {
    (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue(null);
    await mergePrivacyIntoLatestUserMessage("chat-1", { online: true, counted: 1 });
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
  });
});