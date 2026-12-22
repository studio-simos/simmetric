// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Internal Widget API tests — internal endpoints for widget service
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
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../services/hybridSearchService", () => ({
  // Phase 93-02: the live widget RAG path now calls hybridSearchWithRerank,
  // which handles single-vs-multi-WS branching internally. Tests assert
  // against the wrapper (one mock) instead of hybridSearch/multiWorkspaceHybridSearch separately.
  hybridSearchWithRerank: jest.fn(),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// Mock apiKeyMiddleware: accept requests with X-Api-Key header, reject without
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Missing or invalid authorization header" });
      return;
    }
    req.userId = "test-user";
    next();
  },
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

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { hybridSearchWithRerank } from "../services/hybridSearchService";
import { isFeatureEnabled } from "../services/licenseService";

const app = createApp();

// 151-02 (Task 7): the internal widget router is gated by
// requireFeature("widget_enabled") (mounted after apiKeyMiddleware). The
// licenseService mock defaults isFeatureEnabled to false (Community), so every
// test that reaches a route handler must flip the flag ON by default. The NEW
// Community-402 tests below flip it OFF explicitly. jest.clearAllMocks() in
// the describe-level beforeEach clears call history but NOT the default
// implementation, so this mockReturnValue survives.
beforeEach(() => {
  (isFeatureEnabled as jest.Mock).mockReturnValue(true);
  // Phase 185 (185-05 CR-01): widgetTenantContext resolves the org from the
  // Widget row's identity-per-endpoint source (header / body / param /
  // session token) — seed the whitelist workspace org. clearAllMocks() keeps
  // implementations (mockClear semantics), so this survives all describes.
  // The synthetic X-Widget-Id header injection from 185-02 is UNMASKED: the
  // widget client only sends it on /chat/stream; every other chain below
  // resolves identity from body/param/session-token (the CR-01 regression
  // pins are the no-header probes in each describe).
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "org-widget-default",
  });
});

const mockWidget = {
  id: "widget-001",
  name: "Test Widget",
  welcomeMessage: "Hello!",
  fallbackMessage: "Sorry, I can't help with that.",
  position: "bottom-right",
  isActive: true,
  primaryColor: "#4c6ef5",
  botName: "AI Assistant",
  logoUrl: null,
  avatarUrl: null,
  createdBy: "admin-001",
  deletedAt: null,
  createdAt: new Date("2025-01-01"),
  updatedAt: new Date("2025-01-01"),
  workspaces: [{ workspaceId: "workspace-001" }],
  // Localization blobs + fallbackLocale (D-04, Phase 126) — exact values pinned
  // by the drift-guard describe block below.
  localizedTexts: { en: { welcomeMessage: "Hello!" } },
  suggestedQuestions: { en: ["What is X?"] },
  credits: { enabled: true, label: "Powered by", url: "https://example.com" },
  fallbackLocale: "en",
  // 260809-uxk T3: archiveId binding — null here (unbound); the config test
  // below asserts the null pass-through and a bound variant.
  archiveId: null,
};

// 260809-uxk T3: archive-bound widget variant for the config emission test.
const ARCHIVE_ID = "00000000-0000-4000-8000-0000000000aa";
const mockWidgetWithArchive = {
  ...mockWidget,
  archiveId: ARCHIVE_ID,
};

const mockMultiWsWidget = {
  ...mockWidget,
  id: "widget-002",
  workspaces: [
    { workspaceId: "workspace-001" },
    { workspaceId: "workspace-002" },
  ],
};

const mockSession = {
  id: "session-001",
  widgetId: "widget-001",
  sessionToken: "a".repeat(64),
  ipAddress: "127.0.0.1",
  messageCount: 5,
  conversationCount: 2,
  lastMessageAt: new Date("2025-06-01T12:00:00Z"),
  lastResetAt: new Date("2025-06-01T00:00:00Z"),
  createdAt: new Date("2025-06-01"),
  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h in future
};

// ─── Authentication ──────────────────────────────────────────────

describe("Internal Widget API - Authentication", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without API key", async () => {
    const res = await request(app).get("/api/internal/widget/widget-001/config");
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/missing api key/i);
  });
});

// ─── GET /:id/config ──────────────────────────────────────────────

describe("GET /api/internal/widget/:id/config", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns widget config when found", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("widget-001");
    expect(res.body.workspaceId).toBe("workspace-001");
    expect(res.body.name).toBe("Test Widget");
  });

  it("emits the parsed allowedOrigins (Phase 252): configured array, null, or [] for a malformed blob", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: '["https://Customer.Example/"]',
    });
    const configured = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");
    expect(configured.body.allowedOrigins).toEqual(["https://customer.example"]);

    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: null,
    });
    const unconfigured = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");
    expect(unconfigured.body.allowedOrigins).toBeNull();

    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: "{not json",
    });
    const malformed = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");
    expect(malformed.body.allowedOrigins).toEqual([]);
  });

  it("returns 404 when widget not found", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .get("/api/internal/widget/nonexistent/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
  });

  it("returns 404 when widget has no linked workspaces", async () => {
    const widgetNoWorkspaces = {
      ...mockWidget,
      workspaces: [],
    };
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(widgetNoWorkspaces);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/no linked workspaces/i);
  });
});

// ─── POST /session ────────────────────────────────────────────────

