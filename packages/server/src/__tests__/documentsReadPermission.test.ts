// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 (RBAC-01, D-08, D-10) — `document:read` route contract.
 *
 * Pins:
 *   - the four document GET routes (list, detail, attachment-status, text)
 *     require document:read; callers without it receive the unchanged legacy
 *     403 body { error: "Insufficient permissions" } and never touch data;
 *   - admin callers pass the permission gate (isAdmin short-circuit) but
 *     still need document access in explicit mode (D-10);
 *   - callers with document:read pass the permission gate and reach the
 *     shared access predicate (404 for foreign, 200 for their own document);
 *   - the collector-secret GET /:documentId/status route stays before auth,
 *     is NOT gated by document:read, and still demands x-collector-secret;
 *   - the list filter is documentAccessWhere (three access OR arms);
 *   - detail/attachment-status/text return byte-identical 404 envelopes for
 *     absent and foreign documents.
 *
 * Mock scaffold mirrors documents.text.test.ts (createMockPrisma + supertest
 * against createApp()).
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: any) => where,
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
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn((key: string) => ({
    value:
      key === "ADMIN_PRIVACY_MODE"
        ? "explicit"
        : key === "WORKSPACE_ROLE_ENFORCEMENT"
          ? "false"
          : "",
  })),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/ragOcrService", () => ({
  extractTextFromPdf: jest.fn(),
  extractTextFromOcr: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

import request from "supertest";
import { createApp } from "../index";
import {
  generateTestToken,
  regularUser,
  adminUser,
  noDocReadUser,
} from "./helpers/mockAuth";
import prisma from "../utils/prisma";

const app = createApp();

const DOC_ID = "doc-read-001";
const WS_ID = "ws-1";
const WS_FILTER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "proj-1";
const COLLECTOR_SECRET = "test-collector-secret-for-unit-tests";

const documentFixture = {
  id: DOC_ID,
  workspaceId: WS_ID,
  name: "readable.md",
  type: "md",
  status: "completed",
  progress: 0,
  workspace: {
    id: WS_ID,
    projectId: PROJECT_ID,
    project: { id: PROJECT_ID, createdBy: "other-user" },
  },
  chunks: [{ id: `${DOC_ID}-0`, chunkText: "hello", metadata: "{}" }],
};

const errorEnvelopeWithoutRequestId = (body: any) => {
  const { requestId, ...rest } = body?.error ?? {};
  return rest;
};

beforeEach(() => {
  jest.clearAllMocks();

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === regularUser.id) return Promise.resolve(regularUser);
    if (id === adminUser.id) return Promise.resolve(adminUser);
    if (id === noDocReadUser.id) return Promise.resolve(noDocReadUser);
    return Promise.resolve(null);
  });

  (prisma.document.findFirst as jest.Mock).mockResolvedValue(documentFixture);
  (prisma.document.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.document.findUnique as jest.Mock).mockResolvedValue({
    status: "processing",
    progress: 42,
  });
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
});

