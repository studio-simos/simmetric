// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

  // Phase 232 (COST-02, D-01): the widget session attaches to the chat (the
  // cost-per-widget link) — the X-Widget-Session-Id header carries the session
  // ID; the stamp resolves it and updates the chat ONCE (idempotent on reuse).
  it("attaches the widgetSession to the chat (link for the cost-per-widget aggregation)", async () => {
    seedPrismaForStream();
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({ id: SESSION_ID });
    (prisma.chat.update as jest.Mock).mockResolvedValue({});
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    console.log("DEBUG findUnique calls:", (prisma.widgetSession.findUnique as jest.Mock).mock.calls.length, (prisma.widgetSession.findUnique as jest.Mock).mock.calls[0]);
    console.log("DEBUG findUnique RESULT:", (prisma.widgetSession.findUnique as jest.Mock).mock.results[0]);
    console.log("DEBUG chat.findFirst result:", (prisma.chat.findFirst as jest.Mock).mock.results[0]?.value);
    console.log("DEBUG chat.update calls:", (prisma.chat.update as jest.Mock).mock.calls.length);
    expect(prisma.widgetSession.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SESSION_ID } }),
    );
    // The chat update: the link stamped (the seeded chat has NO session id)
    expect(prisma.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CHAT_ID },
        data: { widgetSessionId: SESSION_ID },
      }),
    );
  });

  it("stamp is IDEMPOTENT: an already-linked chat is NOT re-updated", async () => {
    seedPrismaForStream();
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({ id: SESSION_ID });
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null, widgetSessionId: SESSION_ID,
      createdBy: "service-account-001", deletedAt: null,
    });
    (prisma.chat.update as jest.Mock).mockClear();
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    // The REUSE arm: the widget continues its OWN chat (chatId in the body) —
    // the found chat already carries this session's link → NO update.
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "second message, chat already linked", chatId: CHAT_ID });

    expect(res.status).toBe(200);
    expect(prisma.chat.update).not.toHaveBeenCalled();
  });

