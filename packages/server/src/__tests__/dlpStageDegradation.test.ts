// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 (DLP-01, D-03/D-04/D-05/D-09) — chat DLP stage diagnostics and
 * safe degradation.
 *
 * Pins:
 *  - the closed CHAT_DLP_STAGES vocabulary and tag/get/stage/with/run helpers
 *    (including non-object thrown values);
 *  - a residual DLP-stage throw reaching the chat catch logs stage + requestId
 *    + boundary (never the error message/secret) and classifies as dlp_blocked
 *    only when SHOW_SERVER_ERRORS is on and the request is non-widget;
 *  - off/widget stay byte-identical generic; a non-DLP throw logs stage agent;
 *  - every stage value in logger metadata belongs to CHAT_DLP_STAGES.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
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
  isShowServerErrorsEnabled: jest.fn(async () => false),
}));

const mockGetActiveCompiledPatterns = jest.fn();
jest.mock("../services/dlpPatternService", () => {
  const actual = jest.requireActual("../services/dlpPatternService");
  return {
    ...actual,
    getActiveCompiledPatterns: (...args: unknown[]) =>
      mockGetActiveCompiledPatterns(...args),
    logDbFallback: jest.fn(),
  };
});

const mockScanContentAsync = jest.fn();
const mockResolveActiveScanPatterns = jest.fn();
jest.mock("../services/dlpFilter", () => {
  const actual = jest.requireActual("../services/dlpFilter");
  return {
    ...actual,
    scanContentAsync: (...args: unknown[]) => mockScanContentAsync(...args),
    resolveActiveScanPatterns: (...args: unknown[]) =>
      mockResolveActiveScanPatterns(...args),
  };
});

jest.mock("../filters/plugins/dlp", () => {
  const actual = jest.requireActual("../filters/plugins/dlp");
  return {
    ...actual,
    getAndClearDlpMatches: jest.fn().mockReturnValue([]),
    addDlpMatches: jest.fn(),
  };
});

const mockRunInlet = jest.fn();
jest.mock("../filters/filterChain", () => {
  const actual = jest.requireActual("../filters/filterChain");
  return {
    ...actual,
    runInlet: (...args: unknown[]) => mockRunInlet(...args),
  };
});

const mockCreateStreamingSecretScanner = jest.fn();
jest.mock("../services/chatMaskingService", () => {
  const actual = jest.requireActual("../services/chatMaskingService");
  return {
    ...actual,
    createStreamingSecretScanner: (...args: unknown[]) =>
      mockCreateStreamingSecretScanner(...args),
  };
});

const mockWriteChatSecretsInTx = jest.fn();
jest.mock("../services/chatSecretService", () => {
  const actual = jest.requireActual("../services/chatSecretService");
  return {
    ...actual,
    writeChatSecretsInTx: (...args: unknown[]) => mockWriteChatSecretsInTx(...args),
  };
});

const mockRecomposeForUserWithReport = jest.fn();
jest.mock("../services/dlpRecomposeService", () => {
  const actual = jest.requireActual("../services/dlpRecomposeService");
  return {
    ...actual,
    recomposeForUserWithReport: (...args: unknown[]) =>
      mockRecomposeForUserWithReport(...args),
  };
});

jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return { ...actual, isChatDestinationLocal: jest.fn() };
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
jest.mock("../services/widgetAnalyticsService", () => ({
  recordWidgetEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../services/postProcessingService", () => ({
  generateAutoTitle: jest.fn().mockResolvedValue(undefined),
  generateTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
  generateBatchedTitleTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../routes/push", () => {
  const express = jest.requireActual("express");
  return {
    __esModule: true,
    default: express.Router(),
    sendPushNotification: jest.fn().mockResolvedValue(undefined),
  };
});

let jwtUser: Record<string, unknown> = { roles: [] };
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      _res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    req.user = jwtUser;
    next();
  },
  apiKeyMiddleware: (req: any, _res: any, next: any) => {
    req.userId = "service-account-001";
    req.user = jwtUser;
    next();
  },
}));
jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: (_req: any, _res: any, next: any) => next(),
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
import { getSetting, isShowServerErrorsEnabled } from "../services/systemConfigService";
import { isChatDestinationLocal } from "../services/chatDestinationService";
import { logger } from "../utils/logger";
import { generateTestToken } from "./helpers/mockAuth";
import { registerFilter } from "../filters/filterRegistry";
import { dlpPlugin, getAndClearDlpMatches } from "../filters/plugins/dlp";
import {
  CHAT_DLP_STAGES,
  tagDlpStage,
  getDlpStage,
  stageOfError,
  withDlpStage,
  runDlpStage,
} from "../services/dlpStage";

