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
 * Phase 277 fix round (CR-01 / CR-02 / WR-01) extends the matrix with:
 *   - DELETE /api/workspaces/:workspaceId/images/:imageId (privacy-aware
 *     delete role-grading: viewer break-glass must not delete)
 *   - the workspace write surfaces (PUT/DELETE workspace, restore, folder
 *     create/update/delete/restore, PUT agent-config)
 *   - POST /api/projects/:projectId/access admin self-grant refusal
 *
 * Actor matrix: admin without grant, the same admin with a WorkspaceAccess
 * viewer grant (and editor grant on write surfaces), and a non-admin project
 * owner. Mode matrix: full (legacy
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

import { Readable } from "node:stream";
import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import {
  mockGetStorageProvider,
  mockProviderGetReadStream,
} from "./helpers/mockStorageProvider";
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

// UUID-shaped identities for routes that validate uuid bodies (e.g. the
// project access grant route's projectAccessBodySchema).
const ADMIN_UUID_ID = "11111111-2222-4333-8444-5555555555a1";
const PROJECT_OWNER_UUID_ID = "22222222-3333-4444-8555-6666666666b2";
const GRANTEE_UUID_ID = "33333333-4444-4555-8666-7777777777c3";

const adminUuidUser = {
  ...adminUser,
  id: ADMIN_UUID_ID,
  username: "admin-277",
  email: "admin-277@test.com",
};
const projectOwnerUser = {
  ...regularUser,
  id: PROJECT_OWNER_UUID_ID,
  username: "project-owner-277",
  email: "project-owner-277@test.com",
};
const granteeUser = {
  ...regularUser,
  id: GRANTEE_UUID_ID,
  username: "grantee-277",
  email: "grantee-277@test.com",
};

const USER_DB = [adminUser, ownerUser, adminUuidUser, projectOwnerUser, granteeUser];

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

// Image fixtures: uuid-shaped ids (response schemas validate uuid fields).
const REQ_ADMIN = "bbbbbbbb-0000-4000-8000-0000000000b1";
const REQ_OWNER = "bbbbbbbb-0000-4000-8000-0000000000b2";
const IMG_ADMIN = "cccccccc-0000-4000-8000-0000000000c1";
const IMG_OWNER = "cccccccc-0000-4000-8000-0000000000c2";

function imageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: IMG_ADMIN,
    organizationId: ORG_ID,
    workspaceId: WS_TARGET,
    chatId: null,
    userId: ADMIN_ID,
    requestId: REQ_ADMIN,
    providerId: "prov-1",
    model: "sd15",
    engine: "a1111",
    status: "succeeded",
    progress: 100,
    prompt: "MASKED:draw a cat",
    negativePrompt: null,
    params: {},
    storageKey: "org-default/images/img.png",
    mimeType: "image/png",
    sizeBytes: 11,
    width: 512,
    height: 512,
    costCents: 2,
    currency: "USD",
    errorCode: null,
    cancelRequestedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-12-08T08:00:00Z"),
    updatedAt: new Date("2026-12-08T08:00:00Z"),
    ...overrides,
  };
}

const GENERATED_IMAGE_DB = [
  imageRow(),
  imageRow({ id: IMG_OWNER, requestId: REQ_OWNER, userId: OWNER_ID }),
];

