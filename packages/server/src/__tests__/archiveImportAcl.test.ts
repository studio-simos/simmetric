// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 278 (D-07) — archive import source ACL enforcement.
 *
 * Pins the copy-from-doc route against the shared predicate
 * (`resolveAccessContext` + `assertDocumentAccess`):
 *   - a roles-mode document with an empty ACL (fail-closed) returns the same
 *     non-enumerating 404 "Document not found: <id>" as an unknown document and
 *     dispatches zero jobs;
 *   - a batch with one restricted source after one allowed source fails closed
 *     with zero jobs created;
 *   - the project creator keeps access even to a roles-mode empty-ACL document;
 *   - a workspace-mode document still dispatches through the existing grant arm.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: Record<string, unknown>) => ({ ...where, deletedAt: null }),
  };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    SERVER_URL: "http://localhost:3000",
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(async () => ({ value: "explicit" })),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/archiveIndexService", () => ({ generateIndexFile: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/archivePageTitleBackfill", () => ({ backfillArchivePageTitles: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/archiveLocalLLMOnlyPropagation", () => ({
  backfillLocalLLMOnlyPropagation: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../services/synthesisReaperJob", () => ({
  initSynthesisReaperScheduler: jest.fn(),
  shutdownSynthesisReaper: jest.fn(),
}));

jest.mock("../services/archivePageService", () => ({
  createPage: jest.fn().mockResolvedValue({
    id: "page-001",
    archiveId: "archive-001",
    slug: "my-doc",
    title: "My Doc",
    category: "entities",
  }),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("axios", () => ({
  post: jest.fn().mockImplementation(() => Promise.resolve({ status: 202 })),
  put: jest.fn().mockImplementation(() => Promise.resolve({ status: 200 })),
  get: jest.fn().mockImplementation(() => Promise.resolve({ status: 200 })),
}));

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    const user = {
      id: "user-278",
      roles: [
        {
          role: {
            name: "user",
            permissions: [
              { permissionName: "archive:read" },
              { permissionName: "archive:write" },
              { permissionName: "document:read" },
              { permissionName: "document:write" },
            ],
          },
        },
      ],
    };
    req.userId = user.id;
    req.user = user;
    next();
  },
  apiKeyMiddleware: (_req: any, _res: any, next: any) => next(),
}));

import request from "supertest";
import prisma from "../utils/prisma";

const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440100";
const DOC_ALLOWED = "660e8400-e29b-41d4-a716-446655440200";
const DOC_RESTRICTED = "770e8400-e29b-41d4-a716-446655440300";
const DOC_MISSING = "880e8400-e29b-41d4-a716-446655440400";
const JOB_ID = "990e8400-e29b-41d4-a716-446655440500";
const USER_ID = "user-278";
const OTHER_USER_ID = "creator-278";
const WS_ID = "ws-278";
const WS_OTHER = "ws-278-other";
const PROJ_ID = "proj-278";

type DocRow = {
  id: string;
  workspaceId: string;
  name: string;
  type: string;
  aclMode: string;
  deletedAt: null;
  chunks: Array<{ id: string; chunkText: string }>;
  workspace: { id: string; projectId: string; project: { id: string; createdBy: string } };
};

function docRow(
  id: string,
  workspaceId: string,
  createdBy: string,
  aclMode: string,
): DocRow {
  return {
    id,
    workspaceId,
    name: `${id}.md`,
    type: "md",
    aclMode,
    deletedAt: null,
    chunks: [{ id: `${id}-0`, chunkText: "chunk text" }],
    workspace: {
      id: workspaceId,
      projectId: PROJ_ID,
      project: { id: PROJ_ID, createdBy },
    },
  };
}

let app: ReturnType<typeof import("../index").createApp>;
const docs = new Map<string, DocRow>();
const roleRows = new Map<string, Array<{ role: string }>>();
const workspaceCreators = new Map<string, string>();

beforeAll(async () => {
  const { createApp } = await import("../index");
  app = createApp();
});

