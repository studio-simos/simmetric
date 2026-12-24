// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-01/D-05/D-09/D-12) — canonical masked persistence,
 * encrypted vault writes and negative pins for the chat route.
 *
 * Proves at route level (real dlpPlugin + real chatSecretService + real
 * encryptionService, mocked Prisma):
 *  - both chat arms mask user and assistant messages BEFORE persisting;
 *  - vault rows are written only for eligible local non-:cloud JWT owner turns;
 *  - widget / connector / cloud / non-owner / legacy-NULL / DLP-off / bypass
 *    turns never vault (and keep [REDACTED] or unscanned text by policy);
 *  - placeholder collision, assistant masking, masked history/name/analytics,
 *    FTS indexing order, export and transcript/search/memory negative pins.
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
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
}));

const mockGetActiveCompiledPatterns = jest.fn();
jest.mock("../services/dlpPatternService", () => {
  const actual = jest.requireActual("../services/dlpPatternService");
  return {
    ...actual,
    getActiveCompiledPatterns: (...args: unknown[]) => mockGetActiveCompiledPatterns(...args),
    logDbFallback: jest.fn(),
  };
});

jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return { ...actual, isChatDestinationLocal: jest.fn() };
});

jest.mock("../services/dlpFilter", () => {
  const actual = jest.requireActual("../services/dlpFilter");
  return { ...actual };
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

import http from "http";
import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { runAgent, runAgentStreaming } from "../agent/orchestrator";
import { logEvent } from "../services/eventLogService";
import { indexChatMessageVector } from "../services/chatSearchService";
import { recordWidgetEvent } from "../services/widgetAnalyticsService";
import { getSetting } from "../services/systemConfigService";
import { generateAutoTitle, generateTagsAndFollowUps } from "../services/postProcessingService";
import { exportSingleChat } from "../services/chatExportService";
import { resolveAccessContext } from "../services/accessService";
import dlpPlugin, { getAndClearDlpMatches } from "../filters/plugins/dlp";
import { registerFilter } from "../filters/filterRegistry";
import type { FilterContext } from "../filters/types";
import { isChatDestinationLocal } from "../services/chatDestinationService";
import { DLP_PATTERNS } from "../services/dlpFilter";
import { decrypt as decryptValue } from "../services/encryptionService";
import { logger } from "../utils/logger";
import { generateTestToken } from "./helpers/mockAuth";

const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
};

const app = createApp();
const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const ORG_ID = "00000000-0000-0000-0000-000000000000";
const CHAT_ID = "123e4567-e89b-42d3-a456-426614174000";
const USER_MSG_ID = "user-msg-1";
const ASSISTANT_MSG_ID = "assistant-msg-1";

const SENTINEL = "SENT-SECRET-7f3a@example.invalid";
const CLEAN_ANSWER = "Risposta pulita senza dati sensibili.";

function builtinPatterns() {
  return DLP_PATTERNS.filter((p) => p.enabled !== false).map((p) => ({
    type: p.type,
    regex: new RegExp(p.regex.source, p.regex.flags),
  }));
}

function setSettings(values: Record<string, string>) {
  (getSetting as jest.Mock).mockImplementation(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : values[key] ?? "false",
  }));
}

function seedPrisma(chatOverrides: Record<string, unknown> = {}) {
  const chat = {
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    organizationId: ORG_ID,
    providerId: null,
    model: "",
    name: "New Chat",
    createdBy: "admin-001",
    deletedAt: null,
    ...chatOverrides,
  };
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chat);
  (prisma.chat.create as jest.Mock).mockResolvedValue(chat);
  (prisma.chat.update as jest.Mock).mockResolvedValue(chat);
  (prisma.chatMessage.create as jest.Mock).mockImplementation(
    async ({ data }: { data: { role: string } }) => ({
      id: data.role === "user" ? USER_MSG_ID : ASSISTANT_MSG_ID,
    }),
  );
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
  });
  return chat;
}

function mockNonStreamAgent(response = CLEAN_ANSWER) {
  (runAgent as jest.Mock).mockResolvedValue({
    response,
    sources: [],
    toolCalls: [],
    iterations: 1,
    tokenUsage: null,
    resolvedModel: "gemma:latest",
    providerType: "ollama",
    cost: null,
  });
}

