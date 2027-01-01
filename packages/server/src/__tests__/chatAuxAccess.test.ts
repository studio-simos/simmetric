// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 (plan 06) — auxiliary chat surface access pins (D-04/D-05/D-06/D-07).
 *
 * Route-level pins for:
 *  - POST /api/workspaces/:workspaceId/chats/import/confirm — privacy-aware
 *    workspace write gate (null role → 404, viewer → 403, editor/owner or
 *    full-mode admin → import);
 *  - PATCH /api/internal/widget/session/:token/chat/archive — session-IDOR
 *    whitelist + canAccessChat; a chat stamped with the widget service account
 *    succeeds, a foreign/inaccessible chat and a legacy NULL-createdBy chat
 *    answer the same 404 Chat not found;
 *  - POST /api/workspaces/:workspaceId/image-requests — canAccessChat replaces
 *    the hard-coded workspace admin bypass (inaccessible chat → 404
 *    chat_not_found before createImageRequest);
 *  - POST /api/wiki-write/distill — canAccessChat replaces the inline
 *    resolveWorkspaceRole check (cross-org, inaccessible and explicit-admin
 *    chats → 404 Chat not found; accessible chats distill);
 *  - every chat lookup selects createdBy and deletedAt (or omits select).
 */
import "./helpers/setupEnv";
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { MulterError } from "multer";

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
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../services/hybridSearchService", () => ({
  hybridSearch: jest.fn(),
  multiWorkspaceHybridSearch: jest.fn(),
  hybridSearchWithRerank: jest.fn(),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

jest.mock("../services/chatImportService", () => ({
  generateImportPreview: jest.fn(),
  importChats: jest.fn(),
  detectImportFormat: jest.fn(),
  UNRECOGNIZED_FORMAT_ERROR:
    "Unrecognized import format. Supported formats: Simmetric export, ChatGPT, Claude, Open WebUI, and generic JSON.",
}));
jest.mock("../services/chatArchiveService", () => ({
  linkArchive: jest.fn(),
}));
jest.mock("../services/archivePageService", () => ({
  createPage: jest.fn(),
}));
jest.mock("../services/archiveIndexService", () => ({
  rebuildAllIndexFiles: jest.fn().mockResolvedValue({ reindexed: 0, errors: [] }),
}));
jest.mock("../services/providerService", () => ({
  resolveProviderConfig: jest.fn().mockResolvedValue({ provider: "test", model: "test-model" }),
}));
jest.mock("../agent/llmStreaming", () => ({
  streamLLM: jest.fn().mockResolvedValue({
    content: "## Wiki Page\n\nDistilled content with [[wikilinks]].",
  }),
}));

// Phase 277 (RBAC-03): image-request submit reaches createImageRequest; mock
// its external collaborators so a granted-admin/owner row can assert 202.
jest.mock("../filters/filterChain", () => ({
  __esModule: true,
  runInlet: jest.fn(async (ctx: { message: string }) => ({
    ...ctx,
    message: `MASKED:${ctx.message}`,
  })),
}));
jest.mock("../services/costQuotaService", () => ({
  __esModule: true,
  reserveCostQuota: jest.fn(),
  settleCostHold: jest.fn(),
}));
jest.mock("../services/jobQueue", () => ({
  __esModule: true,
  send: jest.fn(),
  getBoss: jest.fn(() => null),
  createQueue: jest.fn(),
  schedule: jest.fn(),
}));

const PLAIN_USER = { id: "user-1", roles: [] };
const ADMIN_USER = {
  id: "admin-1",
  roles: [{ role: { name: "admin", permissions: [{ permissionName: "admin:settings" }] } }],
};
const SERVICE_ACCOUNT = {
  id: "service-account-001",
  username: "widget-service",
  roles: [],
};

