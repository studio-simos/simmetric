// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Chat stream — assistant message persistence (truncation regression).
 *
 * Regression guard for the DLP tail-holdback bug: the streaming route used to
 * persist `content: finalResponse` where `finalResponse` is only the final
 * DLP tail-holdback flush (~64 char) instead of the full redacted answer
 * (`fullResponse`). On chat reload the assistant message appeared truncated to
 * its last ~64 characters ("rifica che i file pertinenti..." = tail of the
 * full "Non ho trovato informazioni... Verifica...").
 *
 * The test drives `onToken` with a >64-char response and asserts
 * `chatMessage.create` is called with the FULL content, not the ~64-char tail.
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
  // Phase 274 (D-07): ADMIN_PRIVACY_MODE explicit (fail-closed default) for
  // the access layer; every other key stays "false" (DLP disabled).
  getSetting: jest.fn(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
}));
jest.mock("../services/dlpFilter", () => {
  // Real scanContent/progressiveDLPFlush — the accumulation test below needs
  // genuine PII pattern detection. Only the multibyte/PII-free fixture text
  // relies on the mocked path staying inert.
  const actual = jest.requireActual("../services/dlpFilter");
  return { ...actual };
});
// Phase 281: DLP-enabled paths now resolve destination eligibility; this
// suite is not about vaulting — force the non-local arm ([REDACTED]).
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return { ...actual, isChatDestinationLocal: jest.fn().mockResolvedValue(false) };
});
jest.mock("../filters/plugins/dlp", () => {
  // 260829-n95: keep the REAL bypass readers (getDlpBypassRoles is called
  // inline by handleChatStream) — the default mock resolves DLP_BYPASS_ROLES
  // to "false"→[] (safe-parse fallback) so the gate stays open (scan runs)
  // for these accumulation tests.
  const actual = jest.requireActual("../filters/plugins/dlp");
  return {
    ...actual,
    getAndClearDlpMatches: jest.fn().mockReturnValue([]),
  };
});
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
// Phase 276 (SEARCH-01, D-02): mock the shared search helper so the streaming
// chat writes never depend on ftsService constants or $executeRaw.
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/wikiLinkService", () => ({
  resolveWikilinks: jest.fn().mockResolvedValue([]),
  extractWikilinkSlugs: jest.fn().mockReturnValue([]),
}));
jest.mock("../services/wikiLinkService", () => ({
  resolveWikilinks: jest.fn().mockResolvedValue([]),
  extractWikilinkSlugs: jest.fn().mockReturnValue([]),
}));
jest.mock("../services/widgetAnalyticsService", () => ({ recordWidgetEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../routes/push", () => {
  const express = jest.requireActual("express");
  return { __esModule: true, default: express.Router(), sendPushNotification: jest.fn().mockResolvedValue(undefined) };
});
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) { _res.status(401).json({ error: "Authentication required" }); return; }
    req.userId = "admin-001"; next();
  },
  apiKeyMiddleware: (_req: any, res: any) => res.status(401).json({ error: "Missing API key" }),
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
  // Phase 274 (plan 04): accessService imports resolveWorkspaceRole from rbac —
  // the mock must export it; editor grade grants the JWT test actor.
  resolveWorkspaceRole: jest.fn().mockResolvedValue("editor"),

}));

import http from "http";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { runAgentStreaming } from "../agent/orchestrator";
import { logEvent } from "../services/eventLogService";
import { indexChatMessageVector } from "../services/chatSearchService";
import { dlpPlugin, getAndClearDlpMatches } from "../filters/plugins/dlp";
import { registerFilter } from "../filters/filterRegistry";
import { generateTestToken } from "./helpers/mockAuth";

const app = createApp();
// Phase 281 (D-05): the route inlet now owns canonical user-message masking —
// register the real DLP plugin so the DLP-enabled tests exercise it.
registerFilter(dlpPlugin);
const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const CHAT_ID = "00000000-0000-0000-0000-000000000002";

