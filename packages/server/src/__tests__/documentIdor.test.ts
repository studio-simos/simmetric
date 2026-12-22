// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    // withSoftDelete is a passthrough in tests (mock prisma doesn't apply the extension)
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

jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
// Phase 189 (D-04 upload pin): the upload handler resolves the storage
// provider AFTER the access gates — mock it so the with-access arm reaches
// 201-class without touching the filesystem.
jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

import request from "supertest";
import { createApp } from "../index";
import {
  generateTestToken,
  regularUser,
  noDocWriteUser,
  adminUser,
  adminWithWorkspaceAccess,
  adminWithoutWorkspaceAccess,
  regularUserWithWorkspaceAccess,
  regularUserWithoutWorkspaceAccess,
} from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";
import { getSetting } from "../services/systemConfigService";

const app = createApp();

let privacyMode = "explicit";

const DOC_ID = "doc-001";
const WS_ID = "ws-1";
const PROJECT_ID = "proj-1";

/** Document fixture: belongs to ws-1, parent project createdBy "other-user". */
const documentFixture = {
  id: DOC_ID,
  workspaceId: WS_ID,
  name: "secret.pdf",
  type: "pdf",
  // attachment-status projection fields (progressed by the collector status
  // callbacks; "completed" = the chip waiter's release state).
  status: "completed",
  progress: 0,
  workspace: {
    id: WS_ID,
    projectId: PROJECT_ID,
    project: { id: PROJECT_ID, createdBy: "other-user" },
  },
  chunks: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  // Per-key mock: EMBEDDING_MODEL is read by the upload handler before the
  // D-04 access check; ALLOW_NON_ADMIN_UPLOAD defaults true so the existing
  // gate shapes are unaffected; ADMIN_PRIVACY_MODE follows the test matrix.
  (getSetting as jest.Mock).mockImplementation((key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode };
    if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "true" };
    if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
    if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
    if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "false" };
    return { value: "" };
  });

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === regularUser.id) return Promise.resolve(regularUser);
    if (id === adminUser.id) return Promise.resolve(adminUser);
    if (id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
    if (id === adminWithoutWorkspaceAccess.id) return Promise.resolve(adminWithoutWorkspaceAccess);
    if (id === regularUserWithWorkspaceAccess.id) return Promise.resolve(regularUserWithWorkspaceAccess);
    if (id === regularUserWithoutWorkspaceAccess.id) return Promise.resolve(regularUserWithoutWorkspaceAccess);
    if (id === noDocWriteUser.id) return Promise.resolve(noDocWriteUser);
    return Promise.resolve(null);
  });

  (prisma.document.findFirst as jest.Mock).mockResolvedValue(documentFixture);
  (prisma.document.findMany as jest.Mock).mockResolvedValue([]);

  // workspaceAccess.findFirst: returns a record only when userId has access to ws-1
  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
    const userId = args?.where?.userId;
    const workspaceId = args?.where?.workspaceId;
    if (workspaceId !== WS_ID) return Promise.resolve(null);
    const accessMap: Record<string, boolean> = {
      [regularUserWithWorkspaceAccess.id]: true,
      [adminWithWorkspaceAccess.id]: true,
    };
    return Promise.resolve(accessMap[userId] ? { userId, workspaceId } : null);
  });

  (prisma.projectAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
    const userId = args?.where?.userId;
    // No test user has project access in this fixture (project owner is "other-user")
    return Promise.resolve(null);
  });
});

