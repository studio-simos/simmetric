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
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

import request from "supertest";
import { createApp } from "../index";
import {
  generateTestToken,
  regularUser,
  regularUserWithWorkspaceAccess,
  regularUserWithoutWorkspaceAccess,
  adminUser,
} from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";

const app = createApp();

let privacyMode = "explicit";

const DOC_ID = "doc-text-001";
const WS_ID = "ws-1";
const PROJECT_ID = "proj-1";

/** Document fixture with out-of-order chunks — verifies chunkIndex ordering. */
const documentWithChunks = {
  id: DOC_ID,
  workspaceId: WS_ID,
  name: "report.md",
  type: "md",
  status: "completed",
  workspace: {
    id: WS_ID,
    projectId: PROJECT_ID,
    project: { id: PROJECT_ID, createdBy: "other-user" },
  },
  chunks: [
    { id: `${DOC_ID}-2`, chunkText: "second chunk", metadata: "{}" },
    { id: `${DOC_ID}-0`, chunkText: "first chunk", metadata: "{}" },
    { id: `${DOC_ID}-1`, chunkText: "middle chunk", metadata: "{}" },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  (getSetting as jest.Mock).mockImplementation((key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? privacyMode : "",
  }));

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === regularUser.id) return Promise.resolve(regularUser);
    if (id === regularUserWithWorkspaceAccess.id) return Promise.resolve(regularUserWithWorkspaceAccess);
    if (id === regularUserWithoutWorkspaceAccess.id) return Promise.resolve(regularUserWithoutWorkspaceAccess);
    if (id === adminUser.id) return Promise.resolve(adminUser);
    return Promise.resolve(null);
  });

  (prisma.document.findFirst as jest.Mock).mockResolvedValue(documentWithChunks);

  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
    const userId = args?.where?.userId;
    const workspaceId = args?.where?.workspaceId;
    if (workspaceId !== WS_ID) return Promise.resolve(null);
    if (userId !== regularUserWithWorkspaceAccess.id) return Promise.resolve(null);
    const row = { userId, workspaceId, role: "editor" };
    const roleFilter = args?.where?.role;
    const allowed =
      roleFilter === undefined
        ? true
        : typeof roleFilter === "string"
          ? roleFilter === row.role
          : Array.isArray(roleFilter?.in)
            ? roleFilter.in.includes(row.role)
            : false;
    return Promise.resolve(allowed ? row : null);
  });

  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
});

describe("GET /api/documents/:documentId/text — document text endpoint (DOC-01)", () => {
  it("returns 200 with chunks ordered by chunkIndex and no filePath", async () => {
    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.text).toBe("first chunk\n\nmiddle chunk\n\nsecond chunk");
    expect(res.body.length).toBe(res.body.text.length);
    expect(res.body.name).toBe("report.md");
    expect(res.body.type).toBe("md");
    expect(res.body.status).toBe("completed");
    // T-78-02: filePath must never be exposed
    expect(res.body.filePath).toBeUndefined();
  });

  it("returns 404 for not-found or soft-deleted document", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(null);
    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/nonexistent/text`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Document not found");
  });

  it("returns 404 for user without workspace/project access (IDOR — Phase 215 D-05: the id-scoped denial is non-enumerating, same shape as the missing id)", async () => {
    const token = generateTestToken(regularUserWithoutWorkspaceAccess.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Document not found");
    expect(res.body.error.code).toBe("document_not_found");
  });

  it("returns 200 for project owner (createdBy === userId)", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentWithChunks,
      workspace: { ...documentWithChunks.workspace, project: { id: PROJECT_ID, createdBy: regularUser.id } },
    });
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.text).toBe("first chunk\n\nmiddle chunk\n\nsecond chunk");
  });

  it("explicit and none-mode admins without a grant match the unknown-id 404 document_not_found", async () => {
    const token = generateTestToken(adminUser.id);
    const strip = (body: any) => {
      const { requestId, ...rest } = body?.error ?? {};
      return rest;
    };

    (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const unknown = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);
    expect(unknown.status).toBe(404);

    privacyMode = "explicit";
    const explicit = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);
    privacyMode = "none";
    const none = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`);

    expect(explicit.status).toBe(404);
    expect(explicit.body.error.code).toBe("document_not_found");
    expect(none.status).toBe(explicit.status);
    expect(strip(none.body)).toEqual(strip(explicit.body));
    expect(strip(explicit.body)).toEqual(strip(unknown.body));
  });

  it("granted admin reads document text in explicit and none", async () => {
    const token = generateTestToken(adminUser.id);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: adminUser.id,
      workspaceId: WS_ID,
      role: "viewer",
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(app)
        .get(`/api/documents/${DOC_ID}/text`)
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body.text).toBe("first chunk\n\nmiddle chunk\n\nsecond chunk");
    }
  });

  it("owner non-admin reads document text in explicit and none", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...documentWithChunks,
      workspace: { ...documentWithChunks.workspace, project: { id: PROJECT_ID, createdBy: regularUser.id } },
    });

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(app)
        .get(`/api/documents/${DOC_ID}/text`)
        .set("Authorization", `Bearer ${generateTestToken(regularUser.id)}`);
      expect(res.status).toBe(200);
    }
  });

  it("full-mode admin bypasses the workspace grant on document text (legacy)", async () => {
    privacyMode = "full";
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app)
      .get(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${generateTestToken(adminUser.id)}`);
    expect(res.status).toBe(200);
  });
});

describe("PUT /api/documents/:documentId/text — shared access role grading (D-10)", () => {
  // A processing document isolates the access decision: accepted access
  // reaches the completed-status guard (409 document_not_completed), denied
  // access returns the non-enumerating 404 before any status check.
  const processingDocument = {
    ...documentWithChunks,
    status: "processing",
  };

  it("denies a WorkspaceAccess viewer grant with the non-enumerating 404", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(documentWithChunks);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      const roleFilter = args?.where?.role;
      const row = { userId: regularUserWithWorkspaceAccess.id, workspaceId: WS_ID, role: "viewer" };
      const allowed =
        roleFilter === undefined
          ? true
          : typeof roleFilter === "string"
            ? roleFilter === row.role
            : Array.isArray(roleFilter?.in)
              ? roleFilter.in.includes(row.role)
              : false;
      return Promise.resolve(allowed ? row : null);
    });
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .put(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`)
      .send({ body: "viewer edit" });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("document_not_found");
    expect(res.body.error.message).toBe("Document not found");
  });

  it("accepts an owner/editor WorkspaceAccess grant", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(processingDocument);
    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .put(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`)
      .send({ body: "editor edit" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("document_not_completed");
  });

  it("accepts the project owner arm", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...processingDocument,
      workspace: {
        ...processingDocument.workspace,
        project: { id: PROJECT_ID, createdBy: regularUser.id },
      },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`)
      .send({ body: "owner edit" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("document_not_completed");
  });

  it("accepts the ProjectAccess arm", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue(processingDocument);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(
        args?.where?.userId === regularUserWithoutWorkspaceAccess.id
          ? { userId: regularUserWithoutWorkspaceAccess.id, projectId: PROJECT_ID }
          : null,
      ),
    );
    const token = generateTestToken(regularUserWithoutWorkspaceAccess.id);
    const res = await request(app)
      .put(`/api/documents/${DOC_ID}/text`)
      .set("Authorization", `Bearer ${token}`)
      .send({ body: "project access edit" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("document_not_completed");
  });
});