// Mutable WorkspaceAccess grant for the admin (default viewer) — flipped per
// test. `adminGrantRoles` overrides the row role when a test needs an editor+
// grant (write surfaces).
let adminGrants: Set<string>;
let adminGrantRoles: Map<string, "viewer" | "editor" | "owner">;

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
  adminGrantRoles = new Map();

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
      return Promise.resolve({
        userId,
        workspaceId,
        role: adminGrantRoles.get(workspaceId) ?? "viewer",
      });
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

  (prisma.generatedImage.findMany as jest.Mock).mockImplementation((args: any) => {
    const where = args?.where ?? {};
    return Promise.resolve(
      GENERATED_IMAGE_DB.filter(
        (r) =>
          (where.requestId === undefined || r.requestId === where.requestId) &&
          (where.workspaceId === undefined || r.workspaceId === where.workspaceId) &&
          (where.userId === undefined || r.userId === where.userId) &&
          (where.chatId === undefined || r.chatId === where.chatId) &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt !== null || r.deletedAt === null),
      ),
    );
  });
  (prisma.generatedImage.findFirst as jest.Mock).mockImplementation((args: any) => {
    const where = args?.where ?? {};
    return Promise.resolve(
      GENERATED_IMAGE_DB.find(
        (r) =>
          (where.id === undefined || r.id === where.id) &&
          (where.workspaceId === undefined || r.workspaceId === where.workspaceId) &&
          (where.userId === undefined || r.userId === where.userId) &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt !== null || r.deletedAt === null),
      ) ?? null,
    );
  });
  (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
    _sum: { sizeBytes: 0 },
  });
  (prisma.generatedImage.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

  mockProviderGetReadStream.mockImplementation(() =>
    Readable.from([Buffer.from("image-bytes")]),
  );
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

// ===========================================================================
// GET /api/workspaces/:workspaceId/image-requests/:requestId
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId/image-requests/:requestId", () => {
  it("full admin reaches its own request status (200)", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}/image-requests/${REQ_ADMIN}`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.requestId).toBe(REQ_ADMIN);
    expect(res.body.images.map((i: any) => i.imageId)).toEqual([IMG_ADMIN]);
  });

  it("admin with grant and owner reach the route's existing contract in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      adminGrants.add(WS_TARGET);
      const granted = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/image-requests/${REQ_ADMIN}`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(granted.body.images[0].imageId).toBe(IMG_ADMIN);
      // The existing actor-scoped contract: another actor's request rows 404.
      const grantedForeign = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/image-requests/${REQ_OWNER}`)
        .set(authFor(ADMIN_ID))
        .expect(404);
      expect(grantedForeign.body.error.code).toBe("image.request_not_found");
      adminGrants.delete(WS_TARGET);

      const owner = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/image-requests/${REQ_OWNER}`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(owner.body.images[0].imageId).toBe(IMG_OWNER);
    }
  });

  it("explicit/none admin without grant → 404 Workspace not found identical to unknown, before the image query", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.findMany as jest.Mock).mockClear();
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/image-requests/${REQ_ADMIN}`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody(
        (id) => `/api/workspaces/${id}/image-requests/${REQ_ADMIN}`,
        ADMIN_ID,
      );

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.generatedImage.findMany).not.toHaveBeenCalled();
    }
  });
});

// ===========================================================================
// GET /api/workspaces/:workspaceId/images/:imageId/file
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId/images/:imageId/file", () => {
  it("full admin streams its own image (200)", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}/images/${IMG_ADMIN}/file`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.body.toString()).toBe("image-bytes");
  });

  it("admin with grant and owner reach their existing image contract in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      adminGrants.add(WS_TARGET);
      const granted = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images/${IMG_ADMIN}/file`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(granted.body.toString()).toBe("image-bytes");
      adminGrants.delete(WS_TARGET);

      const owner = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images/${IMG_OWNER}/file`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(owner.body.toString()).toBe("image-bytes");
    }
  });

  it("explicit/none admin without grant → 404 Workspace not found identical to unknown, before any row or storage read", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.findFirst as jest.Mock).mockClear();
      mockGetStorageProvider.mockClear();
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images/${IMG_ADMIN}/file`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody(
        (id) => `/api/workspaces/${id}/images/${IMG_ADMIN}/file`,
        ADMIN_ID,
      );

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.generatedImage.findFirst).not.toHaveBeenCalled();
      expect(mockGetStorageProvider).not.toHaveBeenCalled();
    }
  });
});

// ===========================================================================
// GET /api/workspaces/:workspaceId/images (gallery list)
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId/images (gallery list)", () => {
  it("full admin reaches the workspace gallery (200, whole-workspace rows)", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}/images`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.items.map((i: any) => i.imageId)).toEqual(
      expect.arrayContaining([IMG_ADMIN, IMG_OWNER]),
    );
  });

  it("admin with grant and owner reach the gallery in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      adminGrants.add(WS_TARGET);
      const granted = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(granted.body.items).toHaveLength(GENERATED_IMAGE_DB.length);
      adminGrants.delete(WS_TARGET);

      const owner = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(owner.body.items).toHaveLength(GENERATED_IMAGE_DB.length);
    }
  });

  it("explicit/none admin without grant → 404 Workspace not found identical to unknown, before the image query", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.findMany as jest.Mock).mockClear();
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody(
        (id) => `/api/workspaces/${id}/images`,
        ADMIN_ID,
      );

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.generatedImage.findMany).not.toHaveBeenCalled();
    }
  });

  it("empty edge — an allowed workspace with no images returns the empty gallery shape", async () => {
    privacyMode.value = "explicit";
    const res = await request(app)
      .get(`/api/workspaces/${WS_ADMIN_OWNED}/images`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.items).toEqual([]);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.quota).toEqual({ usedBytes: 0, capBytes: null });
  });
});