describe("POST /api/internal/widget/session", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("creates session with 256-bit hex token (64-char hex)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.widgetSession.create as jest.Mock).mockImplementation(({ data }: any) => ({
      id: "session-new",
      widgetId: data.widgetId,
      sessionToken: data.sessionToken,
      expiresAt: data.expiresAt,
    }));

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
    expect(res.body.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.widgetId).toBe("widget-001");
  });

  it("returns 400 when widgetId is missing", async () => {
    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({});

    expect(res.status).toBe(400);
  });

  // ─── CR-01 regression pin (185-05): session create WITHOUT the header ───
  // The widget client sends ONLY X-Api-Key here (identity rides body.widgetId).
  it("CR-01 pin: creates a session from body.widgetId WITHOUT the X-Widget-Id header (201)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (prisma.widgetSession.create as jest.Mock).mockImplementation(({ data }: any) => ({
      id: "session-new",
      widgetId: data.widgetId,
      sessionToken: data.sessionToken,
      expiresAt: data.expiresAt,
    }));

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
    expect(res.body.widgetId).toBe("widget-001");
    expect(res.body.sessionToken).toMatch(/^[0-9a-f]{64}$/);
  });

  // ─── CR-01 regression pin (185-05): session validate WITHOUT the header ───
  it("CR-01 pin: validates a session token WITHOUT the X-Widget-Id header (200 — the slot resolves the widget via the WidgetSession row)", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(mockSession);
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get(`/api/internal/widget/session/${mockSession.sessionToken}`)
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("session-001");
    // The slot's token arm resolved the session once + the handler re-read it.
    expect(prisma.widgetSession.findUnique).toHaveBeenCalled();
  });
});

// ─── X-Widget-Origin allowlist enforcement (quick 261117-fqz) ─────
//
// The widget service derives the visitor origin from the browser-set Referer
// and forwards it as X-Widget-Origin. widgetTenantContext is the single
// enforcement point, with a policy split (plan 02):
//  - session-creating / tenant-data routes DENY an undecidable origin or a
//    malformed allowlist for a restricted widget;
//  - the iframe DOCUMENT render path (GET /:id/config) stays permissive on an
//    undecidable origin or a malformed blob, because it creates no session and
//    serves no tenant data;
//  - null / blank / "[]" remain unrestricted everywhere.
describe("X-Widget-Origin allowlist enforcement", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const allowlistedWidget = {
    ...mockWidget,
    allowedOrigins: '["https://customer.example"]',
  };

  const mockSessionCreate = () =>
    (prisma.widgetSession.create as jest.Mock).mockImplementation(({ data }: any) => ({
      id: "session-new",
      widgetId: data.widgetId,
      sessionToken: data.sessionToken,
      expiresAt: data.expiresAt,
    }));

  it("admits a matching forwarded origin on session creation (201 + session row)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(allowlistedWidget);
    mockSessionCreate();

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://customer.example")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
    expect(prisma.widgetSession.create).toHaveBeenCalled();
  });

  it("denies a non-matching forwarded origin with 403 and creates no session", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(allowlistedWidget);

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://evil.example")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Origin not allowed" });
    expect(prisma.widgetSession.create).not.toHaveBeenCalled();
  });

  // SUPERSEDES plan 01's "admits a request with no forwarded origin (cannot
  // decide)": on a restricted widget the session path now denies it.
  it("DENIES a request with no forwarded origin on session creation (restricted widget, 403, no session)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(allowlistedWidget);

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Origin not allowed" });
    expect(prisma.widgetSession.create).not.toHaveBeenCalled();
  });

  it("still renders the config document with no forwarded origin (render policy stays permissive)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(allowlistedWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("widget-001");
  });

  it("admits a non-matching origin when allowedOrigins is null (unrestricted)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: null,
    });
    mockSessionCreate();

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://evil.example")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
  });

  it("admits a non-matching origin when allowedOrigins is an empty array (unconfigured)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: "[]",
    });
    mockSessionCreate();

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://evil.example")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
  });

  it("keeps the legacy empty array unrestricted even with no forwarded origin (201)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: "[]",
    });
    mockSessionCreate();

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
    expect(prisma.widgetSession.create).toHaveBeenCalled();
  });

  // SUPERSEDES plan 01's "admits a non-matching origin when the blob is
  // malformed": a corrupt blob denies on the session path instead of widening
  // access. Rendering remains available (the next test).
  it("DENIES on session creation when the allowlist blob is malformed (403, no session)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: "{not json",
    });

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Origin not allowed" });
    expect(prisma.widgetSession.create).not.toHaveBeenCalled();
  });

  it("still renders the config document when the allowlist blob is malformed (200)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: "{not json",
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("widget-001");
  });

  it("normalizes a stored trailing-slash entry so the canonical origin matches (201)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      allowedOrigins: '["https://customer.example/"]',
    });
    mockSessionCreate();

    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://customer.example")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(201);
  });

  it("denies a non-matching origin on the config route too (403 before the payload)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(allowlistedWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://evil.example");

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Origin not allowed" });
  });

  // Casing pin: Express routes case-insensitively by default (no
  // `case sensitive routing` in the app), so an uppercase path reaches the
  // same handler. The identity resolver must resolve it too, or the request
  // would run outside the tenant context and skip the origin check.
  it("resolves an UPPERCASE path and denies a non-matching origin (POST /SESSION → 403)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(allowlistedWidget);

    const res = await request(app)
      .post("/api/internal/widget/SESSION")
      .set("X-Api-Key", "sk-test-key")
      .set("X-Widget-Origin", "https://evil.example")
      .send({ widgetId: "widget-001", ipAddress: "127.0.0.1" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Origin not allowed" });
    expect(prisma.widgetSession.create).not.toHaveBeenCalled();
  });
});

