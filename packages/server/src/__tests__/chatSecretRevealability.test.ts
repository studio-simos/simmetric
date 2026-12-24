// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-06/D-10) — response-only revealableSecrets metadata
 * on GET /api/workspaces/:workspaceId/chats/:chatId/messages.
 *
 * Pins:
 *   - metadata.revealableSecrets is attached only when the shared gate
 *     (owner + dlp:unmask + DLP_ENABLED + local destination) passes;
 *   - the gate is evaluated once per request, and the vault lookup is one
 *     batch for the returned page ids (skipped entirely when the gate fails);
 *   - only token/patternType cross the route boundary (extra vault fields are
 *     dropped), never values/ciphertext;
 *   - never persisted (no chatMessage.update/create) and existing metadata
 *     shapes are preserved byte-identically when no vault rows exist.
 *
 * Minimal-app + mocked middleware convention (chatList.test.ts).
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
    chat: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    chatMessage: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    document: { findMany: jest.fn() },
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
  resolveWorkspaceRole: jest.fn(),
}));
const mockResolveWorkspaceRole = require("../middleware/rbac").resolveWorkspaceRole as jest.Mock;

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn().mockResolvedValue({ value: "explicit" }),
}));
const mockGetSetting = require("../services/systemConfigService").getSetting as jest.Mock;

const mockIsChatSecretRevealAllowed = jest.fn();
const mockIsChatSecretRevealBaseAllowed = jest.fn();
jest.mock("../services/chatSecretAccessService", () => ({
  isChatSecretRevealAllowed: (...args: unknown[]) =>
    mockIsChatSecretRevealAllowed(...(args as [])),
  isChatSecretRevealBaseAllowed: (...args: unknown[]) =>
    mockIsChatSecretRevealBaseAllowed(...(args as [])),
}));

const mockIsChatDestinationLocal = jest.fn();
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return {
    ...actual,
    isChatDestinationLocal: (...args: unknown[]) =>
      mockIsChatDestinationLocal(...(args as [])),
  };
});

const mockListChatSecretsByMessages = jest.fn();
jest.mock("../services/chatSecretService", () => ({
  listChatSecretsByMessages: (...args: unknown[]) =>
    mockListChatSecretsByMessages(...(args as [])),
}));

import chatListRoutes from "../routes/chatList";

const WS_ID = "ws-281";
const CHAT_ID = "chat-281";
const USER_ID = "user-281";
const PLAIN_USER = { id: USER_ID, roles: [] };

let workspaceRole: string | null = "editor";

function buildApp(user: Record<string, unknown> = PLAIN_USER) {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { userId: string }).userId = USER_ID;
    (req as unknown as { user: unknown }).user = user;
    (req as unknown as { organizationId: string }).organizationId = "org-1";
    next();
  });
  app.use("/api/workspaces", chatListRoutes);
  return app;
}

const accessibleChatRow = {
  id: CHAT_ID,
  workspaceId: WS_ID,
  createdBy: USER_ID,
  deletedAt: null,
};

function messageRow(
  id: string,
  createdAt: string,
  metadata: string | null,
  attachedDocumentId: string | null = null,
) {
  return {
    id,
    createdAt: new Date(createdAt),
    attachedDocumentId,
    metadata,
  };
}

function pageUrl(suffix = "") {
  return `/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages${suffix}`;
}

