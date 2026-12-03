// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 212 (WIDGET-05/06) — htmlSnippets admin CRUD + org scoping + PUT gate
 * + embed-payload resolution tests. Postgres-free: prisma mocked per the
 * existing server-test mock layer (connectorsRoutes.test.ts scaffolding).
 *
 * The sanitizer service is mocked here with DETERMINISTIC fakes — the route
 * pins need "string → known string" seams, not real DOM behavior; the REAL
 * sanitization is the htmlSanitizeService.test.ts matrix's job.
 */
// @ts-nocheck
import "./helpers/setupEnv";

jest.mock("uuid", () => ({
  v4: jest.fn(() => "550e8400-e29b-41d4-a716-446655440000"),
  validate: jest.fn(() => true),
}));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  const mock = createMockPrisma();
  // Phase 212 delegates: the snippet library + the widget lane consumers.
  (mock.prisma as any).htmlSnippet = {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  (mock.prisma as any).widget = {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  };
  (mock.prisma as any).workspace = {
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
  };
  (mock.prisma as any).organizationMember = {
    findFirst: jest.fn(),
  };
  (mock.prisma as any).widgetSession = {
    findUnique: jest.fn(),
  };
  return { __esModule: true, default: mock.prisma, withSoftDelete: (w: unknown) => w };
});

// Phase 212 (WIDGET-05/06): the route tests pin the ORCHESTRATION (write-time
// strip, org scoping, payload resolution) against deterministic sanitizer
// fakes — the REAL DOM behavior is the htmlSanitizeService matrix's job.
jest.mock("../services/htmlSanitizeService", () => ({
  sanitizeFreeWidgetHtml: jest.fn((html: string) =>
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/\son\w+="[^"]*"/gi, "")
  ),
  sanitizeApprovedWidgetHtml: jest.fn((html: string) => String(html)),
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

// requireFeature("widget_enabled") must PASS for the embed config route —
// a mutable flag the suite flips per describe.
let mockWidgetEnabled = true;
jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn((feature: string) => (feature === "widget_enabled" ? mockWidgetEnabled : false)),
  getFeatureLimit: jest.fn(() => 1),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(() => Promise.resolve()) }));

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const payload = JSON.parse(Buffer.from(authHeader.slice(7).split(".")[1], "base64").toString());
    req.userId = payload.userId;
    req.user = {
      id: req.userId,
      roles: [{
        role: {
          name: req.userId === "admin-001" ? "admin" : "user",
          permissions: req.userId === "admin-001"
            ? [{ permissionName: "admin:settings" }]
            : [{ permissionName: "workspace:read" }],
        },
      }],
    };
    next();
  },
  apiKeyMiddleware: (req: any, res: any, next: any) => next(),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { sanitizeFreeWidgetHtml, sanitizeApprovedWidgetHtml } from "../services/htmlSanitizeService";

const app = createApp();

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}
function userAuth() {
  return { Authorization: `Bearer ${generateTestToken("user-001")}` };
}

const ORG = "org-default";
const SNIPPET_ID = "550e8400-e29b-41d4-a716-446655440011";
const OTHER_ORG_SNIPPET_ID = "550e8400-e29b-41d4-a716-446655440012";
const WIDGET_ID = "550e8400-e29b-41d4-a716-446655440020";
const WORKSPACE_ID = "550e8400-e29b-41d4-a716-446655440010";

const mockSnippetRow = {
  id: SNIPPET_ID,
  organizationId: ORG,
  name: "Booking embed",
  html: "<iframe src=\"https://booking.example.com/embed\"></iframe>",
  createdBy: "admin-001",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

const otherOrgSnippetRow = {
  ...mockSnippetRow,
  id: OTHER_ORG_SNIPPET_ID,
  organizationId: "org-other",
};

const mockWidgetRow = {
  id: WIDGET_ID,
  organizationId: ORG,
  name: "Test Widget",
  contactHtml: null,
  snippetId: null,
  contactConfig: null,
  privacyUrl: null,
  isActive: true,
  deletedAt: null,
  leadCaptureEnabled: true,
  archiveId: null,
  responseProviderId: null,
  responseModel: null,
  systemPrompt: null,
  leadCaptureTiming: "end",
  leadCaptureTimeoutSeconds: null,
  workspaces: [{ workspaceId: "550e8400-e29b-41d4-a716-446655440010" }],
  credits: null,
  localizedTexts: null,
};

function stubOrgMembership(org: string) {
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: org,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWidgetEnabled = true;
  stubOrgMembership(ORG);
});