let currentActor: { id: string; user: Record<string, unknown> } = { id: "user-1", user: PLAIN_USER };
let apiKeyActor: { id: string; user: Record<string, unknown> } = {
  id: SERVICE_ACCOUNT.id,
  user: SERVICE_ACCOUNT,
};

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: () => void) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Missing or invalid authorization header" });
      return;
    }
    req.userId = currentActor.id;
    req.user = currentActor.user;
    next();
  },
  apiKeyMiddleware: (req: any, res: any, next: () => void) => {
    if (!req.headers["x-api-key"]) {
      res.status(401).json({ error: "Missing API key" });
      return;
    }
    req.userId = apiKeyActor.id;
    req.user = apiKeyActor.user;
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (req: any, _res: any, next: () => void) => {
    req.organizationId = "org-default";
    next();
  },
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: (_perm: unknown) => (_req: any, _res: any, next: () => void) => next(),
  requireAdmin: (_req: any, _res: any, next: () => void) => next(),
  requireProjectAccess: (_req: any, _res: any, next: () => void) => next(),
  requireWorkspaceAccess: (_req: any, _res: any, next: () => void) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: () => void) => next(),
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: () => void) => next(),
  resolveWorkspaceRole: jest.fn(),
}));

import { createApp } from "../index";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import {
  detectImportFormat,
  generateImportPreview,
  importChats,
} from "../services/chatImportService";
import { handleImportUploadError } from "../routes/chatImport";
import { linkArchive } from "../services/chatArchiveService";
import { createPage } from "../services/archivePageService";
import { streamLLM } from "../agent/llmStreaming";
import { reserveCostQuota } from "../services/costQuotaService";
import { send } from "../services/jobQueue";

const app = createApp();

const getSettingMock = getSetting as jest.Mock;
const resolveWorkspaceRoleMock = resolveWorkspaceRole as jest.Mock;
const detectImportFormatMock = detectImportFormat as jest.Mock;
const generateImportPreviewMock = generateImportPreview as jest.Mock;
const importChatsMock = importChats as jest.Mock;
const linkArchiveMock = linkArchive as jest.Mock;
const createPageMock = createPage as jest.Mock;
const streamLLMMock = streamLLM as jest.Mock;
const reserveCostQuotaMock = reserveCostQuota as jest.Mock;
const sendMock = send as jest.Mock;

const WS_ID = "00000000-0000-4000-8000-000000000010";
const OTHER_WS_ID = "00000000-0000-4000-8000-000000000020";
const CHAT_ID = "11111111-1111-4111-8111-111111111111";
const ARCHIVE_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab";
const WIDGET_ID = "widget-001";
const VALID_TOKEN = "a".repeat(64);
const API_KEY = "sk-test-key";

let privacyMode = "explicit";
let grants = new Map<string, "owner" | "editor" | "viewer">();

function isAdminUser(user: unknown): boolean {
  const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
    ?.roles;
  return Boolean(
    roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
  );
}

function asPlain(): void {
  currentActor = { id: "user-1", user: PLAIN_USER };
}
function asAdmin(): void {
  currentActor = { id: "admin-1", user: ADMIN_USER };
}

function auth(): { Authorization: string } {
  return { Authorization: "Bearer test-token" };
}

function chatRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CHAT_ID,
    workspaceId: WS_ID,
    organizationId: "org-default",
    name: "Test Chat",
    createdBy: "user-1",
    deletedAt: null,
    widgetSessionId: mockSession.id,
    ...overrides,
  };
}

/**
 * Every chat lookup must carry real createdBy + deletedAt values: either no
 * `select` (full row) or a select that includes both fields. A mock ignoring
 * `select` would otherwise hide a narrow-select regression.
 */
function assertLookupCarriesAccessFields(arg: { select?: Record<string, unknown> } | undefined): void {
  expect(arg).toBeDefined();
  if (arg?.select === undefined) return;
  expect(arg.select.createdBy).toBe(true);
  expect(arg.select.deletedAt).toBe(true);
}

const mockSession = {
  id: "session-001",
  widgetId: WIDGET_ID,
  sessionToken: VALID_TOKEN,
  ipAddress: "127.0.0.1",
  messageCount: 1,
  conversationCount: 1,
  lastMessageAt: new Date("2026-01-01T12:00:00Z"),
  lastResetAt: new Date("2026-01-01T00:00:00Z"),
  createdAt: new Date("2026-01-01"),
  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
};