// This describe re-mocks widget.findFirst per test, and `clearAllMocks()` uses
// mockClear semantics (implementations survive). Restore the unrestricted
// fixture so the following describes cannot inherit a restricted allowlist —
// a leak that used to be masked by the old all-permissive missing-header arm.
afterEach(() => {
  (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
});

// ─── GET /session/:token ──────────────────────────────────────────

describe("GET /api/internal/widget/session/:token", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns session data when valid", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(mockSession);

    const res = await request(app)
      .get(`/api/internal/widget/session/${mockSession.sessionToken}`)
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("session-001");
    expect(res.body.hourlyRemaining).toBe(15); // 20 - 5
    expect(res.body.dailyRemaining).toBe(3); // 5 - 2
  });

  it("returns 401 when session expired", async () => {
    const expiredSession = {
      ...mockSession,
      expiresAt: new Date("2020-01-01"), // in the past
    };
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(expiredSession);

    const res = await request(app)
      .get(`/api/internal/widget/session/${mockSession.sessionToken}`)
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/expired/i);
  });
});

// ─── PATCH /session/:token/increment ─────────────────────────────

describe("PATCH /api/internal/widget/session/:token/increment", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("increments messageCount", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(mockSession);
    (prisma.widgetSession.update as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 6,
    });

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    expect(res.status).toBe(200);
    expect(res.body.messageCount).toBe(6);
    expect(res.body.hourlyRemaining).toBe(14); // 20 - 6
  });

  it("returns 429 when message limit reached (>= 20)", async () => {
    const limitedSession = {
      ...mockSession,
      messageCount: 20,
    };
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(limitedSession);

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/limit/i);
  });

  it("returns 429 when conversation limit reached (>= 5)", async () => {
    const limitedSession = {
      ...mockSession,
      conversationCount: 5,
    };
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(limitedSession);

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "conversationCount" });

    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/limit/i);
  });

  it("returns 400 for invalid field", async () => {
    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "invalidField" });

    expect(res.status).toBe(400);
  });

  // ─── widget-limits-latch: the session caps follow the WIDGET'S OWN limits ──

  it("widget-limits-latch: UNLIMITED widget (both limits = 0) skips the message cap — counter 999 still increments", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 999,
    });
    (prisma.widget.findUnique as jest.Mock).mockResolvedValue({
      sessionLimitPerDay: 0,
      rateLimitPerMinute: 0,
    });
    (prisma.widgetSession.update as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 1000,
    });

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    expect(res.status).toBe(200);
    expect(res.body.messageCount).toBe(1000);
    // Unlimited → the remaining-budget fields are OMITTED (the widget-service
    // chat pre-check passes on undefined; the client shows no hint).
    expect("hourlyRemaining" in res.body).toBe(false);
    expect("dailyRemaining" in res.body).toBe(false);
  });

  it("widget-limits-latch: UNLIMITED via rateLimitPerMinute=0 ALONE (either-zero rule) skips the cap", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 999,
    });
    (prisma.widget.findUnique as jest.Mock).mockResolvedValue({
      sessionLimitPerDay: null,
      rateLimitPerMinute: 0,
    });
    (prisma.widgetSession.update as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 1000,
    });

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    expect(res.status).toBe(200);
  });

  it("widget-limits-latch: CONFIGURED sessionLimitPerDay governs the message cap (50/day → passes at 49, blocks at 50)", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 49,
    });
    (prisma.widget.findUnique as jest.Mock).mockResolvedValue({
      sessionLimitPerDay: 50,
      rateLimitPerMinute: 30,
    });
    (prisma.widgetSession.update as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 50,
    });

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    // The OLD hardcoded 20 cap 429'd here (49 >= 20); the configured budget wins.
    expect(res.status).toBe(200);
    expect(res.body.messageCount).toBe(50);
    expect(res.body.hourlyRemaining).toBe(0); // 50 - 50
  });

  it("widget-limits-latch: CONFIGURED cap still enforces at the configured threshold (limit 3 → 429 at 3)", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 3,
    });
    (prisma.widget.findUnique as jest.Mock).mockResolvedValue({
      sessionLimitPerDay: 3,
      rateLimitPerMinute: 30,
    });

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/limit/i);
  });

  it("widget-limits-latch: NULL-config widget keeps the 151-02 default caps (25 messages → 429)", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue({
      ...mockSession,
      messageCount: 25,
    });
    // NO widget.findUnique mock → undefined row → null-config default posture.

    const res = await request(app)
      .patch(`/api/internal/widget/session/${mockSession.sessionToken}/increment`)
      .set("X-Api-Key", "sk-test-key")
      .send({ field: "messageCount" });

    expect(res.status).toBe(429);
    expect(prisma.widget.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ select: { sessionLimitPerDay: true, rateLimitPerMinute: true } }),
    );
  });

  it("widget-limits-latch: session STATUS read omits the remaining fields for an unlimited widget", async () => {
    (prisma.widgetSession.findUnique as jest.Mock).mockResolvedValue(mockSession);
    (prisma.widget.findUnique as jest.Mock).mockResolvedValue({
      sessionLimitPerDay: 0,
      rateLimitPerMinute: 0,
    });

    const res = await request(app)
      .get(`/api/internal/widget/session/${mockSession.sessionToken}`)
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect("hourlyRemaining" in res.body).toBe(false);
    expect("dailyRemaining" in res.body).toBe(false);
  });
});

// ─── Extended GET /:id/config (workspaceIds) ──────────────────────