// A plain alphanumeric response well over the 64-char DLP holdback, with NO
// PII patterns (no email/sk-/credit-card) so progressiveDLPFlush passes it
// through unredacted — the assertion is then a clean full-vs-tail comparison.
const FULL_ANSWER =
  "Non ho trovato informazioni su questo argomento nei documenti del workspace. " +
  "Verifica che i file pertinenti siano stati caricati e indicizzati correttamente. " +
  "Puoi riprovare con una query piu specifica."; // ~165 chars

function postSSE(path: string, token: string, body: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: "127.0.0.1", port, path, method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), Authorization: `Bearer ${token}` },
        },
        (res) => { res.setEncoding("utf8"); let data = ""; res.on("data", (c) => { data += c; }); res.on("end", () => { server.close(); resolve(data); }); },
      );
      req.on("error", (err) => { server.close(); reject(err); });
      req.write(payload); req.end();
    });
    server.on("error", reject);
  });
}

function seedPrismaForStream() {
  // Phase 281: seed the fields the vault eligibility read inspects
  // (createdBy/providerId/model) and keep the non-local destination mock.
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
    id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: "",
    createdBy: "admin-001", deletedAt: null,
  });
  (prisma.chat.create as jest.Mock).mockResolvedValue({
    id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: "",
    createdBy: "admin-001", deletedAt: null,
  });
  (prisma.chatMessage.create as jest.Mock).mockImplementation(
    async ({ data }: { data: { role: string } }) => ({
      id: data.role === "user" ? "user-msg-1" : "assistant-msg-1",
    }),
  );
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  // Phase 185 (185-01 tracer): workspaceRoutes mounts tenantContextMiddleware
  // for the whole /api/workspaces prefix — seed a live membership so the
  // JWT arm resolves and the chain proceeds.
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
  });
}