// ===========================================================================
// GET /api/workspaces/:workspaceId/images/:imageId/content
// ===========================================================================
describe("admin privacy matrix — GET /api/workspaces/:workspaceId/images/:imageId/content", () => {
  it("full admin streams workspace content (200)", async () => {
    privacyMode.value = "full";
    const res = await request(app)
      .get(`/api/workspaces/${WS_TARGET}/images/${IMG_OWNER}/content`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.body.toString()).toBe("image-bytes");
  });

  it("admin with grant and owner reach the content stream in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      adminGrants.add(WS_TARGET);
      const granted = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images/${IMG_OWNER}/content`)
        .set(authFor(ADMIN_ID))
        .expect(200);
      expect(granted.body.toString()).toBe("image-bytes");
      adminGrants.delete(WS_TARGET);

      const owner = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images/${IMG_OWNER}/content`)
        .set(authFor(OWNER_ID))
        .expect(200);
      expect(owner.body.toString()).toBe("image-bytes");
    }
  });

  it("explicit/none admin without grant → 404 Workspace not found identical to unknown, before any row or storage read", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.findFirst as jest.Mock).mockClear();
      mockGetStorageProvider.mockClear();
      const denied = await request(app)
        .get(`/api/workspaces/${WS_TARGET}/images/${IMG_OWNER}/content`)
        .set(authFor(ADMIN_ID));
      const missing = await unknownWorkspaceBody(
        (id) => `/api/workspaces/${id}/images/${IMG_OWNER}/content`,
        ADMIN_ID,
      );

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.generatedImage.findFirst).not.toHaveBeenCalled();
      expect(mockGetStorageProvider).not.toHaveBeenCalled();
    }
  });
});

