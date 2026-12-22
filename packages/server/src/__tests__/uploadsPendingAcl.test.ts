// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 278 (D-07) — GET /api/uploads/pending ACL omission.
 *
 * Pins the pending-uploads surface against the shared ACL predicate:
 *   - a draft whose ragJobId points to a roles-mode empty-ACL live document
 *     is silently omitted;
 *   - a draft with ragJobId null is kept;
 *   - a draft whose ragJobId points to a missing document is kept with
 *     ragStatus null;
 *   - a draft pointing to an accessible document is kept;
 *   - the draft owner/creator still sees their own restricted document via
 *     the creator arm.
 */

import "./helpers/setupEnv";
import express from "express";
import request from "supertest";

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
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

const DEFAULT_USER = {
  id: "user-278",
  roles: [
    {
      role: {
        name: "user",
        permissions: [
          { permissionName: "document:read" },
          { permissionName: "document:write" },
        ],
      },
    },
  ],
};

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = DEFAULT_USER.id;
    req.user = DEFAULT_USER;
    next();
  },
  apiKeyMiddleware: (_req: any, _res: any, next: any) => next(),
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: (_req: any, _res: any, next: any) => next(),
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
  resolveWorkspaceRole: jest.fn(async () => "owner"),
  resolveChatWorkspaceRole: jest.fn(async () => "owner"),
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn((key: string) =>
    key === "ADMIN_PRIVACY_MODE" ? { value: "explicit" } : { value: "false" },
  ),
}));

jest.mock("../routes/documents", () => ({
  forwardToCollector: jest.fn(() => Promise.resolve()),
  __esModule: true,
  default: { use: () => {} },
}));

import uploadRoutes from "../routes/uploads";
import prisma from "../utils/prisma";

const WS_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "user-278";
const OTHER_CREATOR = "creator-278";
const PROJ_ID = "proj-278";

const DOC_RESTRICTED = "10000000-0000-4000-8000-000000000001";
const DOC_ACCESSIBLE = "10000000-0000-4000-8000-000000000002";
const DOC_CREATOR = "10000000-0000-4000-8000-000000000003";
const DOC_MISSING = "10000000-0000-4000-8000-0000000000ff";

type DocRow = {
  id: string;
  aclMode: string;
  deletedAt: null;
  roleAccess: Array<{ role: string }>;
  workspace: {
    deletedAt: null;
    project: { createdBy: string };
    accessGrants?: Array<{ userId: string; role?: string }>;
  };
};

const DOC_DB: DocRow[] = [
  {
    id: DOC_RESTRICTED,
    aclMode: "roles",
    deletedAt: null,
    roleAccess: [],
    workspace: {
      deletedAt: null,
      project: { createdBy: OTHER_CREATOR },
      accessGrants: [{ userId: USER_ID, role: "viewer" }],
    },
  },
  {
    id: DOC_ACCESSIBLE,
    aclMode: "workspace",
    deletedAt: null,
    roleAccess: [],
    workspace: {
      deletedAt: null,
      project: { createdBy: OTHER_CREATOR },
      accessGrants: [{ userId: USER_ID, role: "viewer" }],
    },
  },
  {
    id: DOC_CREATOR,
    aclMode: "roles",
    deletedAt: null,
    roleAccess: [],
    workspace: {
      deletedAt: null,
      project: { createdBy: USER_ID },
    },
  },
];

function matchWorkspace(ws: any, where: any): boolean {
  if (!where) return true;
  if (where.deletedAt === null && ws.deletedAt !== null) return false;
  if (where.accessGrants?.some) {
    const some = where.accessGrants.some;
    const ok = (ws.accessGrants ?? []).some((g: any) => {
      if (g.userId !== some.userId) return false;
      if (some.role === undefined) return true;
      if (typeof some.role === "string") return g.role === some.role;
      if (Array.isArray(some.role.in)) return some.role.in.includes(g.role);
      return false;
    });
    if (!ok) return false;
  }
  if (where.accessGrants?.none) {
    if ((ws.accessGrants ?? []).some((g: any) => g.userId === where.accessGrants.none.userId)) {
      return false;
    }
  }
  if (where.project?.createdBy !== undefined) {
    const cb = where.project.createdBy;
    if (typeof cb === "string") {
      if (ws.project.createdBy !== cb) return false;
    } else if (cb && Array.isArray(cb.in)) {
      if (!cb.in.includes(ws.project.createdBy)) return false;
    } else {
      return false;
    }
  }
  if (where.project?.accessGrants?.some) {
    const some = where.project.accessGrants.some;
    if (!(ws.project.accessGrants ?? []).some((g: any) => g.userId === some.userId)) {
      return false;
    }
  }
  if (where.OR && !where.OR.some((arm: any) => matchWorkspace(ws, arm))) {
    return false;
  }
  return true;
}

