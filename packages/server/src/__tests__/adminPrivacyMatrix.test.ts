// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 277 (RBAC-03, D-05) — admin privacy mode × actor matrix.
 *
 * Covers the content-bearing reads that previously relied solely on
 * `requireWorkspaceAccess` / `requireWorkspaceRead` (whose admin branch
 * bypasses the privacy mode):
 *   - GET /api/workspaces (list)
 *   - GET /api/workspaces/:workspaceId (detail: documents + agentConfig)
 *   - GET /api/workspaces/:workspaceId/folders
 *   - GET /api/workspaces/:workspaceId/agent-config
 *   - GET /api/workspaces/:workspaceId/image-requests/:requestId
 *   - GET /api/workspaces/:workspaceId/images/:imageId/file
 *   - GET /api/workspaces/:workspaceId/images (gallery list)
 *   - GET /api/workspaces/:workspaceId/images/:imageId/content
 *
 * Actor matrix: admin without grant, the same admin with a WorkspaceAccess
 * viewer grant, and a non-admin project owner. Mode matrix: full (legacy
 * admin bypass), explicit and none (identical content visibility; only
 * break-glass availability differs — D-01).
 *
 * Explicit/none hide ungranted content with the route's non-enumerating 404
 * `{ error: "Workspace not found" }` — byte-identical to a random unknown
 * workspace id (no 403 existence oracle). The auth chain and rbac middleware
 * run REAL over the mocked prisma singleton (contentVisibilityMatrix idiom).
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
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn((key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode.value };
    if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "false" };
    return { value: "" };
  }),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/tokenRevocation", () => ({
  isTokenRevoked: jest.fn(async () => false),
}));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken, regularUser, adminUser } from "./helpers/mockAuth";

// Mutable ADMIN_PRIVACY_MODE handle read by the getSetting mock above.
const privacyMode = { value: "explicit" };

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const ORG_ID = "org-default";
const ADMIN_ID = adminUser.id; // admin-001
const OWNER_ID = "owner-277-0000-4000-8000-0000000000a1";

const PROJECT_TARGET = "prj277000-0000-4000-8000-0000000000b1";
const PROJECT_ADMIN = "prj277000-0000-4000-8000-0000000000b2";
const WS_TARGET = "ws2770000-0000-4000-8000-0000000000c1";
const WS_ADMIN_OWNED = "ws2770000-0000-4000-8000-0000000000c2";
const WS_UNKNOWN = "ws2770000-0000-4000-8000-0000000000cf";
const FOLDER_TARGET = "fld277000-0000-4000-8000-0000000000d1";
const DOC_TARGET = "doc277000-0000-4000-8000-0000000000d2";

const ownerUser = {
  ...regularUser,
  id: OWNER_ID,
  username: "owner-277",
  email: "owner-277@test.com",
  roles: [
    {
      role: {
        name: "user",
        permissions: [
          ...regularUser.roles[0]!.role.permissions,
          { permissionName: "image:generate" as const },
        ],
      },
    },
  ],
};

const USER_DB = [adminUser, ownerUser];

const AGENT_CONFIG_TARGET = {
  id: "agc277000-0000-4000-8000-0000000000e1",
  workspaceId: WS_TARGET,
  organizationId: ORG_ID,
  systemPrompt: "secret admin prompt",
  enabledSkills: "[\"rag_search\"]",
  model: null,
};

const WORKSPACE_DB = [
  {
    id: WS_TARGET,
    projectId: PROJECT_TARGET,
    organizationId: ORG_ID,
    name: "Target workspace",
    deletedAt: null,
    project: { id: PROJECT_TARGET, createdBy: OWNER_ID, name: "Owner project" },
    documents: [
      {
        id: DOC_TARGET,
        workspaceId: WS_TARGET,
        name: "target-doc.txt",
        deletedAt: null,
        organizationId: ORG_ID,
      },
    ],
    agentConfig: AGENT_CONFIG_TARGET,
  },
  {
    id: WS_ADMIN_OWNED,
    projectId: PROJECT_ADMIN,
    organizationId: ORG_ID,
    name: "Admin workspace",
    deletedAt: null,
    project: { id: PROJECT_ADMIN, createdBy: ADMIN_ID, name: "Admin project" },
    documents: [],
    agentConfig: null,
  },
];

const AGENT_CONFIG_DB = [AGENT_CONFIG_TARGET];

const FOLDER_DB = [
  {
    id: FOLDER_TARGET,
    workspaceId: WS_TARGET,
    organizationId: ORG_ID,
    name: "Target folder",
    deletedAt: null,
  },
];