describe("GET /api/internal/widget/:id/config - extended with workspaceIds", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns workspaceIds array with all linked workspace IDs", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockMultiWsWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-002/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.workspaceIds).toEqual(["workspace-001", "workspace-002"]);
  });

  it("returns workspaceId (first workspace) for backward compat", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockMultiWsWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-002/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.workspaceId).toBe("workspace-001");
  });

  it("returns workspaceIds with single workspace", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.workspaceIds).toEqual(["workspace-001"]);
    expect(res.body.workspaceId).toBe("workspace-001");
  });

  // ─── CR-01 regression pin (185-05): config WITHOUT the X-Widget-Id header ───
  // The real widget client sends ONLY X-Api-Key on this call (identity rides
  // the path param) — this probe would have caught the 185-02 harness mask.
  it("CR-01 pin: resolves the widget from the path param WITHOUT the X-Widget-Id header (200, single resolution)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("widget-001");
    // The slot resolved the row via the path param — one findFirst total
    // (the slot's resolution; the handler consumed the stashed row, WR-05).
    expect(prisma.widget.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.widget.findFirst).toHaveBeenCalledWith({
      where: { id: "widget-001", deletedAt: null, isActive: true },
      include: { workspaces: { select: { workspaceId: true } } },
    });
  });

  it("returns 404 when widget has no linked workspaces (empty workspaceIds)", async () => {
    const widgetNoWorkspaces = {
      ...mockWidget,
      workspaces: [],
    };
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(widgetNoWorkspaces);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/no linked workspaces/i);
  });
});

// ─── GET /:id/config - raw localization blobs (D-01, Phase 126) ────────

describe("GET /api/internal/widget/:id/config - raw localization blobs (D-01, Phase 126)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("emits the four new raw fields with exact values", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.localizedTexts).toEqual({ en: { welcomeMessage: "Hello!" } });
    expect(res.body.suggestedQuestions).toEqual({ en: ["What is X?"] });
    expect(res.body.credits).toEqual({ enabled: true, label: "Powered by", url: "https://example.com" });
    expect(res.body.fallbackLocale).toBe("en");
  });

  it("passes null blobs through as null (not omitted)", async () => {
    // Explicit nulls are mandatory — omitting the fields would produce
    // undefined and res.json would DROP the keys (RESEARCH Common Pitfall 1).
    const widgetNullBlobs = { ...mockWidget, localizedTexts: null, suggestedQuestions: null, credits: null };
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(widgetNullBlobs);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.localizedTexts).toBeNull();
    expect(res.body.suggestedQuestions).toBeNull();
    expect(res.body.credits).toBeNull();
  });

  it("defaults fallbackLocale to en when DB value is null", async () => {
    const widgetNoLocale = { ...mockWidget, fallbackLocale: null };
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(widgetNoLocale);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.fallbackLocale).toBe("en");
  });

  it("emits whiteLabel false with the license mock (D-03, CRD-02)", async () => {
    // The config response must carry the license-derived flag, never
    // client-supplied. 151-02 (Task 7): the router gate checks
    // widget_enabled — keep THAT flag on (or the request 402s) while
    // white_label is off, exactly mirroring a real license payload.
    (isFeatureEnabled as jest.Mock).mockImplementation(
      (flag: string) => flag === "widget_enabled",
    );
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.whiteLabel).toBe(false);
  });

  it("emits whiteLabel true when the white_label license feature is enabled (D-03, CRD-02)", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValueOnce(true);
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.whiteLabel).toBe(true);
  });

  // 260809-uxk T3 — archiveId config emission: the widget config API carries
  // the archive binding (null when unbound) so the widget client knows the
  // bound archive for chat; the value is server-derived from the DB row.
  it("emits archiveId from the widget row when bound (260809-uxk)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithArchive);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.archiveId).toBe(ARCHIVE_ID);
  });

  it("emits archiveId null when the widget is unbound (260809-uxk)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    // Explicit null (not omitted) — mirrors the other nullable pass-throughs
    expect(res.body.archiveId).toBeNull();
  });
});

// ─── GET /:id/config - license-driven creditsVisible (RBAC-06 / D-07) ──

describe("GET /api/internal/widget/:id/config - license-driven creditsVisible (RBAC-06 / D-07)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("Community (white_label off): creditsVisible stays true even when credits.enabled is false", async () => {
    (isFeatureEnabled as jest.Mock).mockImplementation(
      (flag: string) => flag === "widget_enabled",
    );
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      credits: { enabled: false, label: "", url: "" },
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.whiteLabel).toBe(false);
    expect(res.body.creditsVisible).toBe(true);
  });

  it("Enterprise (white_label on) + credits.enabled false: creditsVisible is false", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      credits: { enabled: false, label: "", url: "" },
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.whiteLabel).toBe(true);
    expect(res.body.creditsVisible).toBe(false);
  });

  it("Enterprise (white_label on) + credits.enabled true: creditsVisible is true", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.whiteLabel).toBe(true);
    expect(res.body.creditsVisible).toBe(true);
  });

  it("Enterprise (white_label on) + credits null: creditsVisible is true", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      credits: null,
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.whiteLabel).toBe(true);
    expect(res.body.creditsVisible).toBe(true);
  });
});

// ─── POST /search ─────────────────────────────────────────────────