// ===========================================================================
// DELETE /api/workspaces/:workspaceId/images/:imageId (Phase 277 CR-01)
// ===========================================================================
describe("admin privacy matrix — DELETE /api/workspaces/:workspaceId/images/:imageId", () => {
  function deleteImage(
    userId: string,
    wsId: string = WS_TARGET,
    imageId: string = IMG_OWNER,
  ) {
    return request(app)
      .delete(`/api/workspaces/${wsId}/images/${imageId}`)
      .set(authFor(userId));
  }

  it("full admin without grant deletes any image unscoped (legacy bypass)", async () => {
    privacyMode.value = "full";
    const res = await deleteImage(ADMIN_ID);

    expect(res.status).toBe(204);
    expect(prisma.generatedImage.updateMany).toHaveBeenCalledTimes(1);
    const where = (prisma.generatedImage.updateMany as jest.Mock).mock.calls[0][0].where;
    expect(where.userId).toBeUndefined();
  });

  it("explicit/none admin without grant → 404 identical to unknown workspace, before any delete", async () => {
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.updateMany as jest.Mock).mockClear();
      const denied = await deleteImage(ADMIN_ID);
      const missing = await deleteImage(ADMIN_ID, WS_UNKNOWN);

      expect(denied.status).toBe(404);
      expect(denied.body).toEqual({ error: "Workspace not found" });
      expect(denied.body).toEqual(missing.body);
      expect(prisma.generatedImage.updateMany).not.toHaveBeenCalled();
    }
  });

  it("explicit/none admin holding only a viewer break-glass grant → 404, no delete", async () => {
    adminGrants.add(WS_TARGET);
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.updateMany as jest.Mock).mockClear();
      const res = await deleteImage(ADMIN_ID);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Workspace not found" });
      expect(prisma.generatedImage.updateMany).not.toHaveBeenCalled();
    }
    adminGrants.delete(WS_TARGET);
  });

  it("explicit/none admin with an editor grant passes the gate but deletes only its own rows", async () => {
    adminGrants.add(WS_TARGET);
    adminGrantRoles.set(WS_TARGET, "editor");
    for (const mode of ["explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.updateMany as jest.Mock).mockClear();
      const res = await deleteImage(ADMIN_ID);

      expect(res.status).toBe(204);
      const where = (prisma.generatedImage.updateMany as jest.Mock).mock.calls[0][0].where;
      expect(where.userId).toBe(ADMIN_ID);
    }
    adminGrantRoles.delete(WS_TARGET);
    adminGrants.delete(WS_TARGET);
  });

  it("owner non-admin deletes any image unscoped in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.generatedImage.updateMany as jest.Mock).mockClear();
      const res = await deleteImage(OWNER_ID);

      expect(res.status).toBe(204);
      const where = (prisma.generatedImage.updateMany as jest.Mock).mock.calls[0][0].where;
      expect(where.userId).toBeUndefined();
    }
  });
});

// ===========================================================================
// POST /api/projects/:projectId/access — admin self-grant refusal
// (Phase 277 CR-02)
// ===========================================================================
describe("admin privacy matrix — POST /api/projects/:projectId/access", () => {
  const PROJECT_ACCESS = "prj277000-0000-4000-8000-0000000000b3";
  const PROJECT_ACCESS_ROW = {
    id: PROJECT_ACCESS,
    createdBy: PROJECT_OWNER_UUID_ID,
    deletedAt: null,
  };

  beforeEach(() => {
    (prisma.project.findFirst as jest.Mock).mockResolvedValue(PROJECT_ACCESS_ROW);
    (prisma.projectAccess.upsert as jest.Mock).mockResolvedValue({});
  });

  it("admin self-grant → 403 exact error in full, explicit and none, with no upsert", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.projectAccess.upsert as jest.Mock).mockClear();
      const res = await request(app)
        .post(`/api/projects/${PROJECT_ACCESS}/access`)
        .set(authFor(ADMIN_UUID_ID))
        .send({ userId: ADMIN_UUID_ID });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        error: "Admins cannot self-grant project access; use break-glass in explicit mode",
      });
      expect(prisma.projectAccess.upsert).not.toHaveBeenCalled();
    }
  });

  it("admin granting another user still succeeds in every mode", async () => {
    for (const mode of ["full", "explicit", "none"]) {
      privacyMode.value = mode;
      (prisma.projectAccess.upsert as jest.Mock).mockClear();
      const res = await request(app)
        .post(`/api/projects/${PROJECT_ACCESS}/access`)
        .set(authFor(ADMIN_UUID_ID))
        .send({ userId: GRANTEE_UUID_ID });

      expect(res.status).toBe(200);
      expect(prisma.projectAccess.upsert).toHaveBeenCalledTimes(1);
    }
  });

  it("non-admin project owner self-grant is not affected by the admin-only refusal", async () => {
    const res = await request(app)
      .post(`/api/projects/${PROJECT_ACCESS}/access`)
      .set(authFor(PROJECT_OWNER_UUID_ID))
      .send({ userId: PROJECT_OWNER_UUID_ID });

    expect(res.status).toBe(200);
    expect(prisma.projectAccess.upsert).toHaveBeenCalledTimes(1);
  });
});

