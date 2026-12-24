// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * SEC-05 (252-01, D-04) — DLP no-leak contract.
 *
 * The two plaintext sinks of Phase 251 (S-251-04 / S-251-05) persisted the
 * matched value into `chat_messages.metadata.dlpMatches` and
 * `event_logs.metadata`. The remediation shape is aggregated: one
 * `{ type, count }` entry per detected type, never the matched text and never
 * a hash of it (a truncated hash of a low-entropy value is reversible by
 * dictionary and would be a false guarantee).
 *
 * This suite proves the whole path end-to-end on a real stream:
 *   filter inlet → per-chat accumulator → persisted metadata → SSE `done`
 * and, separately, the plugin outlet. Each arm asserts BOTH directions:
 *   - negative: the sentinel value is absent from every persisted/logged call;
 *   - positive: the aggregated count survives, so a "redact everything"
 *     regression fails instead of passing silently.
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
  // Phase 274 (D-07): ADMIN_PRIVACY_MODE explicit for the access layer;
  // every other key stays "false" until enableDlp overrides.
  getSetting: jest.fn(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
}));
jest.mock("../services/dlpFilter", () => {
  // Real scanContentAsync / progressiveDLPFlush — the assertions need genuine
  // email detection so the sentinel actually reaches the accumulator.
  const actual = jest.requireActual("../services/dlpFilter");
  return { ...actual };
});
// Phase 281: this suite is not about vaulting — force the non-local arm so
// the canonical masked fallback ([REDACTED]) stays deterministic.
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return { ...actual, isChatDestinationLocal: jest.fn().mockResolvedValue(false) };
});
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
  generateBatchedTitleTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
}));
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
  requireAdmin: () => (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: () => (_req: any, _res: any, next: any) => next(),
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
import dlpPlugin, { countByType, getAndClearDlpMatches } from "../filters/plugins/dlp";
import { registerFilter } from "../filters/filterRegistry";
import type { FilterContext } from "../filters/types";
import { generateTestToken } from "./helpers/mockAuth";

const app = createApp();
const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const CHAT_ID = "00000000-0000-0000-0000-000000000002";

/**
 * Unique marker: the value must never appear in any persisted or logged call.
 * `.invalid` matches the built-in email pattern (TLD >= 2 letters) and is a
 * reserved TLD, so no real mailbox is implicated.
 */
const SENTINEL = "SENT-SECRET-7f3a@example.invalid";

// Clean assistant answer (no PII) so the streaming output arm never fires its
// own match — the sentinel travels only through the request inlet path.
const CLEAN_ANSWER =
  "Ho trovato il riferimento richiesto nei documenti del workspace. " +
  "La risposta resta generica e non contiene alcun dato personale. " +
  "Puoi chiedere un approfondimento con una query piu specifica.";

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

/** Parse the SSE body into `{ event, data }` frames the route emitted. */
function parseSse(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  return raw
    .split("\n\n")
    .map((frame) => {
      const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
      if (!eventLine || !dataLine) return null;
      return {
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown>,
      };
    })
    .filter((frame): frame is { event: string; data: Record<string, unknown> } => frame !== null);
}

function seedPrismaForStream() {
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
    id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
    createdBy: "admin-001", deletedAt: null,
  });
  (prisma.chat.create as jest.Mock).mockResolvedValue({
    id: CHAT_ID, workspaceId: WORKSPACE_ID, providerId: null, model: null,
    createdBy: "admin-001", deletedAt: null,
  });
  (prisma.chatMessage.create as jest.Mock).mockResolvedValue({ id: "assistant-msg-1" });
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
  });
}

function enableDlp() {
  (jest.requireMock("../services/systemConfigService").getSetting as jest.Mock).mockImplementation(
    async (key: string) => ({
      value:
        key === "ADMIN_PRIVACY_MODE" ? "explicit" :
        key === "DLP_ENABLED" ? "true" : "false",
    }),
  );
}