describe("POST /api/internal/widget/search", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Phase 278 (D-11): widget search resolves the owner principal and the
    // workspace-bound visible-document allowlist. Default seed: resolvable
    // owner + one visible workspace document.
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      organizationId: "org-widget-default",
    });
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      userId: "widget-org-owner",
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "widget-org-owner",
      roles: [],
      permissionOverrides: [],
    });
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.document.findMany as jest.Mock).mockResolvedValue([{ id: "doc-allowed" }]);
  });

  it("returns search results for widget linked to single workspace", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      workspaces: [{ workspaceId: "workspace-001" }],
    });
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([
      {
        chunkId: "chunk-1",
        documentId: "doc-1",
        documentName: "Test Doc",
        chunkText: "Test content",
        score: 0.05,
        source: "both",
        metadata: { sourceWorkspaceId: "workspace-001" },
      },
    ]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].chunkId).toBe("chunk-1");
    // Phase 93-02: the wrapper handles single-vs-multi branching internally.
    // The caller passes the full workspaceIds array; the wrapper decides.
    expect(hybridSearchWithRerank).toHaveBeenCalledWith("test query", ["workspace-001"], 10, {
      documentIds: ["doc-allowed"],
    });
  });

  it("returns search results for widget linked to multiple workspaces", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockMultiWsWidget);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([
      {
        chunkId: "chunk-1",
        documentId: "doc-1",
        documentName: "Test Doc",
        chunkText: "Test content",
        score: 0.05,
        source: "both",
        metadata: { sourceWorkspaceId: "workspace-001" },
      },
    ]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
    // Phase 93-02: the wrapper handles single-vs-multi branching internally.
    expect(hybridSearchWithRerank).toHaveBeenCalledWith(
      "test query",
      ["workspace-001", "workspace-002"],
      10,
      { documentIds: ["doc-allowed"] }
    );
  });

  it("returns 400 when query is missing", async () => {
    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid/i);
  });

  it("returns 400 when widgetId is missing", async () => {
    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid/i);
  });

  it("returns 404 for a widget with no linked workspaces (Phase 185: the tenant slot fail-closes an org-less widget — byte-identical shape to the old handler check)", async () => {
    const widgetNoWorkspaces = {
      ...mockWidget,
      workspaces: [],
    };
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(widgetNoWorkspaces);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    // Phase 185: the widget row has NO whitelisted workspace → the tenant
    // slot cannot resolve an org (D-08: org per principal, never null) and
    // fail-closes with the SAME 404 shape the handler used to return.
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Widget has no linked workspaces");
    expect(hybridSearchWithRerank).not.toHaveBeenCalled();
  });

  it("returns 404 for non-existent widgetId", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
  });

  it("resolves workspaceIds ONLY from the widget's DB whitelist (IDOR prevention)", async () => {
    // Widget A is linked to workspace-001 and workspace-002
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockMultiWsWidget);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
        // Client tries to send workspaceIds but server ignores them
        workspaceIds: ["workspace-003", "workspace-004"],
      });

    expect(res.status).toBe(200);
    // Server should use widget's DB workspaces, NOT client-provided ones
    expect(hybridSearchWithRerank).toHaveBeenCalledWith(
      "test query",
      ["workspace-001", "workspace-002"], // DB-resolved, not client-provided
      10,
      { documentIds: ["doc-allowed"] }
    );
  });

  // 131-07 (G-131-19): the bound archive participates in the widget pre-search.
  // The archive pseudo-workspace ("archive:<id>") joins the workspace whitelist
  // — server-side resolution from the DB row keeps the archive out of client
  // control (T-131-17, same IDOR pattern as the workspace whitelist).
  it("appends the bound archive pseudo-workspace to the pre-search (G-131-19)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithArchive);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(200);
    expect(hybridSearchWithRerank).toHaveBeenCalledWith(
      "test query",
      ["workspace-001", `archive:${ARCHIVE_ID}`],
      10,
      { documentIds: ["doc-allowed"] }
    );
  });

  it("keeps the exact current call when the widget has no bound archive (null archiveId)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(200);
    expect(hybridSearchWithRerank).toHaveBeenCalledWith("test query", ["workspace-001"], 10, {
      documentIds: ["doc-allowed"],
    });
  });

  // ─── CR-01 regression pin (185-05): search WITHOUT the X-Widget-Id header ───
  // The widget client sends ONLY X-Api-Key here (body.widgetId IS the
  // identity source — the slot asserts nothing extra per the WR-05 note).
  it("CR-01 pin: searches from body.widgetId WITHOUT the X-Widget-Id header (200)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([
      { chunkId: "chunk-1", documentId: "doc-1", documentName: "Test Doc", chunkText: "text", score: 0.9, source: "both", metadata: {} },
    ]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(hybridSearchWithRerank).toHaveBeenCalledWith("test query", ["workspace-001"], 10, {
      documentIds: ["doc-allowed"],
    });
  });

  // 131-07 (G-131-19) Test 2b — SUPERSEDED by Phase 185 (D-08): an
  // archive-only widget (ZERO whitelisted workspaces) has no
  // WidgetWorkspace → Workspace chain to resolve an org from. The tenant
  // slot fail-closes with the byte-identical 404 BEFORE the handler —
  // "org per principal, never null" outranks the archive-only search arm.
  // The archive-only search behavior is deferred with the Parte-II
  // multi-org whitelist union scoping (185-CONTEXT.md deferred list).
  it("returns 404 for an archive-only widget (zero linked workspaces) — Phase 185 fail-closed (supersedes the G-131-19 archive-only arm)", async () => {
    const archiveOnlyWidget = {
      ...mockWidgetWithArchive,
      workspaces: [],
    };
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(archiveOnlyWidget);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({
        query: "test query",
        widgetId: "550e8400-e29b-41d4-a716-446655440000",
      });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Widget has no linked workspaces");
    expect(hybridSearchWithRerank).not.toHaveBeenCalled();
  });

  // ─── Phase 278 (D-11): document ACL retrieval as the resolved owner principal ───

  it("anonymous/unresolvable principal yields only workspace-mode documents", async () => {
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined as any) as unknown as jest.Mock;
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation(() => undefined as any) as unknown as jest.Mock;
    try {
      (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
      // Principals unresolvable → ctx = null (anonymous workspace-mode only).
      (prisma.workspace.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) =>
        Promise.resolve(
          where?.aclMode?.not === "roles"
            ? [{ id: "ws-mode-doc" }]
            : [{ id: "roles-mode-doc" }],
        ),
      );
      (hybridSearchWithRerank as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .post("/api/internal/widget/search")
        .set("X-Api-Key", "sk-test-key")
        .send({ query: "test query", widgetId: "550e8400-e29b-41d4-a716-446655440000" });

      expect(res.status).toBe(200);
      const findArg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
      expect(findArg.where).toEqual({
        workspaceId: "workspace-001",
        deletedAt: null,
        aclMode: { not: "roles" },
      });
      expect(hybridSearchWithRerank).toHaveBeenCalledWith("test query", ["workspace-001"], 10, {
        documentIds: ["ws-mode-doc"],
      });
      expect(debugSpy).toHaveBeenCalledWith("Retrieval ACL decision", {
        surface: "widget_search",
        actorId: "anonymous",
        workspaceId: "workspace-001",
        allowedDocumentCount: 1,
        reason: "anonymous_workspace_only",
      });
      expect(warnSpy).toHaveBeenCalledWith("Retrieval ACL decision", {
        surface: "widget_search",
        actorId: "anonymous",
        workspaceId: "workspace-001",
        allowedDocumentCount: 0,
        reason: "resolution_error",
      });
    } finally {
      warnSpy.mockRestore();
      debugSpy.mockRestore();
    }
  });

  it("resolved owner principal sees roles-mode documents allowed to them and none denied", async () => {
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation(() => undefined as any) as unknown as jest.Mock;
    try {
      (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
      (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
        organizationId: "org-widget-default",
        project: { createdBy: "owner-1" },
      });
      (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ userId: "owner-1" });
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: "owner-1",
        roles: [],
        permissionOverrides: [],
      });
      (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) =>
        // Simulate the DB predicate returning workspace-mode + the roles-mode
        // document allowed to the owner, never the denied roles-mode document.
        Promise.resolve(
          where?.OR
            ? [{ id: "ws-mode-doc" }, { id: "roles-allowed-doc" }]
            : [{ id: "roles-denied-doc" }],
        ),
      );
      (hybridSearchWithRerank as jest.Mock).mockResolvedValue([
        {
          chunkId: "c1",
          documentId: "roles-allowed-doc",
          documentName: "Allowed",
          chunkText: "ok",
          score: 0.9,
          source: "both",
          metadata: { sourceWorkspaceId: "workspace-001" },
        },
      ]);

      const res = await request(app)
        .post("/api/internal/widget/search")
        .set("X-Api-Key", "sk-test-key")
        .send({ query: "test query", widgetId: "550e8400-e29b-41d4-a716-446655440000" });

      expect(res.status).toBe(200);
      const findArg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
      expect(findArg.where.workspaceId).toBe("workspace-001");
      expect(findArg.where.deletedAt).toBeNull();
      // Precedence-aware ACL arms are composed for the resolved owner.
      expect(findArg.where.OR[0]).toEqual({ aclMode: { not: "roles" } });
      const arms = findArg.where.OR[2].AND[1].OR as any[];
      expect(arms[0].workspace.OR[0].accessGrants.some.userId).toBe("owner-1");
      expect(arms[1].workspace.OR[0].accessGrants.some.userId).toBe("owner-1");
      expect(arms[2].workspace.accessGrants.some.userId).toBe("owner-1");

      expect(hybridSearchWithRerank).toHaveBeenCalledWith("test query", ["workspace-001"], 10, {
        documentIds: ["ws-mode-doc", "roles-allowed-doc"],
      });
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0].documentId).toBe("roles-allowed-doc");
      expect(debugSpy).toHaveBeenCalledWith("Retrieval ACL decision", {
        surface: "widget_search",
        actorId: "owner-1",
        workspaceId: "workspace-001",
        allowedDocumentCount: 2,
        reason: "workspace_bound",
      });
    } finally {
      debugSpy.mockRestore();
    }
  });

  it("archive:<id> leg still searches while the workspace leg is ACL-filtered", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidgetWithArchive);
    (hybridSearchWithRerank as jest.Mock).mockResolvedValue([
      {
        chunkId: "arch-1",
        documentId: "arch-page-1",
        documentName: "Archive Page",
        chunkText: "archive content",
        score: 0.8,
        source: "archive",
        metadata: { sourceWorkspaceId: `archive:${ARCHIVE_ID}` },
      },
    ]);

    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({ query: "test query", widgetId: "550e8400-e29b-41d4-a716-446655440000" });

    expect(res.status).toBe(200);
    expect(hybridSearchWithRerank).toHaveBeenCalledWith(
      "test query",
      ["workspace-001", `archive:${ARCHIVE_ID}`],
      10,
      { documentIds: ["doc-allowed"] },
    );
    // Document allowlist resolution only queries the real workspace.
    const queriedWorkspaces = (prisma.document.findMany as jest.Mock).mock.calls.map(
      ([arg]: any[]) => arg?.where?.workspaceId ?? arg?.where?.AND?.[0]?.workspaceId,
    );
    expect(queriedWorkspaces).toEqual(["workspace-001"]);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].documentId).toBe("arch-page-1");
  });

  it("resolveRetrievalDocumentIds failure yields an empty workspace allowlist and logs resolution_error (no content fields)", async () => {
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined as any) as unknown as jest.Mock;
    try {
      (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
      (prisma.document.findMany as jest.Mock).mockRejectedValue(new Error("db down"));
      (hybridSearchWithRerank as jest.Mock).mockResolvedValue([]);

      const res = await request(app)
        .post("/api/internal/widget/search")
        .set("X-Api-Key", "sk-test-key")
        .send({ query: "test query", widgetId: "550e8400-e29b-41d4-a716-446655440000" });

      expect(res.status).toBe(200);
      expect(hybridSearchWithRerank).toHaveBeenCalledWith("test query", ["workspace-001"], 10, {
        documentIds: [],
      });
      const decision = warnSpy.mock.calls.find(([msg]) => msg === "Retrieval ACL decision");
      expect(decision).toBeDefined();
      expect(decision![1]).toEqual({
        surface: "widget_search",
        actorId: "widget-org-owner",
        workspaceId: "workspace-001",
        allowedDocumentCount: 0,
        reason: "resolution_error",
      });
      expect(Object.keys(decision![1] as Record<string, unknown>).sort()).toEqual([
        "actorId",
        "allowedDocumentCount",
        "reason",
        "surface",
        "workspaceId",
      ]);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// ─── CR-01 (185-05): lead submit WITHOUT the X-Widget-Id header ─────────────
describe("POST /api/internal/widget/lead — CR-01 identity-per-endpoint (no header)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("CR-01 pin: submits a lead from body.widgetId WITHOUT the X-Widget-Id header (201)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, leadCaptureEnabled: true });
    (prisma.widgetLead.create as jest.Mock).mockResolvedValue({
      id: "lead-1",
      email: "lead@example.com",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });

    const res = await request(app)
      .post("/api/internal/widget/lead")
      .set("X-Api-Key", "sk-test-key")
      .send({
        widgetId: "widget-001",
        email: "lead@example.com",
        privacyConsented: true,
        transcript: [{ role: "user", content: "hi" }],
      });

    expect(res.status).toBe(201);
    expect(res.body.id).toBe("lead-1");
    // The slot resolved the widget row from body.widgetId (single resolution;
    // the handler consumed the stash — WR-05).
    expect(prisma.widget.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.widgetLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ widgetId: "widget-001" }),
    });
  });

  it("still 403s when leadCaptureEnabled is false (byte-identical shape)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, leadCaptureEnabled: false });

    const res = await request(app)
      .post("/api/internal/widget/lead")
      .set("X-Api-Key", "sk-test-key")
      .send({
        widgetId: "widget-001",
        email: "lead@example.com",
        privacyConsented: true,
        transcript: [{ role: "user", content: "hi" }],
      });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/lead capture is not enabled/i);
  });
});