describe("chat/stream — assistant message persistence (truncation regression)", () => {
  const token = generateTestToken("admin-001");

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("persists the FULL assistant response, not the DLP tail-holdback (~64 char)", async () => {
    // Drive onToken token-by-token so the progressive DLP flush accumulates
    // the full answer into fullResponse. The final held-back tail (~64 char)
    // is flushed inside the route after runAgentStreaming returns.
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        // Emit the answer in small chunks to mimic real streaming.
        for (let i = 0; i < FULL_ANSWER.length; i += 13) {
          onToken(FULL_ANSWER.slice(i, i + 13));
        }
        return {
          response: FULL_ANSWER, sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "gemma:latest",
        };
      },
    );

    const text = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, { message: "summarize" });

    // The route creates the user message first, then the assistant message —
    // pick the assistant one. mock.calls entries are arg-arrays: [{ data: {...} }].
    const calls = (prisma.chatMessage.create as jest.Mock).mock.calls as Array<Array<{ data: { role: string; content: string } }>>;
    const assistantCall = calls.find((c) => c[0]?.data?.role === "assistant")?.[0];
    expect(assistantCall).toBeDefined();
    // The persisted content must be the FULL answer, not its last ~64 chars.
    expect(assistantCall!.data.content).toBe(FULL_ANSWER);
    // Explicit guard against the regression: content must be longer than the
    // 64-char holdback tail (the bug saved ~64 chars).
    expect(assistantCall!.data.content.length).toBeGreaterThan(64);
    // Phase 276 (SEARCH-01, D-02): both persisted rows are indexed via the
    // shared helper with their created ids.
    const indexMock = indexChatMessageVector as jest.Mock;
    expect(indexMock).toHaveBeenCalledWith("user-msg-1");
    expect(indexMock).toHaveBeenCalledWith("assistant-msg-1");

    // Phase 281 (D-09): the done payload carries the additive masked
    // userMessage for client reconciliation (persisted id + content).
    const doneLine = text.split("\n").find((line) => line.startsWith("data: ") && line.includes("userMessage"));
    expect(doneLine).toBeDefined();
    const doneData = JSON.parse(doneLine!.slice("data: ".length)) as {
      userMessage?: { id: string; content: string };
    };
    expect(doneData.userMessage).toEqual({ id: "user-msg-1", content: "summarize" });
  });

  // quick 260829-m6p: dlp.output_match must carry the matches from the WHOLE
  // run, not just the last tail scan. Regression: the event derived matchTypes
  // from finalScan (the last chunk) only — when an early chunk contained PII
  // but the last chunk was clean, the event stored matchTypes: [] and the DLP
  // audit panel showed "Nessun dettaglio disponibile per questo evento."
  // despite the row having a match-type badge.
  it("dlp.output_match accumulates matches from ALL flushes (early chunk matches, clean tail)", async () => {
    (jest.requireMock("../services/systemConfigService").getSetting as jest.Mock).mockImplementation(
      async (key: string) => ({
        value:
          key === "ADMIN_PRIVACY_MODE" ? "explicit" :
          key === "DLP_ENABLED" ? "true" : "false",
      }),
    );
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        // First chunk is long enough that the FIRST flush (safe_end =
        // buffer.length - 64) already contains the whole email — the email
        // ends well before the holdback boundary, so progressiveDLPFlush
        // scans it and matches. Subsequent chunks + tail are clean, so
        // finalScan alone would yield [] matchTypes (the old bug).
        onToken(
          "Contact support at ops@example.com for access. " +
            "This initial chunk is intentionally long enough that the email above sits fully inside the first flushed safe prefix of the progressive DLP buffer, past the 64-char holdback tail that stays unscanned until end of stream.",
        );
        for (let i = 0; i < 90; i += 10) {
          onToken("plain tail text without any PII content here ");
        }
        return {
          response: "x", sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "gemma:latest",
        };
      },
    );

    const USER_EMAIL = "user-only@example.com";
    await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, { message: `hello ${USER_EMAIL}` });

    // Phase 281 (D-05): the persisted user row is the masked canonical value
    // (post-inlet [REDACTED] here), not the raw pre-inlet text.
    const persists = (prisma.chatMessage.create as jest.Mock).mock.calls as Array<Array<{ data: { role: string; content: string } }>>;
    const userRow = persists.find((c) => c[0]?.data?.role === "user")?.[0];
    expect(userRow).toBeDefined();
    expect(userRow!.data.content).toBe("hello [REDACTED]");
    expect(userRow!.data.content).not.toContain(USER_EMAIL);

    const dlpEvents = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.output_match",
    );
    expect(dlpEvents).toHaveLength(1);
    // SEC-05 (252-01, D-04): aggregated counts only — the matched text never
    // reaches the event log.
    const meta = dlpEvents[0][4] as { matchTypes: string[]; matchCounts?: Array<{ type: string; count: number }> };
    expect(meta.matchTypes).toEqual(["email"]);
    expect(meta.matchCounts).toEqual([{ type: "email", count: 1 }]);
    expect(JSON.stringify(dlpEvents)).not.toContain("ops@example.com");
  });

  it("does NOT write dlp.output_match when no chunk matched (DLP enabled, clean stream)", async () => {
    (jest.requireMock("../services/systemConfigService").getSetting as jest.Mock).mockImplementation(
      async (key: string) => ({
        value:
          key === "ADMIN_PRIVACY_MODE" ? "explicit" :
          key === "DLP_ENABLED" ? "true" : "false",
      }),
    );
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken("Clean answer with no sensitive data at all. ");
        onToken("Another clean sentence.");
        return {
          response: "x", sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "gemma:latest",
        };
      },
    );

    await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, { message: "hello" });

    expect(getAndClearDlpMatches).toHaveBeenCalled();
    const dlpEvents = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.output_match",
    );
    expect(dlpEvents).toHaveLength(0);
  });
});