describe("GET /api/documents/:documentId — IDOR prevention (D-04)", () => {
  it("blocks non-access user (no workspaceAccess/projectAccess/project-owner) with 404 (Phase 215 D-05: the id-scoped denial is non-enumerating)", async () => {
    const token = generateTestToken(regularUserWithoutWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Document not found");
  });

  it("allows access user (with workspaceAccess) with 200", async () => {
    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(DOC_ID);
  });

  it("allows project owner (createdBy === userId) with 200", async () => {
    // Override document fixture: project createdBy === this user
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      workspace: { ...documentFixture.workspace, project: { id: PROJECT_ID, createdBy: regularUser.id } },
    });
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
  });

  it("admin with workspace access returns 200 (D-04: admin requires access)", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
  });

  it("admin without workspace access returns 404 (D-04: admin does not bypass — Phase 215 D-05 flips the denial shape only)", async () => {
    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Document not found");
  });

  it("explicit and none-mode admin denials are byte-identical to an unknown-document 404", async () => {
    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const strip = (body: any) => {
      const { requestId, ...rest } = body?.error ?? {};
      return rest;
    };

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
    expect(strip(none.body)).toEqual(strip(explicit.body));
    expect(strip(explicit.body)).toEqual(strip(unknown.body));
  });

  it("admin with workspace access reads detail in explicit and none", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(app)
        .get(`/api/documents/${DOC_ID}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(DOC_ID);
    }
  });

  it("owner non-admin reads detail in explicit and none", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      workspace: { ...documentFixture.workspace, project: { id: PROJECT_ID, createdBy: regularUser.id } },
    });
    const token = generateTestToken(regularUser.id);

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(app)
        .get(`/api/documents/${DOC_ID}`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(DOC_ID);
    }
  });

  it("full-mode admin without workspace access bypasses grants (legacy)", async () => {
    privacyMode = "full";
    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(DOC_ID);
  });

  it("allows a WorkspaceAccess viewer grant to GET detail and text (read is not role-graded)", async () => {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (
        args?.where?.userId === regularUserWithoutWorkspaceAccess.id &&
        args?.where?.workspaceId === WS_ID
      ) {
        return Promise.resolve({
          userId: regularUserWithoutWorkspaceAccess.id,
          workspaceId: WS_ID,
          role: "viewer",
        });
      }
      return Promise.resolve(null);
    });
    const token = generateTestToken(regularUserWithoutWorkspaceAccess.id);

    const detail = await request(app)
      .get(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.id).toBe(DOC_ID);

    const text = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);
    expect(text.status).toBe(200);
  });
});

describe("GET /api/documents/:documentId/attachment-status — lightweight ingest poll (attached-file gap-close)", () => {
  // Same IDOR tri-check as the metadata route: never an enumeration widening
  // surface for the chip poller. Projection is strictly { name, status,
  // progress } — no chunks/filePath/storageKey.
  it("blocks non-access user with the same non-enumerating 404", async () => {
    const token = generateTestToken(regularUserWithoutWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/attachment-status`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Document not found");
  });

  it("allows access user with the { name, status, progress } projection (no chunks)", async () => {
    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/attachment-status`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: "secret.pdf", status: "completed", progress: 0 });
    expect(res.body.chunks).toBeUndefined();
    expect(res.body.filePath).toBeUndefined();
  });

  it("allows admin WITH workspace access (D-04 posture) with 200", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/attachment-status`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
  });

  it("blocks admin WITHOUT workspace access with 404 (D-04: admin does not bypass)", async () => {
    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/attachment-status`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Document not found");
  });
});

// ==========================================================================
// Phase 189 (Task 2): D-04 preservation pin on the UPLOAD route (WSIS-04).
// The graded write middleware mounts with bypassAdmin:false on POST
// /api/documents/upload; the inline D-04 check REMAINS the sole effective
// gate in shadow mode. Phase 215 (D-05) re-anchors the no-access denial: in
// SHADOW mode (this file's :46 mock hardcodes WORKSPACE_ROLE_ENFORCEMENT=
// "false") the inline check's denial is now 404 "Workspace not found" —
// byte-identical to the route's own missing-workspace arm; in ENFORCED mode
// requireWorkspaceWriteAccess's role-grade 403s STAY 403 (plan 01's
// write-gate prohibition). The enforced-vs-shadow denial-shape divergence is
// INTENTIONAL: D-05 flips only id-scoped binary no-access arms; role-grade
// denials never flip.
// ==========================================================================
describe("POST /api/documents/upload — D-04 preservation pin (admin with/without access)", () => {
  const UPLOAD_WS_ID = "11111111-1111-4111-8111-111111111111";

  const uploadWorkspaceFixture = {
    id: UPLOAD_WS_ID,
    projectId: PROJECT_ID,
    name: "Upload Pin Workspace",
    allowMemberUploads: true,
    organizationId: "org-default",
    project: { id: PROJECT_ID, createdBy: "other-user" },
  };

  beforeEach(() => {
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(uploadWorkspaceFixture);
    (prisma.document.create as jest.Mock).mockResolvedValue({ id: "doc-new", workspaceId: UPLOAD_WS_ID });
  });

  it("admin WITH an editor workspace-access row → upload proceeds past the access gate (not 403)", async () => {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.userId === adminWithWorkspaceAccess.id && args?.where?.workspaceId === UPLOAD_WS_ID) {
        return Promise.resolve({ userId: adminWithWorkspaceAccess.id, workspaceId: UPLOAD_WS_ID, role: "editor" });
      }
      return Promise.resolve(null);
    });

    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "pin.txt", contentType: "text/plain" })
      .field("workspaceId", UPLOAD_WS_ID);

    // Not 403 — the D-04 gate passed via the editor workspace-access row.
    expect(res.status).not.toBe(403);
  });

  it("admin WITHOUT any access row → 404 'Workspace not found' and unlinks the uploaded temp file", async () => {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    const fs = require("fs");
    const unlinkSpy = jest.spyOn(fs, "unlinkSync");
    try {
      const token = generateTestToken(adminWithoutWorkspaceAccess.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("hello"), { filename: "pin.txt", contentType: "text/plain" })
        .field("workspaceId", UPLOAD_WS_ID);

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe("Workspace not found");
      expect(res.body.error.code).toBe("workspace_not_found");
      // WR-01 cleanup: the multer upload is unlinked before rejecting.
      expect(
        unlinkSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes("pin.txt")),
      ).toBe(true);
    } finally {
      unlinkSpy.mockRestore();
    }
  });
});

// ==========================================================================
// Phase 274 (Task 2, D-10): bulk-delete and DELETE route a foreign document
// through the shared access predicate and keep the non-enumerating body.
// ==========================================================================
describe("POST /api/documents/bulk-delete and DELETE /:documentId — shared access denial", () => {
  it("bulk-delete reports a foreign document in failed[] as 'Document not found' (access filter applied in the query)", async () => {
    (prisma.document.findMany as jest.Mock).mockResolvedValue([]);
    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/bulk-delete")
      .set("Authorization", `Bearer ${token}`)
      .send({ documentIds: [DOC_ID] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      deleted: [],
      failed: [{ id: DOC_ID, error: "Document not found" }],
    });
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    expect(arg.where.AND).toBeDefined();
    expect(JSON.stringify(arg.where)).toContain("accessGrants");
  });

  it("DELETE returns the non-enumerating 404 document_not_found for a foreign document", async () => {
    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const res = await request(app)
      .delete(`/api/documents/${DOC_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("document_not_found");
    expect(res.body.error.message).toBe("Document not found");
    expect(prisma.document.update).not.toHaveBeenCalled();
  });
});