function matchDoc(row: DocRow, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchDoc(row, m))) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.id !== undefined) {
    if (typeof where.id === "string") {
      if (row.id !== where.id) return false;
    } else if (Array.isArray(where.id.in)) {
      if (!where.id.in.includes(row.id)) return false;
    }
  }
  if (where.aclMode !== undefined) {
    if (typeof where.aclMode === "string") {
      if (row.aclMode !== where.aclMode) return false;
    } else if (where.aclMode.not !== undefined && row.aclMode === where.aclMode.not) {
      return false;
    }
  }
  if (where.roleAccess?.some?.role !== undefined) {
    if (!(row.roleAccess ?? []).some((r) => r.role === where.roleAccess.some.role)) {
      return false;
    }
  }
  if (where.workspace !== undefined && !matchWorkspace(row.workspace, where.workspace)) {
    return false;
  }
  if (where.OR && !where.OR.some((arm: any) => matchDoc(row, arm))) return false;
  return true;
}

function draftRow(id: string, ragJobId: string | null) {
  return {
    id,
    uploadedBy: USER_ID,
    workspaceId: WS_ID,
    organizationId: "org-default",
    deletedAt: null,
    parseStatus: "uploaded",
    originalName: `${id}.md`,
    fileSize: 10,
    mimeType: "text/markdown",
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    ragEnabled: false,
    kbEnabled: false,
    ragJobId,
    kbJobId: null,
    assignedArchiveId: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  };
}

const app = express();
app.use(express.json());
app.use("/api/uploads", uploadRoutes);

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "org-default",
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WS_ID,
    projectId: PROJ_ID,
    organizationId: "org-default",
    allowMemberUploads: true,
    project: { id: PROJ_ID, createdBy: USER_ID },
  });
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.document.findMany as jest.Mock).mockImplementation((args: any) => {
    const where = args?.where ?? {};
    return Promise.resolve(DOC_DB.filter((row) => matchDoc(row, where)).map((r) => ({ id: r.id })));
  });
  (prisma.document.findUnique as jest.Mock).mockImplementation((args: any) => {
    const row = DOC_DB.find((r) => r.id === args?.where?.id);
    return Promise.resolve(row ? { id: row.id, status: "completed", progress: 100 } : null);
  });
  (prisma.uploadDraft.update as jest.Mock).mockResolvedValue({});
});

describe("Phase 278 (D-07) — GET /api/uploads/pending ACL omission", () => {
  it("omits restricted-document drafts while keeping null, missing, accessible and creator drafts", async () => {
    const drafts = [
      draftRow("draft-restricted", DOC_RESTRICTED),
      draftRow("draft-null", null),
      draftRow("draft-missing", DOC_MISSING),
      draftRow("draft-accessible", DOC_ACCESSIBLE),
      draftRow("draft-creator", DOC_CREATOR),
    ];
    (prisma.uploadDraft.findMany as jest.Mock).mockResolvedValue(drafts);

    const res = await request(app).get(`/api/uploads/pending?workspaceId=${WS_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.map((d: any) => d.id)).toEqual([
      "draft-null",
      "draft-missing",
      "draft-accessible",
      "draft-creator",
    ]);
    const missing = res.body.find((d: any) => d.id === "draft-missing");
    expect(missing.ragStatus).toBeNull();
    const accessible = res.body.find((d: any) => d.id === "draft-accessible");
    expect(accessible.ragStatus).toBe("completed");
    expect(res.body.some((d: any) => d.id === "draft-restricted")).toBe(false);
  });

  it("keeps a non-restricted draft when no referenced document is restricted", async () => {
    const drafts = [draftRow("draft-null", null), draftRow("draft-accessible", DOC_ACCESSIBLE)];
    (prisma.uploadDraft.findMany as jest.Mock).mockResolvedValue(drafts);

    const res = await request(app).get(`/api/uploads/pending?workspaceId=${WS_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.map((d: any) => d.id)).toEqual(["draft-null", "draft-accessible"]);
  });
});
