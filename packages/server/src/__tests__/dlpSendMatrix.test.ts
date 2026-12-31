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