// ===========================================================================
// Workspace write surfaces (Phase 277 WR-01) — handler-level privacy gates
// ===========================================================================
describe("admin privacy matrix — workspace write surfaces", () => {
  type WriteSurface = {
    name: string;
    method: "put" | "post" | "delete";
    path: (wsId: string) => string;
    body?: Record<string, unknown>;
    successStatus: number;
    prepare: () => void;
    writeDelegate: jest.Mock;
  };

  const folderFixture = {
    id: FOLDER_TARGET,
    workspaceId: WS_TARGET,
    organizationId: ORG_ID,
    name: "Target folder",
    deletedAt: null,
  };

  const SURFACES: WriteSurface[] = [
    {
      name: "PUT /api/workspaces/:workspaceId",
      method: "put",
      path: (id) => `/api/workspaces/${id}`,
      body: { name: "Renamed workspace" },
      successStatus: 200,
      prepare: () =>
        (prisma.workspace.update as jest.Mock).mockResolvedValue({ id: WS_TARGET }),
      writeDelegate: prisma.workspace.update as jest.Mock,
    },
    {
      name: "DELETE /api/workspaces/:workspaceId",
      method: "delete",
      path: (id) => `/api/workspaces/${id}`,
      successStatus: 200,
      prepare: () =>
        (prisma.workspace.update as jest.Mock).mockResolvedValue({ id: WS_TARGET }),
      writeDelegate: prisma.workspace.update as jest.Mock,
    },
    {
      name: "PUT /api/workspaces/:workspaceId/restore",
      method: "put",
      path: (id) => `/api/workspaces/${id}/restore`,
      successStatus: 200,
      prepare: () =>
        (prisma.workspace.update as jest.Mock).mockResolvedValue({ id: WS_TARGET }),
      writeDelegate: prisma.workspace.update as jest.Mock,
    },
    {
      name: "POST /api/workspaces/:workspaceId/folders",
      method: "post",
      path: (id) => `/api/workspaces/${id}/folders`,
      body: { name: "New folder" },
      successStatus: 201,
      prepare: () =>
        (prisma.chatFolder.create as jest.Mock).mockResolvedValue(folderFixture),
      writeDelegate: prisma.chatFolder.create as jest.Mock,
    },
    {
      name: "PUT /api/workspaces/:workspaceId/folders/:folderId",
      method: "put",
      path: (id) => `/api/workspaces/${id}/folders/${FOLDER_TARGET}`,
      body: { name: "Renamed folder" },
      successStatus: 200,
      prepare: () => {
        (prisma.chatFolder.findFirst as jest.Mock).mockResolvedValue(folderFixture);
        (prisma.chatFolder.update as jest.Mock).mockResolvedValue(folderFixture);
      },
      writeDelegate: prisma.chatFolder.update as jest.Mock,
    },
    {
      name: "DELETE /api/workspaces/:workspaceId/folders/:folderId",
      method: "delete",
      path: (id) => `/api/workspaces/${id}/folders/${FOLDER_TARGET}`,
      successStatus: 200,
      prepare: () => {
        (prisma.chatFolder.findFirst as jest.Mock).mockResolvedValue(folderFixture);
        (prisma.chatFolder.update as jest.Mock).mockResolvedValue(folderFixture);
        (prisma.chat.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
        (prisma.$transaction as jest.Mock).mockResolvedValue([]);
      },
      writeDelegate: prisma.chatFolder.update as jest.Mock,
    },
    {
      name: "PUT /api/workspaces/:workspaceId/folders/:folderId/restore",
      method: "put",
      path: (id) => `/api/workspaces/${id}/folders/${FOLDER_TARGET}/restore`,
      successStatus: 200,
      prepare: () => {
        (prisma.chatFolder.findFirst as jest.Mock).mockResolvedValue({
          ...folderFixture,
          deletedAt: new Date("2026-12-01T00:00:00Z"),
        });
        (prisma.chatFolder.update as jest.Mock).mockResolvedValue(folderFixture);
      },
      writeDelegate: prisma.chatFolder.update as jest.Mock,
    },
    {
      name: "PUT /api/workspaces/:workspaceId/agent-config",
      method: "put",
      path: (id) => `/api/workspaces/${id}/agent-config`,
      body: { systemPrompt: "Updated prompt" },
      successStatus: 200,
      prepare: () =>
        (prisma.workspaceAgentConfig.upsert as jest.Mock).mockResolvedValue(
          AGENT_CONFIG_TARGET,
        ),
      writeDelegate: prisma.workspaceAgentConfig.upsert as jest.Mock,
    },
  ];

  function sendSurface(
    surface: WriteSurface,
    userId: string,
    wsId: string = WS_TARGET,
  ) {
    const path = surface.path(wsId);
    const req =
      surface.method === "put"
        ? request(app).put(path)
        : surface.method === "post"
          ? request(app).post(path)
          : request(app).delete(path);
    return req.set(authFor(userId)).send(surface.body ?? {});
  }

  it.each(SURFACES)(
    "$name — explicit/none ungranted admin → 404 non-enumerating, no write",
    async (surface) => {
      for (const mode of ["explicit", "none"]) {
        privacyMode.value = mode;
        surface.prepare();
        surface.writeDelegate.mockClear();
        const denied = await sendSurface(surface, ADMIN_ID);
        const missing = await sendSurface(surface, ADMIN_ID, WS_UNKNOWN);

        expect(denied.status).toBe(404);
        expect(denied.body).toEqual({ error: "Workspace not found" });
        expect(denied.body).toEqual(missing.body);
        expect(surface.writeDelegate).not.toHaveBeenCalled();
      }
    },
  );

  it.each(SURFACES)(
    "$name — explicit/none viewer break-glass admin → 404, no write",
    async (surface) => {
      adminGrants.add(WS_TARGET);
      for (const mode of ["explicit", "none"]) {
        privacyMode.value = mode;
        surface.prepare();
        surface.writeDelegate.mockClear();
        const res = await sendSurface(surface, ADMIN_ID);

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: "Workspace not found" });
        expect(surface.writeDelegate).not.toHaveBeenCalled();
      }
      adminGrants.delete(WS_TARGET);
    },
  );

  it.each(SURFACES)(
    "$name — full admin without grant keeps the legacy bypass",
    async (surface) => {
      privacyMode.value = "full";
      surface.prepare();
      surface.writeDelegate.mockClear();
      const res = await sendSurface(surface, ADMIN_ID);

      expect(res.status).toBe(surface.successStatus);
      expect(surface.writeDelegate).toHaveBeenCalled();
    },
  );

  it.each(SURFACES)(
    "$name — explicit/none editor-granted admin is allowed",
    async (surface) => {
      adminGrants.add(WS_TARGET);
      adminGrantRoles.set(WS_TARGET, "editor");
      for (const mode of ["explicit", "none"]) {
        privacyMode.value = mode;
        surface.prepare();
        surface.writeDelegate.mockClear();
        const res = await sendSurface(surface, ADMIN_ID);

        expect(res.status).toBe(surface.successStatus);
        expect(surface.writeDelegate).toHaveBeenCalled();
      }
      adminGrantRoles.delete(WS_TARGET);
      adminGrants.delete(WS_TARGET);
    },
  );

  it.each(SURFACES)(
    "$name — non-admin owner is allowed in every mode",
    async (surface) => {
      for (const mode of ["full", "explicit", "none"]) {
        privacyMode.value = mode;
        surface.prepare();
        surface.writeDelegate.mockClear();
        const res = await sendSurface(surface, OWNER_ID);

        expect(res.status).toBe(surface.successStatus);
        expect(surface.writeDelegate).toHaveBeenCalled();
      }
    },
  );

  it("restore resolves ownership on a soft-deleted workspace only via includeSoftDeleted", async () => {
    const WS_DELETED = "ws2770000-0000-4000-8000-0000000000c3";
    (prisma.workspace.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      if (where.id !== WS_DELETED) return Promise.resolve(null);
      // Default resolver scope excludes soft-deleted rows; only the restore
      // gate's includeSoftDeleted path (no deletedAt filter) sees the row.
      if (where.deletedAt === null) return Promise.resolve(null);
      return Promise.resolve({
        id: WS_DELETED,
        projectId: PROJECT_TARGET,
        project: { id: PROJECT_TARGET, createdBy: OWNER_ID },
        deletedAt: new Date("2026-12-01T00:00:00Z"),
      });
    });
    (prisma.workspace.update as jest.Mock).mockResolvedValue({
      id: WS_DELETED,
      deletedAt: null,
    });

    privacyMode.value = "explicit";
    const adminDenied = await request(app)
      .put(`/api/workspaces/${WS_DELETED}/restore`)
      .set(authFor(ADMIN_ID));
    expect(adminDenied.status).toBe(404);
    expect(adminDenied.body).toEqual({ error: "Workspace not found" });

    const ownerRes = await request(app)
      .put(`/api/workspaces/${WS_DELETED}/restore`)
      .set(authFor(OWNER_ID));
    expect(ownerRes.status).toBe(200);
  });
});