// ─── 151-02 (Task 7): Community tier disables the widget runtime ─────────────

describe("Internal Widget API — Community tier (widget_enabled=false, 151-02 Task 7)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // The default beforeEach above flips isFeatureEnabled(true) — Community
    // tests explicitly flip it OFF (the mock default is false; this makes the
    // intent explicit and immune to the global default changing).
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
  });

  it("GET /config → 402 { error, feature: widget_enabled, tier: community }", async () => {
    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(402);
    expect(res.body.error).toBe("This feature requires an Enterprise license");
    expect(res.body.feature).toBe("widget_enabled");
    expect(res.body.tier).toBe("community");
    // The route handler must NOT run (no DB lookup in Community).
    expect(prisma.widget.findFirst).not.toHaveBeenCalled();
  });

  it("POST /session → 402 (Community) — the runtime widget cannot mint sessions", async () => {
    const res = await request(app)
      .post("/api/internal/widget/session")
      .set("X-Api-Key", "sk-test-key")
      .send({ widgetId: "widget-001" });

    expect(res.status).toBe(402);
    expect(res.body.feature).toBe("widget_enabled");
    expect(res.body.tier).toBe("community");
    expect(prisma.widgetSession.create).not.toHaveBeenCalled();
  });

  it("POST /chat/stream → 402 (Community) — no SSE, no agent work", async () => {
    const res = await request(app)
      .post("/api/internal/widget/chat/stream")
      .set("X-Api-Key", "sk-test-key")
      .send({ message: "hello", widgetId: "widget-001" });

    expect(res.status).toBe(402);
    expect(res.body.feature).toBe("widget_enabled");
    expect(res.body.tier).toBe("community");
  });

  it("POST /search → 402 (Community)", async () => {
    const res = await request(app)
      .post("/api/internal/widget/search")
      .set("X-Api-Key", "sk-test-key")
      .send({ query: "test", widgetId: "widget-001" });

    expect(res.status).toBe(402);
    expect(res.body.feature).toBe("widget_enabled");
    expect(hybridSearchWithRerank).not.toHaveBeenCalled();
  });

  it("with the flag enabled → normal behavior is restored (GET /config 200)", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(true);
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("widget-001");
  });

  it("auth still precedes the license gate — no API key → 401, not 402", async () => {
    const res = await request(app)
      .get("/api/internal/widget/widget-001/config");

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/missing api key/i);
  });
});
// ─── 260917-mz6: contact options + lead timing on the config GET ─────