const mockWidget = {
  id: WIDGET_ID,
  name: "Test Widget",
  isActive: true,
  deletedAt: null,
  workspaces: [{ workspaceId: WS_ID }],
};

function archiveArmMatches(arm: unknown, actorId: string): boolean {
  if (typeof arm === "string") return arm === actorId;
  if (arm && typeof arm === "object" && Array.isArray((arm as { in?: unknown }).in)) {
    return ((arm as { in: string[] }).in).includes(actorId);
  }
  return false;
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  grants = new Map();
  asPlain();
  apiKeyActor = { id: SERVICE_ACCOUNT.id, user: SERVICE_ACCOUNT };
  reserveCostQuotaMock.mockReset();
  reserveCostQuotaMock.mockResolvedValue({ holdId: "hold-1", estimateCents: 0 });
  sendMock.mockReset();
  sendMock.mockResolvedValue("job-1");

  getSettingMock.mockReset();
  getSettingMock.mockImplementation(async (key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode };
    if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "false" };
    return { value: "" };
  });

  resolveWorkspaceRoleMock.mockReset();
  resolveWorkspaceRoleMock.mockImplementation(
    async (
      userId: string,
      workspaceId: string,
      user: unknown,
      opts?: { skipAdminBypass?: boolean },
    ) => {
      if (isAdminUser(user) && !opts?.skipAdminBypass) return "admin";
      return grants.get(`${userId}:${workspaceId}`) ?? null;
    },
  );

  detectImportFormatMock.mockReset();
  detectImportFormatMock.mockReturnValue("generic");
  generateImportPreviewMock.mockReset();
  generateImportPreviewMock.mockResolvedValue({ format: "generic", chats: [], warnings: [] });
  importChatsMock.mockReset();
  importChatsMock.mockResolvedValue({ imported: 1, skipped: 0 });
  linkArchiveMock.mockReset();
  linkArchiveMock.mockResolvedValue({
    chat: { id: CHAT_ID, workspaceId: WS_ID, archiveId: ARCHIVE_ID },
  });
  createPageMock.mockReset();
  createPageMock.mockResolvedValue({ id: "distill-page-1", title: "t", category: "entities" });
  streamLLMMock.mockReset();
  streamLLMMock.mockResolvedValue({
    content: "## Wiki Page\n\nDistilled content with [[wikilinks]].",
  });

  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.chat.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(mockSession);
  (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WS_ID,
    organizationId: "org-default",
    project: { id: "proj-1", createdBy: "user-1" },
  });
  (prisma.document.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.archive.findFirst as jest.Mock).mockImplementation(async (args: any) => {
    const where = args?.where ?? {};
    if (where.id !== ARCHIVE_ID) return null;
    const arm = where.createdBy;
    const owner = archiveArmMatches(arm, currentActor.id);
    return owner ? { id: ARCHIVE_ID, createdBy: currentActor.id, deletedAt: null } : null;
  });
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.providerModel.findFirst as jest.Mock).mockResolvedValue({
    id: "model-1",
    name: "model-1",
    isImage: true,
    isEnabled: true,
    pricePerImage: null,
    currency: "USD",
    provider: {
      id: "prov-1",
      kind: "image",
      imageEngine: "a1111",
      isEnabled: true,
      baseUrl: "http://127.0.0.1:7860",
    },
  });
  (prisma.generatedImage.create as jest.Mock).mockImplementation(
    async (args: { data: Record<string, unknown> }) => ({ id: "img-1", ...args.data }),
  );
});

// ─── chatImport confirm — privacy-aware workspace write gate ────────────────

