// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 278 (RBAC-04, D-12) — document ACL administration route contract.
 *
 * Pins GET/PUT /api/documents/:documentId/acl:
 *   - strict shared schema validation (unknown mode/role/key → 400 invalid_body)
 *   - document:read / document:write permission gates (403 only here)
 *   - non-enumerating 404 document_not_found parity for restricted vs missing
 *   - GET returns { mode, roles } canonicalized, roles [] whenever mode is
 *     workspace even when stored rows exist, and emits no audit event
 *   - PUT replaces aclMode + DocumentRoleAccess rows in one transaction and
 *     awaits a content-free logEvent('document', id, 'document.acl_updated')
 *   - audit-write disposition: response waits for the awaited logEvent; a
 *     rejecting delegate still returns 200 while logger.error 'Failed to log
 *     event' fires (eventLogService never-throw contract, D-02)
 *   - GET /api/documents list rows carry aclMode and omit restricted docs
 *
 * Mock scaffold mirrors documentsReadPermission.test.ts.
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
jest.mock("../services/ragOcrService", () => ({
  extractTextFromPdf: jest.fn(),
  extractTextFromOcr: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

// Phase 278-05: logEvent stays a jest.fn for call-shape assertions while
// delegating to the real shim (so setAuditLogDelegate controls the awaited
// write and the never-throw disposition is exercised end to end).
jest.mock("../services/eventLogService", () => {
  const actual = jest.requireActual("../services/eventLogService");
  return {
    ...actual,
    logEvent: jest.fn((...args: unknown[]) => actual.logEvent(...args)),
  };
});

import request from "supertest";
import { createApp } from "../index";
import {
  generateTestToken,
  regularUser,
  adminUser,
  noDocReadUser,
  noDocWriteUser,
} from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { logEvent, setAuditLogDelegate } from "../services/eventLogService";
import { logger } from "../utils/logger";

const app = createApp();

const DOC_ID = "doc-acl-001";
const MISSING_ID = "00000000-0000-4000-8000-000000000999";
const WS_ID = "ws-acl-1";
const PROJECT_ID = "proj-acl-1";
const ACL_PATH = `/api/documents/${DOC_ID}/acl`;

const errorEnvelopeWithoutRequestId = (body: any) => {
  const { requestId, ...rest } = body?.error ?? {};
  return rest;
};

const creatorDocumentFixture = {
  id: DOC_ID,
  workspaceId: WS_ID,
  name: "restricted-doc.md",
  type: "md",
  status: "completed",
  progress: 0,
  aclMode: "workspace",
  workspace: {
    id: WS_ID,
    projectId: PROJECT_ID,
    project: { id: PROJECT_ID, createdBy: regularUser.id },
  },
};

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  setAuditLogDelegate(null);
  (getSetting as jest.Mock).mockImplementation((key: string) => ({
    value:
      key === "ADMIN_PRIVACY_MODE"
        ? "explicit"
        : key === "WORKSPACE_ROLE_ENFORCEMENT"
          ? "false"
          : "",
  }));

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === regularUser.id) return Promise.resolve(regularUser);
    if (id === adminUser.id) return Promise.resolve(adminUser);
    if (id === noDocReadUser.id) return Promise.resolve(noDocReadUser);
    if (id === noDocWriteUser.id) return Promise.resolve(noDocWriteUser);
    return Promise.resolve(null);
  });

  (prisma.document.findFirst as jest.Mock).mockResolvedValue(creatorDocumentFixture);
  (prisma.document.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.document.findUnique as jest.Mock).mockResolvedValue({
    aclMode: "workspace",
    roleAccess: [],
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WS_ID,
    deletedAt: null,
    project: { id: PROJECT_ID, createdBy: regularUser.id },
  });
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
});

afterEach(() => {
  setAuditLogDelegate(null);
  jest.restoreAllMocks();
});