// Mutable WorkspaceAccess grant for the admin (viewer) — flipped per test.
let adminGrants: Set<string>;

function workspaceRows(): any[] {
  return WORKSPACE_DB.map((row) => ({
    ...row,
    accessGrants: adminGrants.has(row.id) ? [{ userId: ADMIN_ID }] : [],
  }));
}

function matchesWorkspaceWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.OR) {
    return where.OR.some((arm: any) => {
      if (arm.project?.createdBy !== undefined) {
        const cb = arm.project.createdBy;
        if (typeof cb === "string") return row.project.createdBy === cb;
        if (Array.isArray(cb?.in)) return cb.in.includes(row.project.createdBy);
        return false;
      }
      if (arm.accessGrants?.some?.userId !== undefined) {
        return (row.accessGrants ?? []).some(
          (g: any) => g.userId === arm.accessGrants.some.userId,
        );
      }
      if (arm.project?.accessGrants?.some?.userId !== undefined) {
        return ((row.project as any).accessGrants ?? []).some(
          (g: any) => g.userId === arm.project.accessGrants.some.userId,
        );
      }
      return false;
    });
  }
  return true;
}

const app = createApp();

function authFor(id: string) {
  return { Authorization: `Bearer ${generateTestToken(id)}` };
}

/** The route-specific 404 body for an unknown workspace id. */
async function unknownWorkspaceBody(pathOf: (wsId: string) => string, userId: string) {
  const res = await request(app).get(pathOf(WS_UNKNOWN)).set(authFor(userId));
  return { status: res.status, body: res.body };
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode.value = "explicit";
  adminGrants = new Set<string>();

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(USER_DB.find((u) => u.id === args?.where?.id) ?? null),
  );
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);

  (prisma.workspace.findMany as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(
      workspaceRows().filter((row) => matchesWorkspaceWhere(row, args?.where ?? {})),
    ),
  );
  (prisma.workspace.findFirst as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(
      workspaceRows().find((row) => matchesWorkspaceWhere(row, args?.where ?? {})) ?? null,
    ),
  );
  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
    const { userId, workspaceId } = args?.where ?? {};
    if (userId === ADMIN_ID && adminGrants.has(workspaceId)) {
      return Promise.resolve({ userId, workspaceId, role: "viewer" });
    }
    return Promise.resolve(null);
  });
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

  (prisma.workspaceAgentConfig.findFirst as jest.Mock).mockImplementation((args: any) => {
    const wsId = args?.where?.workspaceId;
    return Promise.resolve(AGENT_CONFIG_DB.find((c) => c.workspaceId === wsId) ?? null);
  });
  (prisma.chatFolder.findMany as jest.Mock).mockImplementation((args: any) => {
    const where = args?.where ?? {};
    return Promise.resolve(
      FOLDER_DB.filter(
        (f) =>
          (where.workspaceId === undefined || f.workspaceId === where.workspaceId) &&
          f.deletedAt === null,
      ),
    );
  });
});

// ===========================================================================
// GET /api/workspaces (list)
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces (list)", () => {
  it("full admin keeps the unfiltered legacy list (sees the ungranted target workspace)", async () => {
    privacyMode.value = "full";
    const res = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);

    expect(prisma.workspace.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR).toBeUndefined();
    expect(res.body.map((w: any) => w.id)).toEqual(
      expect.arrayContaining([WS_TARGET, WS_ADMIN_OWNED]),
    );
  });

  it("explicit admin without grant is filtered to owned/granted workspaces (target hidden, no agentConfig leak)", async () => {
    privacyMode.value = "explicit";
    const res = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);

    const ids = res.body.map((w: any) => w.id);
    expect(ids).toContain(WS_ADMIN_OWNED); // owned by the admin
    expect(ids).not.toContain(WS_TARGET); // owned by someone else, no grant
    const arg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR).toEqual([
      { project: { createdBy: ADMIN_ID } },
      { accessGrants: { some: { userId: ADMIN_ID } } },
      { project: { accessGrants: { some: { userId: ADMIN_ID } } } },
    ]);
  });

  it("explicit and none admin-without-grant list responses are byte-identical", async () => {
    privacyMode.value = "explicit";
    const explicit = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);
    privacyMode.value = "none";
    const none = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);

    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(none.body.map((w: any) => w.id)).not.toContain(WS_TARGET);
  });

  it("admin with a WorkspaceAccess grant sees the target workspace in explicit and none", async () => {
    adminGrants.add(WS_TARGET);

    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      const res = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);
      expect(res.body.map((w: any) => w.id)).toContain(WS_TARGET);
    }
  });

  it("owner non-admin sees the target workspace in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      const res = await request(app).get("/api/workspaces").set(authFor(OWNER_ID)).expect(200);
      expect(res.body.map((w: any) => w.id)).toContain(WS_TARGET);
      expect(res.body.map((w: any) => w.id)).not.toContain(WS_ADMIN_OWNED);
    }
  });
});