/**
 * Widget chat stream — internal API integration test (260809-tuw).
 *
 * Pins the new POST /api/internal/widget/chat/stream endpoint (widget
 * service → server, API-key auth) end to end without a real DB or LLM:
 *
 *   - apiKeyMiddleware auth (401 without X-Api-Key)
 *   - body validation (400), X-Widget-Id header requirement (400)
 *   - widget resolution + whitelist IDOR (404 unknown/inactive, 404 empty
 *     whitelist, client-supplied workspaceId ignored)
 *   - SSE happy path (token/status/done) driven via mocked runAgentStreaming
 *   - ragContext / disableRagSearch passthrough (composed schema must not
 *     strip them)
 *   - widget analytics headers (X-Widget-Id / X-Widget-Session-Id)
 *   - chatId continuation scoped to the whitelisted workspace
 *
 * The acting user is the widget-service account (req.userId from the mocked
 * apiKeyMiddleware) — chat persistence, DLP logging and analytics keep
 * working for anonymous widget sessions.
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

// Mock the orchestrator — we drive the token/status/thinking callbacks from the test.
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
  // Phase 274 (D-07): ADMIN_PRIVACY_MODE explicit for the access layer;
  // every other key stays "false" (DLP disabled).
  getSetting: jest.fn(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
  // Phase 290 (DIAG-01): widget requests never consult SHOW_SERVER_ERRORS;
  // tests flip this to `true` to pin the generic widget boundary.
  isShowServerErrorsEnabled: jest.fn(async () => false),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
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
}));
jest.mock("../services/hybridSearchService", () => ({
  hybridSearchWithRerank: jest.fn(),
}));
jest.mock("../routes/push", () => {
  const express = jest.requireActual("express");
  return {
    __esModule: true,
    default: express.Router(),
    sendPushNotification: jest.fn().mockResolvedValue(undefined),
  };
});

// Mock apiKeyMiddleware: accept requests with X-Api-Key (widget-service
// account as the acting user), reject without — mirrors internalWidget.test.ts.
jest.mock("../middleware/auth", () => ({
  authMiddleware: (_req: any, res: any, next: any) => next(),
  apiKeyMiddleware: (req: any, res: any, next: any) => {
    const apiKey = req.headers["x-api-key"];
    if (!apiKey) {
      res.status(401).json({ error: "Missing API key" });
      return;
    }
    req.userId = "service-account-001";
    req.user = { id: "service-account-001", username: "widget-service", roles: [] };
    next();
  },
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: (_req: any, _res: any, next: any) => next(),
  // Phase 189 (189-02 sweep): routes now import the graded middlewares —
  // the mock must export them (shadow no-op) or express throws at load.
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
  // Phase 274 (plan 04): the widget service account has NO workspace role —
  // accessService's creator branch (createdBy === service account) is what
  // grants widget chat continuation.
  resolveWorkspaceRole: jest.fn().mockResolvedValue(null),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { runAgentStreaming } from "../agent/orchestrator";
import { recordWidgetEvent } from "../services/widgetAnalyticsService";
import { getSetting, isShowServerErrorsEnabled } from "../services/systemConfigService";
import { logEvent } from "../services/eventLogService";

const app = createApp();

const WIDGET_ID = "widget-001";
const SESSION_ID = "session-001";
const WORKSPACE_ID = "workspace-001";
// Version-4 UUID (zod's z.string().uuid() rejects all-zero version bits)
const CHAT_ID = "00000000-0000-4000-8000-000000000001";

const mockWidget = {
  id: WIDGET_ID,
  isActive: true,
  deletedAt: null,
  workspaces: [{ workspaceId: WORKSPACE_ID }],
};

const mockMultiWsWidget = {
  ...mockWidget,
  id: "widget-002",
  workspaces: [
    { workspaceId: WORKSPACE_ID },
    { workspaceId: "workspace-002" },
  ],
};

// 260809-uxk T3: widget bound to a knowledge archive — the DB row carries
// archiveId (version-4 UUID — zod's z.string().uuid() rejects all-zero bits).
const ARCHIVE_ID = "00000000-0000-4000-8000-0000000000aa";
const mockWidgetWithArchive = {
  ...mockWidget,
  archiveId: ARCHIVE_ID,
};

function mockAgentResult() {
  return {
    response: "Here is the answer.",
    sources: [],
    toolCalls: [],
    iterations: 1,
    tokenUsage: null,
    providerType: "ollama",
    resolvedModel: "gemma:latest",
  };
}

// Phase 185 (185-02): widgetTenantContext resolves the org from the
// whitelist workspace (WidgetWorkspace → Workspace.organizationId, D-08).
// clearAllMocks() wipes mockResolvedValue implementations? No — it only
// clears CALL HISTORY (implementations survive; resetAllMocks would not).
// Seeded once at module scope; every describe's clearAllMocks keeps it.
(prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
  organizationId: "org-widget-default",
});

function seedPrismaForStream() {
  // 261020-jaf: the stream route now RESOLVES by session before create (one
  // thread per visitor session) — the seed represents a FIRST turn for a
  // fresh session: both get-or-create arms (by-id + by-session) MISS and the
  // create path runs. Tests pinning the REUSE arms mock findFirst explicitly.
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
  // 260809-uxk T3: the created row echoes the archiveId from the create data
  // (real DB behavior — runAgentStreaming reads chat.archiveId from the row).
  (prisma.chat.create as jest.Mock).mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
    id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
    ...(data.archiveId ? { archiveId: data.archiveId } : {}),
  }));
  (prisma.chatMessage.create as jest.Mock).mockResolvedValue({ id: "assistant-msg-1" });
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
}

function streamHeaders() {
  return {
    "X-Api-Key": "sk-test-key",
    "X-Widget-Id": WIDGET_ID,
    "X-Widget-Session-Id": SESSION_ID,
  };
}

describe("POST /api/internal/widget/chat/stream — auth", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without X-Api-Key (apiKeyMiddleware rejects)", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set("X-Widget-Id", WIDGET_ID)
      .send({ message: "hi" });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/missing api key/i);
  });
});

describe("POST /api/internal/widget/chat/stream — validation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Phase 185: widgetTenantContext runs BEFORE the body validation —
    // re-seed the widget row + whitelist workspace org after clearAllMocks.
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      organizationId: "org-widget-default",
    });
    // Phase 207 (D-05/P2): widget quota principal = the org's first admin —
    // resolved via workspace.findUnique + organizationMember.findFirst; the
    // owner's quota defaults to unlimited so the gate passes.
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      organizationId: "org-widget-default",
    });
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      userId: "widget-org-owner",
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      tokenQuotaLimit: null, tokenQuotaUnlimited: true,
      storageQuotaGb: null, storageQuotaUnlimited: true,
    });
    (prisma.quotaReset as any).findFirst.mockResolvedValue(null);
    (prisma.workspaceTokenUsage as any).aggregate.mockResolvedValue({ _sum: { totalTokens: 0 } });
  });

  it("returns 400 with details for an invalid body (no message)", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
  });

  it("returns 400 when X-Widget-Id header is missing", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set("X-Api-Key", "sk-test-key")
      .send({ message: "hi" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("X-Widget-Id header is required");
  });
});

describe("POST /api/internal/widget/chat/stream — widget resolution (IDOR)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 404 for an unknown/inactive widget", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Widget not found or inactive");
    expect(prisma.widget.findFirst).toHaveBeenCalledWith({
      where: { id: WIDGET_ID, deletedAt: null, isActive: true },
      include: { workspaces: { select: { workspaceId: true } } },
    });
  });

  it("returns 404 for a widget with an empty workspaces whitelist", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, workspaces: [] });

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Widget has no linked workspaces");
  });
});

describe("POST /api/internal/widget/chat/stream — SSE happy path", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("streams token/status/done SSE events and persists user + assistant messages", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (
        _p: unknown,
        onToken: (t: string) => void,
        onStatus: (s: string) => void,
        _g: unknown,
        _e: unknown,
        _onPlan: unknown,
        onThinking?: (t: string) => void,
      ) => {
        onToken("Hello");
        onStatus("Searching documents...");
        if (onThinking) onThinking("secret reasoning");
        return mockAgentResult();
      },
    );

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.text).toContain("event: token");
    expect(res.text).toContain("event: status");
    expect(res.text).toContain("event: done");
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    // Thinking is emitted ONLY with include_thinking=true (Pitfall 4) — the
    // widget never sends it, so no `event: thinking` may reach the proxy.
    expect(res.text).not.toContain("event: thinking");

    // User + assistant messages persisted under the widget-service account flow
    const createCalls = (prisma.chatMessage.create as jest.Mock).mock.calls;
    expect(createCalls.some((c) => c[0].data.role === "user" && c[0].data.content === "hi")).toBe(true);
    expect(createCalls.some((c) => c[0].data.role === "assistant")).toBe(true);
  });

  it("resolves the workspace from the whitelist — client-supplied workspaceId is ignored (IDOR pin)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", workspaceId: "attacker-controlled-workspace" });

    expect(res.status).toBe(200);

    // runAgentStreaming receives the whitelisted workspace, never the body field
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.workspaceId).toBe(WORKSPACE_ID);

    // prisma.chat.create receives the whitelisted workspace too
    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0];
    expect(createCall[0].data.workspaceId).toBe(WORKSPACE_ID);
  });

  // 20261014-wtc: widget chats are created with the bracketed title
  // "[nome-widget-data-messaggio(gg-mm-aaaa-hh:mm)]" — the chatName override
  // rides the 7th arg of handleChatStream (only the CREATE arm; reused chats
  // keep their original title).
  it("widget chat title = [widget-name-dd-mm-yyyy-hh:mm] (chat create override)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, name: "Ollama" });
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.chat.create as jest.Mock).mockResolvedValue({ id: "chat-new-1" });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "Prima domanda" });

    expect(res.status).toBe(200);
    const createData = (prisma.chat.create as jest.Mock).mock.calls[0][0].data;
    expect(String(createData.name)).toMatch(/^\[Ollama-\d{2}-\d{2}-\d{4}-\d{2}:\d{2}\]$/);
  });

  it("passes ragContext and disableRagSearch through to runAgentStreaming", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", ragContext: "[Source: doc1.pdf]\nRAG content", disableRagSearch: true });

    expect(res.status).toBe(200);

    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.ragContext).toBe("[Source: doc1.pdf]\nRAG content");
    expect(params.disableRagSearch).toBe(true);
  });

  it("passes locale through to runAgentStreaming (G-131-19 — composed body must not strip it)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "Ciao", locale: "it" });

    expect(res.status).toBe(200);

    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.locale).toBe("it");
  });

  it("omits locale from runAgentStreaming params when the body has none (additive)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);

    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.locale).toBeUndefined();
  });

  it("rejects an unknown locale (xx) — enum whitelist is the prompt-injection defense", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", locale: "xx" });

    expect(res.status).toBe(400);
  });

  it("records widget analytics with X-Widget-Id and X-Widget-Session-Id headers", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    expect(recordWidgetEvent).toHaveBeenCalledWith(
      expect.objectContaining({ widgetId: WIDGET_ID, sessionId: SESSION_ID, query: "hi" }),
    );
  });

  it("scopes chatId continuation to the whitelisted workspace", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
      widgetSessionId: SESSION_ID, createdBy: "service-account-001", deletedAt: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "continue", chatId: CHAT_ID });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    expect(prisma.chat.findFirst).toHaveBeenCalledWith({
      where: { id: CHAT_ID, workspaceId: WORKSPACE_ID },
    });
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("uses the primary whitelisted workspace when the widget has multiple workspaces", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockMultiWsWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set({ ...streamHeaders(), "X-Widget-Id": "widget-002" })
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.workspaceId).toBe(WORKSPACE_ID);
  });

  // Phase 278 (D-11): the widget turn resolves the owner principal and threads
  // it as quotaPrincipal; the orchestrator maps it to retrievalPrincipalId +
  // retrievalWorkspaceBound for skill execution.
  it("passes the resolved widget owner principal as quotaPrincipal to runAgentStreaming", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      organizationId: "org-widget-default",
    });
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      userId: "widget-org-owner",
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      tokenQuotaLimit: null,
      tokenQuotaUnlimited: true,
      storageQuotaGb: null,
      storageQuotaUnlimited: true,
    });
    (prisma.quotaReset as any).findFirst.mockResolvedValue(null);
    (prisma.workspaceTokenUsage as any).aggregate.mockResolvedValue({ _sum: { totalTokens: 0 } });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.quotaPrincipal).toBe("widget-org-owner");
  });

  it("passes a per-widget costAttributionUserId override as quotaPrincipal", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      costAttributionUserId: "override-owner",
    });
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      organizationId: "org-widget-default",
    });
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      userId: "widget-org-owner",
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "override-owner",
      tokenQuotaLimit: null,
      tokenQuotaUnlimited: true,
      storageQuotaGb: null,
      storageQuotaUnlimited: true,
    });
    (prisma.quotaReset as any).findFirst.mockResolvedValue(null);
    (prisma.workspaceTokenUsage as any).aggregate.mockResolvedValue({ _sum: { totalTokens: 0 } });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.quotaPrincipal).toBe("override-owner");
  });
});

// 260809-uxk T3 — archiveId binding (D-08 wiki_query): a widget whose DB row
// carries archiveId must create the Chat with that binding AND pass it to
// runAgentStreaming (the orchestrator's wiki_query FTS/RAG binding). The
// value comes from the DB row resolved via X-Widget-Id — NEVER client-supplied.
describe("POST /api/internal/widget/chat/stream — archiveId binding (260809-uxk)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("widget with archiveId → chat.create data.archiveId + runAgentStreaming params.archiveId", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithArchive);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);

    // Chat created with the archiveId binding from the DB row
    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0];
    expect(createCall[0].data.archiveId).toBe(ARCHIVE_ID);

    // runAgentStreaming receives the binding → wiki_query finds archive content
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.archiveId).toBe(ARCHIVE_ID);
  });

  it("widget WITHOUT archiveId → chat.create data has no archiveId key and runAgentStreaming receives undefined", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);

    // No archiveId key in the create data (truthy-only spread)
    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0];
    expect(createCall[0].data.archiveId).toBeUndefined();

    // JWT-route behavior unchanged: undefined archiveId
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.archiveId).toBeUndefined();
  });

  it("a client-supplied archiveId in the body is ignored (IDOR-safe — DB row wins)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", archiveId: "00000000-0000-4000-8000-0000000000bb" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    // Body archiveId stripped by the composed schema → undefined from the DB row
    expect(params.archiveId).toBeUndefined();
  });
});

// 260831-hgy — per-widget response model pin. A widget whose DB row carries
// responseProviderId/responseModel must serve its chats with EXACTLY that
// provider/model (chat.create + runAgentStreaming); a widget without the pin
// behaves byte-identically to today (no providerId/model reach the agent);
// client-supplied model fields are stripped (tamper pin — the model is
// assigned ONLY from the DB row resolved via X-Widget-Id).
describe("POST /api/internal/widget/chat/stream — response model pin (260831-hgy)", () => {
  const PROVIDER_ID = "00000000-0000-4000-8000-0000000000cc";
  const MODEL_NAME = "qwen2.5:7b";

  // Widget fixture with the pin set — both columns populated.
  const mockWidgetWithModel = {
    ...mockWidget,
    responseProviderId: PROVIDER_ID,
    responseModel: MODEL_NAME,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("(a) widget with responseProviderId+responseModel → runAgentStreaming receives exactly those values", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithModel);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.providerId).toBe(PROVIDER_ID);
    expect(params.model).toBe(MODEL_NAME);
  });

  it("(d) widget-configured model reaches chat.create data (widget chats record the serving model)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithModel);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0];
    expect(createCall[0].data.providerId).toBe(PROVIDER_ID);
    expect(createCall[0].data.model).toBe(MODEL_NAME);
  });

  it("(b) legacy widget (both null) → runAgentStreaming called WITHOUT providerId/model (byte-identical)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      responseProviderId: null,
      responseModel: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.providerId).toBeUndefined();
    expect(params.model).toBeUndefined();

    // chat.create data omits both keys too (truthy-only spread)
    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0];
    expect(createCall[0].data.providerId).toBeUndefined();
    expect(createCall[0].data.model).toBeUndefined();
  });

  it("(c) tamper pin — client-supplied providerId/model are stripped when the widget config is unset", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      responseProviderId: null,
      responseModel: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      // Attacker tries to steer the serving model via the body — the proxy
      // builds a fresh body from schema fields, and the composed body schema
      // strips unknown keys; the visitor can never influence the model.
      .send({ message: "hi", providerId: "attacker-provider", model: "attacker-model" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.providerId).toBeUndefined();
    expect(params.model).toBeUndefined();
  });

  // CR-01 (191-01 review fix, T-hgy-01 parity): the raw body this route
  // forwards to handleChatStream is re-parsed by chatRequestSchema, which
  // ACCEPTS attachedArchiveIds + skillCall — the proxy strip alone is only
  // the first hop. The route's seam must delete both, so an org archive ID
  // POSTed by a leaked-key holder can never widen the widget's RAG scope.
  it("CR-01 tamper pin — client-supplied attachedArchiveIds/skillCall are stripped from the raw body", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      // Attacker (leaked WIDGET_API_KEY / compromised proxy) tries to ground
      // the widget chat on an arbitrary org archive and invoke a skill —
      // the composed schema strips both from parsed.data (unused), but the
      // RAW body is what handleChatStream re-parses; the seam must strip
      // both there too.
      .send({
        message: "hi",
        attachedArchiveIds: ["00000000-0000-4000-8000-0000000000aa"],
        skillCall: { slug: "rag_search", params: {} },
      });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.attachedArchiveIds).toBeUndefined();
    expect(params.skillCall).toBeUndefined();
  });

  it("a half-set pin (provider only) still threads the provider; model falls through to the chain", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      responseProviderId: PROVIDER_ID,
      responseModel: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.providerId).toBe(PROVIDER_ID);
    // No widget model and no chat model (seeded chat row has model: null)
    expect(params.model).toBeUndefined();
  });

  it("widget pin wins over the chat record's stored model (pin sits BEFORE chat.model in the chain)", async () => {
    // Existing chat row carrying a stored model (Chat.model schema default)
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithModel);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: "old-provider", model: "old-model",
      widgetSessionId: SESSION_ID, createdBy: "service-account-001", deletedAt: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "continue", chatId: CHAT_ID });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    // Widget config > chat record — a pinned widget overrides continuation
    expect(params.providerId).toBe(PROVIDER_ID);
    expect(params.model).toBe(MODEL_NAME);
  });
});

// 260829-ms8 (DLP_FEATURES_SPEC §2.1) — DLP audit source tagging on the
// widget path. The widget route funnels into the shared handleChatStream
// core, so with DLP_ENABLED=true the run must produce dlp.* events tagged
// source: "widget" (derived from the X-Widget-Id header inside the core —
// the widget proxy always sends it, the JWT route never does). Pins both
// the streaming output event and the rag_context scan event.
describe("POST /api/internal/widget/chat/stream — DLP source tag (260829-ms8)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
    (getSetting as jest.Mock).mockImplementation(
      async (key: string) => ({
        value:
          key === "ADMIN_PRIVACY_MODE" ? "explicit" :
          key === "DLP_ENABLED" ? "true" : "false",
      }),
    );
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
  });

  it("dlp.output_match on the widget stream carries source: 'widget'", async () => {
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        // One long chunk so the email sits past the 64-char DLP holdback and
        // is caught by the progressive flush + final tail scan.
        onToken(
          "The contact for this account is user@example.com and the response continues well past the tail-holdback boundary so the match is captured.",
        );
        return mockAgentResult();
      },
    );

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const dlpEvents = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.output_match",
    );
    expect(dlpEvents).toHaveLength(1);
    expect(dlpEvents[0][3]).toBe("service-account-001"); // widget-service account
    const meta = dlpEvents[0][4] as Record<string, unknown>;
    expect(meta.source).toBe("widget");
    expect(meta.matchTypes).toContain("email");
  });

  it("dlp.rag_context_match with ragContext PII carries source: 'widget'", async () => {
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", ragContext: "[Source: doc.pdf]\nReach the owner at owner@example.com for details." });

    expect(res.status).toBe(200);
    const ragEvents = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.rag_context_match",
    );
    expect(ragEvents).toHaveLength(1);
    const meta = ragEvents[0][4] as Record<string, unknown>;
    expect(meta.source).toBe("widget");
    expect(meta.matchTypes).toContain("email");
  });
});

// ─── 260917-mz6: widget grounding systemPrompt threading ─────────────
// The internal widget route composes the 6th arg's systemPrompt from the
// Widget row (admin-authored, or the module-private grounding floor via
// resolveWidgetSystemPrompt when null — 260917-qoh removed the exported
// global constant). handleChatStream forwards it into runAgentStreaming
// params.widgetSystemPrompt ONLY when truthy — the JWT route passes no 6th
// arg → no key (byte-identical).

// 191-03 (WR-01/IN-01 review fix): the per-turn mirror gate. The mirror
// (syncChatAttachment → chat.update) runs ONLY when the request carries
// attachedArchiveIds — absent (retryMessage regenerate/fallback bodies) must
// leave the Chat row's mirror UNTOUCHED instead of wiping it to []. Present
// selections still mirror; present-but-empty still clears (explicit detach).
// NOTE: the arms drive the SHARED CORE directly (JWT-shaped) — the internal
// widget route's CR-01 seam deletes the field from the raw body, so only the
// core re-parse can observe a present attachedArchiveIds.
describe("chat stream — attachedArchiveIds mirror gate (191-03 WR-01)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
      attachedArchiveIds: ["00000000-0000-4000-8000-0000000000aa"],
      createdBy: "jwt-user-001", deletedAt: null,
    });
    (prisma.chat.create as jest.Mock).mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
      ...(data.archiveId ? { archiveId: data.archiveId } : {}),
    }));
    (prisma.chatMessage.create as jest.Mock).mockResolvedValue({ id: "assistant-msg-1" });
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  });

  function mockRes() {
    const chunks: string[] = [];
    return {
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn((c: string) => { chunks.push(c); }),
      end: jest.fn(),
      json: jest.fn(),
      status: jest.fn(),
      on: jest.fn(),
      headersSent: true,
      text: () => chunks.join(""),
    };
  }

  function mockReq(body: Record<string, unknown>) {
    return {
      body,
      headers: {},
      on: jest.fn(),
      userId: "jwt-user-001",
      organizationId: "org-widget-default",
    } as never;
  }

  it("ABSENT attachedArchiveIds → chat.update NEVER called (mirror keeps its selection)", async () => {
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    const { handleChatStream } = await import("../routes/chat");
    await handleChatStream(mockReq({ message: "hi" }), mockRes() as never, WORKSPACE_ID, null);
    const updateCalls = (prisma.chat.update as jest.Mock).mock.calls;
    expect(updateCalls.some((c: unknown[]) => "attachedArchiveIds" in (c[0] as { data: Record<string, unknown> }).data)).toBe(false);
  });

  it("PRESENT attachedArchiveIds → mirror writes the org-validated subset", async () => {
    (prisma.archive.findMany as jest.Mock).mockResolvedValue([{ id: "00000000-0000-4000-8000-0000000000aa" }]);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    const { handleChatStream } = await import("../routes/chat");
    await handleChatStream(
      mockReq({ message: "hi", attachedArchiveIds: ["00000000-0000-4000-8000-0000000000aa"] }),
      mockRes() as never,
      WORKSPACE_ID,
      null,
    );
    const updateCalls = (prisma.chat.update as jest.Mock).mock.calls;
    expect(
      updateCalls.some((c: unknown[]) =>
        JSON.stringify((c[0] as { data: Record<string, unknown> }).data).includes("attachedArchiveIds"),
      ),
    ).toBe(true);
  });

  it("PRESENT empty [] → mirror CLEARS the previous selection (explicit detach)", async () => {
    // A chat row that already carries a selection (continuation path) —
    // an explicit empty detach must wipe it to [].
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
      attachedArchiveIds: ["00000000-0000-4000-8000-0000000000aa"],
      createdBy: "jwt-user-001", deletedAt: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    const { handleChatStream } = await import("../routes/chat");
    await handleChatStream(
      mockReq({ message: "hi", chatId: CHAT_ID, attachedArchiveIds: [] }),
      mockRes() as never,
      WORKSPACE_ID,
      null,
    );
    const updateCalls = (prisma.chat.update as jest.Mock).mock.calls;
    const clearWrite = updateCalls.find((c: unknown[]) =>
      Array.isArray((c[0] as { data: Record<string, unknown> }).data.attachedArchiveIds),
    );
    expect(clearWrite).toBeDefined();
    expect((clearWrite![0] as { data: { attachedArchiveIds: string[] } }).data.attachedArchiveIds).toEqual([]);
  });
});

describe("POST /api/internal/widget/chat/stream — widget systemPrompt (260917-mz6)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("a widget row carrying systemPrompt yields runAgentStreaming params containing widgetSystemPrompt", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      systemPrompt: "Answer only from the knowledge base.",
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.widgetSystemPrompt).toBe("Answer only from the knowledge base.");
  });

  it("the route injects the grounding floor when the column is null (systemPrompt key always truthy from the internal route)", async () => {
    // The route resolves (null column → resolveWidgetSystemPrompt → the
    // module-private grounding floor); the core forwards it — unpinned
    // unprompted widgets are grounded by default. 260917-qoh: NO exported
    // default constant exists anymore — assert the floor's grounding content.
    const { resolveWidgetSystemPrompt } = await import("../services/widgetChatPrompt");
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      systemPrompt: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.widgetSystemPrompt).toBe(resolveWidgetSystemPrompt(null));
    expect(params.widgetSystemPrompt).toContain("workspace knowledge base");
  });

  it("a whitespace-only systemPrompt falls back to the grounding floor", async () => {
    const { resolveWidgetSystemPrompt } = await import("../services/widgetChatPrompt");
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      systemPrompt: "   ",
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.widgetSystemPrompt).toBe(resolveWidgetSystemPrompt("   "));
  });

  it("a row prompt + visitor locale reach runAgentStreaming with the locale field (the orchestrator composes the language directive server-side)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      systemPrompt: "Answer only from the knowledge base.",
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", locale: "it" });

    expect(res.status).toBe(200);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.widgetSystemPrompt).toBe("Answer only from the knowledge base.");
    // The locale rides params (the DIRECTIVE is composed inside the
    // orchestrator, not the route) — pinned here so the language chain stays
    // end-to-end: locale → orchestrator directive → widget prompt block.
    expect(params.locale).toBe("it");
  });

  it("byte-identical guard: no 6th arg (JWT-shaped call shape) yields NO widgetSystemPrompt key", async () => {
    // The JWT route calls handleChatStream(req, res, workspaceId, archiveId)
    // with NO widgetModel — the widgetModel?.systemPrompt spread then omits
    // the key entirely. Pinned via the exact mock-call shape: the widget route
    // threads the key only when truthy; a falsy/absent systemPrompt never
    // reaches runAgentStreaming params (the internalWidget arm resolves null
    // columns to the DEFAULT constant upstream, so here we pin the CORE's
    // truthiness guard directly).
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      systemPrompt: null,
      responseProviderId: null,
      responseModel: null,
    });
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    // Drive the core the way the JWT route does: NO 6th arg at all.
    const { handleChatStream } = await import("../routes/chat");
    const req: any = {
      body: { message: "hi" },
      headers: {},
      on: jest.fn(),
      userId: "jwt-user-001",
      organizationId: "org-widget-default",
    };
    const chunks: string[] = [];
    const res: any = {
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn((c: string) => { sseText += c; }),
      end: jest.fn(),
      json: jest.fn(),
      status: jest.fn(),
      on: jest.fn(),
      headersSent: true,
    };
    let sseText = "";
    await handleChatStream(req, res, WORKSPACE_ID, null);
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params).not.toHaveProperty("widgetSystemPrompt");
    expect(sseText).toContain("event: done");
  });

  it("core forwards a truthy widgetModel.systemPrompt into params.widgetSystemPrompt", async () => {
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());

    const { handleChatStream } = await import("../routes/chat");
    const req: any = {
      body: { message: "hi" },
      headers: {},
      on: jest.fn(),
      userId: "jwt-user-001",
      organizationId: "org-widget-default",
    };
    const res: any = {
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn((c: string) => { sseText += c; }),
      end: jest.fn(),
      json: jest.fn(),
      status: jest.fn(),
      on: jest.fn(),
      headersSent: true,
    };
    let sseText = "";
    await handleChatStream(req, res, WORKSPACE_ID, null, undefined, {
      providerId: null,
      model: null,
      systemPrompt: "DEFAULT GROUNDING PROMPT",
    });
    const params = (runAgentStreaming as jest.Mock).mock.calls[0][0];
    expect(params.widgetSystemPrompt).toBe("DEFAULT GROUNDING PROMPT");
  });
});

// ── 261020-jaf: one-thread-per-visitor-session — the session arm of chat
// get-or-create. The widget client does not always know the chatId at POST
// time (a second send outruns the `chat` event; a restored session may lack
// the chat map) — creating on a missing chatId forked one chat per question.
// The proxy always sends X-Widget-Session-Id, so the session's LATEST chat is
// now resolved BEFORE create. JWT parity: no header → byte-identical. The
// mocked prisma surface is the SAME seedPrismaForStream idiom as above
describe("chat stream — session-thread reuse (261020-jaf)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("(a) no chatId + session header → the session's LATEST chat is reused, never created", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    // seedPrismaForStream arms findFirst for the by-id arm — re-arm it as the
    // SESSION arm's return (no chatId in the body → the by-id findFirst NEVER runs).
    (prisma.chat.findFirst as jest.Mock).mockReset();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null, widgetSessionId: SESSION_ID,
      createdBy: "service-account-001", deletedAt: null,
    });

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "second question, no chatId in the body" });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
    // The session resolution ran with the session id + workspace scope and the
    // LATEST thread first (updatedAt desc).
    const findFirstCalls = (prisma.chat.findFirst as jest.Mock).mock.calls;
    expect(findFirstCalls.length).toBe(1);
    expect(findFirstCalls[0][0]).toEqual({
      where: { widgetSessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deletedAt: null },
      orderBy: { updatedAt: "desc" },
    });
    // The thread CONTINUES — no fork.
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("(b) client chatId does not resolve (deleted/foreign) → 404 chat_not_found, no session fallback and no fork (Phase 274 D-05)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    (prisma.chat.findFirst as jest.Mock).mockReset();
    // arm 1: by-id lookup misses. The old fall-through to the session arm was
    // removed by Phase 274: a supplied chatId that fails shared access must
    // answer 404 without creating or continuing another chat.
    (prisma.chat.findFirst as jest.Mock).mockResolvedValueOnce(null);

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", chatId: "00000000-0000-4000-8000-0000000000ff" }); // schema-valid UUID that never resolves

    expect(res.status).toBe(404);
    expect((res.body as { error: { code: string } }).error.code).toBe("chat_not_found");
    expect(prisma.chat.create).not.toHaveBeenCalled();
    // Only the by-id lookup ran (workspace-scoped); the session arm never ran.
    expect((prisma.chat.findFirst as jest.Mock).mock.calls).toHaveLength(1);
    expect((prisma.chat.findFirst as jest.Mock).mock.calls[0][0].where).toEqual({
      id: "00000000-0000-4000-8000-0000000000ff",
      workspaceId: WORKSPACE_ID,
    });
  });

  it("(c) NO session header (JWT parity) → missing chatId still CREATES, byte-identical", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    (prisma.chat.findFirst as jest.Mock).mockReset();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.chat.create as jest.Mock).mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: "chat-created-1", workspaceId: WORKSPACE_ID, providerId: null, model: null,
    }));

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set({ "X-Api-Key": "sk-test-key", "X-Widget-Id": WIDGET_ID }) // NO session id
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    expect(res.text).toContain('"chatId":"chat-created-1"');
    // No header = no resolution arm — the by-id findFirst never ran either.
    expect(prisma.chat.findFirst).not.toHaveBeenCalled();
    expect(prisma.chat.create).toHaveBeenCalledTimes(1);
  });
});

// Phase 277 (277-07, RBAC-03, D-01/D-05): the service-account widget path is
// scoped to the resolved workspace and must be unaffected by the admin privacy
// mode rows (explicit legacy row + none/full parity).
describe("POST /api/internal/widget/chat/stream — ADMIN_PRIVACY_MODE matrix (D-01, D-05)", () => {
  let privacyMode: "full" | "explicit" | "none" = "explicit";

  beforeEach(() => {
    jest.clearAllMocks();
    privacyMode = "explicit";
    seedPrismaForStream();
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (runAgentStreaming as jest.Mock).mockImplementation(async () => mockAgentResult());
    (getSetting as jest.Mock).mockImplementation(async (key: string) => ({
      value: key === "ADMIN_PRIVACY_MODE" ? privacyMode : "false",
    }));
  });

  afterEach(() => {
    (getSetting as jest.Mock).mockImplementation(async (key: string) => ({
      value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
    }));
  });

  it.each(["explicit", "none", "full"] as const)(
    "%s mode: service account creates a widget chat (path unaffected)",
    async (mode) => {
      privacyMode = mode;
      const res = await request(app)
        .post("/api/internal/widget/chat/stream")
        .set(streamHeaders())
        .send({ message: "hi" });

      expect(res.status).toBe(200);
      expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
      expect(prisma.chat.create).toHaveBeenCalledTimes(1);
      expect((prisma.chat.create as jest.Mock).mock.calls[0][0].data).toMatchObject({
        workspaceId: WORKSPACE_ID,
        createdBy: "service-account-001",
      });
    },
  );

  it.each(["explicit", "none", "full"] as const)(
    "%s mode: service account continues its own chat (path unaffected)",
    async (mode) => {
      privacyMode = mode;
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
        id: CHAT_ID,
        workspaceId: WORKSPACE_ID,
        createdBy: "service-account-001",
        deletedAt: null,
        providerId: null,
        model: null,
        widgetSessionId: SESSION_ID,
      });

      const res = await request(app)
        .post("/api/internal/widget/chat/stream")
        .set(streamHeaders())
        .send({ message: "continue", chatId: CHAT_ID });

      expect(res.status).toBe(200);
      expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
      expect(prisma.chat.create).not.toHaveBeenCalled();
    },
  );

  it.each(["explicit", "none", "full"] as const)(
    "%s mode: widget-session continuation selects only the matching session chat",
    async (mode) => {
      privacyMode = mode;
      (prisma.chat.findFirst as jest.Mock).mockReset();
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
        id: CHAT_ID,
        workspaceId: WORKSPACE_ID,
        createdBy: "service-account-001",
        deletedAt: null,
        providerId: null,
        model: null,
        widgetSessionId: SESSION_ID,
      });

      const res = await request(app)
        .post("/api/internal/widget/chat/stream")
        .set(streamHeaders())
        .send({ message: "second question" });

      expect(res.status).toBe(200);
      expect(res.text).toContain(`"chatId":"${CHAT_ID}"`);
      expect(prisma.chat.create).not.toHaveBeenCalled();
      const findFirstCalls = (prisma.chat.findFirst as jest.Mock).mock.calls;
      expect(findFirstCalls).toHaveLength(1);
      expect(findFirstCalls[0][0]).toEqual({
        where: { widgetSessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deletedAt: null },
        orderBy: { updatedAt: "desc" },
      });
    },
  );
});

// Phase 290 (DIAG-01, D-03): the widget is a public surface — even when an
// admin turns SHOW_SERVER_ERRORS on, the widget SSE frame and pre-SSE HTTP
// error bodies stay generic and never carry code/detail. The server never
// reads the setting for a widget request.
describe("POST /api/internal/widget/chat/stream — SHOW_SERVER_ERRORS on keeps widget generic (DIAG-01)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      organizationId: "org-widget-default",
    });
    (getSetting as jest.Mock).mockImplementation(async (key: string) => ({
      value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
    }));
    (isShowServerErrorsEnabled as jest.Mock).mockResolvedValue(true);
  });

  afterEach(() => {
    (isShowServerErrorsEnabled as jest.Mock).mockResolvedValue(false);
  });

  it("relayed SSE error frame carries no code/detail", async () => {
    (runAgentStreaming as jest.Mock).mockRejectedValue(
      new Error("Bearer s3cr3t-token postgresql://user:pass@db <html>body</html>"),
    );

    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi" });

    expect(res.status).toBe(200);
    expect(res.text).toContain("event: error");
    expect(res.text).toContain('"error":"Agent execution failed"');
    expect(res.text).not.toContain('"code":');
    expect(res.text).not.toContain('"detail":');
    expect(res.text).not.toContain("s3cr3t");
    expect(res.text).not.toContain("postgresql://");
    expect(res.text).not.toContain("<html>");
    expect(isShowServerErrorsEnabled).not.toHaveBeenCalled();
  });

  it("pre-SSE 400 invalid-body proxy error stays generic", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.code).toBeUndefined();
    expect(res.body.detail).toBeUndefined();
    expect(isShowServerErrorsEnabled).not.toHaveBeenCalled();
  });

  it("pre-SSE 404 chat_not_found stays canonical with no additive fields", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set(streamHeaders())
      .send({ message: "hi", chatId: CHAT_ID });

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
    expect(isShowServerErrorsEnabled).not.toHaveBeenCalled();
  });
});