const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
};

const app = createApp();
registerFilter(dlpPlugin);

const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const ORG_ID = "00000000-0000-0000-0000-000000000000";
const CHAT_ID = "123e4567-e89b-42d3-a456-426614174000";
const USER_MSG_ID = "user-msg-1";
const ASSISTANT_MSG_ID = "assistant-msg-1";
const SENTINEL = "SENT-SECRET-7f3a@example.invalid Bearer s3cr3t-token";
const CLEAN_ANSWER = "Risposta pulita senza dati sensibili.";

function builtinPatterns() {
  const { DLP_PATTERNS } = jest.requireActual("../services/dlpFilter");
  return (DLP_PATTERNS as Array<{ type: string; regex: RegExp; enabled?: boolean }>)
    .filter((p) => p.enabled !== false)
    .map((p) => ({ type: p.type, regex: new RegExp(p.regex.source, p.regex.flags) }));
}

function setConfig(dlpEnabled: string, bypassRoles = "[]", extra: Record<string, string> = {}) {
  (getSetting as jest.Mock).mockImplementation(async (key: string) => ({
    value:
      key === "ADMIN_PRIVACY_MODE"
        ? "explicit"
        : key === "DLP_ENABLED"
          ? dlpEnabled
          : key === "DLP_BYPASS_ROLES"
            ? bypassRoles
            : (extra[key] ?? "false"),
  }));
}

function setShowServerErrors(enabled: boolean) {
  (isShowServerErrorsEnabled as jest.Mock).mockResolvedValue(enabled);
}

function seedPrisma() {
  const chat = {
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    organizationId: ORG_ID,
    providerId: null,
    model: "",
    name: "New Chat",
    createdBy: "admin-001",
    deletedAt: null,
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
    userId: "widget-org-owner",
  });
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    project: { createdBy: "widget-org-owner" },
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
  });
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({
    tokenQuotaLimit: null,
    tokenQuotaUnlimited: true,
    storageQuotaGb: null,
    storageQuotaUnlimited: true,
  });
  (prisma.quotaReset.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({
    _sum: { totalTokens: 0 },
  });
  return chat;
}

function postSSE(
  path: string,
  token: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            Authorization: `Bearer ${token}`,
            ...extraHeaders,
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

function sseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const block of raw.split("\n\n")) {
    const lines = block.trim().split("\n");
    const eventLine = lines.find((line) => line.startsWith("event: "));
    const dataLine = lines.find((line) => line.startsWith("data: "));
    if (!eventLine || !dataLine) continue;
    const event = eventLine.slice("event: ".length);
    const rawData = dataLine.slice("data: ".length);
    let data: unknown = rawData;
    try {
      data = JSON.parse(rawData);
    } catch {
      // keep raw string
    }
    events.push({ event, data });
  }
  return events;
}

function errorEventData(raw: string): Record<string, unknown> {
  const events = sseEvents(raw).filter((entry) => entry.event === "error");
  expect(events.length).toBeGreaterThan(0);
  return events[events.length - 1]!.data as Record<string, unknown>;
}

function mockStream(options: {
  tokens?: string[];
  thinking?: string[];
  response?: string;
  sources?: unknown[];
  throwAfter?: Error;
}) {
  const tokens = options.tokens ?? [CLEAN_ANSWER];
  const response = options.response ?? tokens.join("");
  (runAgentStreaming as jest.Mock).mockImplementation(
    async (
      _p: unknown,
      onToken: (t: string) => void,
      _status?: unknown,
      _signal?: unknown,
      _event?: unknown,
      _plan?: unknown,
      onThinking?: (t: string) => void,
    ) => {
      for (const token of tokens) onToken(token);
      for (const thought of options.thinking ?? []) onThinking?.(thought);
      if (options.throwAfter) throw options.throwAfter;
      return {
        response,
        sources: options.sources ?? [],
        toolCalls: [],
        iterations: 1,
        tokenUsage: null,
        resolvedModel: "gemma:latest",
        providerType: "ollama",
        cost: null,
      };
    },
  );
}

function storedRows() {
  return (prisma.chatMessage.create as jest.Mock).mock.calls.map(
    (call) =>
      (call[0] as { data: { role: string; content: string; metadata?: string | null } })
        .data,
  );
}