function postChat(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const req = request(app)
    .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
    .set("Authorization", `Bearer ${generateTestToken("admin-001")}`)
    .send(body);
  for (const [key, value] of Object.entries(headers)) req.set(key, value);
  return req;
}

function chatMessageCreates() {
  return (prisma.chatMessage.create as jest.Mock).mock.calls.map(
    (call) => (call[0] as { data: { role: string; content: string; metadata?: string } }).data,
  );
}

function chatSecretCreateCalls() {
  return (prisma.chatSecret.create as jest.Mock).mock.calls.map(
    (call) => (call[0] as {
      data: {
        messageId: string;
        placeholder: string;
        patternType: string;
        originalEncrypted: string;
        organizationId: string;
        workspaceId: string;
        chatId: string;
      };
    }).data,
  );
}

describe("chat canonical persistence and vault eligibility (Phase 281, D-01/D-05)", () => {
  beforeAll(() => {
    registerFilter(dlpPlugin);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jwtUser = { id: "admin-001", roles: [{ role: { name: "member", permissions: [] } }] };
    mockGetActiveCompiledPatterns.mockResolvedValue(builtinPatterns());
    (isChatDestinationLocal as jest.Mock).mockResolvedValue(true);
    setSettings({ DLP_ENABLED: "true" });
    seedPrisma();
    mockNonStreamAgent();
  });

  it("local owner turn persists masked user/assistant rows, vaults both, masks history/name/analytics", async () => {
    const rawMessage = `Scrivi a ${SENTINEL} per il riepilogo, per favore.`;
    const maskedMessage = rawMessage.replace(SENTINEL, "[SECRET_1]");
    const createChat = seedPrisma({ name: rawMessage.substring(0, 50) });
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      { role: "user", content: maskedMessage },
    ]);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(createChat);

    // No chatId → the chat is created in this request, so the masked name
    // update path runs too.
    const res = await postChat({ message: rawMessage });
    expect(res.status).toBe(200);
    expect(res.body.response).toBe(CLEAN_ANSWER);

    // User and assistant rows persist masked content only.
    const rows = chatMessageCreates();
    const userRow = rows.find((r) => r.role === "user")!;
    const assistantRow = rows.find((r) => r.role === "assistant")!;
    expect(userRow.content).toBe(maskedMessage);
    expect(assistantRow.content).toBe(CLEAN_ANSWER);
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);

    // Vault row written after the user message exists, encrypted at rest.
    const vault = chatSecretCreateCalls();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: USER_MSG_ID,
      placeholder: "[SECRET_1]",
      patternType: "email",
      organizationId: ORG_ID,
      workspaceId: WORKSPACE_ID,
      chatId: CHAT_ID,
    });
    expect(vault[0]!.originalEncrypted).not.toContain(SENTINEL);
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(SENTINEL);

    // FTS indexing happens for both persisted rows with their ids.
    const indexMock = indexChatMessageVector as jest.Mock;
    expect(indexMock).toHaveBeenCalledWith(USER_MSG_ID);
    expect(indexMock).toHaveBeenCalledWith(ASSISTANT_MSG_ID);

    // The model receives the masked message and masked history.
    const agentParams = (runAgent as jest.Mock).mock.calls[0][0] as {
      message: string;
      history: Array<{ content: string }>;
    };
    expect(agentParams.message).toBe(maskedMessage);
    expect(agentParams.history).toEqual([{ role: "user", content: maskedMessage }]);
    expect(JSON.stringify(agentParams)).not.toContain(SENTINEL);

    // History load runs after the user row exists.
    const createOrder = (prisma.chatMessage.create as jest.Mock).mock.invocationCallOrder;
    const findManyOrder = (prisma.chatMessage.findMany as jest.Mock).mock.invocationCallOrder;
    expect(findManyOrder[0]).toBeGreaterThan(createOrder[0]!);

    // Chat name updated to the masked prefix.
    const updateCall = (prisma.chat.update as jest.Mock).mock.calls[0]?.[0] as
      | { where: { id: string }; data: { name: string } }
      | undefined;
    expect(updateCall).toBeDefined();
    expect(updateCall!.where).toEqual({ id: CHAT_ID });
    expect(updateCall!.data.name).toBe(maskedMessage.substring(0, 50));
    expect(updateCall!.data.name).not.toContain(SENTINEL);

    // No logger or audit call carries the sentinel.
    expect(JSON.stringify(mockLogger)).not.toContain(SENTINEL);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL);
  });

  it.each([
    ["cloud destination", { destinationLocal: false, chat: {}, headers: {} }],
    ["cloud-flagged destination", { destinationLocal: false, chat: {}, headers: {} }],
    ["non-owner chat", { destinationLocal: true, chat: { createdBy: "other-user" }, headers: {} }],
    ["legacy createdBy null", { destinationLocal: true, chat: { createdBy: null }, headers: {} }],
    ["widget header", { destinationLocal: true, chat: {}, headers: { "x-widget-id": "widget-001" } }],
  ] as const)(
    "ineligible turn (%s) persists [REDACTED] and writes zero vault rows",
    async (_label, scenario) => {
      (isChatDestinationLocal as jest.Mock).mockResolvedValue(scenario.destinationLocal);
      seedPrisma(scenario.chat);
      const rawMessage = `Contatta ${SENTINEL} ora`;

      const res = await postChat({ message: rawMessage, chatId: CHAT_ID }, scenario.headers);
      expect(res.status).toBe(200);

      const rows = chatMessageCreates();
      const userRow = rows.find((r) => r.role === "user")!;
      expect(userRow.content).toBe("Contatta [REDACTED] ora");
      expect(JSON.stringify(rows)).not.toContain(SENTINEL);

      expect(prisma.chatSecret.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();

      if (Object.keys(scenario.headers).length > 0) {
        const widgetCalls = (recordWidgetEvent as jest.Mock).mock.calls;
        expect(widgetCalls).toHaveLength(1);
        const query = (widgetCalls[0][0] as { query: string }).query;
        expect(query).toBe("Contatta [REDACTED] ora");
        expect(query).not.toContain(SENTINEL);
      }

      expect(JSON.stringify(mockLogger)).not.toContain(SENTINEL);
      expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL);
    },
  );

  it("commits the message row and its vault rows inside one transaction (WR-05)", async () => {
    const txSpy = prisma.$transaction as jest.Mock;
    const rawMessage = `Scrivi a ${SENTINEL} ora`;
    const res = await postChat({ message: rawMessage, chatId: CHAT_ID });
    expect(res.status).toBe(200);

    expect(txSpy).toHaveBeenCalled();
    const txOrder = txSpy.mock.invocationCallOrder[0]!;
    const messageOrder = (prisma.chatMessage.create as jest.Mock).mock.invocationCallOrder[0]!;
    const vaultOrder = (prisma.chatSecret.create as jest.Mock).mock.invocationCallOrder[0]!;
    // Both writes execute inside the transaction callback (after the tx call
    // starts), and the vault row follows the row whose id it references.
    expect(messageOrder).toBeGreaterThan(txOrder);
    expect(vaultOrder).toBeGreaterThan(messageOrder);
  });

  it("connector-path plugin call without chatSecretVault keeps the unchanged [REDACTED] path", async () => {
    const ctx: FilterContext = {
      message: `Connector ${SENTINEL} payload`,
      chatId: "chat-connector",
      workspaceId: WORKSPACE_ID,
      userId: "service-account",
      role: "user",
      metadata: {},
      streaming: false,
      source: "chat",
      userRoles: [],
    };
    const inletResult = await dlpPlugin.inlet!(ctx);
    expect(inletResult).toBeDefined();
    expect(inletResult!.message).toBe("Connector [REDACTED] payload");
    expect(inletResult!.metadata["chatSecretEntries"]).toBeUndefined();
    getAndClearDlpMatches("chat-connector");

    const outletCtx: FilterContext = {
      ...ctx,
      role: "assistant",
      message: `Assistant ${SENTINEL} payload`,
    };
    const outletResult = await dlpPlugin.outlet!(outletCtx);
    expect(outletResult).toBeDefined();
    expect(outletResult!.message).toBe("Assistant [REDACTED] payload");
    expect(outletResult!.metadata["chatSecretEntries"]).toBeUndefined();
    getAndClearDlpMatches("chat-connector");

    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(JSON.stringify(mockLogger)).not.toContain(SENTINEL);
  });

  it("DLP disabled turn persists raw text with zero scan/vault writes", async () => {
    setSettings({ DLP_ENABLED: "false" });
    const rawMessage = `Contatta ${SENTINEL} ora`;
    (isChatDestinationLocal as jest.Mock).mockResolvedValue(true);

    const res = await postChat({ message: rawMessage, chatId: CHAT_ID });
    expect(res.status).toBe(200);

    const rows = chatMessageCreates();
    expect(rows.find((r) => r.role === "user")!.content).toBe(rawMessage);
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const dlpEvents = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.input_match",
    );
    expect(dlpEvents).toHaveLength(0);
  });

  it("DLP bypass-role turn persists raw text with zero scan/vault writes", async () => {
    setSettings({ DLP_ENABLED: "true", DLP_BYPASS_ROLES: '["admin"]' });
    jwtUser = { id: "admin-001", roles: [{ role: { name: "admin", permissions: [] } }] };
    const rawMessage = `Contatta ${SENTINEL} ora`;

    const res = await postChat({ message: rawMessage, chatId: CHAT_ID });
    expect(res.status).toBe(200);

    const rows = chatMessageCreates();
    expect(rows.find((r) => r.role === "user")!.content).toBe(rawMessage);
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const dlpEvents = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.input_match",
    );
    expect(dlpEvents).toHaveLength(0);
  });

  it("literal [SECRET_1] in the user message forces the first vaulted secret to [SECRET_2]", async () => {
    const rawMessage = `Usa [SECRET_1] e scrivi a ${SENTINEL}`;

    const res = await postChat({ message: rawMessage, chatId: CHAT_ID });
    expect(res.status).toBe(200);

    const rows = chatMessageCreates();
    const userRow = rows.find((r) => r.role === "user")!;
    expect(userRow.content).toBe("Usa [SECRET_1] e scrivi a [SECRET_2]");
    const vault = chatSecretCreateCalls();
    expect(vault).toHaveLength(1);
    expect(vault[0]!.placeholder).toBe("[SECRET_2]");
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(SENTINEL);
  });

  it("assistant response containing a secret is masked and vaulted against the assistant message id", async () => {
    const rawMessage = "Chiedi il contatto";
    mockNonStreamAgent(`Inoltro a ${SENTINEL} come richiesto.`);

    const res = await postChat({ message: rawMessage, chatId: CHAT_ID });
    expect(res.status).toBe(200);

    const rows = chatMessageCreates();
    const assistantRow = rows.find((r) => r.role === "assistant")!;
    expect(assistantRow.content).toBe("Inoltro a [SECRET_1] come richiesto.");
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);

    const vault = chatSecretCreateCalls();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
      patternType: "email",
    });
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(SENTINEL);
    expect(JSON.stringify(vault)).not.toContain(SENTINEL);
  });
});

