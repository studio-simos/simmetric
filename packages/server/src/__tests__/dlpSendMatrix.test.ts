// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 (DLP-01, D-01/D-04/D-05/D-09) — table-driven DLP reproduction and
 * regression matrix.
 *
 * Covers the D-01 axes through the real chat routes (supertest + createApp):
 *  - DLP_ENABLED raw spellings (on: true/TRUE/1/yes/on/garbage; off:
 *    false/FALSE/0/no/off/empty/whitespace) × stream/non-stream;
 *  - role bypass (DLP_BYPASS_ROLES intersection) × stream/non-stream;
 *  - destination/ownership invariants (local owner vaults [SECRET_N]; cloud,
 *    non-owner, widget and unresolvable destinations persist [REDACTED] with
 *    zero vault rows; thinking never vaults);
 *  - Workspace.dlpDocumentScanEnabled affecting document recompose only;
 *  - attachment/document rows (placeholders, notice on unready docs, widget
 *    keeps placeholders);
 *  - stress secret kinds (PEM block, very long token, split stream chunks,
 *    literal [SECRET_N], repeated occurrences, document [CLASS_N] placeholder,
 *    unbounded DB custom pattern) with per-case timeouts;
 *  - paths (stream, non-stream, regenerate, edit, widget);
 *  - SHOW_SERVER_ERRORS off/on/widget + dlp_blocked + QuotaError;
 *  - reveal gate invariants (permission/owner/widget/destination/DLP/toggle,
 *    byte-identical 403/404, audit row, encrypted original).
 *
 * Postgres-free: prisma/config/orchestrator mocked, real masking/vault/
 * recompose/encryption code exercised. Per the #291-01 precedence note,
 * CONFIG_DEFAULTS.DLP_ENABLED ("true") shadows process.env.DLP_ENABLED through
 * getSetting (DB > ENV > default), so raw spellings are injected through the
 * mocked getSetting (DB-row semantics) rather than an env override.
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

jest.mock("../filters/plugins/dlp", () => {
  const actual = jest.requireActual("../filters/plugins/dlp");
  return {
    ...actual,
    getAndClearDlpMatches: jest.fn().mockReturnValue([]),
    addDlpMatches: jest.fn(),
  };
});

const mockIsChatDestinationLocal = jest.fn();
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return {
    ...actual,
    isChatDestinationLocal: (...args: unknown[]) =>
      mockIsChatDestinationLocal(...args),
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

jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));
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

let usersById: Record<string, Record<string, unknown>> = {};
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    let userId = "owner-001";
    try {
      const token = req.headers.authorization.slice(7) as string;
      const payload = JSON.parse(
        Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
      ) as { userId?: string };
      if (payload.userId) userId = payload.userId;
    } catch {
      // fall back to the default owner user
    }
    req.userId = userId;
    req.user = usersById[userId] ?? { id: userId, roles: [] };
    next();
  },
  apiKeyMiddleware: (_req: any, res: any) =>
    res.status(401).json({ error: "Missing API key" }),
}));

const mockResolveWorkspaceRole = jest.fn();
jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: () => (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
  resolveWorkspaceRole: (...args: unknown[]) =>
    mockResolveWorkspaceRole(...args),
}));

import http from "http";
import request from "supertest";
import { quotaBreach } from "@simmetric-chat/shared";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { runAgent, runAgentStreaming } from "../agent/orchestrator";
import { logEvent } from "../services/eventLogService";
import { getSetting, isShowServerErrorsEnabled } from "../services/systemConfigService";
import { generateTestToken } from "./helpers/mockAuth";
import { registerFilter } from "../filters/filterRegistry";
import { dlpPlugin } from "../filters/plugins/dlp";
import { DLP_PATTERNS } from "../services/dlpFilter";
import * as encryptionService from "../services/encryptionService";
import { logger } from "../utils/logger";
import { QuotaError } from "../services/quotaService";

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
const MESSAGE_ID = "msg-matrix-1";
const DOC_ID = "00000000-0000-4000-8000-0000000000d1";
const OWNER_ID = "owner-001";
const OTHER_ID = "other-001";
const SERVICE_ID = "service-account-001";

const USER_EMAIL = "user.pii@example.com";
const ANSWER_EMAIL = "ops@example.com";
const ANSWER_WITH_EMAIL =
  "Contact support at ops@example.com for access. " +
  "This chunk is intentionally long enough that the email sits fully inside the first flushed safe prefix of the progressive DLP buffer, well past the 64-char holdback tail that stays unscanned until end of stream.";
const CLEAN_ANSWER = "Risposta pulita senza dati sensibili abbastanza lunga da superare la finestra di holdback.";
const SECRET_SENTINEL = "Bearer s3cr3t-token postgresql://user:pass@db <html>body</html>";

function makeUser(
  id: string,
  roleName: string,
  permissionNames: string[],
): Record<string, unknown> {
  return {
    id,
    username: id,
    email: `${id}@test.com`,
    roles: [
      {
        role: {
          name: roleName,
          permissions: permissionNames.map((permissionName) => ({ permissionName })),
        },
      },
    ],
  };
}

function defaultOwnerUser(): Record<string, unknown> {
  return makeUser(OWNER_ID, "member", ["chat:write", "workspace:read", "dlp:unmask"]);
}

function builtinPatterns() {
  return DLP_PATTERNS.filter((p) => p.enabled !== false).map((p) => ({
    type: p.type,
    regex: new RegExp(p.regex.source, p.regex.flags),
  }));
}

function setConfig(dlpEnabled: string, bypassRoles = "[]", extra: Record<string, string> = {}) {
  mockGetSetting.mockImplementation(async (key: string) => ({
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
  mockIsShowServerErrorsEnabled.mockResolvedValue(enabled);
}

interface DocumentFixture {
  id: string;
  name: string;
  status: string;
  progress?: number | null;
  chunks: string[];
}

let documentFixtures: DocumentFixture[] = [];

function seedDocuments(docs: DocumentFixture[]) {
  documentFixtures = docs;
  (prisma.document.findMany as jest.Mock).mockImplementation(async (args: any) => {
    if (args?.select?.chunks) {
      const ids: string[] = args?.where?.id?.in ?? [];
      return documentFixtures
        .filter((doc) => ids.includes(doc.id))
        .map((doc) => ({
          id: doc.id,
          name: doc.name,
          status: doc.status,
          progress: doc.progress ?? null,
          chunks: doc.chunks.map((chunkText) => ({ chunkText })),
        }));
    }
    const ids: string[] =
      args?.where?.id?.in ??
      (Array.isArray(args?.where?.AND)
        ? args.where.AND.flatMap((arm: any) => arm?.id?.in ?? [])
        : []);
    return ids.map((id: string) => ({ id }));
  });
}

function seedBase(overrides: { chat?: Record<string, unknown> } = {}) {
  const chat = {
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    organizationId: ORG_ID,
    providerId: null,
    model: "",
    name: "New Chat",
    createdBy: OWNER_ID,
    deletedAt: null,
    widgetSessionId: null,
    ...(overrides.chat ?? {}),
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
  (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.chatMessage.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
    id: MESSAGE_ID,
    chatId: CHAT_ID,
    organizationId: ORG_ID,
    role: "user",
    content: data.content,
    metadata: data.metadata ?? null,
    updatedAt: data.updatedAt,
  }));
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    userId: "widget-org-owner",
  });
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    dlpDocumentScanEnabled: true,
    project: { createdBy: OWNER_ID },
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WORKSPACE_ID,
    organizationId: ORG_ID,
    deletedAt: null,
    projectId: "proj-1",
    project: { id: "proj-1", createdBy: OWNER_ID },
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
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.dlpEntity.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.dlpUnmaskEvent.create as jest.Mock).mockResolvedValue({});
  (prisma.chatSecret.create as jest.Mock).mockResolvedValue({});
  (prisma.chatSecret.createMany as jest.Mock).mockImplementation(async ({ data }: any) => ({
    count: data.length,
  }));
  (prisma.chatSecret.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.chatSecret.findMany as jest.Mock).mockResolvedValue([]);
  seedDocuments([]);
  return chat;
}