// ─── Admin-only CRUD (SC-6 "Area admin") ─────────────────────────────

describe("POST /api/html-snippets", () => {
  it("admin creates a snippet — html stored through the APPROVED profile (store clean)", async () => {
    (prisma.htmlSnippet.create as jest.Mock).mockResolvedValue({
      ...mockSnippetRow,
      html: sanitizeApprovedWidgetHtml(mockSnippetRow.html),
    });
    const res = await request(createApp())
      .post("/api/html-snippets")
      .set(adminAuth())
      .send({ name: "Booking embed", html: "<script>alert(1)</script>" });
    expect(res.status).toBe(201);
    expect(prisma.htmlSnippet.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: ORG,
        name: "Booking embed",
        html: sanitizeApprovedWidgetHtml("<script>alert(1)</script>"),
        createdBy: "admin-001",
      }),
    });
  });

  it("lead-granted/non-admin caller → 403 (requireAdmin — the resolver does NOT extend here)", async () => {
    const res = await request(createApp())
      .post("/api/html-snippets")
      .set(userAuth())
      .send({ name: "x", html: "<p>y</p>" });
    expect(res.status).toBe(403);
  });

  it("rejects oversized bodies (name >100 / html >20000) with 400", async () => {
    const res = await request(createApp())
      .post("/api/html-snippets")
      .set(adminAuth())
      .send({ name: "y".repeat(101), html: "x".repeat(20001) });
    expect(res.status).toBe(400);
  });
});

describe("GET /api/html-snippets", () => {
  it("admin lists org-scoped snippets only", async () => {
    (prisma.htmlSnippet.findMany as jest.Mock).mockResolvedValue([mockSnippetRow]);
    const res = await request(createApp()).get("/api/html-snippets").set(adminAuth());
    expect(res.status).toBe(200);
    expect(prisma.htmlSnippet.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: ORG } }),
    );
    expect(res.body).toHaveLength(1);
  });

  it("non-admin → 403", async () => {
    const res = await request(createApp()).get("/api/html-snippets").set(userAuth());
    expect(res.status).toBe(403);
  });
});

describe("PUT /api/html-snippets/:id (org scoping)", () => {
  it("updates the org's own snippet — html re-stripped at write", async () => {
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(mockSnippetRow);
    (prisma.htmlSnippet.update as jest.Mock).mockResolvedValue(mockSnippetRow);
    const res = await request(createApp())
      .put(`/api/html-snippets/${SNIPPET_ID}`)
      .set(adminAuth())
      .send({ html: "<script>x()</script><p>kept</p>" });
    expect(res.status).toBe(200);
    expect(prisma.htmlSnippet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SNIPPET_ID, organizationId: ORG } }),
    );
    expect(prisma.htmlSnippet.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ html: sanitizeApprovedWidgetHtml("<script>x()</script><p>kept</p>") }),
      }),
    );
  });

  it("a foreign-org id is non-enumerating → 404 (cross-org update denied)", async () => {
    stubOrgMembership("org-other");
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(createApp())
      .put(`/api/html-snippets/${SNIPPET_ID}`)
      .set(adminAuth())
      .send({ name: "hijack" });
    expect(res.status).toBe(404);
    expect(prisma.htmlSnippet.update).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/html-snippets/:id (org scoping)", () => {
  it("deletes the org's own snippet", async () => {
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(mockSnippetRow);
    (prisma.htmlSnippet.delete as jest.Mock).mockResolvedValue(mockSnippetRow);
    const res = await request(createApp())
      .delete(`/api/html-snippets/${SNIPPET_ID}`)
      .set(adminAuth());
    expect(res.status).toBe(200);
  });

  it("foreign-org id → 404", async () => {
    stubOrgMembership("org-other");
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(createApp())
      .delete(`/api/html-snippets/${OTHER_ORG_SNIPPET_ID}`)
      .set(adminAuth());
    expect(res.status).toBe(404);
  });
});