// ─── Streaming transcript/search/export/memory negative pins (D-12) ─────────

function canonicalParseSse(raw: string): Array<{ event: string; data: unknown }> {
  return raw
    .split("\n\n")
    .map((frame) => {
      const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
      if (!eventLine || !dataLine) return null;
      return {
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)) as unknown,
      };
    })
    .filter((frame): frame is { event: string; data: unknown } => frame !== null);
}

function postCanonicalSSE(
  token: string,
  body: Record<string, unknown>,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            Authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          res.setEncoding("utf8");
          let data = "";
          res.on("data", (chunk) => { data += chunk; });
          res.on("end", () => { server.close(); resolve(data); });
        },
      );
      req.on("error", (err) => { server.close(); reject(err); });
      req.write(payload);
      req.end();
    });
    server.on("error", reject);
  });
}

describe("chat secret canonical pins — completed streaming turn (Phase 281, D-12)", () => {
  const token = generateTestToken("admin-001");

  beforeAll(() => {
    registerFilter(dlpPlugin);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jwtUser = { id: "admin-001", roles: [{ role: { name: "member", permissions: [] } }] };
    mockGetActiveCompiledPatterns.mockResolvedValue(builtinPatterns());
    (isChatDestinationLocal as jest.Mock).mockResolvedValue(true);
    setSettings({
      DLP_ENABLED: "true",
      auto_batch_title_tags: "false",
      auto_title_enabled: "true",
      auto_tags_enabled: "false",
    });
    seedPrisma();
  });

  it("stores only placeholders, exports masked content, and never feeds the sentinel to index/history/derived inputs", async () => {
    const rawMessage = `Contact ${SENTINEL} now`;
    const expectedUser = "Contact [SECRET_1] now";
    const rawAnswer = `Reply about ${SENTINEL} end.`;
    // The assistant streaming scanner reserves the processed user message
    // (which already carries [SECRET_1]) so its own first secret is [SECRET_2].
    const expectedAssistant = "Reply about [SECRET_2] end.";
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      { role: "user", content: expectedUser },
    ]);
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken(rawAnswer);
        return {
          response: rawAnswer,
          sources: [],
          toolCalls: [],
          iterations: 1,
          tokenUsage: null,
          resolvedModel: "gemma:latest",
          providerType: "ollama",
          cost: null,
        };
      },
    );

    const raw = await postCanonicalSSE(token, {
      message: rawMessage,
      chatId: CHAT_ID,
    });
    const frames = canonicalParseSse(raw);
    expect(raw).not.toContain(SENTINEL);

    // Canonical rows: placeholders only.
    const rows = chatMessageCreates();
    const userRow = rows.find((r) => r.role === "user")!;
    const assistantRow = rows.find((r) => r.role === "assistant")!;
    expect(userRow.content).toBe(expectedUser);
    expect(assistantRow.content).toBe(expectedAssistant);
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);

    // FTS indexing runs only after the masked content exists.
    const indexMock = indexChatMessageVector as jest.Mock;
    const indexCalls = indexMock.mock.calls.map((call, i) => ({
      id: call[0] as string,
      order: indexMock.mock.invocationCallOrder[i]!,
    }));
    const createRoles = (prisma.chatMessage.create as jest.Mock).mock.calls.map(
      (call) => (call[0] as { data: { role: string } }).data.role,
    );
    const createOrders = (prisma.chatMessage.create as jest.Mock).mock.invocationCallOrder;
    const userCreateOrder = createOrders[createRoles.indexOf("user")]!;
    const assistantCreateOrder = createOrders[createRoles.indexOf("assistant")]!;
    expect(indexCalls.find((c) => c.id === USER_MSG_ID)!.order).toBeGreaterThan(userCreateOrder);
    expect(indexCalls.find((c) => c.id === ASSISTANT_MSG_ID)!.order).toBeGreaterThan(assistantCreateOrder);

    // History and model input carry the masked row, never the sentinel.
    const agentParams = (runAgentStreaming as jest.Mock).mock.calls[0][0] as {
      message: string;
      history: Array<{ role: string; content: string }>;
    };
    expect(agentParams.message).toBe(expectedUser);
    expect(agentParams.history).toEqual([{ role: "user", content: expectedUser }]);
    expect(JSON.stringify(agentParams)).not.toContain(SENTINEL);
    expect(JSON.stringify(frames)).not.toContain(SENTINEL);

    // Derived post-processing inputs (title/tags/memory-like sinks) are masked.
    expect(generateAutoTitle).toHaveBeenCalled();
    expect(generateTagsAndFollowUps).toHaveBeenCalled();
    const postProcCalls = [
      ...(generateAutoTitle as jest.Mock).mock.calls,
      ...(generateTagsAndFollowUps as jest.Mock).mock.calls,
    ];
    expect(JSON.stringify(postProcCalls)).not.toContain(SENTINEL);
    expect(postProcCalls[0]?.[1]).toBe(expectedUser);
    expect(postProcCalls[0]?.[2]).toBe(expectedAssistant);

    // Export over the mocked stored rows emits the placeholders, never the secret.
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({ name: "Workspace" });
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: ORG_ID,
      name: "New Chat",
      createdBy: "admin-001",
      deletedAt: null,
      createdAt: new Date("2026-12-24T00:00:00.000Z"),
      updatedAt: new Date("2026-12-24T00:00:00.000Z"),
      folder: null,
      messages: rows.map((row) => ({
        role: row.role,
        content: row.content,
        createdAt: new Date("2026-12-24T00:00:00.000Z"),
        metadata: null,
      })),
    });
    const ctx = await resolveAccessContext({
      userId: "admin-001",
      user: jwtUser,
      organizationId: ORG_ID,
    });
    const exported = await exportSingleChat(WORKSPACE_ID, CHAT_ID, ctx);
    const exportJson = JSON.stringify(exported);
    expect(exportJson).not.toContain(SENTINEL);
    expect(exportJson).toContain("[SECRET_1]");
    expect(exportJson).toContain("[SECRET_2]");
    expect(exported.chats[0]!.messages.map((m) => m.content)).toEqual([
      expectedUser,
      expectedAssistant,
    ]);
  });
});