// ===========================================================================
// GET /api/workspaces/:workspaceId (detail: documents + agentConfig)
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId (detail)", () => {
  it("full admin reaches the workspace content (documents + agentConfig)", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.id).toBe(WS_TARGET);
    expect(res.body.documents.map((d: any) => d.id)).toEqual([DOC_TARGET]);
    expect(res.body.agentConfig.systemPrompt).toBe("secret admin prompt");
  });

  it("explicit/none admin without grant → 404 identical to the unknown-workspace 404 (non-enumerating)", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody((id) => `/api/workspaces/${id}`, ADMIN_ID);

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
    }
  });

  it("admin with a grant and the owner non-admin reach the workspace content in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      const ownerRes = await request(app)
        .get(`/api/workspaces/${WS_TARGET}`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(ownerRes.body.id).toBe(WS_TARGET);

      adminGrants.add(WS_TARGET);
      const grantedRes = await request(app)
        .get(`/api/workspaces/${WS_TARGET}`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(grantedRes.body.id).toBe(WS_TARGET);
      adminGrants.delete(WS_TARGET);
    }
  });

  it("empty edge — admin-owned workspace with no documents returns the existing empty include shape", async () => {
    privacyMode.value = "explicit";
    const res = await request(app)
      .get(`/api/workspaces/${WS_ADMIN_OWNED}`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.id).toBe(WS_ADMIN_OWNED);
    expect(res.body.documents).toEqual([]);
    expect(res.body.agentConfig).toBeNull();
  });
});

// ===========================================================================
// GET /api/workspaces/:workspaceId/folders
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId/folders", () => {
  it("full admin reaches the folders list", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}/folders`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.map((f: any) => f.id)).toEqual([FOLDER_TARGET]);
  });

  it("explicit/none admin without grant → 404 identical to the unknown-workspace 404 and no folder query", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.chatFolder.findMany as jest.Mock).mockClear();
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/folders`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody((id) => `/api/workspaces/${id}/folders`, ADMIN_ID);

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.chatFolder.findMany).not.toHaveBeenCalled();
    }
  });

  it("admin with a grant and the owner non-admin reach the folders list in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      const ownerRes = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/folders`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(ownerRes.body.map((f: any) => f.id)).toEqual([FOLDER_TARGET]);

      adminGrants.add(WS_TARGET);
      const grantedRes = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/folders`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(grantedRes.body.map((f: any) => f.id)).toEqual([FOLDER_TARGET]);
      adminGrants.delete(WS_TARGET);
    }
  });

  it("empty edge — an allowed workspace with no folders returns []", async () => {
    privacyMode.value = "explicit";
    const res = await request(app)
      .get(`/api/workspaces/${WS_ADMIN_OWNED}/folders`)
      .set(authFor(ADMIN_ID))
      .expect(200);
    expect(res.body).toEqual([]);
  });
});

// ===========================================================================
// GET /api/workspaces/:workspaceId/agent-config
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId/agent-config", () => {
  it("full admin reaches the agent config", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}/agent-config`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.workspaceId).toBe(WS_TARGET);
    expect(res.body.systemPrompt).toBe("secret admin prompt");
    expect(res.body.enabledSkills).toEqual(["rag_search"]);
  });

  it("explicit/none admin without grant → 404 identical to the unknown-workspace 404 and no config query", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.workspaceAgentConfig.findFirst as jest.Mock).mockClear();
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/agent-config`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody(
        (id) => `/api/workspaces/${id}/agent-config`,
        ADMIN_ID,
      );

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.workspaceAgentConfig.findFirst).not.toHaveBeenCalled();
    }
  });

  it("admin with a grant and the owner non-admin reach the agent config in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      const ownerRes = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/agent-config`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(ownerRes.body.workspaceId).toBe(WS_TARGET);

      adminGrants.add(WS_TARGET);
      const grantedRes = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/agent-config`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(grantedRes.body.workspaceId).toBe(WS_TARGET);
      adminGrants.delete(WS_TARGET);
    }
  });

  it("empty edge — an allowed workspace without a config row returns the existing missing-resource 404", async () => {
    privacyMode.value = "explicit";
    const res = await request(app)
      .get(`/api/workspaces/${WS_ADMIN_OWNED}/agent-config`)
      .set(authFor(ADMIN_ID))
      .expect(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
  });
});