// ─── Widget PUT: the HTML booking lane ───────────────────────────────

describe("PUT /api/widgets/:id — contactHtml + snippetId gates", () => {
  beforeEach(() => {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue({ ...mockWidgetRow });
    (prisma.widget.update as jest.Mock).mockResolvedValue(mockWidgetRow);
  });

  it("contactHtml is SANITIZED through the FREE profile before persist (store clean)", async () => {
    const res = await request(createApp())
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(adminAuth())
      .send({ name: "Renamed", contactHtml: "<script>alert(1)</script><p>book</p>" });
    expect(res.status).toBe(200);
    const writeData = (prisma.widget.update as jest.Mock).mock.calls[0][0].data;
    expect(writeData.contactHtml).toBe(sanitizeFreeWidgetHtml("<script>alert(1)</script><p>book</p>"));
    expect(writeData.contactHtml).not.toContain("<script");
  });

  it("a snippetId that exists in the CALLER's org passes the write gate", async () => {
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(mockSnippetRow);
    const res = await request(createApp())
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(adminAuth())
      .send({ name: "x", snippetId: SNIPPET_ID });
    expect(res.status).toBe(200);
    expect(prisma.widget.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ snippetId: SNIPPET_ID }) }),
    );
  });

  it("a snippetId from another org → 400 (dangling references cannot be CREATED)", async () => {
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(createApp())
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(adminAuth())
      .send({ name: "x", snippetId: OTHER_ORG_SNIPPET_ID });
    expect(res.status).toBe(400);
    expect(prisma.widget.update).not.toHaveBeenCalled();
  });
});

// ─── Embed config payload: the resolution lane ───────────────────────

const CONFIG_URL = `/api/internal/widget/${WIDGET_ID}/config`;

describe("GET /api/internal/widget/:id/config — contactHtml resolution (WIDGET-05/06)", () => {
  function stubSlot(widget: Record<string, unknown>) {
    (prisma.widget.findFirst as jest.Mock).mockResolvedValue(widget);
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({ organizationId: ORG });
  }

  it("snippetId set → the snippet-resolved html ships (post-strip bytes)", async () => {
    stubSlot({ ...mockWidgetRow, snippetId: SNIPPET_ID, contactHtml: null });
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(otherOrgSnippetRow.html === undefined ? null : {
      ...mockSnippetRow,
      html: "<script>booking()</script><iframe src=\"https://b.example/embed\"></iframe>",
    });
    const res = await request(createApp()).get(CONFIG_URL);
    expect(res.status).toBe(200);
    // The snippet lane wins; the APPROVED-profile strip ran at serve.
    expect(res.body.contactHtml).toBe(
      sanitizeApprovedWidgetHtml("<script>booking()</script><iframe src=\"https://b.example/embed\"></iframe>"),
    );
    // Resolved by the WIDGET's org, not the caller's — the lookup is org-scoped.
    expect(prisma.htmlSnippet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SNIPPET_ID, organizationId: ORG } }),
    );
  });

  it("a DELETED snippet degrades to contactHtml null with status 200 (graceful dangling)", async () => {
    stubSlot({ ...mockWidgetRow, snippetId: SNIPPET_ID, contactHtml: null });
    (prisma.htmlSnippet.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(createApp()).get(CONFIG_URL);
    expect(res.status).toBe(200);
    expect(res.body.contactHtml).toBeNull();
  });

  it("free HTML lane: the stored bytes get a serve-time strip (legacy/unsanitized row)", async () => {
    stubSlot({ ...mockWidgetRow, snippetId: null, contactHtml: "<script>evil()</script><p>free</p>" });
    const res = await request(createApp()).get(CONFIG_URL);
    expect(res.status).toBe(200);
    expect(res.body.contactHtml).toBe(sanitizeFreeWidgetHtml("<script>evil()</script><p>free</p>"));
    expect(res.body.contactHtml).not.toContain("<script");
  });

  it("neither lane configured → contactHtml null", async () => {
    stubSlot({ ...mockWidgetRow, snippetId: null, contactHtml: null });
    const res = await request(createApp()).get(CONFIG_URL);
    expect(res.status).toBe(200);
    expect(res.body.contactHtml).toBeNull();
  });
});