describe("DLP no-leak contract (SEC-05 / D-04)", () => {
  const token = generateTestToken("admin-001");

  beforeAll(() => {
    // The route resolves the inlet chain from the registry, which production
    // populates at boot via initFilters(). `createApp()` does not boot, so
    // register the REAL plugin here — the whole point is that the genuine
    // scan → accumulator → persistence path runs.
    registerFilter(dlpPlugin);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    seedPrismaForStream();
  });

  it("stream: persisted metadata and the done payload carry {type,count}, never the sentinel", async () => {
    enableDlp();
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        for (let i = 0; i < CLEAN_ANSWER.length; i += 13) {
          onToken(CLEAN_ANSWER.slice(i, i + 13));
        }
        return {
          response: CLEAN_ANSWER, sources: [], toolCalls: [], iterations: 1,
          tokenUsage: null, providerType: "ollama", resolvedModel: "gemma:latest",
        };
      },
    );

    const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: `Scrivi a ${SENTINEL} per il riepilogo, per favore.`,
    });

    // --- persisted metadata (the S-251-04 sink) -------------------------
    const createCalls = (prisma.chatMessage.create as jest.Mock).mock.calls;
    const assistantCall = (createCalls as Array<Array<{ data: { role: string; metadata?: string } }>>)
      .find((call) => call[0]?.data?.role === "assistant")?.[0];
    expect(assistantCall).toBeDefined();
    const metadata = JSON.parse(assistantCall!.data.metadata!) as {
      dlpMatches?: Array<{ type: string; count: number }>;
    };
    // Positive: the aggregated count survives (a redact-everything fix fails).
    expect(metadata.dlpMatches).toEqual([{ type: "email", count: 1 }]);
    // Negative: the sentinel never reaches the DLP-bearing row.
    expect(JSON.stringify(assistantCall)).not.toContain(SENTINEL);
    expect(assistantCall!.data.metadata).not.toContain('"text"');

    // Phase 281 (D-05): the persisted user row is ALSO canonical-masked
    // (placeholder or [REDACTED]) — never the raw sentinel. The old assumption
    // that the user row keeps raw typed text is superseded.
    const userCall = (createCalls as Array<Array<{ data: { role: string; content: string } }>>)
      .find((call) => call[0]?.data?.role === "user")?.[0];
    expect(userCall).toBeDefined();
    expect(userCall!.data.content).toBe("Scrivi a [REDACTED] per il riepilogo, per favore.");
    expect(userCall!.data.content).not.toContain(SENTINEL);
    expect(userCall!.data.content).not.toContain("SENT-SECRET-7f3a");

    // --- audit seam (the S-251-05 sink) ---------------------------------
    const inputEvents = (logEvent as jest.Mock).mock.calls.filter(
      (call) => call[0] === "dlp" && call[2] === "dlp.input_match",
    );
    expect(inputEvents).toHaveLength(1);
    const auditMeta = inputEvents[0][4] as { matchCounts?: Array<{ type: string; count: number }> };
    expect(auditMeta.matchCounts).toEqual([{ type: "email", count: 1 }]);
    expect(Object.keys(auditMeta)).not.toContain("matches");
    expect(Object.keys(auditMeta)).not.toContain("text");
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL);

    // --- SSE done payload ------------------------------------------------
    const done = parseSse(raw).find((frame) => frame.event === "done");
    expect(done).toBeDefined();
    expect(done!.data.dlp_matches).toEqual([{ type: "email", count: 1 }]);
  });

  it("outlet: aggregated counts, one entry per type, no sentinel in the audit call", async () => {
    enableDlp();
    const ctx: FilterContext = {
      message: `Inoltro a ${SENTINEL} e a ${SENTINEL}`,
      chatId: "chat-no-leak-outlet",
      workspaceId: "ws-1",
      userId: "user-1",
      role: "assistant",
      metadata: {},
      streaming: false,
    };

    const result = await dlpPlugin.outlet!(ctx);

    expect(result).toBeDefined();
    expect(result!.message).not.toContain(SENTINEL);
    const matches = getAndClearDlpMatches("chat-no-leak-outlet");
    expect(matches).toEqual([{ type: "email", count: 2 }]);

    const outputEvents = (logEvent as jest.Mock).mock.calls.filter(
      (call) => call[2] === "dlp.output_match",
    );
    expect(outputEvents).toHaveLength(1);
    const auditMeta = outputEvents[0][4] as { matchCounts?: Array<{ type: string; count: number }> };
    expect(auditMeta.matchCounts).toEqual([{ type: "email", count: 2 }]);
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(SENTINEL);
  });

  it("countByType aggregates repeated types and sorts by type", () => {
    expect(
      countByType([{ type: "email" }, { type: "credit_card" }, { type: "email" }]),
    ).toEqual([
      { type: "credit_card", count: 1 },
      { type: "email", count: 2 },
    ]);
    expect(countByType([])).toEqual([]);
  });
});
