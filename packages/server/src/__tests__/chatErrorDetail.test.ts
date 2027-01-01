// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-01, D-02/D-03/D-04/D-05) — chat error behavior matrix.
 *
 * Pins the server-side contract end to end:
 *   - SHOW_SERVER_ERRORS off (default) → SSE and pre-SSE HTTP chat error bodies
 *     are byte-identical to the legacy payloads (no code/detail);
 *   - SHOW_SERVER_ERRORS on + non-widget → additive top-level code/detail on
 *     SSE and pre-SSE/non-streaming HTTP bodies;
 *   - SHOW_SERVER_ERRORS on + x-widget-id → never any code/detail;
 *   - QuotaError.payload stays byte-identical even when enabled;
 *   - skill resolution arm → skill_not_found; tool-loop breaker → tool_loop;
 *   - no raw message/URL/token/stack/upstream body in any response or log;
 *   - code/detail are live-only (never persisted in content/metadata);
 *   - isShowServerErrorsEnabled is read once per request (never for widget).
 */
import "./helpers/setupEnv";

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
jest.mock("../services/dlpFilter", () => {
  const actual = jest.requireActual("../services/dlpFilter");
  return { ...actual };
});
jest.mock("../filters/plugins/dlp", () => {
  const actual = jest.requireActual("../filters/plugins/dlp");
  return {
    ...actual,
    getAndClearDlpMatches: jest.fn().mockReturnValue([]),
    addDlpMatches: jest.fn(),
  };
});
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return { ...actual, isChatDestinationLocal: jest.fn().mockResolvedValue(false) };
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
  return {
    __esModule: true,
    default: express.Router(),
    sendPushNotification: jest.fn().mockResolvedValue(undefined),
  };
});
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      _res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    req.user = { id: "admin-001", roles: [] };
    next();
  },
  apiKeyMiddleware: (_req: any, res: any) => res.status(401).json({ error: "Missing API key" }),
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
import { quotaBreach } from "@simmetric-chat/shared";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { runAgent, runAgentStreaming } from "../agent/orchestrator";
import { isShowServerErrorsEnabled } from "../services/systemConfigService";
import { QuotaError } from "../services/quotaService";
import { logger } from "../utils/logger";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { generateTestToken } from "./helpers/mockAuth";
import { registerFilter } from "../filters/filterRegistry";
import { dlpPlugin } from "../filters/plugins/dlp";

const app = createApp();
registerFilter(dlpPlugin);

const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const CHAT_ID = "00000000-0000-4000-8000-000000000002";
const UNKNOWN_CHAT_ID = "00000000-0000-4000-8000-000000000099";
const SENTINEL =
  "Bearer s3cr3t-token Authorization: Basic abc postgresql://user:pass@db.internal/x <html>upstream-body</html>";

const token = generateTestToken("admin-001");

function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function setShowServerErrors(enabled: boolean) {
  (isShowServerErrorsEnabled as jest.Mock).mockResolvedValue(enabled);
}

function seedPrismaForStream() {
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    providerId: null,
    model: "",
    createdBy: "admin-001",
    deletedAt: null,
  });
  (prisma.chat.create as jest.Mock).mockResolvedValue({
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    providerId: null,
    model: "",
    createdBy: "admin-001",
    deletedAt: null,
  });
  (prisma.chatMessage.create as jest.Mock).mockImplementation(
    async ({ data }: { data: { role: string } }) => ({
      id: data.role === "user" ? "user-msg-1" : "assistant-msg-1",
    }),
  );
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
  });
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
    project: { createdBy: "admin-001" },
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WORKSPACE_ID,
    deletedAt: null,
    projectId: "proj-1",
    project: { id: "proj-1", createdBy: "admin-001" },
  });
}

function postSSE(
  path: string,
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
            ...authHeaders(),
            ...extraHeaders,
          },
        },
        (res) => {
          res.setEncoding("utf8");
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            server.close();
            resolve(data);
          });
        },
      );
      req.on("error", (err) => {
        server.close();
        reject(err);
      });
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