describe("GET /api/internal/widget/:id/config — 260917-mz6 contact + timing fields", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns the three runtime fields (contactConfig passthrough, timing default 'end' when column at default, null timeout)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    // Null passthrough — the Widget row never set contactConfig.
    expect(res.body.contactConfig).toBeNull();
    // The column default ("end") reads back as "end" (pre-feature behavior).
    expect(res.body.leadCaptureTiming).toBe("end");
    expect(res.body.leadCaptureTimeoutSeconds).toBeNull();
  });

  it("passes through configured contactConfig + timing + timeout from the DB row", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      contactConfig: { formUrl: "https://example.com/contact", email: "owner@example.com" },
      leadCaptureTiming: "timeout",
      leadCaptureTimeoutSeconds: 60,
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.contactConfig).toEqual({ formUrl: "https://example.com/contact", email: "owner@example.com" });
    expect(res.body.leadCaptureTiming).toBe("timeout");
    expect(res.body.leadCaptureTimeoutSeconds).toBe(60);
  });

  it("never echoes systemPrompt into the config response (T-Q02 — server-side only)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      systemPrompt: "SECRET PROMPT",
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("systemPrompt");
  });
});

// ─── 260917-qoh: privacyUrl + lead privacy consent ──────────────────────

describe("GET /api/internal/widget/:id/config — 260917-qoh privacyUrl", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("passes a null privacyUrl through as null (not configured)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, privacyUrl: null });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.privacyUrl).toBeNull();
  });

  it("passes a configured privacyUrl through from the DB row (never client-derived)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      privacyUrl: "https://example.com/privacy",
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.privacyUrl).toBe("https://example.com/privacy");
  });
});