describe("RBAC-01 — document:read gate on the four document GET routes", () => {
  const routes = [
    { label: "list", path: "/api/documents" },
    { label: "detail", path: `/api/documents/${DOC_ID}` },
    { label: "attachment-status", path: `/api/documents/${DOC_ID}/attachment-status` },
    { label: "text", path: `/api/documents/${DOC_ID}/text` },
  ];

  it.each(routes)(
    "rejects a caller without document:read on GET $label with the legacy 403 body",
    async ({ path }) => {
      const token = generateTestToken(noDocReadUser.id);
      const res = await request(app)
        .get(path)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Insufficient permissions" });
      // The permission gate rejects BEFORE any document data access.
      expect(prisma.document.findFirst).not.toHaveBeenCalled();
      expect(prisma.document.findMany).not.toHaveBeenCalled();
    },
  );

  it("allows a caller with document:read to reach the access predicate (404 for foreign, 200 for own)", async () => {
    const token = generateTestToken(regularUser.id);

    // Foreign document: the permission gate passes, the shared predicate
    // denies with the non-enumerating 404 (not the 403 above).
    const foreign = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe("document_not_found");

    // Own document (project creator in visibility scope): 200.
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      workspace: {
        ...documentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: regularUser.id },
      },
    });
    const own = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(own.status).toBe(200);
    expect(own.body.id).toBe(DOC_ID);
  });

  it("lets admins pass the permission gate, while explicit mode still requires document access", async () => {
    const adminToken = generateTestToken(adminUser.id);

    // adminUser has no document:read permission — isAdmin short-circuits
    // the gate; the foreign fixture is then denied by the access predicate.
    const denied = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(denied.status).toBe(404);
    expect(denied.body.error.code).toBe("document_not_found");

    // Admin-owned document passes.
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      workspace: {
        ...documentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: adminUser.id },
      },
    });
    const allowed = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body.id).toBe(DOC_ID);
  });

  it("builds the list filter with the documentAccessWhere OR arms and composes workspaceId", async () => {
    const token = generateTestToken(regularUser.id);

    await request(app).get("/api/documents").set("Authorization", `Bearer ${token}`).expect(200);

    const firstArg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    expect(firstArg.where.deletedAt).toBeNull();
    expect(firstArg.where.OR).toEqual([
      { workspace: { project: { createdBy: { in: [regularUser.id] } } } },
      { workspace: { accessGrants: { some: { userId: regularUser.id } } } },
      { workspace: { project: { accessGrants: { some: { userId: regularUser.id } } } } },
    ]);

    await request(app)
      .get(`/api/documents?workspaceId=${WS_FILTER_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const secondArg = (prisma.document.findMany as jest.Mock).mock.calls[1][0] as any;
    expect(secondArg.where.workspaceId).toBe(WS_FILTER_ID);
    expect(secondArg.where.OR).toHaveLength(3);
  });

  it.each(["/api/documents/${DOC_ID}", "/api/documents/${DOC_ID}/attachment-status", "/api/documents/${DOC_ID}/text"])(
    "returns byte-identical 404 envelopes for absent and foreign documents on %s",
    async (template) => {
      const token = generateTestToken(regularUser.id);
      const path = template.replace("${DOC_ID}", DOC_ID);

      // Absent document.
      (prisma.document.findFirst as jest.Mock).mockResolvedValue(null);
      const absent = await request(app)
        .get(path)
        .set("Authorization", `Bearer ${token}`)
        .expect(404);

      // Foreign document (exists, inaccessible).
      (prisma.document.findFirst as jest.Mock).mockResolvedValue(documentFixture);
      const foreign = await request(app)
        .get(path)
        .set("Authorization", `Bearer ${token}`)
        .expect(404);

      expect(foreign.body.error.code).toBe("document_not_found");
      expect(foreign.body.error.message).toBe("Document not found");
      expect(errorEnvelopeWithoutRequestId(foreign.body)).toEqual(
        errorEnvelopeWithoutRequestId(absent.body),
      );
    },
  );
});

describe("collector-secret GET /api/documents/:documentId/status — unchanged pre-auth contract", () => {
  const path = `/api/documents/${DOC_ID}/status`;

  it("returns 401 without x-collector-secret", async () => {
    const res = await request(app).get(path);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("unauthorized");
  });

  it("returns { status, progress } with x-collector-secret and never applies document:read", async () => {
    // Collector poll: no JWT at all + secret header → 200.
    const collector = await request(app)
      .get(path)
      .set("x-collector-secret", COLLECTOR_SECRET);
    expect(collector.status).toBe(200);
    expect(collector.body).toEqual({ status: "processing", progress: 42 });

    // A JWT caller lacking document:read is still served by the secret path
    // (the route is defined before authMiddleware and is not permission-gated).
    const noReadToken = generateTestToken(noDocReadUser.id);
    const secretWithJwt = await request(app)
      .get(path)
      .set("Authorization", `Bearer ${noReadToken}`)
      .set("x-collector-secret", COLLECTOR_SECRET);
    expect(secretWithJwt.status).toBe(200);
    expect(secretWithJwt.body).toEqual({ status: "processing", progress: 42 });
  });
});