describe("GET /api/documents/:documentId/acl — read contract", () => {
  it("GET /api/documents/:documentId/acl requires authentication (401 without a token)", async () => {
    const res = await request(app).get(ACL_PATH);
    expect(res.status).toBe(401);
  });

  it("rejects a caller without document:read with the legacy 403 body", async () => {
    const token = generateTestToken(noDocReadUser.id);
    const res = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(prisma.document.findFirst).not.toHaveBeenCalled();
    expect(prisma.documentRoleAccess.findMany).not.toHaveBeenCalled();
  });

  it("returns { mode: 'workspace', roles: [] } for a workspace-mode document", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.document.findUnique as jest.Mock).mockResolvedValue({
      aclMode: "workspace",
      roleAccess: [],
    });

    const res = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "workspace", roles: [] });
  });

  it("returns roles [] whenever the effective mode is workspace even when stored rows exist", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.document.findUnique as jest.Mock).mockResolvedValue({
      aclMode: "workspace",
      roleAccess: [{ role: "owner" }, { role: "viewer" }],
    });

    const res = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "workspace", roles: [] });
  });

  it("returns canonical deduped roles for roles mode (viewer, editor, owner)", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.document.findUnique as jest.Mock).mockResolvedValue({
      aclMode: "roles",
      roleAccess: [
        { role: "owner" },
        { role: "editor" },
        { role: "viewer" },
        { role: "viewer" },
        { role: "admin" },
      ],
    });

    const res = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "roles", roles: ["viewer", "editor", "owner"] });
  });

  it("returns roles [] for a fail-closed roles-mode document with no rows", async () => {
    const token = generateTestToken(regularUser.id);
    (prisma.document.findUnique as jest.Mock).mockResolvedValue({
      aclMode: "roles",
      roleAccess: [],
    });

    const res = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "roles", roles: [] });
  });

  it("returns byte-identical 404 for inaccessible and missing documents", async () => {
    const token = generateTestToken(regularUser.id);

    // Missing document.
    (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const missing = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    // Existing document the caller cannot access (foreign project, no grant).
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...creatorDocumentFixture,
      workspace: {
        ...creatorDocumentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: "other-user" },
      },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    const inaccessible = await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`);

    expect(missing.status).toBe(404);
    expect(inaccessible.status).toBe(404);
    expect(inaccessible.body.error.code).toBe("document_not_found");
    expect(inaccessible.body.error.message).toBe("Document not found");
    expect(errorEnvelopeWithoutRequestId(inaccessible.body)).toEqual(
      errorEnvelopeWithoutRequestId(missing.body),
    );
  });

  it("does not write an audit event on GET", async () => {
    const token = generateTestToken(regularUser.id);
    await request(app).get(ACL_PATH).set("Authorization", `Bearer ${token}`).expect(200);
    expect(logEvent).not.toHaveBeenCalled();
  });
});

describe("PUT /api/documents/:documentId/acl — write contract", () => {
  it("PUT /api/documents/:documentId/acl requires authentication (401 without a token)", async () => {
    const res = await request(app).put(ACL_PATH).send({ mode: "workspace", roles: [] });
    expect(res.status).toBe(401);
  });

  it("rejects a caller without document:write with 403 and writes nothing", async () => {
    const token = generateTestToken(noDocWriteUser.id);
    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "roles", roles: ["viewer"] });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("CR-01: a workspace viewer holding document:write cannot rewrite the ACL (404 non-enumerating)", async () => {
    const token = generateTestToken(regularUser.id);
    // Not the creator: the document belongs to another project owner, and the
    // caller has only a viewer WorkspaceAccess grant.
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...creatorDocumentFixture,
      workspace: {
        ...creatorDocumentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: "other-creator-user" },
      },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(args?.where?.role ? null : { userId: regularUser.id, workspaceId: WS_ID, role: "viewer" }),
    );

    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "workspace", roles: [] });

    expect(res.status).toBe(404);
    expect(errorEnvelopeWithoutRequestId(res.body)).toEqual({
      code: "document_not_found",
      message: "Document not found",
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("workspace mode: updates aclMode, clears rows, ignores supplied roles and echoes roles []", async () => {
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "workspace", roles: ["owner"] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "workspace", roles: [] });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: DOC_ID },
      data: { aclMode: "workspace" },
    });
    expect(prisma.documentRoleAccess.deleteMany).toHaveBeenCalledWith({
      where: { documentId: DOC_ID },
    });
    expect(prisma.documentRoleAccess.createMany).not.toHaveBeenCalled();
  });

  it("roles mode: replaces rows transactionally and returns the canonical echo", async () => {
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "roles", roles: ["owner", "viewer", "viewer"] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "roles", roles: ["viewer", "owner"] });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: DOC_ID },
      data: { aclMode: "roles" },
    });
    expect(prisma.documentRoleAccess.deleteMany).toHaveBeenCalledWith({
      where: { documentId: DOC_ID },
    });
    expect(prisma.documentRoleAccess.createMany).toHaveBeenCalledWith({
      data: [
        { documentId: DOC_ID, role: "viewer" },
        { documentId: DOC_ID, role: "owner" },
      ],
    });
  });

  it("accepts roles mode with roles [] as the explicit fail-closed state", async () => {
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "roles", roles: [] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "roles", roles: [] });
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: DOC_ID },
      data: { aclMode: "roles" },
    });
    expect(prisma.documentRoleAccess.deleteMany).toHaveBeenCalledWith({
      where: { documentId: DOC_ID },
    });
    expect(prisma.documentRoleAccess.createMany).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid mode", { mode: "public", roles: [] }],
    ["unknown role", { mode: "roles", roles: ["admin"] }],
    ["extra key", { mode: "workspace", roles: [], extra: true }],
    ["missing roles", { mode: "workspace" }],
  ])("rejects %s with 400 invalid_body and writes nothing", async (_label, body) => {
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_body");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
    expect(prisma.documentRoleAccess.deleteMany).not.toHaveBeenCalled();
    expect(prisma.documentRoleAccess.createMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("returns byte-identical 404 for inaccessible and missing documents", async () => {
    const token = generateTestToken(regularUser.id);
    const body = { mode: "roles", roles: ["viewer"] };

    (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const missing = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...creatorDocumentFixture,
      workspace: {
        ...creatorDocumentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: "other-user" },
      },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    const inaccessible = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    expect(missing.status).toBe(404);
    expect(inaccessible.status).toBe(404);
    expect(inaccessible.body.error.code).toBe("document_not_found");
    expect(errorEnvelopeWithoutRequestId(inaccessible.body)).toEqual(
      errorEnvelopeWithoutRequestId(missing.body),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("awaits logEvent with document.acl_updated and metadata limited to { mode, roles }", async () => {
    const token = generateTestToken(regularUser.id);
    await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "roles", roles: ["viewer", "owner"] })
      .expect(200);

    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      "document",
      DOC_ID,
      "document.acl_updated",
      regularUser.id,
      { mode: "roles", roles: ["viewer", "owner"] },
    );
    const metadata = (logEvent as jest.Mock).mock.calls[0][4];
    expect(Object.keys(metadata).sort()).toEqual(["mode", "roles"]);
    expect(JSON.stringify(metadata)).not.toContain("restricted-doc.md");
  });

  it("audit disposition: PUT waits for the awaited logEvent delegate before responding", async () => {
    const token = generateTestToken(regularUser.id);
    let resolveDelegate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      resolveDelegate = resolve;
    });
    const delegate = jest.fn((_event: any) => gate);
    setAuditLogDelegate(delegate);

    let response: any = null;
    const pending = request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "roles", roles: ["viewer"] })
      .then((res) => {
        response = res;
        return res;
      });

    await waitFor(() => delegate.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(response).toBeNull();

    expect(delegate).toHaveBeenCalledWith({
      entityType: "document",
      entityId: DOC_ID,
      action: "document.acl_updated",
      userId: regularUser.id,
      metadata: { mode: "roles", roles: ["viewer"] },
    });
    const event = delegate.mock.calls[0]![0]!;
    expect(Object.keys(event.metadata).sort()).toEqual(["mode", "roles"]);
    expect(JSON.stringify(event)).not.toContain("restricted-doc.md");

    resolveDelegate();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "roles", roles: ["viewer"] });
  });

  it("audit disposition: rejecting delegate still returns 200 with the persisted echo and logs the failure", async () => {
    const token = generateTestToken(regularUser.id);
    const errorSpy = jest.spyOn(logger, "error").mockImplementation(() => logger);
    setAuditLogDelegate(jest.fn().mockRejectedValue(new Error("audit store down")));

    const res = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send({ mode: "roles", roles: ["editor"] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mode: "roles", roles: ["editor"] });
    expect(errorSpy).toHaveBeenCalledWith(
      "Failed to log event",
      expect.objectContaining({
        entityType: "document",
        entityId: DOC_ID,
        action: "document.acl_updated",
      }),
    );
  });
});

describe("GET /api/documents — list projection and ACL omission", () => {
  type ListDocRow = {
    id: string;
    workspaceId: string;
    name: string;
    type: string;
    status: string;
    aclMode: string;
    deletedAt: null;
    createdAt: Date;
    updatedAt: Date;
    roleAccess: Array<{ role: string }>;
    workspace: {
      id: string;
      projectId: string;
      deletedAt: null;
      project: {
        id: string;
        createdBy: string;
        accessGrants?: Array<{ userId: string }>;
      };
      accessGrants?: Array<{ userId: string; role?: string }>;
    };
    _count: { dlpEntities: number };
  };

  function matchesRoleFilter(role: string | undefined, whereRole: any): boolean {
    if (whereRole === undefined) return true;
    if (typeof whereRole === "string") return role === whereRole;
    if (Array.isArray(whereRole.in)) return role !== undefined && whereRole.in.includes(role);
    return false;
  }

  function matchesWorkspaceWhere(ws: any, where: any): boolean {
    if (!ws) return false;
    if (where.deletedAt === null && ws.deletedAt !== null) return false;
    if (where.id !== undefined && ws.id !== where.id) return false;
    if (where.project) {
      if (where.project.createdBy !== undefined) {
        const createdBy = where.project.createdBy;
        if (typeof createdBy === "string") {
          if (ws.project.createdBy !== createdBy) return false;
        } else if (createdBy.in && !createdBy.in.includes(ws.project.createdBy)) {
          return false;
        }
      }
      if (where.project.accessGrants?.some) {
        const some = where.project.accessGrants.some;
        if (!(ws.project.accessGrants ?? []).some((g: any) => g.userId === some.userId)) {
          return false;
        }
      }
    }
    if (where.accessGrants?.some) {
      const some = where.accessGrants.some;
      if (
        !(ws.accessGrants ?? []).some(
          (g: any) => g.userId === some.userId && matchesRoleFilter(g.role, some.role),
        )
      ) {
        return false;
      }
    }
    if (where.accessGrants?.none) {
      const none = where.accessGrants.none;
      if ((ws.accessGrants ?? []).some((g: any) => g.userId === none.userId)) {
        return false;
      }
    }
    if (where.OR && !where.OR.some((w: any) => matchesWorkspaceWhere(ws, w))) return false;
    return true;
  }

  function matchesDocumentWhere(row: any, where: any): boolean {
    if (!where) return true;
    if (where.AND && !where.AND.every((w: any) => matchesDocumentWhere(row, w))) return false;
    if (where.deletedAt === null && row.deletedAt !== null) return false;
    if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId) return false;
    if (where.id !== undefined && typeof where.id === "string" && row.id !== where.id) return false;
    if (where.aclMode !== undefined) {
      if (typeof where.aclMode === "string") {
        if (row.aclMode !== where.aclMode) return false;
      } else if (where.aclMode.not !== undefined && row.aclMode === where.aclMode.not) {
        return false;
      }
    }
    if (where.roleAccess?.some?.role !== undefined) {
      if (!(row.roleAccess ?? []).some((r: any) => r.role === where.roleAccess.some.role)) {
        return false;
      }
    }
    if (where.workspace && !matchesWorkspaceWhere(row.workspace, where.workspace)) return false;
    if (where.OR && !where.OR.some((w: any) => matchesDocumentWhere(row, w))) return false;
    return true;
  }

  function aclListRow(
    id: string,
    opts: { aclMode: string; roles?: string[]; grants?: Array<{ userId: string; role?: string }> },
  ): ListDocRow {
    return {
      id,
      workspaceId: WS_ID,
      name: `${id}.md`,
      type: "md",
      status: "completed",
      aclMode: opts.aclMode,
      deletedAt: null,
      createdAt: new Date("2026-02-10T00:00:00.000Z"),
      updatedAt: new Date("2026-02-10T00:00:00.000Z"),
      roleAccess: (opts.roles ?? []).map((role) => ({ role })),
      workspace: {
        id: WS_ID,
        projectId: PROJECT_ID,
        deletedAt: null,
        project: { id: PROJECT_ID, createdBy: "other-user", accessGrants: [] },
        accessGrants: opts.grants ?? [],
      },
      _count: { dlpEntities: 0 },
    };
  }

  beforeEach(() => {
    (prisma.document.findMany as jest.Mock).mockImplementation((args: any) => {
      const rows = [
        aclListRow("doc-restricted", {
          aclMode: "roles",
          roles: [],
          grants: [{ userId: regularUser.id, role: "viewer" }],
        }),
        aclListRow("doc-open", {
          aclMode: "workspace",
          roles: [],
          grants: [{ userId: regularUser.id, role: "viewer" }],
        }),
      ];
      return Promise.resolve(
        rows.filter((row) => matchesDocumentWhere(row, args?.where ?? {})),
      );
    });
  });

  it("returns aclMode on list rows and omits a restricted document for a non-creator viewer", async () => {
    const token = generateTestToken(regularUser.id);
    const res = await request(app).get("/api/documents").set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.map((row: any) => row.id)).toEqual(["doc-open"]);
    expect(res.body[0].aclMode).toBe("workspace");
  });

  it("uses documentAccessWhere for the list filter (aclMode/roles arms present)", async () => {
    const token = generateTestToken(regularUser.id);
    await request(app).get("/api/documents").set("Authorization", `Bearer ${token}`).expect(200);

    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    expect(arg.where.deletedAt).toBeNull();
    expect(arg.where.OR).toHaveLength(3);
    expect(arg.where.OR[1].AND[0]).toEqual({ aclMode: { not: "roles" } });
    expect(arg.where.OR[2].AND[0]).toEqual({ aclMode: "roles" });
  });
});

describe("Phase 278-05 — non-enumerating ACL parity and permission-only 403", () => {
  function mockRolesEmptyRestrictedDocument(): void {
    // Existing roles-mode document with zero ACL rows, the caller holding only
    // a workspace viewer grant: the base grant passes and only the ACL denies.
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      ...creatorDocumentFixture,
      aclMode: "roles",
      workspace: {
        ...creatorDocumentFixture.workspace,
        project: { id: PROJECT_ID, createdBy: "other-user" },
      },
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WS_ID,
      deletedAt: null,
      project: { id: PROJECT_ID, createdBy: "other-user" },
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: regularUser.id,
      workspaceId: WS_ID,
      role: "viewer",
    });
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.documentRoleAccess.findMany as jest.Mock).mockResolvedValue([]);
  }

  function assertByteIdentical404(a: any, b: any): void {
    expect(a.status).toBe(b.status);
    expect(a.statusCode).toBe(b.statusCode);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(Object.keys(a.body.error).sort()).toEqual(Object.keys(b.body.error).sort());
    expect(errorEnvelopeWithoutRequestId(a.body)).toEqual(
      errorEnvelopeWithoutRequestId(b.body),
    );
  }

  it("GET: roles-empty restricted document and unknown id are byte-identical 404s", async () => {
    const token = generateTestToken(regularUser.id);

    (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const missing = await request(app)
      .get(`/api/documents/${MISSING_ID}/acl`)
      .set("Authorization", `Bearer ${token}`);

    mockRolesEmptyRestrictedDocument();
    const restricted = await request(app)
      .get(ACL_PATH)
      .set("Authorization", `Bearer ${token}`);

    assertByteIdentical404(missing, restricted);
    expect(restricted.body.error.code).toBe("document_not_found");
    expect(restricted.body.error.message).toBe("Document not found");
    expect(restricted.status).not.toBe(403);
  });

  it("PUT: roles-empty restricted document and unknown id are byte-identical 404s", async () => {
    const token = generateTestToken(regularUser.id);
    const body = { mode: "roles", roles: [] };

    (prisma.document.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const missing = await request(app)
      .put(`/api/documents/${MISSING_ID}/acl`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    mockRolesEmptyRestrictedDocument();
    const restricted = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    assertByteIdentical404(missing, restricted);
    expect(restricted.body.error.code).toBe("document_not_found");
    expect(restricted.body.error.message).toBe("Document not found");
    expect(restricted.status).not.toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("no 403 branch exists for ACL denial; 403 occurs only when requirePermission rejects", async () => {
    const readToken = generateTestToken(regularUser.id);
    const writeToken = generateTestToken(regularUser.id);

    mockRolesEmptyRestrictedDocument();
    const deniedGet = await request(app)
      .get(ACL_PATH)
      .set("Authorization", `Bearer ${readToken}`);
    expect(deniedGet.status).toBe(404);
    expect(deniedGet.body.error.code).toBe("document_not_found");

    const deniedPut = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${writeToken}`)
      .send({ mode: "roles", roles: [] });
    expect(deniedPut.status).toBe(404);
    expect(deniedPut.body.error.code).toBe("document_not_found");

    // 403 comes exclusively from the permission middleware, before any document
    // access evaluation.
    const noRead = await request(app)
      .get(ACL_PATH)
      .set("Authorization", `Bearer ${generateTestToken(noDocReadUser.id)}`);
    expect(noRead.status).toBe(403);
    expect(noRead.body).toEqual({ error: "Insufficient permissions" });

    const noWrite = await request(app)
      .put(ACL_PATH)
      .set("Authorization", `Bearer ${generateTestToken(noDocWriteUser.id)}`)
      .send({ mode: "roles", roles: [] });
    expect(noWrite.status).toBe(403);
    expect(noWrite.body).toEqual({ error: "Insufficient permissions" });
  });
});
