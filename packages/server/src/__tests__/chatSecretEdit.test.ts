// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-05/D-12) — edit-message route canonical masking and
 * transactional ChatSecret vault replacement.
 *
 * Proves at route level (createApp/supertest, real masking core + vault
 * encryption, mocked Prisma):
 *  - local owner edit masks the content, replaces vault rows (delete then
 *    encrypted create) in one transaction and reindexes FTS;
 *  - cloud destination, non-owner and legacy NULL createdBy edits persist
 *    [REDACTED], delete stale vault rows and create none;
 *  - DLP-disabled or bypass-role edits persist unscanned content and delete
 *    stale vault rows;
 *  - literal [SECRET_1] in edited text forces the allocated token to [SECRET_2];
 *  - invalid body, non-user message and 404 paths remain unchanged;
 *  - no logger call or masked response ever carries the original sentinel.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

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
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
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

const mockGetSetting = jest.fn();
const mockIsShowServerErrorsEnabled = jest.fn();
jest.mock("../services/systemConfigService", () => ({
  __esModule: true,
  seedConfigDefaults: jest.fn(),
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  isShowServerErrorsEnabled: (...args: unknown[]) =>
    mockIsShowServerErrorsEnabled(...args),
}));

const mockGetDlpBypassRoles = jest.fn();
jest.mock("../filters/plugins/dlp", () => {
  const actual = jest.requireActual("../filters/plugins/dlp");
  return {
    ...actual,
    getDlpBypassRoles: (...args: unknown[]) => mockGetDlpBypassRoles(...args),
  };
});

const mockGetActiveCompiledPatterns = jest.fn();
jest.mock("../services/dlpPatternService", () => {
  const actual = jest.requireActual("../services/dlpPatternService");
  return {
    ...actual,
    getActiveCompiledPatterns: (...args: unknown[]) => mockGetActiveCompiledPatterns(...args),
    logDbFallback: jest.fn(),
  };
});

const mockIsChatDestinationLocal = jest.fn();
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return {
    ...actual,
    isChatDestinationLocal: (...args: unknown[]) => mockIsChatDestinationLocal(...args),
  };
});

const mockResolveActiveScanPatterns = jest.fn();
jest.mock("../services/dlpFilter", () => {
  const actual = jest.requireActual("../services/dlpFilter");
  return {
    ...actual,
    resolveActiveScanPatterns: (...args: unknown[]) =>
      mockResolveActiveScanPatterns(...args),
  };
});
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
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
  const express = jest.requireActual("express");
  return { __esModule: true, default: express.Router(), sendPushNotification: jest.fn().mockResolvedValue(undefined) };
});

let jwtUser: Record<string, unknown> = { roles: [] };
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) { _res.status(401).json({ error: "Authentication required" }); return; }
    req.userId = "admin-001";
    req.user = jwtUser;
    next();
  },
  apiKeyMiddleware: (_req: any, res: any) => res.status(401).json({ error: "Missing API key" }),
}));
jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: () => (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
  resolveWorkspaceRole: jest.fn().mockResolvedValue("editor"),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { indexChatMessageVector } from "../services/chatSearchService";
import { decrypt as decryptValue, encrypt as encryptValue } from "../services/encryptionService";
import { logger } from "../utils/logger";
import { DLP_PATTERNS } from "../services/dlpFilter";
import { CHAT_DLP_STAGES } from "../services/dlpStage";

const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
};

const app = createApp();
const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const ORG_ID = "00000000-0000-0000-0000-000000000000";
const CHAT_ID = "123e4567-e89b-42d3-a456-426614174001";
const MESSAGE_ID = "msg-edit-1";
const OWNER_ID = "admin-001";
const SENTINEL = "SENT-SECRET-7f3a@example.invalid";

function builtinPatterns() {
  return DLP_PATTERNS.filter((p) => p.enabled !== false).map((p) => ({
    type: p.type,
    regex: new RegExp(p.regex.source, p.regex.flags),
  }));
}