describe("POST /api/internal/widget/lead — 260917-qoh privacy consent", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("persists the lead with privacyConsented true and a privacyConsentAt timestamp when the flag is true", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, leadCaptureEnabled: true });
    (prisma.widgetLead.create as jest.Mock).mockResolvedValue({
      id: "lead-2",
      email: "consenting@example.com",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });

    const res = await request(app)
      .post("/api/internal/widget/lead")
      .set("X-Api-Key", "sk-test-key")
      .send({
        widgetId: "widget-001",
        email: "consenting@example.com",
        privacyConsented: true,
        transcript: [{ role: "user", content: "hi" }],
      });

    expect(res.status).toBe(201);
    expect(prisma.widgetLead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        widgetId: "widget-001",
        privacyConsented: true,
        privacyConsentAt: expect.any(Date),
      }),
    });
  });

  it("fails closed with 400 when privacyConsented is missing", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, leadCaptureEnabled: true });

    const res = await request(app)
      .post("/api/internal/widget/lead")
      .set("X-Api-Key", "sk-test-key")
      .send({
        widgetId: "widget-001",
        email: "no-consent@example.com",
        transcript: [{ role: "user", content: "hi" }],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid request body/i);
    expect(prisma.widgetLead.create).not.toHaveBeenCalled();
  });

  it("fails closed with 400 when privacyConsented is false (a tampered value cannot create a lead)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidget, leadCaptureEnabled: true });

    const res = await request(app)
      .post("/api/internal/widget/lead")
      .set("X-Api-Key", "sk-test-key")
      .send({
        widgetId: "widget-001",
        email: "tampered@example.com",
        privacyConsented: false,
        transcript: [{ role: "user", content: "hi" }],
      });

    expect(res.status).toBe(400);
    expect(prisma.widgetLead.create).not.toHaveBeenCalled();
  });
});

// ─── Quick 261020-x8b: workspace-keyed embed fallback ──────────────────────
// The pre-CRUD embed page pasted data-widget-id="<workspaceId>" snippets for
// years: a genuine workspace id resolves to the oldest ACTIVE widget bound to
// it (config + chat + session + search + lead all ride the stash).
describe("261020-x8b — workspace→widget fallback resolution", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("resolves a workspace id to the OLDEST bound ACTIVE widget (fallback arm)", async () => {
    const boundWidget = {
      ...mockWidget,
      id: "widget-bound-1",
      workspaces: [{ workspaceId: "ws-keyed" }],
      createdAt: new Date("2026-01-01T00:00:00Z"),
    };
    (prisma.widget.findFirst as jest.Mock)
      .mockResolvedValueOnce(null) // the widget-id arm misses
      .mockResolvedValueOnce(boundWidget); // the re-fetch of the bound widget
    (prisma.widgetWorkspace.findMany as jest.Mock).mockResolvedValue([
      { widget: { id: "widget-bound-1", createdAt: new Date("2026-01-01T00:00:00Z") } },
      { widget: { id: "widget-bound-2", createdAt: new Date("2026-02-01T00:00:00Z") } },
    ]);

    const res = await request(app)
      .get("/api/internal/widget/ws-keyed/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.id).toBe("widget-bound-1");
    // The fallback probe queried the BOUND set through the join table.
    expect(prisma.widgetWorkspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws-keyed" } }),
    );
  });

  it("falls back to 404 when the id matches neither a widget nor a bound workspace (honest arm)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.widgetWorkspace.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .get("/api/internal/widget/neither-key/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(404);
    // The HONEST arm message (the catch-all "Not found" would be a TypeError
    // signature — this pin keeps the fallback total).
    expect(res.body.error).toMatch(/Widget not found or inactive/i);
  });
});

// ─── Quick 261020-v7b (BOOKING-TIMING): the config passthrough ─────────────
describe("261020-v7b — bookingShowMode passthrough", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it("the config payload carries the stored mode; absent → null (client defaults inline)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      bookingShowMode: "question",
    });

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.bookingShowMode).toBe("question");
  });

  it("a widget without the column set → null in the payload (client maps inline)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);
    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");
    expect(res.body.bookingShowMode).toBeNull();
  });
});

// ─── Quick 261116-prz — the chat-memory pair in the config payload ──────────
describe("261116-prz — chat-memory pair defaults and passthrough", () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it("a stale fixture carrying neither column resolves to days/1 (the D-04 24h default)", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(mockWidget);

    const res = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(res.status).toBe(200);
    expect(res.body.chatMemoryMode).toBe("days");
    expect(res.body.chatMemoryValue).toBe(1);
  });

  it("a configured pair passes through verbatim: hours/12 and never/null", async () => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      chatMemoryMode: "hours",
      chatMemoryValue: 12,
    });
    const hours = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(hours.status).toBe(200);
    expect(hours.body.chatMemoryMode).toBe("hours");
    expect(hours.body.chatMemoryValue).toBe(12);

    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
      ...mockWidget,
      chatMemoryMode: "never",
      chatMemoryValue: null,
    });
    const never = await request(app)
      .get("/api/internal/widget/widget-001/config")
      .set("X-Api-Key", "sk-test-key");

    expect(never.status).toBe(200);
    expect(never.body.chatMemoryMode).toBe("never");
    expect(never.body.chatMemoryValue).toBeNull();
  });
});