beforeEach(() => {
  jest.clearAllMocks();
  workspaceRole = "editor";
  mockResolveWorkspaceRole.mockImplementation(async () => workspaceRole);
  mockGetSetting.mockResolvedValue({ value: "explicit" });
  mockIsChatSecretRevealAllowed.mockResolvedValue(true);
  mockIsChatSecretRevealBaseAllowed.mockResolvedValue(true);
  mockIsChatDestinationLocal.mockResolvedValue(true);
  mockListChatSecretsByMessages.mockResolvedValue(new Map());

  (mockPrisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (mockPrisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (mockPrisma.chat.findFirst as jest.Mock).mockResolvedValue(accessibleChatRow);
  (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([]);
});

describe("GET /messages — response-only metadata.revealableSecrets (D-06/D-10)", () => {
  it("attaches token/patternType metadata for assistant and user messages when the gate passes", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow(
        "m2",
        "2026-01-02T00:00:00Z",
        JSON.stringify({ dlpMatches: [{ type: "api_key", count: 1 }] }),
      ),
      messageRow("m1", "2026-01-01T00:00:00Z", null),
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(
      new Map([
        ["m1", [{ placeholder: "[SECRET_2]", patternType: "email" }]],
        [
          "m2",
          [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
        ],
      ]),
    );

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(mockIsChatSecretRevealAllowed).toHaveBeenCalledTimes(1);
    expect(mockIsChatSecretRevealAllowed).toHaveBeenCalledWith({
      chat: expect.objectContaining({ id: CHAT_ID, workspaceId: WS_ID }),
      userId: USER_ID,
      workspaceId: WS_ID,
      user: PLAIN_USER,
    });
    expect(mockListChatSecretsByMessages).toHaveBeenCalledTimes(1);
    expect(mockListChatSecretsByMessages).toHaveBeenCalledWith(["m1", "m2"], {
      organizationId: "org-1",
      workspaceId: WS_ID,
      chatId: CHAT_ID,
    });

    // Ascending response order: m1 (user) then m2 (assistant).
    expect(res.body[0].id).toBe("m1");
    expect(res.body[0].metadata).toEqual({
      revealableSecrets: [{ placeholder: "[SECRET_2]", patternType: "email" }],
    });
    expect(res.body[1].id).toBe("m2");
    expect(res.body[1].metadata).toEqual({
      dlpMatches: [{ type: "api_key", count: 1 }],
      revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
    });
  });

  it.each(["non-owner", "missing permission", "DLP off", "cloud destination"])(
    "gate false (%s): no revealableSecrets key and the vault lookup is skipped",
    async () => {
      mockIsChatSecretRevealAllowed.mockResolvedValue(false);
      (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
        messageRow("m1", "2026-01-01T00:00:00Z", JSON.stringify({ modelUsed: "m" })),
      ]);

      const res = await request(buildApp()).get(pageUrl());

      expect(res.status).toBe(200);
      expect(res.body[0].metadata).toEqual({ modelUsed: "m" });
      expect(res.body[0].metadata).not.toHaveProperty("revealableSecrets");
      expect(mockListChatSecretsByMessages).not.toHaveBeenCalled();
    },
  );

  it("attaches revealableSecrets using the recorded per-message selection when the chat-level gate is cloud (WR-12)", async () => {
    mockIsChatSecretRevealAllowed.mockResolvedValue(false);
    mockIsChatSecretRevealBaseAllowed.mockResolvedValue(true);
    mockIsChatDestinationLocal.mockImplementation(
      async (_chat: unknown, _user: unknown, selection?: { model?: string | null }) =>
        selection?.model === "llama3",
    );
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow(
        "m1",
        "2026-01-01T00:00:00Z",
        JSON.stringify({ secretDestination: { providerId: null, model: "llama3" } }),
      ),
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(
      new Map([["m1", [{ placeholder: "[SECRET_1]", patternType: "api_key" }]]]),
    );

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(mockIsChatSecretRevealBaseAllowed).toHaveBeenCalledTimes(1);
    expect(mockIsChatDestinationLocal).toHaveBeenCalledWith(
      expect.objectContaining({ id: CHAT_ID }),
      USER_ID,
      { providerId: null, model: "llama3" },
    );
    expect(res.body[0].metadata).toEqual({
      secretDestination: { providerId: null, model: "llama3" },
      revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
    });
  });

  it("hides revealableSecrets when the recorded selection resolves cloud even if the chat gate passes (WR-12 inverse)", async () => {
    mockIsChatSecretRevealAllowed.mockResolvedValue(true);
    mockIsChatDestinationLocal.mockResolvedValue(false);
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow(
        "m1",
        "2026-01-01T00:00:00Z",
        JSON.stringify({ secretDestination: { providerId: null, model: "llama3:cloud" } }),
      ),
    ]);

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(res.body[0].metadata).not.toHaveProperty("revealableSecrets");
    expect(mockListChatSecretsByMessages).not.toHaveBeenCalled();
  });

  it("queries the vault only for the returned page message ids (one batch query)", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow("m4", "2026-01-04T00:00:00Z", null),
      messageRow("m3", "2026-01-03T00:00:00Z", null),
      messageRow("m2", "2026-01-02T00:00:00Z", null),
    ]);

    const res = await request(buildApp()).get(pageUrl("?limit=2"));

    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { id: string }) => m.id)).toEqual(["m3", "m4"]);
    // m2 is the look-ahead row and must never reach the vault query.
    expect(mockListChatSecretsByMessages).toHaveBeenCalledTimes(1);
    expect(mockListChatSecretsByMessages).toHaveBeenCalledWith(["m3", "m4"], {
      organizationId: "org-1",
      workspaceId: WS_ID,
      chatId: CHAT_ID,
    });
  });

  it("a legacy message with null metadata gets metadata containing only revealableSecrets", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow("m1", "2026-01-01T00:00:00Z", null),
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(
      new Map([["m1", [{ placeholder: "[SECRET_1]", patternType: "api_key" }]]]),
    );

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(res.body[0].metadata).toEqual({
      revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
    });
    expect(Object.keys(res.body[0].metadata)).toEqual(["revealableSecrets"]);
  });

  it("preserves existing metadata fields (dlpMatches, attachedDocumentIds) and document names", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow(
        "m1",
        "2026-01-01T00:00:00Z",
        JSON.stringify({
          dlpMatches: [{ type: "api_key", count: 2 }],
          attachedDocumentIds: ["d1"],
        }),
      ),
    ]);
    (mockPrisma.document.findMany as jest.Mock).mockResolvedValue([
      { id: "d1", name: "Manual.pdf" },
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(
      new Map([["m1", [{ placeholder: "[SECRET_1]", patternType: "api_key" }]]]),
    );

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(res.body[0].metadata).toEqual({
      dlpMatches: [{ type: "api_key", count: 2 }],
      attachedDocumentIds: ["d1"],
      revealableSecrets: [{ placeholder: "[SECRET_1]", patternType: "api_key" }],
    });
    expect(res.body[0].attachedDocumentIds).toEqual(["d1"]);
    expect(res.body[0].attachedDocumentName).toBe("Manual.pdf");
  });

  it("projects only placeholder/patternType — extra vault fields (value, ciphertext) never reach the response", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow("m1", "2026-01-01T00:00:00Z", null),
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(
      new Map([
        [
          "m1",
          [
            {
              placeholder: "[SECRET_1]",
              patternType: "api_key",
              value: "LEAKED_PLAINTEXT",
              originalEncrypted: "CIPHERTEXT",
            },
          ],
        ],
      ]),
    );

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(res.body[0].metadata.revealableSecrets).toEqual([
      { placeholder: "[SECRET_1]", patternType: "api_key" },
    ]);
    expect(Object.keys(res.body[0].metadata.revealableSecrets[0])).toEqual([
      "placeholder",
      "patternType",
    ]);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("LEAKED_PLAINTEXT");
    expect(serialized).not.toContain("CIPHERTEXT");
  });

  it("never persists revealableSecrets to ChatMessage", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow("m1", "2026-01-01T00:00:00Z", null),
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(
      new Map([["m1", [{ placeholder: "[SECRET_1]", patternType: "api_key" }]]]),
    );

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(mockPrisma.chatMessage.update).not.toHaveBeenCalled();
    expect(mockPrisma.chatMessage.create).not.toHaveBeenCalled();
    const serializedReadCalls = JSON.stringify(
      (mockPrisma.chatMessage.findMany as jest.Mock).mock.calls,
    );
    expect(serializedReadCalls).not.toContain("revealableSecrets");
  });

  it("messages with no vault rows keep metadata byte-identical (null stays null, existing metadata unchanged)", async () => {
    (mockPrisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      messageRow("m2", "2026-01-02T00:00:00Z", JSON.stringify({ modelUsed: "m" })),
      messageRow("m1", "2026-01-01T00:00:00Z", null),
    ]);
    mockListChatSecretsByMessages.mockResolvedValue(new Map());

    const res = await request(buildApp()).get(pageUrl());

    expect(res.status).toBe(200);
    expect(res.body[0].id).toBe("m1");
    expect(res.body[0].metadata).toBeNull();
    expect(res.body[1].id).toBe("m2");
    expect(res.body[1].metadata).toEqual({ modelUsed: "m" });
    expect(res.body[1].metadata).not.toHaveProperty("revealableSecrets");
  });
});