// ===========================================================================
// Cross-surface parity — explicit === none on every covered surface, and full
// differs only by allowing the ungranted admin (D-05).
// ===========================================================================
describe("admin privacy matrix — cross-surface mode parity", () => {
  const CONTENT_SURFACES: Array<{ name: string; path: (wsId: string) => string }> = [
    { name: "workspace detail", path: (id) => `/api/workspaces/${id}` },
    { name: "workspace folders", path: (id) => `/api/workspaces/${id}/folders` },
    { name: "workspace agent-config", path: (id) => `/api/workspaces/${id}/agent-config` },
    { name: "image request status", path: (id) => `/api/workspaces/${id}/image-requests/${REQ_ADMIN}` },
    { name: "image file", path: (id) => `/api/workspaces/${id}/images/${IMG_ADMIN}/file` },
    { name: "image gallery list", path: (id) => `/api/workspaces/${id}/images` },
    { name: "image gallery content", path: (id) => `/api/workspaces/${id}/images/${IMG_OWNER}/content` },
  ];

  it.each(CONTENT_SURFACES)(
    "$name — explicit === none (404) and full allows the ungranted admin",
    async ({ path }) => {
      privacyMode.value = "explicit";
      const explicit = await request(app).get(path(WS_TARGET)).set(authFor(ADMIN_ID));
      privacyMode.value = "none";
      const none = await request(app).get(path(WS_TARGET)).set(authFor(ADMIN_ID));
      const unknown = await request(app).get(path(WS_UNKNOWN)).set(authFor(ADMIN_ID));

      expect(explicit.status).toBe(404);
      expect(none.status).toBe(explicit.status);
      expect(none.body).toEqual(explicit.body);
      expect(explicit.body).toEqual({ error: "Workspace not found" });
      expect(explicit.body).toEqual(unknown.body);

      privacyMode.value = "full";
      const full = await request(app).get(path(WS_TARGET)).set(authFor(ADMIN_ID));
      expect(full.status).toBe(200);
      expect(full.body).not.toEqual(explicit.body);
    },
  );

  it("GET /api/workspaces list — explicit === none and full includes the ungranted workspace", async () => {
    privacyMode.value = "explicit";
    const explicit = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);
    privacyMode.value = "none";
    const none = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);

    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect(explicit.body.map((w: any) => w.id)).not.toContain(WS_TARGET);

    privacyMode.value = "full";
    const full = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);
    expect(full.body.map((w: any) => w.id)).toContain(WS_TARGET);
    expect(full.body).not.toEqual(explicit.body);
  });
});