function postSSE(
  path: string,
  body: unknown,
  options: { userId?: string; headers?: Record<string, string> } = {},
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
            Authorization: `Bearer ${generateTestToken(options.userId ?? OWNER_ID)}`,
            ...(options.headers ?? {}),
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

function postChat(
  body: Record<string, unknown>,
  options: { userId?: string; headers?: Record<string, string> } = {},
) {
  const req = request(app)
    .post(`/api/workspaces/${WORKSPACE_ID}/chat`)
    .set("Authorization", `Bearer ${generateTestToken(options.userId ?? OWNER_ID)}`)
    .send(body);
  for (const [key, value] of Object.entries(options.headers ?? {})) req.set(key, value);
  return req;
}

function postEdit(
  content: string,
  options: { userId?: string; headers?: Record<string, string>; chatId?: string; messageId?: string } = {},
) {
  const req = request(app)
    .put(
      `/api/workspaces/${WORKSPACE_ID}/chats/${options.chatId ?? CHAT_ID}/messages/${options.messageId ?? MESSAGE_ID}`,
    )
    .set("Authorization", `Bearer ${generateTestToken(options.userId ?? OWNER_ID)}`)
    .send({ content });
  for (const [key, value] of Object.entries(options.headers ?? {})) req.set(key, value);
  return req;
}

function postReveal(
  body: unknown,
  options: { userId?: string; headers?: Record<string, string>; requestId?: string } = {},
) {
  const req = request(app)
    .post(
      `/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/messages/${MESSAGE_ID}/reveal`,
    )
    .set("Authorization", `Bearer ${generateTestToken(options.userId ?? OWNER_ID)}`)
    .set("X-Request-Id", options.requestId ?? "matrix-reveal");
  for (const [key, value] of Object.entries(options.headers ?? {})) req.set(key, value);
  return req.send(body as object);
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

function doneEventData(raw: string): Record<string, unknown> | undefined {
  const frame = sseEvents(raw).find((entry) => entry.event === "done");
  return frame ? (frame.data as Record<string, unknown>) : undefined;
}

function tokenTextOf(raw: string): string {
  return sseEvents(raw)
    .filter((frame) => frame.event === "token")
    .map((frame) => (typeof frame.data === "string" ? frame.data : String(frame.data)))
    .join("");
}

function thinkingTextOf(raw: string): string {
  return sseEvents(raw)
    .filter((frame) => frame.event === "thinking")
    .map((frame) =>
      typeof frame.data === "string"
        ? frame.data
        : String((frame.data as { content?: unknown })?.content ?? ""),
    )
    .join("");
}

function mockStream(options: {
  tokens?: string[];
  thinking?: string[];
  response?: string;
  sources?: unknown[];
  throwAfter?: Error;
  abortReason?: string;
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
        ...(options.abortReason ? { abortReason: options.abortReason } : {}),
      };
    },
  );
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

function storedRows(): Array<{ role: string; content: string; metadata?: string | null }> {
  return (prisma.chatMessage.create as jest.Mock).mock.calls.map(
    (call) =>
      (call[0] as { data: { role: string; content: string; metadata?: string | null } }).data,
  );
}

function lastStoredRow(role: string) {
  return storedRows().filter((row) => row.role === role).at(-1);
}

function chatSecretCreateCalls(): Array<{
  messageId: string;
  placeholder: string;
  patternType: string;
  originalEncrypted: string;
  occurrences: number;
  organizationId: string;
  workspaceId: string;
  chatId: string;
}> {
  return (prisma.chatSecret.create as jest.Mock).mock.calls.map(
    (call) => (call[0] as { data: ReturnType<typeof chatSecretCreateCalls>[number] }).data,
  );
}

function chatSecretCreateManyCalls(): Array<{
  messageId: string;
  placeholder: string;
  patternType: string;
  originalEncrypted: string;
  occurrences: number;
}> {
  return (prisma.chatSecret.createMany as jest.Mock).mock.calls.flatMap(
    (call) => (call[0] as { data: Array<ReturnType<typeof chatSecretCreateManyCalls>[number]> }).data,
  );
}

function dlpEventCalls(eventType: string): Array<unknown[]> {
  return (logEvent as jest.Mock).mock.calls.filter(
    (call) => call[0] === "dlp" && call[2] === eventType,
  );
}

function allLoggerCalls(): unknown[] {
  return [
    ...mockLogger.info.mock.calls,
    ...mockLogger.warn.mock.calls,
    ...mockLogger.error.mock.calls,
    ...mockLogger.debug.mock.calls,
  ];
}

function assertNoRawInLogs(...secrets: string[]): void {
  const serialized = JSON.stringify(allLoggerCalls());
  for (const secret of secrets) {
    expect(serialized).not.toContain(secret);
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetSetting.mockReset();
  mockIsShowServerErrorsEnabled.mockReset();
  mockGetActiveCompiledPatterns.mockReset();
  mockIsChatDestinationLocal.mockReset();
  mockRecomposeForUserWithReport.mockReset();
  mockResolveWorkspaceRole.mockReset();
  (runAgent as jest.Mock).mockReset();
  (runAgentStreaming as jest.Mock).mockReset();

  usersById = { [OWNER_ID]: defaultOwnerUser() };
  setConfig("true");
  setShowServerErrors(false);
  mockResolveWorkspaceRole.mockResolvedValue("editor");
  mockIsChatDestinationLocal.mockResolvedValue(true);
  mockGetActiveCompiledPatterns.mockResolvedValue(builtinPatterns());
  mockRecomposeForUserWithReport.mockImplementation((...args: unknown[]) =>
    (
      jest.requireActual("../services/dlpRecomposeService") as {
        recomposeForUserWithReport: (...a: unknown[]) => unknown;
      }
    ).recomposeForUserWithReport(...args),
  );
  seedBase();
});

// ─── Task 1: core reproduction matrix (DLP_ENABLED spellings + bypass) ──────

const ON_SPELLINGS = ["true", "TRUE", "1", "yes", "on", "garbage"] as const;
const OFF_SPELLINGS = ["false", "FALSE", "0", "no", "off", "", "   "] as const;
type ChatPath = "stream" | "non-stream";

const CORE_ROWS: Array<[string, ChatPath, boolean]> = [
  ...ON_SPELLINGS.flatMap((raw) =>
    (["stream", "non-stream"] as ChatPath[]).map(
      (path) => [raw, path, true] as [string, ChatPath, boolean],
    ),
  ),
  ...OFF_SPELLINGS.flatMap((raw) =>
    (["stream", "non-stream"] as ChatPath[]).map(
      (path) => [raw, path, false] as [string, ChatPath, boolean],
    ),
  ),
];

async function runPath(
  path: ChatPath,
  body: Record<string, unknown>,
  options: { userId?: string; headers?: Record<string, string> } = {},
): Promise<{ wire: string; status: number }> {
  if (path === "stream") {
    const wire = await postSSE(
      `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
      body,
      options,
    );
    return { wire, status: 200 };
  }
  const res = await postChat(body, options);
  return { wire: JSON.stringify(res.body), status: res.status };
}

describe("D-01 DLP_ENABLED raw-spelling matrix — stream and non-stream", () => {
  it.each(CORE_ROWS)(
    "DLP_ENABLED=%j on %s → masking=%s",
    async (raw, path, masked) => {
      setConfig(raw, "[]");
      const rawUser = `Reach me at ${USER_EMAIL} please, with enough context for this turn.`;
      if (path === "stream") {
        mockStream({ tokens: [ANSWER_WITH_EMAIL], response: ANSWER_WITH_EMAIL });
      } else {
        mockNonStreamAgent(ANSWER_WITH_EMAIL);
      }

      const { wire, status } = await runPath(path, { message: rawUser });
      expect(status).toBe(200);

      if (path === "stream") {
        const events = sseEvents(wire);
        expect(events.some((event) => event.event === "done")).toBe(true);
        expect(events.some((event) => event.event === "error")).toBe(false);
      }

      const userRow = lastStoredRow("user");
      const assistantRow = lastStoredRow("assistant");
      expect(userRow).toBeDefined();
      expect(assistantRow).toBeDefined();
      const agentMock = (path === "stream" ? runAgentStreaming : runAgent) as jest.Mock;
      const agentParams = agentMock.mock.calls[0]![0] as { message?: string };

      if (masked) {
        expect(wire).not.toContain(USER_EMAIL);
        expect(wire).not.toContain(ANSWER_EMAIL);
        expect(agentParams.message).not.toContain(USER_EMAIL);
        expect(userRow!.content).not.toContain(USER_EMAIL);
        expect(userRow!.content).toMatch(/\[SECRET_\d+\]|\[REDACTED\]/);
        expect(assistantRow!.content).not.toContain(ANSWER_EMAIL);
        expect(assistantRow!.content).toMatch(/\[SECRET_\d+\]|\[REDACTED\]/);

        const inputEvents = dlpEventCalls("dlp.input_match");
        const outputEvents = dlpEventCalls("dlp.output_match");
        expect(inputEvents.length).toBeGreaterThan(0);
        expect(outputEvents.length).toBeGreaterThan(0);
        for (const event of [...inputEvents, ...outputEvents]) {
          const metadata = event[4] as {
            matchTypes?: unknown;
            matchCounts?: unknown;
            source?: unknown;
          };
          expect(Array.isArray(metadata.matchTypes)).toBe(true);
          expect(metadata.matchTypes).toContain("email");
          expect(Array.isArray(metadata.matchCounts)).toBe(true);
          for (const entry of metadata.matchCounts as Array<Record<string, unknown>>) {
            expect(Object.keys(entry).sort()).toEqual(["count", "type"]);
          }
          const serialized = JSON.stringify(metadata);
          expect(serialized).not.toContain(USER_EMAIL);
          expect(serialized).not.toContain(ANSWER_EMAIL);
          expect(metadata).not.toHaveProperty("matches");
          expect(metadata).not.toHaveProperty("matchedText");
        }
        expect(prisma.chatSecret.create).toHaveBeenCalled();
      } else {
        expect(wire).toContain(ANSWER_EMAIL);
        expect(agentParams.message).toBe(rawUser);
        expect(userRow!.content).toBe(rawUser);
        expect(assistantRow!.content).toContain(ANSWER_EMAIL);
        expect(dlpEventCalls("dlp.input_match")).toHaveLength(0);
        expect(dlpEventCalls("dlp.output_match")).toHaveLength(0);
        expect(dlpEventCalls("dlp.rag_context_match")).toHaveLength(0);
        expect(prisma.chatSecret.create).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      }
      assertNoRawInLogs(USER_EMAIL, ANSWER_EMAIL);
    },
    8000,
  );
});

describe("D-01 role-bypass matrix — stream and non-stream", () => {
  it.each(["stream", "non-stream"] as ChatPath[])(
    "admin in DLP_BYPASS_ROLES on %s → raw wire and exactly one dlp.bypassed",
    async (path) => {
      setConfig("true", '["admin"]');
      usersById[OWNER_ID] = makeUser(OWNER_ID, "admin", []);
      const rawUser = `Contact ${USER_EMAIL} now.`;
      if (path === "stream") {
        mockStream({ tokens: [ANSWER_WITH_EMAIL], response: ANSWER_WITH_EMAIL });
      } else {
        mockNonStreamAgent(ANSWER_WITH_EMAIL);
      }

      const { wire, status } = await runPath(path, { message: rawUser });
      expect(status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(wire).toContain(ANSWER_EMAIL);
      const userRow = lastStoredRow("user");
      const assistantRow = lastStoredRow("assistant");
      expect(userRow!.content).toBe(rawUser);
      expect(assistantRow!.content).toBe(ANSWER_WITH_EMAIL);

      const agentMock = (path === "stream" ? runAgentStreaming : runAgent) as jest.Mock;
      const agentParams = agentMock.mock.calls[0]![0] as { message?: string };
      expect(agentParams.message).toBe(rawUser);

      const bypass = dlpEventCalls("dlp.bypassed");
      expect(bypass).toHaveLength(1);
      expect(bypass[0]![3]).toBe(OWNER_ID);
      expect(bypass[0]![4]).toMatchObject({ roles: ["admin"], source: "chat" });
      expect(dlpEventCalls("dlp.input_match")).toHaveLength(0);
      expect(dlpEventCalls("dlp.output_match")).toHaveLength(0);
      expect(dlpEventCalls("dlp.rag_context_match")).toHaveLength(0);
      expect(prisma.chatSecret.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      if (path === "stream") {
        const events = sseEvents(wire);
        expect(events.some((event) => event.event === "done")).toBe(true);
        expect(events.some((event) => event.event === "error")).toBe(false);
      }
      assertNoRawInLogs(USER_EMAIL, ANSWER_EMAIL);
    },
    8000,
  );
});

// ─── Task 2: invariants, paths, stress secrets and error visibility ─────────

function setWorkspaceToggle(enabled: boolean): void {
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    dlpDocumentScanEnabled: enabled,
    project: { createdBy: OWNER_ID },
  });
}

const DOC_PLACEHOLDER = "[PERSON_1]";
const DOC_RESOLVED = "Mario Rossi";
const DOC_ANSWER =
  `Il firmatario è ${DOC_PLACEHOLDER} secondo il documento allegato, con una risposta abbastanza lunga per il buffer.`;

function seedEntityMap(entries: Array<{ placeholder: string; value: string }>): void {
  (prisma.dlpEntity.findMany as jest.Mock).mockResolvedValue(
    entries.map(({ placeholder, value }) => ({
      documentId: DOC_ID,
      placeholder,
      patternType: "PERSON",
      entityClass: "PERSON",
      originalEncrypted: encryptionService.encrypt(value),
      occurrences: 1,
    })),
  );
}

describe("D-01 destination and ownership invariants — vault vs [REDACTED]", () => {
  const secretUser = `Contact ${USER_EMAIL} for details, with enough context.`;
  const secretAnswer =
    `Reply to ${ANSWER_EMAIL} please. ` +
    "Padding text long enough to exceed the streaming holdback window for the progressive DLP flush.";

  it.each([
    ["local owner non-widget", { local: true, chat: {}, headers: {}, vaulted: true }],
    ["cloud destination", { local: false, chat: {}, headers: {}, vaulted: false }],
    ["non-owner chat", { local: true, chat: { createdBy: OTHER_ID }, headers: {}, vaulted: false }],
    ["widget header", { local: true, chat: {}, headers: { "X-Widget-Id": "widget-001" }, vaulted: false }],
    ["unresolvable destination", { local: false, chat: {}, headers: {}, vaulted: false }],
  ] as Array<[string, { local: boolean; chat: Record<string, unknown>; headers: Record<string, string>; vaulted: boolean }]>)(
    "%s → vaulted=%s",
    async (_label, scenario) => {
      setConfig("true");
      mockIsChatDestinationLocal.mockResolvedValue(scenario.local);
      seedBase({ chat: scenario.chat });
      mockStream({ tokens: [secretAnswer], response: secretAnswer });

      const raw = await postSSE(
        `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
        { message: secretUser },
        { headers: scenario.headers },
      );

      const events = sseEvents(raw);
      expect(events.some((event) => event.event === "done")).toBe(true);
      expect(events.some((event) => event.event === "error")).toBe(false);
      expect(raw).not.toContain(USER_EMAIL);
      expect(raw).not.toContain(ANSWER_EMAIL);

      const userRow = lastStoredRow("user");
      const assistantRow = lastStoredRow("assistant");
      expect(userRow).toBeDefined();
      expect(assistantRow).toBeDefined();
      expect(userRow!.content).not.toContain(USER_EMAIL);
      expect(assistantRow!.content).not.toContain(ANSWER_EMAIL);

      if (scenario.vaulted) {
        expect(userRow!.content).toMatch(/\[SECRET_\d+\]/);
        expect(assistantRow!.content).toMatch(/\[SECRET_\d+\]/);
        const vaultCalls = chatSecretCreateCalls();
        expect(vaultCalls.map((row) => row.messageId).sort()).toEqual(
          [USER_MSG_ID, ASSISTANT_MSG_ID].sort(),
        );
        for (const row of vaultCalls) {
          expect(row.originalEncrypted).not.toContain(USER_EMAIL);
          expect(row.originalEncrypted).not.toContain(ANSWER_EMAIL);
          const decrypted = encryptionService.decrypt(row.originalEncrypted);
          expect([USER_EMAIL, ANSWER_EMAIL]).toContain(decrypted);
        }
        const txSpy = prisma.$transaction as jest.Mock;
        expect(txSpy).toHaveBeenCalled();
        const txOrder = txSpy.mock.invocationCallOrder[0]!;
        const messageOrder = (prisma.chatMessage.create as jest.Mock).mock
          .invocationCallOrder[0]!;
        const vaultOrder = (prisma.chatSecret.create as jest.Mock).mock
          .invocationCallOrder[0]!;
        expect(messageOrder).toBeGreaterThan(txOrder);
        expect(vaultOrder).toBeGreaterThan(messageOrder);
      } else {
        expect(userRow!.content).toContain("[REDACTED]");
        expect(assistantRow!.content).toContain("[REDACTED]");
        expect(prisma.chatSecret.create).not.toHaveBeenCalled();
        expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      }
      assertNoRawInLogs(USER_EMAIL, ANSWER_EMAIL);
    },
    8000,
  );

  it(
    "thinking chunks are scanned with allowVault=false → [REDACTED], never a vault row",
    async () => {
      setConfig("true");
      mockIsChatDestinationLocal.mockResolvedValue(true);
      mockStream({
        tokens: [CLEAN_ANSWER],
        thinking: [
          `Reasoning mentions ${ANSWER_EMAIL} and more text to push past the holdback window.`,
        ],
        response: CLEAN_ANSWER,
      });

      const raw = await postSSE(
        `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
        { message: `Think about ${USER_EMAIL}`, include_thinking: true },
      );

      const events = sseEvents(raw);
      expect(events.some((event) => event.event === "done")).toBe(true);
      expect(events.some((event) => event.event === "error")).toBe(false);
      const thinking = thinkingTextOf(raw);
      expect(thinking).toContain("[REDACTED]");
      expect(thinking).not.toContain(ANSWER_EMAIL);
      expect(JSON.stringify(storedRows())).not.toContain(ANSWER_EMAIL);
      const vaultCalls = chatSecretCreateCalls();
      expect(vaultCalls.length).toBeGreaterThan(0);
      expect(vaultCalls.every((row) => row.messageId === USER_MSG_ID)).toBe(true);
      assertNoRawInLogs(ANSWER_EMAIL);
    },
    8000,
  );
});

describe("D-01 workspace toggle and attachment/document rows", () => {
  it.each([
    ["toggle off", false],
    ["toggle on", true],
  ] as Array<[string, boolean]>)(
    "Workspace.dlpDocumentScanEnabled %s → recompose only when on, vault eligibility unchanged",
    async (_label, toggleOn) => {
      setConfig("true");
      setWorkspaceToggle(toggleOn);
      seedEntityMap([{ placeholder: DOC_PLACEHOLDER, value: DOC_RESOLVED }]);
      seedDocuments([
        {
          id: DOC_ID,
          name: "contratto.pdf",
          status: "completed",
          chunks: [`Documento con ${DOC_PLACEHOLDER} come parte.`],
        },
      ]);
      mockStream({ tokens: [DOC_ANSWER], response: DOC_ANSWER });

      const raw = await postSSE(
        `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
        {
          message: `Riassumi e contatta ${USER_EMAIL}`,
          chatId: CHAT_ID,
          attachedDocumentIds: [DOC_ID],
        },
      );

      const events = sseEvents(raw);
      expect(events.some((event) => event.event === "done")).toBe(true);
      expect(events.some((event) => event.event === "error")).toBe(false);

      const agentParams = (runAgentStreaming as jest.Mock).mock.calls[0]![0] as {
        ragContext?: string;
      };
      expect(agentParams.ragContext).toContain(DOC_PLACEHOLDER);

      // Vault eligibility ignores the workspace toggle: the text secret is
      // still vaulted locally and masked.
      const userRow = lastStoredRow("user")!;
      expect(userRow.content).not.toContain(USER_EMAIL);
      expect(userRow.content).toMatch(/\[SECRET_\d+\]/);
      expect(chatSecretCreateCalls().some((row) => row.messageId === USER_MSG_ID)).toBe(true);

      // Canonical assistant content always stays masked.
      const assistantRow = lastStoredRow("assistant")!;
      expect(assistantRow.content).toContain(DOC_PLACEHOLDER);
      expect(assistantRow.content).not.toContain(DOC_RESOLVED);

      const done = doneEventData(raw);
      if (toggleOn) {
        expect(done?.content).toContain(DOC_RESOLVED);
        expect(prisma.dlpEntity.findMany).toHaveBeenCalled();
        expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ surface: "chat" }),
          }),
        );
      } else {
        expect(done?.content).toBeUndefined();
        expect(prisma.dlpEntity.findMany).not.toHaveBeenCalled();
        expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
      }
      assertNoRawInLogs(USER_EMAIL, DOC_RESOLVED);
    },
    8000,
  );

  interface DocumentRow {
    name: string;
    message: string;
    docs: DocumentFixture[];
    headers: Record<string, string>;
    answer: string;
    expectRagPlaceholder: boolean;
    expectRecomposed: boolean;
    expectNotice: boolean;
    expectUserVault: boolean;
    expectWidgetHardNever: boolean;
  }

  it.each([
    {
      name: "document-only secret: placeholders in doc chunks, recompose only when gate allows",
      message: "Riassumi il documento allegato.",
      docs: [
        {
          id: DOC_ID,
          name: "contratto.pdf",
          status: "completed",
          chunks: [`Clausola con ${DOC_PLACEHOLDER}.`],
        },
      ],
      headers: {} as Record<string, string>,
      answer: DOC_ANSWER,
      expectRagPlaceholder: true,
      expectRecomposed: true,
      expectNotice: false,
      expectUserVault: false,
      expectWidgetHardNever: false,
    },
    {
      name: "text-only secret: message masked and vaulted, doc context stays intact",
      message: `Scrivi a ${USER_EMAIL} per il riepilogo.`,
      docs: [
        { id: DOC_ID, name: "appunti.txt", status: "completed", chunks: ["Nota pulita senza entità."] },
      ],
      headers: {},
      answer: CLEAN_ANSWER,
      expectRagPlaceholder: false,
      expectRecomposed: false,
      expectNotice: false,
      expectUserVault: true,
      expectWidgetHardNever: false,
    },
    {
      name: "secret in both text and document: text masked/vaulted and doc placeholder recomposed",
      message: `Scrivi a ${USER_EMAIL} sul documento.`,
      docs: [
        {
          id: DOC_ID,
          name: "contratto.pdf",
          status: "completed",
          chunks: [`Clausola con ${DOC_PLACEHOLDER}.`],
        },
      ],
      headers: {},
      answer: DOC_ANSWER,
      expectRagPlaceholder: true,
      expectRecomposed: true,
      expectNotice: false,
      expectUserVault: true,
      expectWidgetHardNever: false,
    },
    {
      name: "unready document yields a notice chunk and never a rejection",
      message: "Riassumi il documento in elaborazione.",
      docs: [
        { id: DOC_ID, name: "in-arrivo.pdf", status: "processing", progress: 40, chunks: [] },
      ],
      headers: {},
      answer: CLEAN_ANSWER,
      expectRagPlaceholder: false,
      expectRecomposed: false,
      expectNotice: true,
      expectUserVault: false,
      expectWidgetHardNever: false,
    },
    {
      name: "widget keeps document placeholders and never recomposes",
      message: `Widget chiede ${USER_EMAIL}`,
      docs: [
        {
          id: DOC_ID,
          name: "contratto.pdf",
          status: "completed",
          chunks: [`Clausola con ${DOC_PLACEHOLDER}.`],
        },
      ],
      headers: { "X-Widget-Id": "widget-001" },
      answer: DOC_ANSWER,
      expectRagPlaceholder: true,
      expectRecomposed: false,
      expectNotice: false,
      expectUserVault: false,
      expectWidgetHardNever: true,
    },
  ] as DocumentRow[])(
    "$name",
    async (row) => {
      setConfig("true");
      setWorkspaceToggle(true);
      seedEntityMap([{ placeholder: DOC_PLACEHOLDER, value: DOC_RESOLVED }]);
      seedDocuments(row.docs as DocumentFixture[]);
      mockStream({ tokens: [row.answer], response: row.answer });

      const raw = await postSSE(
        `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
        {
          message: row.message,
          chatId: CHAT_ID,
          attachedDocumentIds: [DOC_ID],
        },
        { headers: row.headers },
      );

      const events = sseEvents(raw);
      expect(events.some((event) => event.event === "done")).toBe(true);
      expect(events.some((event) => event.event === "error")).toBe(false);

      const agentParams = (runAgentStreaming as jest.Mock).mock.calls[0]![0] as {
        ragContext?: string;
      };
      expect(typeof agentParams.ragContext).toBe("string");
      if (row.expectRagPlaceholder) {
        expect(agentParams.ragContext).toContain(DOC_PLACEHOLDER);
      }
      if (row.expectNotice) {
        expect(agentParams.ragContext).toContain("ATTACHMENT NOTICE");
        expect(agentParams.ragContext).toContain("in-arrivo.pdf");
      } else {
        expect(agentParams.ragContext).not.toContain("ATTACHMENT NOTICE");
      }

      const assistantRow = lastStoredRow("assistant")!;
      const userRow = lastStoredRow("user")!;
      if (row.expectRagPlaceholder) {
        expect(assistantRow.content).toContain(DOC_PLACEHOLDER);
        expect(assistantRow.content).not.toContain(DOC_RESOLVED);
      }

      const done = doneEventData(raw);
      if (row.expectRecomposed) {
        expect(done?.content).toContain(DOC_RESOLVED);
        expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledTimes(1);
      } else {
        expect(done?.content).toBeUndefined();
        expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
      }

      if (row.expectWidgetHardNever) {
        expect(prisma.dlpEntity.findMany).not.toHaveBeenCalled();
      }

      if (row.expectUserVault) {
        expect(userRow.content).not.toContain(USER_EMAIL);
        expect(userRow.content).toMatch(/\[SECRET_\d+\]/);
        expect(chatSecretCreateCalls().some((entry) => entry.messageId === USER_MSG_ID)).toBe(true);
      } else if (row.headers["X-Widget-Id"]) {
        expect(userRow.content).toContain("[REDACTED]");
        expect(prisma.chatSecret.create).not.toHaveBeenCalled();
      } else if (row.message.includes(USER_EMAIL)) {
        expect(userRow.content).not.toContain(USER_EMAIL);
      }
      assertNoRawInLogs(USER_EMAIL, DOC_RESOLVED);
    },
    8000,
  );
});

describe("D-01 stress secret kinds with per-case timeouts", () => {
  const PEM_BLOCK =
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA7f3a\n-----END RSA PRIVATE KEY-----";
  const LONG_TOKEN = `sk-${"A".repeat(4000)}`;
  const STRESS_PADDING =
    " This trailing sentence is deliberately long enough to push the stream past the holdback window.";

  it.each([
    {
      name: "PEM private-key block",
      userMessage: `Ecco la chiave:\n${PEM_BLOCK}\nper favore.`,
      tokens: [`Answer with key ${PEM_BLOCK}${STRESS_PADDING}`],
      secrets: ["BEGIN RSA PRIVATE KEY", "MIIEowIBAAKCAQEA7f3a"],
      customPattern: false,
      attach: undefined as string[] | undefined,
      headers: {} as Record<string, string>,
    },
    {
      name: "very long token",
      userMessage: `Usa ${LONG_TOKEN} per accedere.`,
      tokens: [`Answer with ${LONG_TOKEN}${STRESS_PADDING}`],
      secrets: [LONG_TOKEN],
      customPattern: false,
      attach: undefined,
      headers: {},
    },
    {
      name: "secret split across stream chunks",
      userMessage: "Contact me about the project.",
      tokens: [
        "Reach sentinel.secret@exa",
        `mple.invalid for access.${STRESS_PADDING}`,
      ],
      secrets: ["sentinel.secret@example.invalid"],
      customPattern: false,
      attach: undefined,
      headers: {},
    },
    {
      name: "literal [SECRET_N] in user text",
      userMessage: `Usa [SECRET_1] e scrivi a ${USER_EMAIL}`,
      tokens: [CLEAN_ANSWER],
      secrets: [USER_EMAIL],
      customPattern: false,
      attach: undefined,
      headers: {},
    },
    {
      name: "multiple occurrences",
      userMessage: `Scrivi a ${USER_EMAIL} e poi ancora a ${USER_EMAIL} ora.`,
      tokens: [CLEAN_ANSWER],
      secrets: [USER_EMAIL],
      customPattern: false,
      attach: undefined,
      headers: {},
    },
    {
      name: "document [CLASS_N]/[PERSON_1] placeholder",
      userMessage: "Rispondi sul documento.",
      tokens: [`Risposta su ${DOC_PLACEHOLDER} e [ORG_1].${STRESS_PADDING}`],
      secrets: [] as string[],
      customPattern: false,
      attach: [DOC_ID],
      headers: { "X-Widget-Id": "widget-001" },
    },
    {
      name: "unbounded DB custom pattern holds until flush",
      userMessage: "hello QABC def with padding to pass the holdback window",
      tokens: [`reply QXYZ tail${STRESS_PADDING}`],
      secrets: ["QABC", "QXYZ"],
      customPattern: true,
      attach: undefined,
      headers: {},
    },
  ])(
    "$name → completes within the per-case timeout with no raw secret",
    async (row) => {
      setConfig("true");
      if (row.customPattern) {
        mockGetActiveCompiledPatterns.mockResolvedValue([
          ...builtinPatterns(),
          { type: "q_token", regex: /Q[A-Z]+/g },
        ]);
      }
      if (row.attach) {
        seedDocuments([
          {
            id: DOC_ID,
            name: "classificato.pdf",
            status: "completed",
            chunks: [`Documento con ${DOC_PLACEHOLDER} e [ORG_1].`],
          },
        ]);
      }
      mockStream({ tokens: row.tokens, response: row.tokens.join("") });

      const raw = await postSSE(
        `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
        {
          message: row.userMessage,
          ...(row.attach ? { chatId: CHAT_ID, attachedDocumentIds: row.attach } : {}),
        },
        { headers: row.headers },
      );

      const events = sseEvents(raw);
      expect(events.some((event) => event.event === "done")).toBe(true);
      expect(events.some((event) => event.event === "error")).toBe(false);

      const serializedRows = JSON.stringify(storedRows());
      const serializedLogs = JSON.stringify(allLoggerCalls());
      for (const secret of row.secrets) {
        expect(raw).not.toContain(secret);
        expect(serializedRows).not.toContain(secret);
        expect(serializedLogs).not.toContain(secret);
      }

      if (row.name === "literal [SECRET_N] in user text") {
        const userRow = lastStoredRow("user")!;
        expect(userRow.content).toContain("[SECRET_1]");
        expect(userRow.content).toContain("[SECRET_2]");
        expect(chatSecretCreateCalls().some((entry) => entry.placeholder === "[SECRET_2]")).toBe(true);
      }
      if (row.name === "multiple occurrences") {
        const vaultUserRow = chatSecretCreateCalls().find(
          (entry) => entry.messageId === USER_MSG_ID,
        );
        expect(vaultUserRow?.occurrences).toBe(2);
      }
      if (row.name === "document [CLASS_N]/[PERSON_1] placeholder") {
        const agentParams = (runAgentStreaming as jest.Mock).mock.calls[0]![0] as {
          ragContext?: string;
        };
        expect(agentParams.ragContext).toContain(DOC_PLACEHOLDER);
        expect(raw).toContain(DOC_PLACEHOLDER);
        expect(raw).toContain("[ORG_1]");
        const assistantRow = lastStoredRow("assistant")!;
        expect(assistantRow.content).toContain(DOC_PLACEHOLDER);
        expect(assistantRow.content).toContain("[ORG_1]");
      }
      if (row.name === "unbounded DB custom pattern holds until flush") {
        expect(dlpEventCalls("dlp.input_match").length).toBeGreaterThan(0);
        const warns = mockLogger.warn.mock.calls.filter(
          (call) =>
            typeof call[0] === "string" && call[0].includes("unbounded custom pattern"),
        );
        expect(warns.length).toBeGreaterThan(0);
        expect(JSON.stringify(warns)).toContain("q_token");
      }
    },
    8000,
  );
});

