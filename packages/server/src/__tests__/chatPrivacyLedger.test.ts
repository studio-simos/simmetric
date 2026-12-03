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

jest.mock("../middleware/auth", () => ({
  __esModule: true,
  authMiddleware: (req: { userId?: string; organizationId?: string }, _res: unknown, next: () => void) => {
    req.userId = "user-001";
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
} as never));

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
import { chatPrivacyLedgerRoutes, documentPrivacyLedgerRoutes } from "../routes/chatPrivacyLedger";
import { mergePrivacyIntoLatestUserMessage } from "../services/privacyLedgerService";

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

describe("GET /:workspaceId/chats/:chatId/privacy-ledger (PRIVIND-03 D-06/D-07)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({ id: "chat-1" });
    (prisma.privacyLedger.findMany as jest.Mock).mockResolvedValue([
      { id: "pl-1", kind: "online", pipeline: "chat", payload: "prompt [REDACTED]", createdAt: new Date("2026-10-07T00:00:00Z") },
    ]);
    (prisma.privacyLedger.count as jest.Mock).mockResolvedValue(1);
  });

  it("chat in workspace → 200 {logs,total} + where carries the chatId", async () => {
    const res = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.logs[0].payload).toBe("prompt [REDACTED]");
    const where = (prisma.privacyLedger.findMany as jest.Mock).mock.calls[0]![0].where;
    expect(where).toMatchObject({ chatId: "chat-1" });
  });

  it("chat not in workspace / absent → byte-identical 'Chat not found' 404 (non-oracle)", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const resForeign = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-1/privacy-ledger");
    const resAbsent = await request(buildChatApp()).get("/api/workspaces/ws-1/chats/chat-404/privacy-ledger");

    expect(resForeign.status).toBe(404);
    expect(resAbsent.status).toBe(404);
    expect(resForeign.body).toEqual({ error: "Chat not found" });
    expect(resForeign.body).toEqual(resAbsent.body);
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
    workspace: { project: { createdBy: "user-001" } },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockScope.scope = { visibleUserIds: null };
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

  it("no access (not creator, no workspace/project access) → identical document_not_found 404", async () => {
    mockScope.scope = { visibleUserIds: ["user-999"] };
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...DOC,
      workspace: { project: { createdBy: "creator-777" } },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    const resForeign = await request(buildDocApp()).get("/api/documents/doc-1/privacy-ledger");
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
      workspace: { project: { createdBy: "child-1" } },
    });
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