beforeEach(() => {
  jest.clearAllMocks();
  docs.clear();
  roleRows.clear();
  workspaceCreators.clear();

  (prisma.archive.findFirst as jest.Mock).mockResolvedValue({
    id: ARCHIVE_ID,
    createdBy: USER_ID,
    deletedAt: null,
  });
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.workspace.findFirst as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    const createdBy = workspaceCreators.get(id);
    if (!createdBy) return null;
    return Promise.resolve({
      id,
      deletedAt: null,
      project: { id: PROJ_ID, createdBy },
    });
  });
  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
    const { userId, workspaceId } = args?.where ?? {};
    if (userId === USER_ID && workspaceId === WS_ID) {
      return Promise.resolve({ userId, workspaceId, role: "viewer" });
    }
    return Promise.resolve(null);
  });
  (prisma.document.findFirst as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    return Promise.resolve(docs.get(id) ?? null);
  });
  (prisma.documentRoleAccess.findMany as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(roleRows.get(args?.where?.documentId) ?? []),
  );
  (prisma.archiveImportJob.create as jest.Mock).mockResolvedValue({
    id: JOB_ID,
    archiveId: ARCHIVE_ID,
    documentId: DOC_ALLOWED,
    status: "PROCESSING",
    sourceFileName: null,
    createdBy: USER_ID,
  });
  (prisma.archiveImportJob.update as jest.Mock).mockResolvedValue({});
});

describe("Phase 278 (D-07) — archive import source ACL enforcement", () => {
  it("roles-mode empty-ACL source returns the same non-enumerating 404 as an unknown document and dispatches zero jobs", async () => {
    docs.set(DOC_RESTRICTED, docRow(DOC_RESTRICTED, WS_ID, OTHER_USER_ID, "roles"));
    workspaceCreators.set(WS_ID, OTHER_USER_ID);
    roleRows.set(DOC_RESTRICTED, []);

    const restricted = await request(app)
      .post(`/api/archives/${ARCHIVE_ID}/copy-from-doc`)
      .send({ documentId: DOC_RESTRICTED });

    const unknown = await request(app)
      .post(`/api/archives/${ARCHIVE_ID}/copy-from-doc`)
      .send({ documentId: DOC_MISSING });

    expect(restricted.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(restricted.body).toEqual({ error: "Document not found: " + DOC_RESTRICTED });
    expect(unknown.body).toEqual({ error: "Document not found: " + DOC_MISSING });
    expect(Object.keys(restricted.body)).toEqual(Object.keys(unknown.body));
    expect(prisma.archiveImportJob.create).not.toHaveBeenCalled();
  });

  it("batch with one restricted source after one allowed source fails closed and dispatches zero jobs", async () => {
    docs.set(DOC_ALLOWED, docRow(DOC_ALLOWED, WS_ID, USER_ID, "workspace"));
    docs.set(DOC_RESTRICTED, docRow(DOC_RESTRICTED, WS_ID, OTHER_USER_ID, "roles"));
    workspaceCreators.set(WS_ID, OTHER_USER_ID);
    roleRows.set(DOC_RESTRICTED, []);

    const res = await request(app)
      .post(`/api/archives/${ARCHIVE_ID}/copy-from-doc`)
      .send({ documentIds: [DOC_ALLOWED, DOC_RESTRICTED] });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Document not found: " + DOC_RESTRICTED });
    expect(prisma.archiveImportJob.create).not.toHaveBeenCalled();
  });

  it("creator keeps access to a roles-mode empty-ACL source and dispatch proceeds", async () => {
    docs.set(DOC_ALLOWED, docRow(DOC_ALLOWED, WS_ID, USER_ID, "roles"));
    workspaceCreators.set(WS_ID, USER_ID);
    roleRows.set(DOC_ALLOWED, []);

    const res = await request(app)
      .post(`/api/archives/${ARCHIVE_ID}/copy-from-doc`)
      .send({ documentId: DOC_ALLOWED });

    expect(res.status).toBe(202);
    expect(res.body).toHaveProperty("jobId");
    expect(prisma.archiveImportJob.create).toHaveBeenCalledTimes(1);
  });

  it("workspace-mode source still dispatches through the grant arm", async () => {
    docs.set(DOC_ALLOWED, docRow(DOC_ALLOWED, WS_ID, OTHER_USER_ID, "workspace"));
    workspaceCreators.set(WS_ID, OTHER_USER_ID);
    // The default workspaceAccess stub grants USER_ID viewer on WS_ID.

    const res = await request(app)
      .post(`/api/archives/${ARCHIVE_ID}/copy-from-doc`)
      .send({ documentId: DOC_ALLOWED });

    expect(res.status).toBe(202);
    expect(res.body).toHaveProperty("jobId");
    expect(prisma.archiveImportJob.create).toHaveBeenCalledTimes(1);
  });
});