describe("chat/stream — early chat event (Q3-quick: one message must not open N chats)", () => {
  const token = generateTestToken("admin-001");

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken("answer text ");
        return {
          response: "answer text", sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "gemma:latest",
        };
      },
    );
  });

  it("emits the additive `chat` event with the chatId at turn START — before any token", async () => {
    const text = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, { message: "hello" });

    const chatEventIdx = text.indexOf("event: chat\n");
    expect(chatEventIdx).toBeGreaterThanOrEqual(0);

    // The early event must precede the first token AND the done event — the
    // client adopts the chatId from it before the turn produces any output
    // (the adoption window this event exists to close).
    const firstTokenIdx = text.indexOf("event: token\n");
    const doneIdx = text.indexOf("event: done\n");
    expect(firstTokenIdx).toBeGreaterThan(chatEventIdx);
    expect(doneIdx).toBeGreaterThan(chatEventIdx);

    // The payload carries the created chat's id (seedPrismaForStream's row).
    const dataLine = text.slice(chatEventIdx).split("\n")[1] ?? "";
    expect(dataLine).toContain(String(CHAT_ID));
  });

  it("emits the chat event for a CONTINUING chat too (same id, adoption stays idempotent client-side)", async () => {
    // Zod v4 .uuid() enforces RFC 9562 version/variant nibbles — the all-zero
    // fixture CHAT_ID parses as version 0 and 400s. A real v4 for the
    // continuing arm (the seeded findFirst returns it).
    const V4 = "123e4567-e89b-42d3-a456-426614174000";
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
      id: V4, workspaceId: WORKSPACE_ID, providerId: null, model: null,
      createdBy: "admin-001", deletedAt: null,
    });
    const text = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "follow up",
      chatId: V4,
    });
    const chatEventIdx = text.indexOf("event: chat\n");
    expect(chatEventIdx).toBeGreaterThanOrEqual(0);
    const dataLine = text.slice(chatEventIdx).split("\n")[1] ?? "";
    expect(dataLine).toContain(V4);
    // Phase 274 (D-05): the continuation lookup reads a full row (no narrow
    // select) so canAccessChat sees createdBy/deletedAt.
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(lookup).toEqual({ where: { id: V4, workspaceId: WORKSPACE_ID } });
  });
});

describe("chat/stream — Q4-quick model-pin regression (no hardcoded default)", () => {
  const token = generateTestToken("admin-001");

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken("ok ");
        return {
          response: "ok", sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "deepseek-v4.1-flash:cloud",
        };
      },
    );
  });

  it("a model-less first message creates the chat with NO model pin and serves the workspace chain", async () => {
    // Pre-Q4: the prisma schema default pinned every unmodeled chat row onto
    // "qwen2.5:3b" (the four-chats incident's slow turns). The Q4 sentinel
    // default "" + the falsy resolution chain mean a model-less request
    // threads NOTHING to the orchestrator — the workspace agent-config chain
    // decides. The route must add no pin of its own.
    const text = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "hello",
    });

    // The create call carries no model/providerId key (the Prisma "" default
    // owns the sentinel — the route never writes a model here).
    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0]?.[0] as
      | { data: Record<string, unknown> }
      | undefined;
    expect(createCall).toBeDefined();
    expect(createCall!.data.model).toBeUndefined();
    expect(createCall!.data.providerId).toBeUndefined();

    // The turn threads NO model/providerId — the orchestrator resolves the
    // workspace agent-config chain (the Q4 "" sentinel is falsy in the
    // `effectiveModel || chat.model || undefined` chain).
    const agentParams = (runAgentStreaming as jest.Mock).mock.calls[0]?.[0] as
      | { model?: unknown; providerId?: unknown }
      | undefined;
    expect(agentParams).toBeDefined();
    expect(agentParams!.model).toBeUndefined();
    expect(agentParams!.providerId).toBeUndefined();

    expect(text).toContain("event: done");
  });
});

describe("chat/stream — createdBy stamp (Phase 274 D-03)", () => {
  const token = generateTestToken("admin-001");

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken("ok ");
        return {
          response: "ok", sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "gemma:latest",
        };
      },
    );
  });

  it("stamps createdBy with the authenticated actor on the streaming create payload", async () => {
    await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, { message: "hello" });

    const createCall = (prisma.chat.create as jest.Mock).mock.calls[0]?.[0] as
      | { data: Record<string, unknown> }
      | undefined;
    expect(createCall).toBeDefined();
    expect(createCall!.data.createdBy).toBe("admin-001");
  });
});
