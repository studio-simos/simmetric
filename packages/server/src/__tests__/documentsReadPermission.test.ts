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
  getSetting: jest.fn(),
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
import { getSetting } from "../services/systemConfigService";

const app = createApp();

let privacyMode = "explicit";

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

function expectedDocumentAccessWhere(
  userId: string,
  creator: string | { in: string[] },
) {
  return {
    deletedAt: null,
    OR: [
      { workspace: { project: { createdBy: creator } } },
      {
        AND: [
          { aclMode: { not: "roles" } },
          {
            OR: [
              { workspace: { accessGrants: { some: { userId } } } },
              { workspace: { project: { accessGrants: { some: { userId } } } } },
            ],
          },
        ],
      },
      {
        AND: [
          { aclMode: "roles" },
          {
            OR: [
              {
                roleAccess: { some: { role: "viewer" } },
                workspace: {
                  deletedAt: null,
                  OR: [
                    {
                      accessGrants: {
                        some: { userId, role: { in: ["owner", "editor", "viewer"] } },
                      },
                    },
                    {
                      accessGrants: { none: { userId } },
                      project: { accessGrants: { some: { userId } } },
                    },
                  ],
                },
              },
              {
                roleAccess: { some: { role: "editor" } },
                workspace: {
                  deletedAt: null,
                  OR: [
                    {
                      accessGrants: {
                        some: { userId, role: { in: ["owner", "editor"] } },
                      },
                    },
                    {
                      accessGrants: { none: { userId } },
                      project: { accessGrants: { some: { userId } } },
                    },
                  ],
                },
              },
              {
                roleAccess: { some: { role: "owner" } },
                workspace: {
                  deletedAt: null,
                  accessGrants: { some: { userId, role: "owner" } },
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  (getSetting as jest.Mock).mockImplementation((key: string) => ({
    value:
      key === "ADMIN_PRIVACY_MODE"
        ? privacyMode
        : key === "WORKSPACE_ROLE_ENFORCEMENT"
          ? "false"
          : "",
  }));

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
  (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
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

  it("explicit and none-mode admin denials are byte-identical to an unknown-document 404", async () => {
    const token = generateTestToken(adminUser.id);

    (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const unknown = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(unknown.status).toBe(404);

    privacyMode = "explicit";
    const explicit = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    privacyMode = "none";
    const none = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(explicit.status).toBe(404);
    expect(explicit.body.error.code).toBe("document_not_found");
    expect(none.status).toBe(explicit.status);
    expect(errorEnvelopeWithoutRequestId(none.body)).toEqual(
      errorEnvelopeWithoutRequestId(explicit.body),
    );
    expect(errorEnvelopeWithoutRequestId(explicit.body)).toEqual(
      errorEnvelopeWithoutRequestId(unknown.body),
    );
  });

  it("granted admin reads document detail in explicit and none", async () => {
    const token = generateTestToken(adminUser.id);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: adminUser.id,
      workspaceId: WS_ID,
      role: "viewer",
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(app)
        .get(`/api/documents/${DOC_ID}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(DOC_ID);
    }
  });

  it("owner non-admin reads document detail in explicit and none", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      workspace: {
        ...documentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: regularUser.id },
      },
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(app)
        .get(`/api/documents/${DOC_ID}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(DOC_ID);
    }
  });

  it("full-mode admin bypasses the grant checks on document detail (legacy)", async () => {
    const token = generateTestToken(adminUser.id);
    privacyMode = "full";
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(DOC_ID);
  });

  it("explicit and none list filters are identical (three access OR arms), granted admin included", async () => {
    privacyMode = "explicit";
    await request(app)
      .get("/api/documents")
      .set("Authorization", `Bearer ${generateTestToken(regularUser.id)}`)
      .expect(200);
    const explicitArg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;

    privacyMode = "none";
    await request(app)
      .get("/api/documents")
      .set("Authorization", `Bearer ${generateTestToken(regularUser.id)}`)
      .expect(200);
    const noneArg = (prisma.document.findMany as jest.Mock).mock.calls[1][0] as any;
    expect(noneArg.where).toEqual(explicitArg.where);

    await request(app)
      .get("/api/documents")
      .set("Authorization", `Bearer ${generateTestToken(adminUser.id)}`)
      .expect(200);
    const adminNoneArg = (prisma.document.findMany as jest.Mock).mock.calls[2][0] as any;
    expect(adminNoneArg.where).toEqual(
      expectedDocumentAccessWhere(adminUser.id, adminUser.id),
    );
  });

  it("full-mode admin list filter bypasses the grant arms (legacy)", async () => {
    privacyMode = "full";
    await request(app)
      .get("/api/documents")
      .set("Authorization", `Bearer ${generateTestToken(adminUser.id)}`)
      .expect(200);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    expect(arg.where).toEqual({ deletedAt: null });
  });

  it("builds the list filter with the documentAccessWhere OR arms and composes workspaceId", async () => {
    const token = generateTestToken(regularUser.id);

    await request(app).get("/api/documents").set("Authorization", `Bearer ${token}`).expect(200);

    const firstArg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    expect(firstArg.where.deletedAt).toBeNull();
    expect(firstArg.where.OR).toEqual(
      expectedDocumentAccessWhere(regularUser.id, { in: [regularUser.id] }).OR,
    );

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

describe("Phase 278 — document role ACL route parity (detail + text)", () => {
  const detailPath = `/api/documents/${DOC_ID}`;
  const textPath = `/api/documents/${DOC_ID}/text`;

  it.each([detailPath, textPath])(
    "returns the canonical 404 envelope for a roles-empty document, byte-identical to a missing id on %s",
    async (path) => {
      const token = generateTestToken(regularUser.id);
      const missingId = "00000000-0000-4000-8000-000000000999";

      // Missing document baseline.
      (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
      const missing = await request(app)
        .get(path.replace(DOC_ID, missingId))
        .set("Authorization", `Bearer ${token}`)
        .expect(404);

      // Existing document in roles mode with zero ACL rows; the actor holds a
      // workspace viewer grant so the base grant passes and only the ACL denies.
      (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
        userId: regularUser.id,
        workspaceId: WS_ID,
        role: "viewer",
      });
      (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.document.findFirst as jest.Mock).mockResolvedValue({
        ...documentFixture,
        aclMode: "roles",
      });
      const denied = await request(app)
        .get(path)
        .set("Authorization", `Bearer ${token}`)
        .expect(404);

      expect(denied.body.error.code).toBe("document_not_found");
      expect(denied.body.error.message).toBe("Document not found");
      expect(errorEnvelopeWithoutRequestId(denied.body)).toEqual(
        errorEnvelopeWithoutRequestId(missing.body),
      );
    },
  );

  it("creator still gets 200 on a roles-empty document (detail and text)", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      aclMode: "roles",
      workspace: {
        ...documentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: regularUser.id },
      },
    });

    const detail = await request(app)
      .get(detailPath)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(detail.body.id).toBe(DOC_ID);

    const text = await request(app)
      .get(textPath)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(text.body.name).toBe("readable.md");
  });

  it("workspace-mode document access is unchanged (rows ignored, grant allows)", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: regularUser.id,
      workspaceId: WS_ID,
      role: "viewer",
    });
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([{ role: "owner" }]);
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      aclMode: "workspace",
    });

    const detail = await request(app)
      .get(detailPath)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(detail.body.id).toBe(DOC_ID);
    expect(prisma.documentRoleAccess.findMany).not.toHaveBeenCalled();
  });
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