describe("POST /api/workspaces/:workspaceId/chats/import/confirm — privacy-aware write gate", () => {
  const importPayload = [
    { title: "Imported", messages: [{ role: "user", content: "hello" }] },
  ];

  function confirmImport() {
    return request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/confirm`)
      .set(auth())
      .field("format", "generic")
      .attach("file", Buffer.from(JSON.stringify(importPayload)), "import.json");
  }

  it("null role (no grant) → 404 'Workspace not found' and no import", async () => {
    asPlain();
    const res = await confirmImport();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("resolved viewer role → 403 'Access denied to this workspace' and no import", async () => {
    asPlain();
    grants.set("user-1:" + WS_ID, "viewer");
    const res = await confirmImport();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Access denied to this workspace" });
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("explicit-mode admin without a grant → 404 'Workspace not found' (D-07 fail-closed)", async () => {
    asAdmin();
    privacyMode = "explicit";
    const res = await confirmImport();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("full-mode admin proceeds to importChats (admin bypass tier)", async () => {
    asAdmin();
    privacyMode = "full";
    const res = await confirmImport();
    expect(res.status).toBe(200);
    expect(importChatsMock).toHaveBeenCalledWith(WS_ID, "admin-1", importPayload, "generic", {
      userRoles: ["admin"],
      organizationId: "org-default",
    });
  });

  it("granted editor proceeds to importChats", async () => {
    asPlain();
    grants.set("user-1:" + WS_ID, "editor");
    const res = await confirmImport();
    expect(res.status).toBe(200);
    expect(importChatsMock).toHaveBeenCalledWith(WS_ID, "user-1", importPayload, "generic", {
      userRoles: [],
      organizationId: "org-default",
    });
  });

  it("none-mode admin without a grant mirrors explicit 404 'Workspace not found'", async () => {
    asAdmin();
    privacyMode = "explicit";
    const explicit = await confirmImport();
    privacyMode = "none";
    const none = await confirmImport();

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("editor-granted admin reaches the owner import result in full, explicit and none", async () => {
    grants.set("admin-1:" + WS_ID, "editor");
    asAdmin();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await confirmImport();
      expect(res.status).toBe(200);
      expect(importChatsMock).toHaveBeenLastCalledWith(WS_ID, "admin-1", importPayload, "generic", {
        userRoles: ["admin"],
        organizationId: "org-default",
      });
    }

    grants = new Map([["user-1:" + WS_ID, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await confirmImport();
      expect(res.status).toBe(200);
      expect(importChatsMock).toHaveBeenLastCalledWith(WS_ID, "user-1", importPayload, "generic", {
        userRoles: [],
        organizationId: "org-default",
      });
    }
  });
});

// ─── chatImport confirm — server-side format validation (WR-04) ─────────────

describe("POST /api/workspaces/:workspaceId/chats/import/confirm — format validation", () => {
  const importPayload = [
    { title: "Imported", messages: [{ role: "user", content: "hello" }] },
  ];

  function confirmWithFormat(format?: string) {
    let req = request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/confirm`)
      .set(auth())
      .attach("file", Buffer.from(JSON.stringify(importPayload)), "import.json");
    if (format !== undefined) req = req.field("format", format);
    return req;
  }

  beforeEach(() => {
    asPlain();
    grants.set("user-1:" + WS_ID, "editor");
  });

  it("missing format → 400 and no import", async () => {
    const res = await confirmWithFormat();
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Format is required");
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("unknown format → 400 and no import", async () => {
    const res = await confirmWithFormat("SIMETRIC");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Format is required");
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("declared format mismatching the uploaded file → 400 and no import", async () => {
    detectImportFormatMock.mockReturnValue("chatgpt");
    const res = await confirmWithFormat("generic");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Format mismatch");
    expect(res.body.error).toContain("chatgpt");
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("unrecognized uploaded file → 400 with the canonical format error", async () => {
    detectImportFormatMock.mockReturnValue(null);
    const res = await confirmWithFormat("generic");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Unrecognized import format");
    expect(importChatsMock).not.toHaveBeenCalled();
  });

  it("valid detected format matching declaration proceeds to importChats", async () => {
    detectImportFormatMock.mockReturnValue("chatgpt");
    const res = await confirmWithFormat("chatgpt");
    expect(res.status).toBe(200);
    expect(importChatsMock).toHaveBeenCalledWith(WS_ID, "user-1", importPayload, "chatgpt", {
      userRoles: [],
      organizationId: "org-default",
    });
  });
});

// ─── import upload boundary (EXP-03) ────────────────────────────────────────

describe("import upload boundary — 413/400 mapping", () => {
  function fakeRes() {
    return {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.body = body;
        return this;
      },
    };
  }

  it("handleImportUploadError maps LIMIT_FILE_SIZE to 413 { error, limit }", () => {
    const res = fakeRes();
    const err = new MulterError("LIMIT_FILE_SIZE", "file");

    const handled = handleImportUploadError(err, res as unknown as import("express").Response);

    expect(handled).toBe(true);
    expect(res.statusCode).toBe(413);
    expect(res.body).toEqual({ error: "File too large", limit: "50MB" });
  });

  it("handleImportUploadError maps a generic error to 400", () => {
    const res = fakeRes();

    const handled = handleImportUploadError(
      new Error("Unexpected field"),
      res as unknown as import("express").Response,
    );

    expect(handled).toBe(true);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Unexpected field" });
  });

  it("handleImportUploadError returns false for no error (next() should run)", () => {
    const res = fakeRes();

    const handled = handleImportUploadError(undefined, res as unknown as import("express").Response);

    expect(handled).toBe(false);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBeUndefined();
  });

  it("preview and confirm with no file return 400 { error: 'No file uploaded' }", async () => {
    asPlain();
    grants.set("user-1:" + WS_ID, "editor");

    const previewRes = await request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/preview`)
      .set(auth());
    expect(previewRes.status).toBe(400);
    expect(previewRes.body).toEqual({ error: "No file uploaded" });

    const confirmRes = await request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/confirm`)
      .set(auth())
      .field("format", "generic");
    expect(confirmRes.status).toBe(400);
    expect(confirmRes.body).toEqual({ error: "No file uploaded" });
  });

  it("preview and confirm with invalid JSON return 400 { error: 'Invalid JSON file' }", async () => {
    asPlain();
    grants.set("user-1:" + WS_ID, "editor");

    const previewRes = await request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/preview`)
      .set(auth())
      .attach("file", Buffer.from("not-json"), "import.json");
    expect(previewRes.status).toBe(400);
    expect(previewRes.body).toEqual({ error: "Invalid JSON file" });

    const confirmRes = await request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/confirm`)
      .set(auth())
      .field("format", "generic")
      .attach("file", Buffer.from("not-json"), "import.json");
    expect(confirmRes.status).toBe(400);
    expect(confirmRes.body).toEqual({ error: "Invalid JSON file" });
  });

  it("unrecognized-format preview error returns 400 naming every supported format", async () => {
    const message =
      "Unrecognized import format. Supported formats: Simmetric export, ChatGPT, Claude, Open WebUI, and generic JSON.";
    generateImportPreviewMock.mockResolvedValue({ error: message });

    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/chats/import/preview`)
      .set(auth())
      .attach("file", Buffer.from(JSON.stringify([{ unknown: "shape" }])), "import.json");

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Unrecognized import format");
    expect(res.body.error).toContain("Simmetric export");
    expect(res.body.error).toContain("ChatGPT");
    expect(res.body.error).toContain("Claude");
    expect(res.body.error).toContain("Open WebUI");
    expect(res.body.error).toContain("generic JSON");
  });
});

// ─── internalWidget archive-link — whitelist + canAccessChat ────────────────

describe("PATCH /api/internal/widget/session/:token/chat/archive — whitelist and canAccessChat", () => {
  function archivePatch(body: Record<string, unknown> = { chatId: CHAT_ID, archiveId: ARCHIVE_ID }) {
    return request(app)
      .patch(`/api/internal/widget/session/${VALID_TOKEN}/chat/archive`)
      .set("X-Api-Key", API_KEY)
      .send(body);
  }

  it("chat outside the widget whitelist → 404 'Chat not found' and no linkArchive", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await archivePatch();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(linkArchiveMock).not.toHaveBeenCalled();
    const arg = (prisma.chat.findFirst as jest.Mock).mock.calls.at(-1)?.[0];
    expect(arg.where).toMatchObject({ id: CHAT_ID, workspaceId: { in: [WS_ID] } });
  });

  it("chat failing canAccessChat (foreign creator, no workspace grant) → 404 'Chat not found'", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    const res = await archivePatch();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(linkArchiveMock).not.toHaveBeenCalled();
  });

  it("chat stamped with the widget service account → 200 and linkArchive; lookup selects createdBy/deletedAt", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: SERVICE_ACCOUNT.id }),
    );
    const res = await archivePatch();
    expect(res.status).toBe(200);
    expect(linkArchiveMock).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      archiveId: ARCHIVE_ID,
      workspaceId: WS_ID,
      userId: null,
    });
    assertLookupCarriesAccessFields((prisma.chat.findFirst as jest.Mock).mock.calls.at(-1)?.[0]);
  });

  it("legacy chat with createdBy: null → 404 'Chat not found' (documented residual gap)", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: null }),
    );
    const res = await archivePatch();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(linkArchiveMock).not.toHaveBeenCalled();
  });

  it("none-mode admin without a grant mirrors explicit 404 'Chat not found' (no linkArchive)", async () => {
    apiKeyActor = { id: "admin-1", user: ADMIN_USER };
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    privacyMode = "explicit";
    const explicit = await archivePatch();
    privacyMode = "none";
    const none = await archivePatch();

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(linkArchiveMock).not.toHaveBeenCalled();
  });

  it("viewer-granted admin archives in full, explicit and none(same as owner)", async () => {
    grants.set("admin-1:" + WS_ID, "viewer");
    apiKeyActor = { id: "admin-1", user: ADMIN_USER };
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await archivePatch();
      expect(res.status).toBe(200);
      expect(linkArchiveMock).toHaveBeenLastCalledWith({
        chatId: CHAT_ID,
        archiveId: ARCHIVE_ID,
        workspaceId: WS_ID,
        userId: null,
      });
    }

    grants = new Map([["user-1:" + WS_ID, "owner"]]);
    apiKeyActor = { id: "user-1", user: PLAIN_USER };
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await archivePatch();
      expect(res.status).toBe(200);
    }
  });

  it("owner non-admin archives in full, explicit and none", async () => {
    grants.set("user-1:" + WS_ID, "owner");
    apiKeyActor = { id: "user-1", user: PLAIN_USER };
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await archivePatch();
      expect(res.status).toBe(200);
    }
  });

  it("full-mode admin without a grant retains legacy archive access", async () => {
    privacyMode = "full";
    apiKeyActor = { id: "admin-1", user: ADMIN_USER };
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const res = await archivePatch();
    expect(res.status).toBe(200);
    expect(linkArchiveMock).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      archiveId: ARCHIVE_ID,
      workspaceId: WS_ID,
      userId: null,
    });
  });
});

// ─── images — canAccessChat replaces hard-coded workspace bypass ────────────

describe("POST /api/workspaces/:workspaceId/image-requests — canAccessChat guard", () => {
  function imagePost(body: Record<string, unknown> = { chatId: CHAT_ID, modelId: "model-1", prompt: "draw a cat" }) {
    return request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .set(auth())
      .send(body);
  }

  it("inaccessible chat → 404 chat_not_found and no image request created", async () => {
    asPlain();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    const res = await imagePost();
    expect(res.status).toBe(404);
    expect((res.body.error as { code: string } | undefined)?.code).toBe("chat_not_found");
    expect(prisma.generatedImage.create).not.toHaveBeenCalled();
    assertLookupCarriesAccessFields((prisma.chat.findFirst as jest.Mock).mock.calls.at(-1)?.[0]);
  });

  it("explicit-mode admin without a grant is denied with the same 404 (admin bypass not front-running)", async () => {
    asAdmin();
    privacyMode = "explicit";
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    const res = await imagePost();
    expect(res.status).toBe(404);
    expect((res.body.error as { code: string } | undefined)?.code).toBe("chat_not_found");
    expect(prisma.generatedImage.create).not.toHaveBeenCalled();
  });

  it("none-mode admin without a grant mirrors explicit 404 chat_not_found", async () => {
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    privacyMode = "explicit";
    const explicit = await imagePost();
    privacyMode = "none";
    const none = await imagePost();

    expect(explicit.status).toBe(404);
    expect((explicit.body.error as { code: string } | undefined)?.code).toBe("chat_not_found");
    expect(none.status).toBe(explicit.status);
    const stable = (body: any) => ({
      ...body,
      error: { ...body.error, requestId: undefined },
    });
    expect(stable(none.body)).toEqual(stable(explicit.body));
    expect(prisma.generatedImage.create).not.toHaveBeenCalled();
  });

  it("viewer-granted admin reaches the owner image request result in full, explicit and none", async () => {
    grants.set("admin-1:" + WS_ID, "viewer");
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await imagePost();
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ requestId: expect.any(String) });
    }

    grants = new Map([["user-1:" + WS_ID, "owner"]]);
    asPlain();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await imagePost();
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ requestId: expect.any(String) });
    }
  });

  it("full-mode admin without a grant retains legacy image request access", async () => {
    privacyMode = "full";
    asAdmin();
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );

    const res = await imagePost();
    expect(res.status).toBe(202);
  });
});

// ─── wikiChat distill — canAccessChat replaces inline resolveWorkspaceRole ───

describe("POST /api/wiki-write/distill — canAccessChat chat arm", () => {
  const messages = [
    { id: "a2150001-0000-4000-8000-000000000001", chatId: CHAT_ID, role: "user", content: "hello", createdAt: new Date("2026-01-01T00:00:00Z") },
    { id: "a2150002-0000-4000-8000-000000000002", chatId: CHAT_ID, role: "assistant", content: "hi", createdAt: new Date("2026-01-01T00:00:01Z") },
  ];

  function distill(body: Record<string, unknown> = {
    archiveId: ARCHIVE_ID,
    chatId: CHAT_ID,
    title: "Distilled page",
  }) {
    return request(app)
      .post("/api/wiki-write/distill")
      .set(auth())
      .send(body);
  }

  it("cross-org chat → 404 'Chat not found' and zero message fetches", async () => {
    asPlain();
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ organizationId: "org-other" }),
    );
    const res = await distill();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
    assertLookupCarriesAccessFields((prisma.chat.findUnique as jest.Mock).mock.calls.at(-1)?.[0]);
  });

  it("same-org inaccessible chat (no workspace role, not creator) → 404 'Chat not found'", async () => {
    asPlain();
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    const res = await distill();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
    expect(streamLLMMock).not.toHaveBeenCalled();
  });

  it("explicit-mode admin without a grant → 404 'Chat not found' (D-07 fail-closed)", async () => {
    asAdmin();
    privacyMode = "explicit";
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "user-1" }),
    );
    const res = await distill();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("accessible chat (granted workspace member) → 201 and message fetch is chat-scoped", async () => {
    asPlain();
    grants.set("user-1:" + WS_ID, "editor");
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue(messages);
    const res = await distill();
    expect(res.status).toBe(201);
    expect(res.body.id).toBe("distill-page-1");
    const fetchArg = (prisma.chatMessage.findMany as jest.Mock).mock.calls.at(-1)?.[0];
    expect(fetchArg.where.chatId).toBe(CHAT_ID);
    expect(streamLLMMock).toHaveBeenCalled();
  });

  it("none-mode admin without a grant mirrors explicit 404 'Chat not found'", async () => {
    asAdmin();
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "user-1" }),
    );

    privacyMode = "explicit";
    const explicit = await distill();
    privacyMode = "none";
    const none = await distill();

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("viewer-granted admin distills in full, explicit and none(same as owner)", async () => {
    grants.set("admin-1:" + WS_ID, "viewer");
    asAdmin();
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue(messages);

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await distill();
      expect(res.status).toBe(201);
      expect(res.body.id).toBe("distill-page-1");
    }

    grants = new Map([["user-1:" + WS_ID, "owner"]]);
    asPlain();
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "someone-else" }),
    );
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue(messages);
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await distill();
      expect(res.status).toBe(201);
      expect(res.body.id).toBe("distill-page-1");
    }
  });

  it("full-mode admin without a grant retains legacy distill access", async () => {
    privacyMode = "full";
    asAdmin();
    (prisma.chat.findUnique as jest.Mock).mockResolvedValue(
      chatRow({ createdBy: "user-1" }),
    );
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue(messages);

    const res = await distill();
    expect(res.status).toBe(201);
    expect(res.body.id).toBe("distill-page-1");
  });
});

// ─── source pins (acceptance criteria) ──────────────────────────────────────

describe("route source pins — shared access adoption", () => {
  const readRoute = (name: string) =>
    fs.readFileSync(path.resolve(__dirname, "../routes", name), "utf8");

  it("chatImport confirm calls resolveChatWorkspaceRole with 404/403 mapping", () => {
    const src = readRoute("chatImport.ts");
    expect(src).toMatch(/resolveAccessContext/);
    expect(src).toMatch(/resolveChatWorkspaceRole\(ctx, workspaceId\)/);
    expect(src).toMatch(/Workspace not found/);
    expect(src).toMatch(/Access denied to this workspace/);
  });

  it("chatImport routes preview and confirm through the upload wrapper with a 50 MB limit", () => {
    const src = readRoute("chatImport.ts");
    expect(src).toMatch(/IMPORT_MAX_BYTES = 50 \* 1024 \* 1024/);
    expect(src).toMatch(/import\/preview"[\s\S]*?importSingle\("file"\)/);
    expect(src).toMatch(/import\/confirm"[\s\S]*?importSingle\("file"\)/);
  });

  it("internalWidget archive calls canAccessChat before linkArchive", () => {
    const src = readRoute("internalWidget.ts");
    expect(src).toMatch(/canAccessChat\(ctx, chat, chat\.workspaceId\)/);
    expect(src.indexOf("canAccessChat")).toBeLessThan(src.indexOf("await linkArchive"));
  });

  it("images image-request route calls canAccessChat and no longer mounts requireWorkspaceAccess", () => {
    const src = readRoute("images.ts");
    const postStart = src.indexOf('"/:workspaceId/image-requests"');
    const cancelStart = src.indexOf('"/:workspaceId/image-requests/:requestId/cancel"');
    expect(postStart).toBeGreaterThan(-1);
    expect(cancelStart).toBeGreaterThan(postStart);
    const postBlock = src.slice(postStart, cancelStart);
    expect(postBlock).not.toMatch(/requireWorkspaceAccess/);
    expect(postBlock).toMatch(/canAccessChat\(ctx, chat, workspaceId\)/);
  });

  it("wikiChat calls canAccessChat and no longer calls resolveWorkspaceRole inline", () => {
    const src = readRoute("wikiChat.ts");
    expect(src).toMatch(/canAccessChat\(ctx, chat\)/);
    expect(src).not.toMatch(/resolveWorkspaceRole/);
  });

  it("chatPrivacyLedger has no document tri-check and keeps the OCR/synthesis arms", () => {
    const src = readRoute("chatPrivacyLedger.ts");
    expect(src).toMatch(/assertDocumentAccess\(ctx/);
    expect(src).not.toMatch(/isCreatorInScope/);
    expect(src).toMatch(/ocrJobPrivacyLedgerRoutes/);
    expect(src).toMatch(/synthesisRunPrivacyLedgerRoutes/);
  });
});

// Referenced so unused-fixture lint stays quiet (route mounts use OTHER_WS_ID).
void OTHER_WS_ID;