function lastStoredRow(role: string) {
  return storedRows()
    .filter((row) => row.role === role)
    .at(-1);
}

function tokenTextOf(raw: string): string {
  return sseEvents(raw)
    .filter((frame) => frame.event === "token")
    .map((frame) =>
      typeof frame.data === "string" ? frame.data : String(frame.data),
    )
    .join("");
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

function assertStageHygiene(sentinel: string): void {
  const calls = [
    ...mockLogger.error.mock.calls,
    ...mockLogger.warn.mock.calls,
    ...mockLogger.info.mock.calls,
    ...mockLogger.debug.mock.calls,
  ];
  for (const call of calls) {
    const meta = call[1] as { stage?: unknown } | undefined;
    if (meta && typeof meta === "object" && "stage" in meta) {
      expect(CHAT_DLP_STAGES as readonly unknown[]).toContain(meta.stage);
    }
  }
  expect(JSON.stringify(calls)).not.toContain(sentinel);
}

beforeEach(() => {
  jest.clearAllMocks();
  jwtUser = {
    id: "admin-001",
    roles: [{ role: { name: "member", permissions: [] } }],
  };
  setConfig("true");
  setShowServerErrors(false);
  (isChatDestinationLocal as jest.Mock).mockResolvedValue(true);
  mockGetActiveCompiledPatterns.mockResolvedValue(builtinPatterns());
  const actualFilter = jest.requireActual("../services/dlpFilter");
  mockScanContentAsync.mockImplementation((...args: unknown[]) =>
    actualFilter.scanContentAsync(...args),
  );
  mockResolveActiveScanPatterns.mockImplementation((...args: unknown[]) =>
    actualFilter.resolveActiveScanPatterns(...args),
  );
  mockRunInlet.mockImplementation(
    (...args: unknown[]) =>
      (jest.requireActual("../filters/filterChain").runInlet as (...a: unknown[]) => unknown)(
        ...args,
      ),
  );
  mockCreateStreamingSecretScanner.mockImplementation(
    (...args: unknown[]) =>
      (
        jest.requireActual("../services/chatMaskingService")
          .createStreamingSecretScanner as (...a: unknown[]) => unknown
      )(...args),
  );
  mockWriteChatSecretsInTx.mockImplementation(
    (...args: unknown[]) =>
      (
        jest.requireActual("../services/chatSecretService")
          .writeChatSecretsInTx as (...a: unknown[]) => unknown
      )(...args),
  );
  mockRecomposeForUserWithReport.mockImplementation((text: string) =>
    Promise.resolve({ text, report: null }),
  );
  seedPrisma();
});

describe("dlpStage — closed vocabulary and tagging helpers (291-03)", () => {
  it.each(CHAT_DLP_STAGES)(
    "round-trips stage %s through tag/get/stage/with/run",
    async (stage) => {
      const err = new Error("tagged failure");
      expect(tagDlpStage(stage, err)).toBe(err);
      expect(getDlpStage(err)).toBe(stage);
      expect(stageOfError(err)).toBe(stage);

      const syncErr = new Error("sync failure");
      try {
        runDlpStage(stage, () => {
          throw syncErr;
        });
        throw new Error("expected runDlpStage to throw");
      } catch (caught) {
        expect(caught).toBe(syncErr);
        expect(getDlpStage(caught)).toBe(stage);
      }

      const asyncErr = new Error("async failure");
      try {
        await withDlpStage(stage, async () => {
          throw asyncErr;
        });
        throw new Error("expected withDlpStage to reject");
      } catch (caught) {
        expect(caught).toBe(asyncErr);
        expect(getDlpStage(caught)).toBe(stage);
      }

      // Non-object thrown values cannot be tagged: stage falls back to agent.
      const primitive = "boom-primitive";
      expect(tagDlpStage(stage, primitive)).toBe(primitive);
      expect(getDlpStage(primitive)).toBeUndefined();
      expect(stageOfError(primitive)).toBe("agent");
      let threwPrimitive: unknown;
      try {
        await withDlpStage(stage, async () => {
          throw primitive;
        });
      } catch (caught) {
        threwPrimitive = caught;
      }
      expect(threwPrimitive).toBe(primitive);
      expect(stageOfError(threwPrimitive)).toBe("agent");
    },
  );

  it("returns agent for untagged and non-object errors", () => {
    expect(getDlpStage(new Error("untagged"))).toBeUndefined();
    expect(stageOfError(new Error("untagged"))).toBe("agent");
    expect(getDlpStage(null)).toBeUndefined();
    expect(getDlpStage(undefined)).toBeUndefined();
    expect(getDlpStage(42)).toBeUndefined();
    expect(stageOfError("plain")).toBe("agent");
    expect([...CHAT_DLP_STAGES]).toEqual([
      "dlp.inlet",
      "dlp.scanner",
      "dlp.vault",
      "dlp.recompose",
      "agent",
    ]);
  });
});

describe("chat DLP stage diagnostics and dlp_blocked classification (291-03)", () => {
  const token = generateTestToken("admin-001");

  it.each([
    [true, {
      error: "Agent execution failed",
      code: "dlp_blocked",
      detail: "Blocked by data loss prevention",
    }],
    [false, { error: "Agent execution failed" }],
  ] as const)(
    "recompose rejection with SHOW_SERVER_ERRORS=%s logs dlp.recompose and gates code/detail",
    async (showErrors, expectedPayload) => {
      setShowServerErrors(showErrors);
      mockStream({ tokens: ["parziale"], sources: [{ documentId: "doc-1" }] });
      mockRecomposeForUserWithReport.mockRejectedValueOnce(new Error(SENTINEL));

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
        message: "hello",
      });

      expect(errorEventData(raw)).toEqual(expectedPayload);
      expect(raw).not.toContain("SENT-SECRET");
      expect(raw).not.toContain("s3cr3t-token");

      const errorCalls = mockLogger.error.mock.calls.filter(
        (call) => call[0] === "[agent/stream] Error:",
      );
      expect(errorCalls).toHaveLength(1);
      const meta = errorCalls[0]![1] as {
        requestId?: unknown;
        boundary?: unknown;
        stage?: unknown;
        error?: unknown;
      };
      expect(typeof meta.requestId).toBe("string");
      expect(meta.stage).toBe("dlp.recompose");
      expect(String(meta.boundary)).toMatch(/^code=dlp_blocked class=Error$/);
      expect(meta.error).toBeUndefined();
      assertStageHygiene(SENTINEL);
    },
  );

  it("widget request stays generic even with SHOW_SERVER_ERRORS on and logs stage", async () => {
    setShowServerErrors(true);
    mockRunInlet.mockRejectedValueOnce(new Error(SENTINEL));

    const raw = await postSSE(
      `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
      token,
      { message: "hello" },
      { "X-Widget-Id": "widget-001" },
    );

    expect(errorEventData(raw)).toEqual({ error: "Agent execution failed" });
    expect(raw).not.toContain("SENT-SECRET");
    expect(isShowServerErrorsEnabled).not.toHaveBeenCalled();

    const errorCalls = mockLogger.error.mock.calls.filter(
      (call) => call[0] === "[agent/stream] Error:",
    );
    expect(errorCalls).toHaveLength(1);
    expect((errorCalls[0]![1] as { stage?: unknown }).stage).toBe("dlp.inlet");
    assertStageHygiene(SENTINEL);
  });

  it("a non-DLP throw logs stage agent and keeps internal_error classification", async () => {
    setShowServerErrors(true);
    mockStream({ throwAfter: new Error(SENTINEL) });

    const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "hello",
    });

    expect(errorEventData(raw)).toEqual({
      error: "Agent execution failed",
      code: "internal_error",
      detail: "Internal error",
    });

    const errorCalls = mockLogger.error.mock.calls.filter(
      (call) => call[0] === "[agent/stream] Error:",
    );
    expect(errorCalls).toHaveLength(1);
    const meta = errorCalls[0]![1] as { stage?: unknown; boundary?: unknown };
    expect(meta.stage).toBe("agent");
    expect(String(meta.boundary)).toMatch(/^code=internal_error class=Error$/);
    // WR-06: a failed streaming turn clears the per-chat DLP match buffer.
    expect(getAndClearDlpMatches).toHaveBeenCalledWith(CHAT_ID);
    assertStageHygiene(SENTINEL);
  });
});

describe("chat DLP safe degradation — vault, scanner and RAG failures (291-03)", () => {
  const token = generateTestToken("admin-001");
  const SECRET_VALUE = "vault-secret-7f3a@example.invalid";

  function vaultWarns() {
    return mockLogger.warn.mock.calls.filter(
      (call) => (call[1] as { stage?: unknown } | undefined)?.stage === "dlp.vault",
    );
  }

  function scannerWarns() {
    return mockLogger.warn.mock.calls.filter(
      (call) => (call[1] as { stage?: unknown } | undefined)?.stage === "dlp.scanner",
    );
  }

  it("stream user vault failure persists [REDACTED], writes no vault rows and completes the turn", async () => {
    mockStream({ tokens: [CLEAN_ANSWER] });
    mockWriteChatSecretsInTx.mockRejectedValueOnce(new Error(SECRET_VALUE));

    const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: SECRET_VALUE,
    });

    expect(sseEvents(raw).some((frame) => frame.event === "error")).toBe(false);
    expect(sseEvents(raw).some((frame) => frame.event === "done")).toBe(true);
    expect(raw).not.toContain(SECRET_VALUE);

    const rows = storedRows();
    const userRow = lastStoredRow("user");
    expect(userRow).toBeDefined();
    expect(userRow!.content).toBe("[REDACTED]");
    expect(userRow!.content).not.toContain("[SECRET_");
    const metadata = JSON.parse(userRow!.metadata ?? "{}") as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("secretDestination");
    expect(rows.filter((row) => row.role === "user").length).toBeGreaterThan(1);
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();

    const warns = vaultWarns();
    expect(warns.length).toBeGreaterThan(0);
    const meta = warns[0]![1] as { requestId?: unknown; boundary?: unknown };
    expect(typeof meta.requestId).toBe("string");
    expect(String(meta.boundary)).toMatch(/^code=dlp\.vault class=Error$/);
    assertStageHygiene(SECRET_VALUE);
  });

  it("non-stream user vault failure persists [REDACTED], writes no vault rows and returns 200", async () => {
    mockNonStreamAgent();
    mockWriteChatSecretsInTx.mockRejectedValueOnce(new Error(SECRET_VALUE));

    const res = await request(app)
      .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
      .set("Authorization", `Bearer ${token}`)
      .send({ message: SECRET_VALUE });

    expect(res.status).toBe(200);
    const userRow = lastStoredRow("user");
    expect(userRow).toBeDefined();
    expect(userRow!.content).toBe("[REDACTED]");
    expect(userRow!.content).not.toContain("[SECRET_");
    const metadata = JSON.parse(userRow!.metadata ?? "{}") as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("secretDestination");
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(vaultWarns().length).toBeGreaterThan(0);
    // WR-06: the non-streaming route clears the plugin match buffer at turn end.
    expect(getAndClearDlpMatches).toHaveBeenCalledWith(CHAT_ID);
    assertStageHygiene(SECRET_VALUE);
  });

  it("assistant vault failure persists a redacted canonical with no vault rows and still completes", async () => {
    mockStream({ tokens: [SECRET_VALUE], response: SECRET_VALUE });
    mockWriteChatSecretsInTx.mockRejectedValueOnce(new Error(SECRET_VALUE));

    const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "hello",
    });

    expect(sseEvents(raw).some((frame) => frame.event === "error")).toBe(false);
    expect(sseEvents(raw).some((frame) => frame.event === "done")).toBe(true);
    expect(raw).not.toContain(SECRET_VALUE);

    const assistantRow = lastStoredRow("assistant");
    expect(assistantRow).toBeDefined();
    expect(assistantRow!.content).toBe("[REDACTED]");
    const metadata = JSON.parse(assistantRow!.metadata ?? "{}") as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("secretDestination");
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    // WR-01: the done payload reconciles the displayed text to the redacted
    // canonical so the client never keeps the streamed [SECRET_N] placeholder.
    const done = sseEvents(raw).find((frame) => frame.event === "done")
      ?.data as { content?: string } | undefined;
    expect(done?.content).toBe("[REDACTED]");
    expect(JSON.stringify(done)).not.toContain("[SECRET_");
    expect(vaultWarns().length).toBeGreaterThan(0);
    assertStageHygiene(SECRET_VALUE);
  });

  it.each(["push", "flush"] as const)(
    "scanner %s failure degrades to [REDACTED] with a stage dlp.scanner warn",
    async (mode) => {
      const failingScanner = {
        push: jest.fn((_chunk: string) => {
          if (mode === "push") throw new Error(SECRET_VALUE);
          return { safePrefix: "", remaining: "", matches: [] };
        }),
        flush: jest.fn(() => {
          if (mode === "flush") throw new Error(SECRET_VALUE);
          return { text: "", entries: [], matches: [] };
        }),
        entries: jest.fn(() => []),
      };
      mockCreateStreamingSecretScanner.mockImplementation(() => failingScanner);
      mockStream({ tokens: [SECRET_VALUE], response: SECRET_VALUE });

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
        message: "hello",
      });

      expect(sseEvents(raw).some((frame) => frame.event === "error")).toBe(false);
      expect(sseEvents(raw).some((frame) => frame.event === "done")).toBe(true);
      expect(raw).not.toContain(SECRET_VALUE);
      expect(tokenTextOf(raw)).toContain("[REDACTED]");
      expect(tokenTextOf(raw)).not.toContain(SECRET_VALUE);
      expect(scannerWarns().length).toBeGreaterThan(0);
      assertStageHygiene(SECRET_VALUE);
    },
  );

  it.each(["push", "flush"] as const)(
    "mid-stream scanner %s failure after a placeholder was emitted keeps its vault row (never an unrevealable [SECRET_N])",
    async (mode) => {
      const emittedEntry = {
        placeholder: "[SECRET_1]",
        patternType: "email",
        original: SECRET_VALUE,
        occurrences: 1,
      };
      let allocated = false;
      const midStreamFailingScanner = {
        push: jest.fn((_chunk: string) => {
          if (!allocated) {
            allocated = true;
            return { safePrefix: "[SECRET_1]", remaining: "", matches: [] };
          }
          if (mode === "push") throw new Error(SECRET_VALUE);
          return { safePrefix: "", remaining: "", matches: [] };
        }),
        flush: jest.fn(() => {
          if (mode === "flush") throw new Error(SECRET_VALUE);
          return { text: "", entries: [], matches: [] };
        }),
        entries: jest.fn(() => (allocated ? [emittedEntry] : [])),
      };
      mockCreateStreamingSecretScanner.mockImplementation(() => midStreamFailingScanner);
      mockStream({ tokens: ["first", "second"], response: "firstsecond" });

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
        message: "hello",
      });

      expect(sseEvents(raw).some((frame) => frame.event === "error")).toBe(false);
      expect(sseEvents(raw).some((frame) => frame.event === "done")).toBe(true);
      expect(raw).not.toContain(SECRET_VALUE);

      const assistantRow = lastStoredRow("assistant");
      expect(assistantRow).toBeDefined();
      expect(assistantRow!.content).toMatch(/^\[SECRET_1\](?:\[REDACTED\])+$/);

      // The emitted placeholder is backed by a vault row — never orphaned.
      const vaultCreateCalls = (prisma.chatSecret.create as jest.Mock).mock.calls.map(
        (call) => (call[0] as { data: { messageId: string; placeholder: string } }).data,
      );
      expect(
        vaultCreateCalls.some(
          (row) => row.messageId === ASSISTANT_MSG_ID && row.placeholder === "[SECRET_1]",
        ),
      ).toBe(true);
    },
  );

  it("scanner setup failure emits [REDACTED] tokens instead of raw with a stage dlp.scanner warn", async () => {
    mockResolveActiveScanPatterns.mockRejectedValue(new Error("pattern load failed"));
    mockStream({ tokens: [SECRET_VALUE], thinking: [SECRET_VALUE], response: SECRET_VALUE });

    const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "hello",
      include_thinking: true,
    });

    expect(sseEvents(raw).some((frame) => frame.event === "error")).toBe(false);
    expect(sseEvents(raw).some((frame) => frame.event === "done")).toBe(true);
    expect(raw).not.toContain(SECRET_VALUE);
    expect(tokenTextOf(raw)).toBe("[REDACTED]");
    // IN-03: the no-scanner thinking arm relies on the null scanner alone.
    const thinkingText = sseEvents(raw)
      .filter((frame) => frame.event === "thinking")
      .map((frame) => String((frame.data as { content?: unknown })?.content ?? frame.data))
      .join("");
    expect(thinkingText).toBe("[REDACTED]");
    expect(scannerWarns().length).toBeGreaterThan(0);
    assertStageHygiene(SECRET_VALUE);
  });

  it("RAG scan rejection logs stage dlp.scanner and continues the turn", async () => {
    mockScanContentAsync.mockRejectedValueOnce(new Error(SECRET_VALUE));
    mockStream({ tokens: [CLEAN_ANSWER] });

    const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "hello",
      ragContext: `RAG contact ${SECRET_VALUE}`,
    });

    expect(sseEvents(raw).some((frame) => frame.event === "error")).toBe(false);
    expect(sseEvents(raw).some((frame) => frame.event === "done")).toBe(true);
    expect(raw).not.toContain(SECRET_VALUE);
    expect(scannerWarns().length).toBeGreaterThan(0);
    assertStageHygiene(SECRET_VALUE);
  });
});