function mockStreamingResult(overrides: Record<string, unknown> = {}) {
  (runAgentStreaming as jest.Mock).mockImplementation(async () => ({
    response: "Here is the answer.",
    sources: [],
    toolCalls: [],
    iterations: 1,
    tokenUsage: null,
    providerType: "ollama",
    resolvedModel: "gemma:latest",
    ...overrides,
  }));
}

function mockNonStreamingResult() {
  (runAgent as jest.Mock).mockImplementation(async () => ({
    response: "ok",
    sources: [],
    toolCalls: [],
    iterations: 1,
    tokenUsage: null,
    providerType: "ollama",
    resolvedModel: "gemma:latest",
  }));
}

describe("chat error detail matrix (DIAG-01)", () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
    setShowServerErrors(false);
    (resolveWorkspaceRole as jest.Mock).mockResolvedValue("editor");
    errorSpy = jest.spyOn(logger, "error");
    warnSpy = jest.spyOn(logger, "warn");
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  // ── default off: byte-identical legacy payloads ─────────────────────────

  describe("SHOW_SERVER_ERRORS off (default)", () => {
    it("SSE catch-all payload is exactly { error: 'Agent execution failed' }", async () => {
      (runAgentStreaming as jest.Mock).mockRejectedValue(new Error(SENTINEL));

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });

      expect(errorEventData(raw)).toEqual({ error: "Agent execution failed" });
      expect(raw).not.toContain("s3cr3t");
      expect(raw).not.toContain("postgresql://");
      expect(raw).not.toContain("<html>");
    });

    it("pre-SSE HTTP 400 and 500 bodies carry no code/detail", async () => {
      const invalid = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
        .set(authHeaders())
        .send({});
      expect(invalid.status).toBe(400);
      expect(invalid.body).toEqual({
        error: "Invalid request body",
        details: expect.any(Object),
      });
      expect(invalid.body.code).toBeUndefined();
      expect(invalid.body.detail).toBeUndefined();

      (runAgent as jest.Mock).mockRejectedValue(new Error(SENTINEL));
      const failed = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
        .set(authHeaders())
        .send({ message: "hi" });
      expect(failed.status).toBe(500);
      expect(failed.body).toEqual({
        error: {
          code: "internal_error",
          message: "Internal server error",
          requestId: expect.any(String),
        },
      });
      expect(failed.body.code).toBeUndefined();
      expect(failed.body.detail).toBeUndefined();
    });

    it("chat_not_found 404 keeps the canonical envelope with no additive fields", async () => {
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
        .set(authHeaders())
        .send({ message: "hi", chatId: UNKNOWN_CHAT_ID });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: {
          code: "chat_not_found",
          message: "Chat not found",
          requestId: expect.any(String),
        },
      });
      expect(res.body.code).toBeUndefined();
      expect(res.body.detail).toBeUndefined();
    });

    it("does not read the setting more than once per JWT request", async () => {
      mockStreamingResult();
      await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });
      expect(isShowServerErrorsEnabled).toHaveBeenCalledTimes(1);
    });
  });

  // ── enabled + non-widget: additive code/detail ──────────────────────────

  describe("SHOW_SERVER_ERRORS on + non-widget", () => {
    beforeEach(() => {
      setShowServerErrors(true);
    });

    it("SSE catch-all adds code and fixed detail", async () => {
      (runAgentStreaming as jest.Mock).mockRejectedValue(new Error(SENTINEL));

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });

      expect(errorEventData(raw)).toEqual({
        error: "Agent execution failed",
        code: "internal_error",
        detail: "Internal error",
      });
      expect(raw).not.toContain("s3cr3t");
      expect(raw).not.toContain("postgresql://");
      expect(raw).not.toContain("<html>");
    });

    it("pre-SSE invalid body 400 adds invalid_request", async () => {
      const res = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat/stream`)
        .set(authHeaders())
        .send({});
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        error: "Invalid request body",
        code: "invalid_request",
        detail: "Invalid request",
      });
    });

    it("workspace 404 adds invalid_request", async () => {
      (resolveWorkspaceRole as jest.Mock).mockResolvedValueOnce(null);
      const res = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat/stream`)
        .set(authHeaders())
        .send({ message: "hi" });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: "Workspace not found",
        code: "invalid_request",
        detail: "Invalid request",
      });
    });

    it("chat_not_found 404 keeps the canonical envelope and adds top-level code/detail", async () => {
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat/stream`)
        .set(authHeaders())
        .send({ message: "hi", chatId: UNKNOWN_CHAT_ID });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: {
          code: "chat_not_found",
          message: "Chat not found",
          requestId: expect.any(String),
        },
        code: "invalid_request",
        detail: "Invalid request",
      });
    });

    it("non-streaming 500 answers the canonical envelope plus classified code/detail", async () => {
      (runAgent as jest.Mock).mockRejectedValue(new Error(SENTINEL));

      const res = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
        .set(authHeaders())
        .send({ message: "hi" });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: {
          code: "internal_error",
          message: "Internal server error",
          requestId: expect.any(String),
        },
        code: "internal_error",
        detail: "Internal error",
      });
      expect(JSON.stringify(res.body)).not.toContain("s3cr3t");
      expect(JSON.stringify(res.body)).not.toContain("postgresql://");
      expect(JSON.stringify(res.body)).not.toContain("<html>");
    });

    it("non-streaming skill resolution 400 adds skill_not_found", async () => {
      (prisma.agentSkill.findMany as jest.Mock).mockResolvedValue([]);
      const res = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
        .set(authHeaders())
        .send({ message: "invoke", skillCall: { slug: "ghost-skill" } });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain("ghost-skill");
      expect(res.body.code).toBe("skill_not_found");
      expect(res.body.detail).toBe("Skill not found");
    });

    it("SSE skill arm adds skill_not_found", async () => {
      (prisma.agentSkill.findMany as jest.Mock).mockResolvedValue([]);
      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, {
        message: "invoke",
        skillCall: { slug: "ghost-skill" },
      });
      const data = errorEventData(raw);
      expect(data.error).toContain("ghost-skill");
      expect(data.code).toBe("skill_not_found");
      expect(data.detail).toBe("Skill not found");
    });

    it("SSE tool-loop breaker adds tool_loop", async () => {
      mockStreamingResult({ abortReason: "unknown_tool_breaker" });
      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });
      const data = errorEventData(raw);
      expect(data.error).toBe("Il modello ha tentato tool inesistenti ripetutamente");
      expect(data.code).toBe("tool_loop");
      expect(data.detail).toBe("Tool loop detected");
    });

    it("QuotaError.payload stays byte-identical and receives no code/detail", async () => {
      const payload = quotaBreach("tokens", "Quota exceeded", { limit: 10, used: 10 });
      (runAgentStreaming as jest.Mock).mockRejectedValue(new QuotaError(409, payload));

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });

      expect(errorEventData(raw)).toEqual(payload);
      expect("code" in errorEventData(raw)).toBe(false);
      expect("detail" in errorEventData(raw)).toBe(false);
    });

    it("logs carry requestId + boundary fragment only, never raw message/stack/body", async () => {
      (runAgentStreaming as jest.Mock).mockRejectedValue(new Error(SENTINEL));

      await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });

      const errorCalls = errorSpy.mock.calls.filter((call) => call[0] === "[agent/stream] Error:");
      expect(errorCalls).toHaveLength(1);
      const meta = errorCalls[0]![1] as { requestId?: unknown; boundary?: unknown; error?: unknown; stack?: unknown };
      expect(typeof meta.requestId).toBe("string");
      expect(String(meta.boundary)).toMatch(/^code=internal_error class=Error$/);
      expect(meta.error).toBeUndefined();
      expect(meta.stack).toBeUndefined();

      const serialized = JSON.stringify(errorSpy.mock.calls);
      expect(serialized).not.toContain("s3cr3t");
      expect(serialized).not.toContain("Bearer");
      expect(serialized).not.toContain("postgresql://");
      expect(serialized).not.toContain("<html>");
    });

    it("non-streaming catch logs requestId + boundary fragment only", async () => {
      (runAgent as jest.Mock).mockRejectedValue(new Error(SENTINEL));

      await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
        .set(authHeaders())
        .send({ message: "hi" });

      const errorCalls = errorSpy.mock.calls.filter((call) => call[0] === "[agent] Error:");
      expect(errorCalls).toHaveLength(1);
      const meta = errorCalls[0]![1] as { requestId?: unknown; boundary?: unknown; error?: unknown };
      expect(typeof meta.requestId).toBe("string");
      expect(String(meta.boundary)).toMatch(/^code=internal_error class=Error$/);
      expect(meta.error).toBeUndefined();
      expect(JSON.stringify(errorCalls)).not.toContain(SENTINEL);
    });

    it("does not persist code/detail in content or metadata on a failing stream", async () => {
      (runAgentStreaming as jest.Mock).mockImplementation(
        async (_params: unknown, onToken: (t: string) => void) => {
          onToken("partial answer");
          throw new Error(SENTINEL);
        },
      );

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, { message: "hi" });
      expect(errorEventData(raw)).toMatchObject({ code: "internal_error", detail: "Internal error" });

      const createCalls = (prisma.chatMessage.create as jest.Mock).mock.calls as Array<
        Array<{ data: { role: string; content: string; metadata?: string } }>
      >;
      for (const call of createCalls) {
        const data = call[0]?.data;
        expect(data).toBeDefined();
        expect(data!.content).not.toContain("internal_error");
        expect(data!.content).not.toContain("Internal error");
        if (data!.metadata) {
          const parsed = JSON.parse(data!.metadata) as Record<string, unknown>;
          expect(parsed).not.toHaveProperty("code");
          expect(parsed).not.toHaveProperty("detail");
          expect(parsed).not.toHaveProperty("errorCode");
          expect(parsed).not.toHaveProperty("errorDetail");
          expect(data!.metadata).not.toContain("internal_error");
          expect(data!.metadata).not.toContain(SENTINEL);
        }
      }
      const assistantCall = createCalls.find((call) => call[0]?.data?.role === "assistant");
      expect(createCalls.map((call) => call[0]?.data?.role)).toEqual(["user", "assistant"]);
      expect(assistantCall?.[0]?.data?.content).toBe("partial answer");
    });
  });

  // ── enabled + widget: never code/detail ─────────────────────────────────

  describe("SHOW_SERVER_ERRORS on + widget request (x-widget-id)", () => {
    beforeEach(() => {
      setShowServerErrors(true);
    });

    it("SSE catch-all stays generic and never reads/carries the additive detail", async () => {
      (runAgentStreaming as jest.Mock).mockRejectedValue(new Error(SENTINEL));

      const raw = await postSSE(
        `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
        { message: "hi" },
        { "X-Widget-Id": "widget-001" },
      );

      expect(errorEventData(raw)).toEqual({ error: "Agent execution failed" });
      expect(isShowServerErrorsEnabled).not.toHaveBeenCalled();
    });

    it("pre-SSE 400/404 bodies carry no code/detail", async () => {
      const invalid = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat/stream`)
        .set({ ...authHeaders(), "X-Widget-Id": "widget-001" })
        .send({});
      expect(invalid.status).toBe(400);
      expect(invalid.body.code).toBeUndefined();
      expect(invalid.body.detail).toBeUndefined();

      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
      const notFound = await request(app)
        .post(`/api/workspaces/${WORKSPACE_ID}/chat/stream`)
        .set({ ...authHeaders(), "X-Widget-Id": "widget-001" })
        .send({ message: "hi", chatId: UNKNOWN_CHAT_ID });
      expect(notFound.status).toBe(404);
      expect(notFound.body.code).toBeUndefined();
      expect(notFound.body.detail).toBeUndefined();
      expect(isShowServerErrorsEnabled).not.toHaveBeenCalled();
    });
  });
});