// ==========================================================================
// Phase 272 (FIX-03, D-06): cooperative document cancel route contract.
// Pins the endpoint consumed by the chat attachment cancel action.
// ==========================================================================
describe("POST /api/documents/:documentId/cancel — cooperative cancel contract", () => {
  it.each(["pending", "processing"])(
    "cancels a %s document in workspace, updates the row and logs document.cancelled",
    async (status) => {
      (prisma.document.findFirst as jest.Mock).mockResolvedValue({
        ...documentFixture,
        status,
      });
      (prisma.document.update as jest.Mock).mockResolvedValue({ id: DOC_ID, status: "cancelled" });

      const token = generateTestToken(regularUserWithWorkspaceAccess.id);
      const res = await request(app)
        .post(`/api/documents/${DOC_ID}/cancel`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: DOC_ID, status: "cancelled" });
      expect(prisma.document.update).toHaveBeenCalledWith({
        where: { id: DOC_ID },
        data: {
          status: "cancelled",
          cancelledAt: expect.any(Date),
          statusMessage: "Cancelled by user",
        },
      });
      expect(logEvent).toHaveBeenCalledWith(
        "document",
        DOC_ID,
        "document.cancelled",
        regularUserWithWorkspaceAccess.id,
      );
    },
  );

  it("accepts the project-creator scope arm for a processing document", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentFixture,
      status: "processing",
      workspace: {
        ...documentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: regularUser.id },
      },
    });
    (prisma.document.update as jest.Mock).mockResolvedValue({ id: DOC_ID, status: "cancelled" });

    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .post(`/api/documents/${DOC_ID}/cancel`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: DOC_ID, status: "cancelled" });
    expect(prisma.document.update).toHaveBeenCalledTimes(1);
  });

  it.each(["completed", "failed", "cancelled"])(
    "returns 409 document_not_processing for a %s document and never updates it",
    async (status) => {
      (prisma.document.findFirst as jest.Mock).mockResolvedValue({
        ...documentFixture,
        status,
      });

      const token = generateTestToken(regularUserWithWorkspaceAccess.id);
      const res = await request(app)
        .post(`/api/documents/${DOC_ID}/cancel`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("document_not_processing");
      expect(res.body.error.message).toBe("Document is not processing");
      expect(prisma.document.update).not.toHaveBeenCalled();
      expect(logEvent).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a non-access user", regularUserWithoutWorkspaceAccess],
    ["an admin without workspace access", adminWithoutWorkspaceAccess],
  ])(
    "returns the same non-enumerating 404 for %s",
    async (_label, fixture) => {
      (prisma.document.findFirst as jest.Mock).mockResolvedValue({
        ...documentFixture,
        status: "processing",
      });

      const token = generateTestToken(fixture.id);
      const res = await request(app)
        .post(`/api/documents/${DOC_ID}/cancel`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("document_not_found");
      expect(res.body.error.message).toBe("Document not found");
      expect(prisma.document.update).not.toHaveBeenCalled();
      expect(logEvent).not.toHaveBeenCalled();
    },
  );

  it("refuses a caller without document:write via the permission middleware", async () => {
    const token = generateTestToken(noDocWriteUser.id);
    const res = await request(app)
      .post(`/api/documents/${DOC_ID}/cancel`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(prisma.document.findFirst).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });
});