describe("D-01 paths — regenerate, edit and widget", () => {
  it.each([
    ["DLP on local owner", "true", true],
    ["DLP off", "false", false],
  ] as Array<[string, string, boolean]>)(
    "stream regeneration (%s) → masked=%s, no user row, assistant canonical masked",
    async (_label, dlpRaw, masked) => {
      setConfig(dlpRaw, "[]");
      mockIsChatDestinationLocal.mockResolvedValue(true);
      const rawUser = `Regenerate for ${USER_EMAIL} now.`;
      mockStream({ tokens: [ANSWER_WITH_EMAIL], response: ANSWER_WITH_EMAIL });

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, {
        message: rawUser,
        chatId: CHAT_ID,
        isRegeneration: true,
      });

      const events = sseEvents(raw);
      expect(events.some((event) => event.event === "done")).toBe(true);
      expect(events.some((event) => event.event === "error")).toBe(false);
      expect(lastStoredRow("user")).toBeUndefined();
      const assistantRow = lastStoredRow("assistant");
      expect(assistantRow).toBeDefined();
      const done = doneEventData(raw);
      expect(done?.userMessage).toBeUndefined();

      const agentParams = (runAgentStreaming as jest.Mock).mock.calls[0]![0] as {
        message?: string;
      };
      if (masked) {
        expect(raw).not.toContain(USER_EMAIL);
        expect(raw).not.toContain(ANSWER_EMAIL);
        expect(agentParams.message).not.toContain(USER_EMAIL);
        expect(assistantRow!.content).not.toContain(ANSWER_EMAIL);
        expect(assistantRow!.content).toMatch(/\[SECRET_\d+\]/);
        const vaultCalls = chatSecretCreateCalls();
        expect(vaultCalls).toHaveLength(1);
        expect(vaultCalls[0]!.messageId).toBe(ASSISTANT_MSG_ID);
      } else {
        expect(raw).toContain(ANSWER_EMAIL);
        expect(agentParams.message).toBe(rawUser);
        expect(assistantRow!.content).toContain(ANSWER_EMAIL);
        expect(prisma.chatSecret.create).not.toHaveBeenCalled();
        expect(dlpEventCalls("dlp.input_match")).toHaveLength(0);
        expect(dlpEventCalls("dlp.output_match")).toHaveLength(0);
      }
      assertNoRawInLogs(USER_EMAIL, ANSWER_EMAIL);
    },
    8000,
  );

  function seedEditRow(): void {
    const chat = {
      id: CHAT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: ORG_ID,
      providerId: null,
      model: "",
      name: "Chat",
      createdBy: OWNER_ID,
      deletedAt: null,
    };
    const message = {
      id: MESSAGE_ID,
      chatId: CHAT_ID,
      organizationId: ORG_ID,
      role: "user",
      content: "old content",
      metadata: null,
    };
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chat);
    (prisma.chatMessage.findUnique as jest.Mock).mockResolvedValue(message);
    (prisma.chatMessage.update as jest.Mock).mockImplementation(async ({ data }: any) => ({
      ...message,
      content: data.content,
      metadata: data.metadata ?? message.metadata,
      updatedAt: data.updatedAt,
    }));
    (prisma.chatSecret.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
    (prisma.chatSecret.createMany as jest.Mock).mockImplementation(async ({ data }: any) => ({
      count: data.length,
    }));
  }

  it.each([
    ["DLP on local owner", "true", true],
    ["DLP off", "false", false],
  ] as Array<[string, string, boolean]>)(
    "edit message (%s) → masked/vaulted=%s",
    async (_label, dlpRaw, masked) => {
      setConfig(dlpRaw, "[]");
      mockIsChatDestinationLocal.mockResolvedValue(true);
      seedEditRow();
      const content = `Aggiorna ${USER_EMAIL} subito.`;

      const res = await postEdit(content);
      expect(res.status).toBe(200);

      const updateCall = (prisma.chatMessage.update as jest.Mock).mock.calls[0]![0] as {
        data: { content: string; metadata?: string | null };
      };
      if (masked) {
        expect(updateCall.data.content).not.toContain(USER_EMAIL);
        expect(updateCall.data.content).toMatch(/\[SECRET_\d+\]/);
        const many = chatSecretCreateManyCalls();
        expect(many).toHaveLength(1);
        expect(many[0]!.placeholder).toBe("[SECRET_1]");
        expect(many[0]!.patternType).toBe("email");
        expect(many[0]!.originalEncrypted).not.toContain(USER_EMAIL);
        expect(encryptionService.decrypt(many[0]!.originalEncrypted)).toBe(USER_EMAIL);
        expect(JSON.parse(updateCall.data.metadata ?? "{}")).toHaveProperty("secretDestination");
      } else {
        expect(updateCall.data.content).toBe(content);
        expect(prisma.chatSecret.createMany).not.toHaveBeenCalled();
      }
      assertNoRawInLogs(USER_EMAIL);
    },
    8000,
  );

  it.each([
    ["off non-widget", false, false, false],
    ["on non-widget", true, false, true],
    ["on widget", true, true, false],
  ] as Array<[string, boolean, boolean, boolean]>)(
    "edit pre-SSE error with SHOW_SERVER_ERRORS %s → additive detail=%s",
    async (_label, showErrors, widget, expectDetail) => {
      setShowServerErrors(showErrors);
      seedEditRow();
      const req = request(app)
        .put(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/messages/${MESSAGE_ID}`)
        .set("Authorization", `Bearer ${generateTestToken(OWNER_ID)}`)
        .send({});
      if (widget) req.set("X-Widget-Id", "widget-001");

      const res = await req;
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      if (expectDetail) {
        expect(res.body.code).toBe("invalid_request");
        expect(res.body.detail).toBe("Invalid request");
      } else {
        expect(res.body.code).toBeUndefined();
        expect(res.body.detail).toBeUndefined();
      }
      if (widget) expect(mockIsShowServerErrorsEnabled).not.toHaveBeenCalled();
    },
    8000,
  );
});

describe("D-09 error visibility matrix", () => {
  it.each([
    ["off / stream / non-widget", false, "stream", false],
    ["on / stream / non-widget", true, "stream", false],
    ["on / stream / widget", true, "stream", true],
    ["off / non-stream / non-widget", false, "non-stream", false],
    ["on / non-stream / non-widget", true, "non-stream", false],
    ["on / non-stream / widget", true, "non-stream", true],
  ] as Array<[string, boolean, ChatPath, boolean]>)(
    "SHOW_SERVER_ERRORS %s → gated code/detail",
    async (_label, showErrors, path, widget) => {
      setShowServerErrors(showErrors);
      const headers: Record<string, string> = widget ? { "X-Widget-Id": "widget-001" } : {};

      if (path === "stream") {
        mockStream({ tokens: ["partial answer"], throwAfter: new Error(SECRET_SENTINEL) });
        const raw = await postSSE(
          `/api/workspaces/${WORKSPACE_ID}/chat/stream`,
          { message: "hi" },
          { headers },
        );
        const data = errorEventData(raw);
        if (showErrors && !widget) {
          expect(data).toEqual({
            error: "Agent execution failed",
            code: "internal_error",
            detail: "Internal error",
          });
        } else {
          expect(data).toEqual({ error: "Agent execution failed" });
        }
        expect(raw).not.toContain("s3cr3t");
        expect(raw).not.toContain("postgresql://");
        expect(raw).not.toContain("<html>");

        for (const row of storedRows()) {
          expect(row.content).not.toContain("internal_error");
          expect(row.content).not.toContain("Internal error");
          if (row.metadata) {
            const parsed = JSON.parse(row.metadata) as Record<string, unknown>;
            expect(parsed).not.toHaveProperty("code");
            expect(parsed).not.toHaveProperty("detail");
            expect(row.metadata).not.toContain("internal_error");
          }
        }
      } else {
        (runAgent as jest.Mock).mockRejectedValue(new Error(SECRET_SENTINEL));
        const res = await postChat({ message: "hi" }, { headers });
        expect(res.status).toBe(500);
        if (showErrors && !widget) {
          expect(res.body).toEqual({
            error: {
              code: "internal_error",
              message: "Internal server error",
              requestId: expect.any(String),
            },
            code: "internal_error",
            detail: "Internal error",
          });
        } else {
          expect(res.body).toEqual({
            error: {
              code: "internal_error",
              message: "Internal server error",
              requestId: expect.any(String),
            },
          });
        }
        expect(JSON.stringify(res.body)).not.toContain("s3cr3t");
        for (const row of storedRows()) {
          if (row.metadata) {
            const parsed = JSON.parse(row.metadata) as Record<string, unknown>;
            expect(parsed).not.toHaveProperty("code");
            expect(parsed).not.toHaveProperty("detail");
          }
        }
      }

      if (widget) {
        expect(mockIsShowServerErrorsEnabled).not.toHaveBeenCalled();
      } else {
        expect(mockIsShowServerErrorsEnabled).toHaveBeenCalledTimes(1);
      }
      expect(JSON.stringify(allLoggerCalls())).not.toContain("s3cr3t");
    },
    8000,
  );

  it.each([
    ["off non-widget", false, { error: "Agent execution failed" }],
    [
      "on non-widget",
      true,
      {
        error: "Agent execution failed",
        code: "dlp_blocked",
        detail: "Blocked by data loss prevention",
      },
    ],
  ] as Array<[string, boolean, Record<string, unknown>]>)(
    "injected DLP-stage throw (%s) → dlp_blocked only when enabled non-widget",
    async (_label, showErrors, expected) => {
      setShowServerErrors(showErrors);
      mockStream({ tokens: ["parziale"], sources: [{ documentId: DOC_ID }] });
      mockRecomposeForUserWithReport.mockRejectedValueOnce(new Error(SECRET_SENTINEL));

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, {
        message: "hello",
      });

      expect(errorEventData(raw)).toEqual(expected);
      expect(raw).not.toContain("s3cr3t");
      const errorCalls = mockLogger.error.mock.calls.filter(
        (call) => call[0] === "[agent/stream] Error:",
      );
      expect(errorCalls).toHaveLength(1);
      const meta = errorCalls[0]![1] as { stage?: unknown; boundary?: unknown };
      expect(meta.stage).toBe("dlp.recompose");
      expect(String(meta.boundary)).toMatch(/^code=dlp_blocked class=Error$/);
      expect(JSON.stringify(allLoggerCalls())).not.toContain("s3cr3t");
    },
    8000,
  );

  it(
    "QuotaError.payload stays byte-identical with no code/detail even when enabled",
    async () => {
      setShowServerErrors(true);
      const payload = quotaBreach("tokens", "Quota exceeded", { limit: 10, used: 10 });
      mockStream({ throwAfter: new QuotaError(409, payload) });

      const raw = await postSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, {
        message: "hi",
      });

      const data = errorEventData(raw);
      expect(data).toEqual(payload);
      expect("code" in data).toBe(false);
      expect("detail" in data).toBe(false);
    },
    8000,
  );
});

describe("D-05 reveal gate invariants through the matrix", () => {
  interface VaultFixture {
    messageId: string;
    placeholder: string;
    patternType: string;
    originalEncrypted: string;
    occurrences: number;
  }

  function seedReveal(
    overrides: {
      chat?: Record<string, unknown>;
      message?: Record<string, unknown>;
      vaultRows?: Array<{
        placeholder: string;
        patternType: string;
        value: string;
        occurrences?: number;
      }>;
    } = {},
  ): VaultFixture[] {
    const chat = {
      id: CHAT_ID,
      workspaceId: WORKSPACE_ID,
      organizationId: ORG_ID,
      createdBy: OWNER_ID,
      providerId: null,
      model: "",
      deletedAt: null,
      ...(overrides.chat ?? {}),
    };
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chat);
    (prisma.chatMessage.findFirst as jest.Mock).mockResolvedValue({
      id: MESSAGE_ID,
      chatId: CHAT_ID,
      organizationId: ORG_ID,
      role: "user",
      deletedAt: null,
      metadata: null,
      ...(overrides.message ?? {}),
    });
    const rows: VaultFixture[] = (overrides.vaultRows ?? []).map((row) => ({
      messageId: MESSAGE_ID,
      placeholder: row.placeholder,
      patternType: row.patternType,
      originalEncrypted: encryptionService.encrypt(row.value),
      occurrences: row.occurrences ?? 1,
    }));
    (prisma.chatSecret.findMany as jest.Mock).mockImplementation(async (args: any) => {
      const where = args?.where ?? {};
      const ids: string[] | undefined = where.placeholder?.in;
      return rows.filter(
        (row) =>
          (where.messageId === undefined || row.messageId === where.messageId) &&
          (ids === undefined || ids.includes(row.placeholder)),
      );
    });
    return rows;
  }

  const forbiddenBody = (requestId: string): string =>
    JSON.stringify({
      error: { code: "secret_reveal_forbidden", message: "Forbidden", requestId },
    });
  const notFoundBody = (requestId: string): string =>
    JSON.stringify({
      error: { code: "chat_secret_not_found", message: "Not found", requestId },
    });

  it(
    "owner + dlp:unmask + local destination + DLP on reveals, audits and never stores plaintext",
    async () => {
      setConfig("true");
      mockIsChatDestinationLocal.mockResolvedValue(true);
      const rows = seedReveal({
        vaultRows: [{ placeholder: "[SECRET_1]", patternType: "email", value: USER_EMAIL }],
      });

      const res = await postReveal(
        { placeholders: ["[SECRET_1]"] },
        { requestId: "req-reveal-ok" },
      );

      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.body).toEqual({
        values: [{ placeholder: "[SECRET_1]", value: USER_EMAIL }],
      });
      expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          surface: "chat_reveal",
          actorUserId: OWNER_ID,
          chatId: CHAT_ID,
          placeholders: ["[SECRET_1]"],
          entityClasses: ["email"],
          distinctCount: 1,
          occurrences: 1,
        }),
      });
      expect(rows[0]!.originalEncrypted).not.toBe(USER_EMAIL);
      expect(rows[0]!.originalEncrypted).not.toContain(USER_EMAIL);
      expect(encryptionService.decrypt(rows[0]!.originalEncrypted)).toBe(USER_EMAIL);
      const auditSerialized = JSON.stringify(
        (prisma.dlpUnmaskEvent.create as jest.Mock).mock.calls,
      );
      expect(auditSerialized).not.toContain(USER_EMAIL);
      expect(auditSerialized).not.toContain("originalEncrypted");
    },
    8000,
  );

  it.each([
    [
      "missing dlp:unmask",
      () => {
        usersById[OWNER_ID] = makeUser(OWNER_ID, "member", ["chat:write"]);
      },
      { userId: OWNER_ID },
    ],
    [
      "other user (non-owner)",
      () => {
        usersById[OTHER_ID] = makeUser(OTHER_ID, "member", ["chat:write", "dlp:unmask"]);
      },
      { userId: OTHER_ID },
    ],
    [
      "widget service account",
      () => {
        usersById[SERVICE_ID] = makeUser(SERVICE_ID, "widget_service", [
          "chat:write",
          "dlp:unmask",
        ]);
      },
      { userId: SERVICE_ID, headers: { "X-Widget-Id": "widget-001" } },
    ],
    [
      "cloud destination",
      () => {
        mockIsChatDestinationLocal.mockResolvedValue(false);
      },
      { userId: OWNER_ID },
    ],
    [
      "DLP off",
      () => {
        setConfig("false");
      },
      { userId: OWNER_ID },
    ],
  ] as Array<[string, () => void, { userId: string; headers?: Record<string, string> }]>)(
    "%s → byte-identical 403 secret_reveal_forbidden",
    async (_label, arrange, options) => {
      setConfig("true");
      mockIsChatDestinationLocal.mockResolvedValue(true);
      seedReveal({
        vaultRows: [{ placeholder: "[SECRET_1]", patternType: "email", value: USER_EMAIL }],
      });
      arrange();

      const res = await postReveal(
        { placeholders: ["[SECRET_1]"] },
        { ...options, requestId: "parity-403" },
      );

      expect(res.status).toBe(403);
      expect(res.text).toBe(forbiddenBody("parity-403"));
      expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
      expect(JSON.stringify(res.body)).not.toContain(USER_EMAIL);
    },
    8000,
  );

  it(
    "unknown placeholder → byte-identical 404 chat_secret_not_found",
    async () => {
      setConfig("true");
      mockIsChatDestinationLocal.mockResolvedValue(true);
      seedReveal({ vaultRows: [] });

      const res = await postReveal(
        { placeholders: ["[SECRET_1]"] },
        { requestId: "parity-404" },
      );

      expect(res.status).toBe(404);
      expect(res.text).toBe(notFoundBody("parity-404"));
      expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    },
    8000,
  );
});