function setSettings(values: Record<string, string>) {
  mockGetSetting.mockImplementation(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : (values[key] ?? "false"),
  }));
}

function seedEdit(opts: {
  chatOverrides?: Record<string, unknown>;
  messageOverrides?: Record<string, unknown>;
} = {}) {
  const chat = {
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    organizationId: ORG_ID,
    providerId: null,
    model: "",
    name: "Chat",
    createdBy: OWNER_ID,
    deletedAt: null,
    ...opts.chatOverrides,
  };
  const message = {
    id: MESSAGE_ID,
    chatId: CHAT_ID,
    organizationId: ORG_ID,
    role: "user",
    content: "old content",
    metadata: JSON.stringify({ attachedDocumentIds: ["doc-1"] }),
    ...opts.messageOverrides,
  };
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chat);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: ORG_ID });
  (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue(message);
  (prisma.chatMessage.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
    ...message,
    content: data.content,
    ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
    updatedAt: data.updatedAt,
  }));
  (prisma.chatSecret.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.chatSecret.createMany as jest.Mock).mockImplementation(async ({ data }: any) => ({
    count: data.length,
  }));
  return { chat, message };
}

function editMessage(content: string, headers: Record<string, string> = {}) {
  return request(app)
    .put(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/messages/${MESSAGE_ID}`)
    .set("Authorization", "Bearer test-token")
    .set(headers)
    .send({ content });
}

function allLogCalls(): string {
  return JSON.stringify([
    ...mockLogger.info.mock.calls,
    ...mockLogger.warn.mock.calls,
    ...mockLogger.error.mock.calls,
    ...mockLogger.debug.mock.calls,
  ]);
}

function assertLogHygiene(sentinel: string): void {
  const calls = [...mockLogger.error.mock.calls, ...mockLogger.warn.mock.calls];
  for (const call of calls) {
    const meta = call[1] as Record<string, unknown> | undefined;
    if (meta && typeof meta === "object" && "stage" in meta) {
      expect(CHAT_DLP_STAGES as readonly unknown[]).toContain(meta.stage);
      expect(typeof meta.requestId).toBe("string");
      expect(String(meta.boundary)).toMatch(/^code=[a-z_.]+ class=/);
    }
  }
  expect(JSON.stringify(calls)).not.toContain(sentinel);
}

beforeEach(() => {
  jest.clearAllMocks();
  jwtUser = { id: OWNER_ID, roles: [{ role: { name: "member", permissions: [] } }] };
  mockGetActiveCompiledPatterns.mockResolvedValue(builtinPatterns());
  const actualDlpFilter = jest.requireActual("../services/dlpFilter") as {
    resolveActiveScanPatterns: (...args: unknown[]) => Promise<unknown>;
  };
  mockResolveActiveScanPatterns.mockImplementation((...args: unknown[]) =>
    actualDlpFilter.resolveActiveScanPatterns(...args),
  );
  mockIsShowServerErrorsEnabled.mockResolvedValue(false);
  mockGetDlpBypassRoles.mockResolvedValue([]);
  mockIsChatDestinationLocal.mockResolvedValue(true);
  (prisma.chatSecret.findMany as jest.Mock).mockResolvedValue([]);
  setSettings({ DLP_ENABLED: "true" });
  // Phase 281: the route updates the message and replaces vault rows in one
  // transaction — execute the interactive callback against the mock client.
  (prisma.$transaction as jest.Mock).mockImplementation(async (fn: unknown) =>
    typeof fn === "function"
      ? (fn as (tx: unknown) => Promise<unknown>)(prisma)
      : Promise.resolve(fn),
  );
});

describe("PUT edits — local owner vault-eligible edit (D-05/D-12)", () => {
  it("masks content, replaces vault rows transactionally and reindexes FTS", async () => {
    seedEdit();
    const raw = `Scrivi a ${SENTINEL} oggi.`;
    const masked = raw.replace(SENTINEL, "[SECRET_1]");

    const res = await editMessage(raw);
    expect(res.status).toBe(200);

    // Response carries masked content and metadata with the edit's recorded
    // destination alongside the preserved keys.
    expect(res.body.content).toBe(masked);
    expect(res.body.metadata).toEqual({
      attachedDocumentIds: ["doc-1"],
      secretDestination: { providerId: null, model: "" },
    });
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    expect(allLogCalls()).not.toContain(SENTINEL);

    // Persisted canonical is masked.
    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      where: { id: string };
      data: { content: string };
    };
    expect(updateCall.where).toEqual({ id: MESSAGE_ID });
    expect(updateCall.data.content).toBe(masked);

    // Vault rows: old rows deleted, one new encrypted row created.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    const createManyCall = (prisma.chatSecret.createMany as jest.Mock).mock.calls[0]?.[0] as {
      data: Array<{
        organizationId: string;
        workspaceId: string;
        chatId: string;
        messageId: string;
        placeholder: string;
        patternType: string;
        originalEncrypted: string;
        occurrences: number;
      }>;
    };
    expect(createManyCall.data).toHaveLength(1);
    expect(createManyCall.data[0]).toMatchObject({
      organizationId: ORG_ID,
      workspaceId: WORKSPACE_ID,
      chatId: CHAT_ID,
      messageId: MESSAGE_ID,
      placeholder: "[SECRET_1]",
      patternType: "email",
      occurrences: 1,
    });
    expect(createManyCall.data[0]!.originalEncrypted).not.toContain(SENTINEL);
    expect(decryptValue(createManyCall.data[0]!.originalEncrypted)).toBe(SENTINEL);

    // Transaction ordering: update -> delete old vault -> create new vault.
    const updateOrder = (prisma.chatMessage.update as jest.Mock).mock.invocationCallOrder[0]!;
    const deleteOrder = (prisma.chatSecret.deleteMany as jest.Mock).mock.invocationCallOrder[0]!;
    const createOrder = (prisma.chatSecret.createMany as jest.Mock).mock.invocationCallOrder[0]!;
    expect(updateOrder).toBeLessThan(deleteOrder);
    expect(deleteOrder).toBeLessThan(createOrder);

    // FTS reindexes the masked content row.
    expect(indexChatMessageVector).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it("stamps vault rows with the chat's owning organization, not the actor's membership org (WR-01)", async () => {
    const ACTOR_ORG = "00000000-0000-0000-0000-000000000099";
    seedEdit();
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: ACTOR_ORG });
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);

    const createManyCall = (prisma.chatSecret.createMany as jest.Mock).mock.calls[0]?.[0] as {
      data: Array<{ organizationId: string; workspaceId: string; chatId: string; messageId: string }>;
    };
    expect(createManyCall.data).toHaveLength(1);
    expect(createManyCall.data[0]).toMatchObject({
      organizationId: ORG_ID,
      workspaceId: WORKSPACE_ID,
      chatId: CHAT_ID,
      messageId: MESSAGE_ID,
    });
    expect(createManyCall.data[0]!.organizationId).not.toBe(ACTOR_ORG);
  });

  it("literal [SECRET_1] in the edited text forces the allocated token to [SECRET_2]", async () => {
    seedEdit();
    const raw = `Ho [SECRET_1] e poi ${SENTINEL}`;
    const masked = `Ho [SECRET_1] e poi [SECRET_2]`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(masked);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);

    const createManyCall = (prisma.chatSecret.createMany as jest.Mock).mock.calls[0]?.[0] as {
      data: Array<{ placeholder: string; originalEncrypted: string }>;
    };
    expect(createManyCall.data).toHaveLength(1);
    expect(createManyCall.data[0]!.placeholder).toBe("[SECRET_2]");
    expect(decryptValue(createManyCall.data[0]!.originalEncrypted)).toBe(SENTINEL);
  });

  it("preserves a surviving vaulted [SECRET_1] placeholder and its row when editing surrounding text (WR-05)", async () => {
    seedEdit({
      messageOverrides: {
        content: "Vecchio [SECRET_1] testo",
        metadata: JSON.stringify({
          attachedDocumentIds: ["doc-1"],
          secretDestination: { providerId: null, model: "llama3" },
        }),
      },
    });
    (prisma.chatSecret.findMany as jest.Mock).mockResolvedValue([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        originalEncrypted: encryptValue(SENTINEL),
        occurrences: 1,
      },
    ]);

    const res = await editMessage("Nuovo [SECRET_1] testo");

    expect(res.status).toBe(200);
    expect(res.body.content).toBe("Nuovo [SECRET_1] testo");
    expect(res.body.metadata).toEqual({
      attachedDocumentIds: ["doc-1"],
      secretDestination: { providerId: null, model: "llama3" },
    });
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    const createManyCall = (prisma.chatSecret.createMany as jest.Mock).mock.calls[0]?.[0] as {
      data: Array<{ placeholder: string; patternType: string; originalEncrypted: string; occurrences: number }>;
    };
    expect(createManyCall.data).toHaveLength(1);
    expect(createManyCall.data[0]).toMatchObject({
      placeholder: "[SECRET_1]",
      patternType: "email",
      occurrences: 1,
    });
    expect(decryptValue(createManyCall.data[0]!.originalEncrypted)).toBe(SENTINEL);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    expect(allLogCalls()).not.toContain(SENTINEL);
  });

  it("keeps the carried row alongside a freshly allocated placeholder (WR-05)", async () => {
    seedEdit({
      messageOverrides: { content: "Vecchio [SECRET_1] testo" },
    });
    (prisma.chatSecret.findMany as jest.Mock).mockResolvedValue([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        originalEncrypted: encryptValue("old-secret@example.invalid"),
        occurrences: 1,
      },
    ]);

    const res = await editMessage(`Nuovo [SECRET_1] e ${SENTINEL}`);

    expect(res.status).toBe(200);
    expect(res.body.content).toBe("Nuovo [SECRET_1] e [SECRET_2]");
    const createManyCall = (prisma.chatSecret.createMany as jest.Mock).mock.calls[0]?.[0] as {
      data: Array<{ placeholder: string; originalEncrypted: string }>;
    };
    expect(createManyCall.data.map((row) => row.placeholder).sort()).toEqual([
      "[SECRET_1]",
      "[SECRET_2]",
    ]);
    const row2 = createManyCall.data.find((row) => row.placeholder === "[SECRET_2]")!;
    expect(decryptValue(row2.originalEncrypted)).toBe(SENTINEL);
  });
});

describe("PUT edits — ineligible destination/owner (D-01/D-05)", () => {
  it("redacts a surviving vaulted placeholder when the edit is vault-ineligible (WR-05)", async () => {
    seedEdit({ messageOverrides: { content: "Vecchio [SECRET_1] testo" } });
    mockIsChatDestinationLocal.mockResolvedValue(false);
    (prisma.chatSecret.findMany as jest.Mock).mockResolvedValue([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        originalEncrypted: encryptValue(SENTINEL),
        occurrences: 1,
      },
    ]);

    const res = await editMessage("Nuovo [SECRET_1] testo");

    expect(res.status).toBe(200);
    expect(res.body.content).toBe("Nuovo [REDACTED] testo");
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
  });

  const cases: Array<{ label: string; setup: () => void }> = [
    {
      label: "cloud/online destination",
      setup: () => {
        mockIsChatDestinationLocal.mockResolvedValue(false);
      },
    },
    {
      label: "non-owner chat",
      setup: () => {
        seedEdit({ chatOverrides: { createdBy: "another-user" } });
      },
    },
    {
      label: "legacy NULL createdBy",
      setup: () => {
        seedEdit({ chatOverrides: { createdBy: null } });
      },
    },
  ];

  it.each(cases)("$label → stores [REDACTED], deletes old vault rows and creates none", async ({ setup }) => {
    seedEdit();
    setup();
    const raw = `Scrivi a ${SENTINEL} oggi.`;
    const redacted = raw.replace(SENTINEL, "[REDACTED]");

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(redacted);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    expect(allLogCalls()).not.toContain(SENTINEL);

    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      data: { content: string };
    };
    expect(updateCall.data.content).toBe(redacted);
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
  });
});

describe("PUT edits — DLP disabled or bypass role (D-05)", () => {
  it("DLP disabled → stores raw content and clears old vault rows", async () => {
    seedEdit();
    setSettings({ DLP_ENABLED: "false" });
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(raw);

    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      data: { content: string };
    };
    expect(updateCall.data.content).toBe(raw);
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
    expect(allLogCalls()).not.toContain(SENTINEL);
  });

  it("bypass role → stores raw content and clears old vault rows", async () => {
    seedEdit();
    setSettings({ DLP_ENABLED: "true" });
    mockGetDlpBypassRoles.mockResolvedValue(["member"]);
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(raw);

    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      data: { content: string };
    };
    expect(updateCall.data.content).toBe(raw);
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
    expect(allLogCalls()).not.toContain(SENTINEL);
  });
});

describe("PUT edits — secretDestination metadata sync (WR-18)", () => {
  it("records the chat selection next to new vault rows and preserves other keys", async () => {
    seedEdit({
      chatOverrides: { providerId: "prov-local", model: "llama3:local" },
      messageOverrides: {
        metadata: JSON.stringify({
          attachedDocumentIds: ["doc-1"],
          secretDestination: { providerId: "prov-old", model: "remote:cloud" },
        }),
      },
    });
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(raw.replace(SENTINEL, "[SECRET_1]"));
    expect(res.body.metadata).toEqual({
      attachedDocumentIds: ["doc-1"],
      secretDestination: { providerId: "prov-local", model: "llama3:local" },
    });
    expect(prisma.chatSecret.createMany).toHaveBeenCalledTimes(1);
    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      data: { metadata?: string };
    };
    expect(JSON.parse(updateCall.data.metadata ?? "{}")).toEqual({
      attachedDocumentIds: ["doc-1"],
      secretDestination: { providerId: "prov-local", model: "llama3:local" },
    });
  });

  it("creates metadata with secretDestination when the message had none", async () => {
    seedEdit({
      chatOverrides: { providerId: "prov-local", model: "llama3:local" },
      messageOverrides: { metadata: null },
    });
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.metadata).toEqual({
      secretDestination: { providerId: "prov-local", model: "llama3:local" },
    });
    expect(prisma.chatSecret.createMany).toHaveBeenCalledTimes(1);
  });

  it("removes a stale local secretDestination when the edit becomes vault-ineligible", async () => {
    seedEdit({
      chatOverrides: { providerId: null, model: "llama3:cloud" },
      messageOverrides: {
        metadata: JSON.stringify({
          attachedDocumentIds: ["doc-1"],
          secretDestination: { providerId: null, model: "llama3" },
        }),
      },
    });
    mockIsChatDestinationLocal.mockResolvedValue(false);
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.content).toBe(raw.replace(SENTINEL, "[REDACTED]"));
    expect(res.body.metadata).toEqual({ attachedDocumentIds: ["doc-1"] });
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      data: { metadata?: string | null };
    };
    expect(JSON.parse(updateCall.data.metadata ?? "{}")).toEqual({
      attachedDocumentIds: ["doc-1"],
    });
  });

  it("clears metadata to null when secretDestination was the only key", async () => {
    seedEdit({
      chatOverrides: { providerId: null, model: "llama3:cloud" },
      messageOverrides: {
        metadata: JSON.stringify({
          secretDestination: { providerId: null, model: "llama3" },
        }),
      },
    });
    mockIsChatDestinationLocal.mockResolvedValue(false);
    const raw = `Scrivi a ${SENTINEL} oggi.`;

    const res = await editMessage(raw);
    expect(res.status).toBe(200);
    expect(res.body.metadata).toBeNull();
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
    const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]?.[0] as {
      data: { metadata?: string | null };
    };
    expect(updateCall.data.metadata).toBeNull();
  });
});

describe("PUT edits — unchanged validation and 404 paths", () => {
  it("invalid body → 400 and no update", async () => {
    seedEdit();
    const res = await request(app)
      .put(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/messages/${MESSAGE_ID}`)
      .set("Authorization", "Bearer test-token")
      .send({ content: "" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("non-user message → 400 and no update", async () => {
    seedEdit({ messageOverrides: { role: "assistant" } });
    const res = await editMessage("nuovo contenuto");

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Only user messages can be edited");
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("missing chat → 404 and no update", async () => {
    seedEdit();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await editMessage("nuovo contenuto");

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Chat not found");
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("missing or cross-org message → 404 and no update", async () => {
    seedEdit();
    (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue({
      id: MESSAGE_ID,
      chatId: CHAT_ID,
      organizationId: "another-org",
      role: "user",
      content: "old",
      metadata: null,
    });
    const res = await editMessage("nuovo contenuto");

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Message not found");
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

// ── Phase 291 (DLP-02, D-09): SHOW_SERVER_ERRORS edit error gate ─────────────

type PreSseArm = {
  label: string;
  status: number;
  legacyError: string;
  prepare: () => void;
  send: (headers?: Record<string, string>) => Promise<{ status: number; body: Record<string, any> }>;
};

const PRE_SSE_ARMS: PreSseArm[] = [
  {
    label: "invalid body 400",
    status: 400,
    legacyError: "Invalid request body",
    prepare: () => {
      seedEdit();
    },
    send: (headers) => editMessage("", headers),
  },
  {
    label: "chat not found 404",
    status: 404,
    legacyError: "Chat not found",
    prepare: () => {
      seedEdit();
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    },
    send: (headers) => editMessage("nuovo contenuto", headers),
  },
  {
    label: "message not found 404",
    status: 404,
    legacyError: "Message not found",
    prepare: () => {
      seedEdit();
      (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue({
        id: MESSAGE_ID,
        chatId: "another-chat",
        organizationId: ORG_ID,
        role: "user",
        content: "old",
        metadata: null,
      });
    },
    send: (headers) => editMessage("nuovo contenuto", headers),
  },
  {
    label: "non-user message 400",
    status: 400,
    legacyError: "Only user messages can be edited",
    prepare: () => {
      seedEdit({ messageOverrides: { role: "assistant" } });
    },
    send: (headers) => editMessage("nuovo contenuto", headers),
  },
];

const GATE_MODES: Array<{
  label: string;
  showServerErrors: boolean;
  headers: Record<string, string>;
  expectDetail: boolean;
  widget: boolean;
}> = [
  {
    label: "gate off",
    showServerErrors: false,
    headers: {} as Record<string, string>,
    expectDetail: false,
    widget: false,
  },
  {
    label: "gate on non-widget",
    showServerErrors: true,
    headers: {} as Record<string, string>,
    expectDetail: true,
    widget: false,
  },
  {
    label: "gate on widget",
    showServerErrors: true,
    headers: { "x-widget-id": "widget-1" },
    expectDetail: false,
    widget: true,
  },
];

const PRE_SSE_MATRIX = PRE_SSE_ARMS.flatMap((arm) =>
  GATE_MODES.map((mode) => ({ arm, mode })),
);

describe("PUT edits — SHOW_SERVER_ERRORS pre-SSE error matrix (291, D-09)", () => {
  it.each(PRE_SSE_MATRIX)(
    "$arm.label × $mode.label keeps legacy body and gates code/detail",
    async ({ arm, mode }) => {
      arm.prepare();
      mockIsShowServerErrorsEnabled.mockResolvedValue(mode.showServerErrors);

      const res = await arm.send(mode.headers);

      expect(res.status).toBe(arm.status);
      expect(res.body.error).toBe(arm.legacyError);
      if (mode.expectDetail) {
        expect(res.body.code).toBe("invalid_request");
        expect(res.body.detail).toBe("Invalid request");
      } else {
        expect(res.body).not.toHaveProperty("code");
        expect(res.body).not.toHaveProperty("detail");
      }
      if (mode.widget) {
        // Widget requests never read the setting and never enable detail.
        expect(mockIsShowServerErrorsEnabled).not.toHaveBeenCalled();
      } else {
        expect(mockIsShowServerErrorsEnabled).toHaveBeenCalledTimes(1);
      }
      // Failing pre-SSE arms persist nothing.
      expect(prisma.chatMessage.update).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  const FAILURE_GATE_MODES: Array<{
    label: string;
    show: boolean;
    headers: Record<string, string>;
    expectDetail: boolean;
  }> = [
    { label: "off", show: false, headers: {}, expectDetail: false },
    { label: "on non-widget", show: true, headers: {}, expectDetail: true },
    {
      label: "on widget",
      show: true,
      headers: { "x-widget-id": "widget-1" },
      expectDetail: false,
    },
  ];

  it.each(FAILURE_GATE_MODES)(
    "unexpected failure with gate $label → canonical 500 envelope, metadata-only log",
    async ({ show, headers, expectDetail }) => {
      const { message } = seedEdit();
      mockIsShowServerErrorsEnabled.mockResolvedValue(show);
      (prisma.chatMessage.findUnique as jest.Mock).mockRejectedValue(
        new Error(`explode ${SENTINEL}`),
      );

      const res = await editMessage("nuovo contenuto", headers);

      expect(res.status).toBe(500);
      expect(res.body.error).toMatchObject({
        code: "internal_error",
        message: "Internal server error",
      });
      expect(typeof res.body.error.requestId).toBe("string");
      if (expectDetail) {
        expect(res.body.code).toBe("internal_error");
        expect(res.body.detail).toBe("Internal error");
      } else {
        expect(res.body).not.toHaveProperty("code");
        expect(res.body).not.toHaveProperty("detail");
      }
      expect(JSON.stringify(res.body)).not.toContain(SENTINEL);

      const meta = mockLogger.error.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(typeof meta.requestId).toBe("string");
      expect(meta.boundary).toMatch(/^code=internal_error class=Error$/);
      expect(meta.stage).toBe("agent");
      assertLogHygiene(SENTINEL);

      // The failed edit persisted no error text or detail phrase.
      expect(prisma.chatMessage.update).not.toHaveBeenCalled();
      expect(message.content).toBe("old content");
      expect(message.metadata).toBe(
        JSON.stringify({ attachedDocumentIds: ["doc-1"] }),
      );
      expect(JSON.stringify(message)).not.toContain("Internal error");
      expect(JSON.stringify(message)).not.toContain("Invalid request");
      expect(JSON.stringify(message)).not.toContain(SENTINEL);
    },
  );

  it("injected masking throw → 500 dlp_blocked with fixed detail and stage dlp.scanner log", async () => {
    seedEdit();
    mockIsShowServerErrorsEnabled.mockResolvedValue(true);
    mockResolveActiveScanPatterns.mockRejectedValueOnce(
      new Error(`scanner ${SENTINEL}`),
    );

    const res = await editMessage(`Scrivi a ${SENTINEL} oggi.`);

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(res.body.code).toBe("dlp_blocked");
    expect(res.body.detail).toBe("Blocked by data loss prevention");
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);

    const meta = mockLogger.error.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(meta.stage).toBe("dlp.scanner");
    expect(meta.boundary).toMatch(/^code=dlp_blocked class=Error$/);
    expect(typeof meta.requestId).toBe("string");
    assertLogHygiene(SENTINEL);
    expect(prisma.chatMessage.update).not.toHaveBeenCalled();
  });

  it("vault transaction failure (createMany rejects) degrades to a [REDACTED] 200 edit", async () => {
    seedEdit({
      messageOverrides: {
        metadata: JSON.stringify({
          attachedDocumentIds: ["doc-1"],
          secretDestination: { providerId: null, model: "llama3" },
        }),
      },
    });
    const raw = `Scrivi a ${SENTINEL} oggi.`;
    (prisma.chatSecret.createMany as jest.Mock).mockRejectedValueOnce(
      new Error(`vault ${SENTINEL}`),
    );

    const res = await editMessage(raw);

    expect(res.status).toBe(200);
    expect(res.body.content).toBe(raw.replace(SENTINEL, "[REDACTED]"));
    expect(res.body.content).not.toContain("[SECRET_");
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    expect(res.body.metadata).toEqual({ attachedDocumentIds: ["doc-1"] });
    expect(res.body.metadata).not.toHaveProperty("secretDestination");

    // Failed transaction update + fallback update: the fallback persists the
    // redacted canonical and drops the destination metadata key.
    const updates = (prisma.chatMessage.update as jest.Mock).mock.calls.map(
      (call) =>
        (call[0] as { data: { content: string; metadata?: string | null } })
          .data,
    );
    expect(updates).toHaveLength(2);
    expect(updates[1]!.content).toBe(raw.replace(SENTINEL, "[REDACTED]"));
    expect(updates[1]!.content).not.toContain("[SECRET_");
    expect(JSON.parse(updates[1]!.metadata ?? "{}")).toEqual({
      attachedDocumentIds: ["doc-1"],
    });

    // One rejected createMany attempt, zero creates in the fallback transaction;
    // the fallback deletes stale vault rows.
    expect(prisma.chatSecret.createMany).toHaveBeenCalledTimes(1);
    const deleteCalls = (prisma.chatSecret.deleteMany as jest.Mock).mock.calls;
    expect(deleteCalls).toHaveLength(2);
    expect(deleteCalls[1]![0]).toEqual({ where: { messageId: MESSAGE_ID } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);

    const warns = mockLogger.warn.mock.calls.filter(
      (call) =>
        (call[1] as { stage?: unknown } | undefined)?.stage === "dlp.vault",
    );
    expect(warns).toHaveLength(1);
    const meta = warns[0]![1] as Record<string, unknown>;
    expect(typeof meta.requestId).toBe("string");
    expect(meta.boundary).toMatch(/^code=dlp\.vault class=Error$/);
    assertLogHygiene(SENTINEL);

    expect(indexChatMessageVector).toHaveBeenCalledWith(MESSAGE_ID);
  });

  it("vault transaction rejection before deleteMany still clears stale rows with zero creates", async () => {
    seedEdit();
    const raw = `Scrivi a ${SENTINEL} oggi.`;
    (prisma.$transaction as jest.Mock).mockRejectedValueOnce(
      new Error(`tx ${SENTINEL}`),
    );

    const res = await editMessage(raw);

    expect(res.status).toBe(200);
    expect(res.body.content).toBe(raw.replace(SENTINEL, "[REDACTED]"));
    expect(res.body.metadata).toEqual({ attachedDocumentIds: ["doc-1"] });
    expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: MESSAGE_ID },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    assertLogHygiene(SENTINEL);

    const warnMeta = mockLogger.warn.mock.calls.find(
      (call) =>
        (call[1] as { stage?: unknown } | undefined)?.stage === "dlp.vault",
    )![1] as Record<string, unknown>;
    expect(warnMeta.stage).toBe("dlp.vault");
    expect(typeof warnMeta.requestId).toBe("string");
    expect(warnMeta.boundary).toMatch(/^code=dlp\.vault class=Error$/);
  });

  it("no-vault edit transaction failure → 500 internal_error and stage agent (WR-02)", async () => {
    seedEdit();
    mockIsShowServerErrorsEnabled.mockResolvedValue(true);
    (prisma.$transaction as jest.Mock).mockRejectedValueOnce(
      new Error(`db down ${SENTINEL}`),
    );

    const res = await editMessage("nuovo contenuto pulito");

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(res.body.code).toBe("internal_error");
    expect(res.body.detail).toBe("Internal error");
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);

    const meta = mockLogger.error.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(meta.stage).toBe("agent");
    expect(meta.boundary).toMatch(/^code=internal_error class=Error$/);
    expect(typeof meta.requestId).toBe("string");
    assertLogHygiene(SENTINEL);
  });
});
