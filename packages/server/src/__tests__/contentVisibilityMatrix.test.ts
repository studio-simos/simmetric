// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 215 (VIS-06) — the per-role CONTENT VISIBILITY MATRIX (RESEARCH
 * §Validation Architecture + PATTERNS §H2): admin arg-pin / agency in-pin /
 * sub-user self-only / foreign 404 non-enumerating, per surface.
 *
 * Harness: the workspaceAccess.routes.test.ts idiom — supertest + createApp()
 * over the analyticsVisibilityRoutes.test.ts heavy-mock prisma scaffold. The
 * auth chain runs REAL (verifyToken → getCachedUserWithRoles over the mocked
 * prisma singleton); the rbac middleware runs REAL — only tokenRevocation and
 * redis are mocked. The REAL getVisibilityScope resolves per request over the
 * mocked `userSponsorship.findMany` table (sponsorship rows are FILTERED by
 * the where's sponsorId — the PATTERNS §H2 discipline), so the scope
 * resolution under test is the production code path, never a stub.
 *
 * The prisma list/detail mocks RESPECT the where they receive (filter rows by
 * the where-criteria) — response-level exclusion pins prove END-TO-END
 * enforcement: a foreign row present in the "DB" never reaches a response
 * because the QUERY narrowed it, not because of a post-filter.
 *
 * Plans 02-06 EXTEND this file per surface (documents/uploads, archives+wiki,
 * workspaces list, chat-pin 404 bodies...). Do not restructure the scaffold.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    // withSoftDelete is a passthrough in tests (mock prisma doesn't apply
    // the extension) — where-arms arrive at the mocks unmodified.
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

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

// Plan 03 (documents edit-grade rollup): the PUT /text happy path rewrites
// the stored source through the provider — the shared mock module (the
// documentsTextEdit/documentIdor idiom) keeps the matrix off the filesystem.
jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // Phase 189 (D-13): the graded middlewares read WORKSPACE_ROLE_ENFORCEMENT
  // via getSetting — default shadow ("false"); write-grade pins live in
  // workspaceAccess.routes.test.ts, this matrix pins the binary gates.
  // Phase 277 (RBAC-03, plan 06): accessService reads ADMIN_PRIVACY_MODE
  // through getSetting — a mutable handle defaults to "explicit" (unchanged
  // fail-closed behavior for every existing pin) and the legacy admin pins
  // (ws-d, wl-c) flip it to "full".
  getSetting: jest.fn((key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode.value };
    return { value: "false" };
  }),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// Plan 05 (archives/wiki surface): the reindex route's FS-backed index
// rebuild is stubbed — the matrix pins the SCOPE layer, never the
// filesystem (the archiveService/FS behavior is archives.test.ts's).
jest.mock("../services/archivePageService", () => {
  const actual = jest.requireActual("../services/archivePageService");
  return {
    ...actual,
    rebuildIndex: jest.fn().mockResolvedValue({ reindexed: 0, errors: [] }),
  };
});
jest.mock("../services/archiveIndexService", () => ({
  rebuildAllIndexFiles: jest.fn().mockResolvedValue({ reindexed: 0, errors: [] }),
}));

// Plan 06 (export surface): the zip/pdf writers stream to the response —
// stubbed so the matrix pins the SCOPE arms only (the export bytes are
// archiveExport.test.ts's).
jest.mock("../services/archiveExportService", () => ({
  exportArchiveAsZip: jest.fn().mockImplementation((_archiveId: string, res: any) => {
    res.end("matrix-zip");
    return Promise.resolve();
  }),
  exportArchiveAsPdf: jest.fn().mockImplementation((_archiveId: string, res: any) => {
    res.end("matrix-pdf");
    return Promise.resolve();
  }),
}));

// Plan 05 task 2 (wiki run arms): the apply/revert services mutate the
// archive's git tree — stubbed so the matrix pins the SCOPE arms only.
jest.mock("../services/wikiWriteService", () => {
  const actual = jest.requireActual("../services/wikiWriteService");
  return {
    ...actual,
    generatePreview: jest.fn(),
    applyWikiEdit: jest.fn().mockResolvedValue({ commitHash: "matrix-commit" }),
    // 249-11: reject is now an arbiter service too (conditional PENDING →
    // REJECTED under the SAME per-page lock an approval takes). Its transition
    // internals are pinned by wikiWriteConcurrency + lockErrorMapping; this
    // matrix pins the route's SCOPE arm only, like apply/revert above.
    rejectWikiEdit: jest.fn().mockResolvedValue({ success: true }),
    revertWikiEdit: jest.fn().mockResolvedValue(undefined),
  };
});

// Plan 04 (uploads/drafts surface): partial mock — the dispatch fan-out and
// enrichment are stubbed (route-level pins never exercise the real collector
// fan-out); the terminal sets and the OCR-copy restore probe stay REAL.
jest.mock("../services/uploadDraftService", () => {
  const actual = jest.requireActual("../services/uploadDraftService");
  return {
    ...actual,
    dispatchUploadDraft: jest.fn(),
    dispatchKbLegUrl: jest.fn(),
    enrichDraftWithLegStatus: jest.fn((draft: any) =>
      Promise.resolve({ ...draft, ragStatus: null, kbStatus: null }),
    ),
  };
});

// Phase 215 (the harness idiom): the auth chain stays REAL over the mocked
// prisma; only the revocation blacklist and redis are mocked.
jest.mock("../services/tokenRevocation", () => ({
  isTokenRevoked: jest.fn(async () => false),
}));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { mockProviderPut, mockProviderGet, mockProviderExists } from "./helpers/mockStorageProvider";
import { dispatchUploadDraft, dispatchKbLegUrl } from "../services/uploadDraftService";
import { rejectWikiEdit } from "../services/wikiWriteService";
import { getSetting } from "../services/systemConfigService";
import {
  generateTestToken,
  regularUser,
  adminUser,
} from "./helpers/mockAuth";

// Phase 277 (RBAC-03, plan 06): mutable ADMIN_PRIVACY_MODE handle read by the
// getSetting mock above; defaults to "explicit" (fail-closed) and is reset in
// beforeEach. The legacy admin pins (ws-d, wl-c) set it to "full".
const privacyMode = { value: "explicit" };

// ---------------------------------------------------------------------------
// Fixtures — 4 roles (RESEARCH §Validation Architecture):
//   admin    → adminUser (D-06 terminal; getVisibilityScope short-circuits)
//   agency   → regularUser-shaped + ONE sponsorship row (sponsor → sub-user)
//   sub-user → regularUser-shaped, NO sponsorship rows → visibleSet [self]
//   foreign  → regularUser-shaped, unrelated to agency/sub-user, no grants
// ORG_ID matches the mock factory's default org membership ("org-default")
// so the tenant slot resolves it for every request (the mcpPins org
// assertion compares chat.organizationId against it).
// ---------------------------------------------------------------------------
const ORG_ID = "org-default";
const AGENCY_ID = "agency-215-0000-4000-8000-0000000000a1";
const SUB_ID = "subusr-215-0000-4000-8000-0000000000a2";
const FOREIGN_ID = "foreign-215-0000-4000-8000-0000000000a3";
const ADMIN_ID = adminUser.id;

const agencyUser = {
  ...regularUser,
  id: AGENCY_ID,
  username: "agency-215",
  email: "agency-215@test.com",
  // Plan 02 task 2: the create-gate cases ride the REAL requirePermission
  // middleware — the fixtures carry workspace:create so the matrix pins the
  // SCOPE layer behind the permission gate (a missing permission would 403
  // "Insufficient permissions" before the scope gate is ever reached).
  // Plan 03: document:delete joins for the documents edit-grade rollup pins
  // (PUT /text rides document:write — already inherited from regularUser).
  // Plan 04: archive:write joins — the /assign + /retry routes gate
  // document:write AND archive:write (.every); the assign cases must reach
  // the SCOPE layer behind both permissions.
  // Plan 05: archive:delete joins — the archive DELETE mutation arm (A3/Q3)
  // gates archive:delete; the mutation-ownership pins must reach the SCOPE
  // layer behind it.
  // Plan 06: archive:read joins — the export route + the import job-status
  // route gate archive:read; those cases must reach the SCOPE layer behind it
  // (additive — no prior pin gates archive:read).
  roles: [
    {
      role: {
        name: "user",
        permissions: [
          ...regularUser.roles[0]!.role.permissions,
          { permissionName: "workspace:create" as const },
          { permissionName: "document:delete" as const },
          { permissionName: "archive:write" as const },
          { permissionName: "archive:delete" as const },
          { permissionName: "archive:read" as const },
        ],
      },
    },
  ],
};
const subUser = {
  ...regularUser,
  id: SUB_ID,
  username: "subuser-215",
  email: "subuser-215@test.com",
  roles: agencyUser.roles,
};
const foreignUser = {
  ...regularUser,
  id: FOREIGN_ID,
  username: "foreign-215",
  email: "foreign-215@test.com",
  roles: agencyUser.roles,
};

// Plan 02 task 2: the grant-route target user (grantWorkspaceAccessRouteSchema
// validates userId as a uuid — a uuid-shaped GRANTEE is needed for the
// operable-rollup pin; it never authenticates, only the existence lookup rides
// it).
const GRANTEE_ID = "55555555-0000-4000-8000-0000000000f1";

const USER_DB = [
  adminUser,
  agencyUser,
  subUser,
  foreignUser,
  // The grant-route TARGET user (plan 02 task 2, operable-rollup pin):
  // uuid-shaped, exists for the findUnique lookup, never authenticates.
  { id: GRANTEE_ID, username: "grantee-215", email: "grantee-215@test.com" },
];

// The UserSponsorship table getVisibilityScope reads: the agency sponsors the
// sub-user (depth-1); nobody else has rows.
const SPONSORSHIP_DB = [
  { sponsorId: AGENCY_ID, subUserId: SUB_ID, deletedAt: null },
];

// ---------------------------------------------------------------------------
// Project rows — seeded across the 4 creator classes. The findMany/findFirst
// mocks RESPECT the where they receive (PATTERNS §H2).
// ---------------------------------------------------------------------------
const PROJ_SUB = "proj215-sub-0000-4000-8000-0000000000b1";
const PROJ_AGENCY = "proj215-agy-0000-4000-8000-0000000000b2";
const PROJ_FOREIGN = "proj215-frn-0000-4000-8000-0000000000b3";
// Foreign-CREATED but GRANTED to the agency — the grant arm (literal) must
// keep working alongside the widened creator arm (D-01).
const PROJ_FOREIGN_GRANT = "proj215-frg-0000-4000-8000-0000000000b4";
const PROJ_MISSING = "proj215-mis-0000-4000-8000-0000000000b5";
// Admin-owned project — the mcpPins admin cases ride it (the replica has no
// admin bypass; the null-fallback keeps the admin's literal comparison).
const PROJ_ADMIN = "proj215-adm-0000-4000-8000-0000000000b6";

function projectRow(
  id: string,
  name: string,
  createdBy: string,
  accessGrants: { userId: string }[] = [],
) {
  return {
    id,
    name,
    description: null,
    createdBy,
    organizationId: ORG_ID,
    deletedAt: null,
    accessGrants,
    workspaces: [],
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

// --- where-respecting mock implementations (PATTERNS §H2 discipline) ---

const PROJECT_DB = [
  projectRow(PROJ_SUB, "Sub-owned project", SUB_ID),
  projectRow(PROJ_AGENCY, "Agency-owned project", AGENCY_ID),
  projectRow(PROJ_FOREIGN, "Foreign-owned project", FOREIGN_ID),
  projectRow(PROJ_FOREIGN_GRANT, "Foreign-owned granted project", FOREIGN_ID, [
    { userId: AGENCY_ID },
  ]),
];

// Workspace rows — the detail surface (GET /api/workspaces/:id rides
// requireWorkspaceAccess; ownership transits workspace.project.createdBy).
const WS_SUB = "ws215-sub-0000-4000-8000-0000000000c1";
const WS_AGENCY = "ws215-agy-0000-4000-8000-0000000000c2";
const WS_MISSING = "ws215-mis-0000-4000-8000-0000000000c3";
// Admin-owned workspace — the mcpPins admin cases ride it.
const WS_ADMIN = "ws215-adm-0000-4000-8000-0000000000c4";
// List-surface rows (plan 02 task 1): WS_FOREIGN is foreign-owned with no
// grants (invisible to agency AND sub); WS_GRANT_SUB is foreign-owned but
// GRANTED TO the sub-user — the no-grant-rollup pin (D-01): it appears in
// the SUB's list via the literal grant arm and NEVER in the agency's.
const WS_FOREIGN = "ws215-frn-0000-4000-8000-0000000000c5";
const WS_GRANT_SUB = "ws215-grs-0000-4000-8000-0000000000c6";

const WORKSPACE_DB = [
  {
    id: WS_SUB,
    projectId: PROJ_SUB,
    organizationId: ORG_ID,
    deletedAt: null,
    project: { id: PROJ_SUB, createdBy: SUB_ID },
    documents: [],
    agentConfig: null,
  },
  {
    id: WS_AGENCY,
    projectId: PROJ_AGENCY,
    organizationId: ORG_ID,
    deletedAt: null,
    project: { id: PROJ_AGENCY, createdBy: AGENCY_ID },
    documents: [],
    agentConfig: null,
  },
  {
    id: WS_ADMIN,
    projectId: PROJ_ADMIN,
    organizationId: ORG_ID,
    deletedAt: null,
    project: { id: PROJ_ADMIN, createdBy: ADMIN_ID },
    documents: [],
    agentConfig: null,
  },
  {
    id: WS_FOREIGN,
    projectId: PROJ_FOREIGN,
    organizationId: ORG_ID,
    deletedAt: null,
    project: { id: PROJ_FOREIGN, createdBy: FOREIGN_ID },
    documents: [],
    agentConfig: null,
  },
  {
    id: WS_GRANT_SUB,
    projectId: PROJ_FOREIGN,
    organizationId: ORG_ID,
    deletedAt: null,
    project: { id: PROJ_FOREIGN, createdBy: FOREIGN_ID },
    accessGrants: [{ userId: SUB_ID }],
    documents: [],
    agentConfig: null,
  },
];

// Uuid-shaped projects for the CREATE-gate cases (plan 02 task 2):
// createWorkspaceSchema validates projectId as a uuid — the non-uuid fixture
// ids above would 400 at parse before the gate. These ride CREATE_PROJECT_DB
// below, consulted ONLY by the mutation describe's local findFirst override —
// the shared PROJECT_DB (and the plan-01 list/detail pins over it) stay
// untouched.
const PROJ_SUB_UUID = "00000000-0000-4000-8000-0000000000b7";
const PROJ_AGENCY_UUID = "00000000-0000-4000-8000-0000000000ba";
const PROJ_MISSING_UUID = "00000000-0000-4000-8000-0000000000bb";
const CREATE_PROJECT_DB = [
  projectRow(PROJ_SUB_UUID, "Sub-owned project (uuid)", SUB_ID),
  projectRow(PROJ_AGENCY_UUID, "Agency-owned project (uuid)", AGENCY_ID),
];

// The WorkspaceAccess rows the widened requireWorkspaceAccess resolver reads
// (plan 01) — where-respecting on (userId, workspaceId). The SUB-user holds
// an explicit grant on the foreign-owned WS_GRANT_SUB: the grant-holder
// role-grade STAY pin rides it (plan 02 task 2).
const WORKSPACE_ACCESS_DB = [{ userId: SUB_ID, workspaceId: WS_GRANT_SUB }];

function matchesWorkspaceOrArm(row: any, arm: any): boolean {
  if (arm.project !== undefined) {
    if (arm.project.createdBy !== undefined) {
      if (typeof arm.project.createdBy === "string") {
        return row.project.createdBy === arm.project.createdBy;
      }
      if (arm.project.createdBy && Array.isArray(arm.project.createdBy.in)) {
        return arm.project.createdBy.in.includes(row.project.createdBy);
      }
      return false;
    }
    if (arm.project.accessGrants?.some?.userId !== undefined) {
      return (row.project.accessGrants ?? []).some(
        (g: any) => g.userId === arm.project.accessGrants.some.userId,
      );
    }
    return false;
  }
  if (arm.accessGrants?.some?.userId !== undefined) {
    return (row.accessGrants ?? []).some(
      (g: any) => g.userId === arm.accessGrants.some.userId,
    );
  }
  return false;
}

function matchesWorkspaceWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  // The list OR-arms (plan 02): creator-in-set ∪ caller-scoped grants —
  // resolved against the row so list exclusion is proven end-to-end.
  if (where.OR) {
    return where.OR.some((arm: any) => matchesWorkspaceOrArm(row, arm));
  }
  return true;
}

function workspaceFindManyRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(WORKSPACE_DB.filter((row) => matchesWorkspaceWhere(row, where)));
}

function workspaceFindFirstRespecting(args: any) {
  const where = args?.where ?? {};
  const found = WORKSPACE_DB.find((row) => matchesWorkspaceWhere(row, where));
  return Promise.resolve(found ?? null);
}

// Chat + pin rows for the mcpPins surface (plan 01 task 3). CHAT_ADMIN sits
// in the admin-owned workspace so the admin cases ride the widened replica's
// null-fallback literal comparison (the admin's own creation — byte-invariant
// 200/201/200 behavior). NOTE: chatId/connectionId/pinId are z.uuid() —
// hex-only fixtures.
const CHAT_SUB = "a1b2c3d4-0000-4000-8000-0000000000d1";
const CHAT_ADMIN = "a1b2c3d4-0000-4000-8000-0000000000d2";
const CHAT_MISSING = "a1b2c3d4-0000-4000-8000-0000000000d3";
const CONN_GLOBAL = "b2c3d4e5-0000-4000-8000-0000000000e1";
const PIN_SUB = "c3d4e5f6-0000-4000-8000-0000000000f1";
const PIN_ADMIN = "c3d4e5f6-0000-4000-8000-0000000000f2";
const PIN_NEW = "c3d4e5f6-0000-4000-8000-0000000000f9";

const CHAT_DB = [
  { id: CHAT_SUB, workspaceId: WS_SUB, organizationId: ORG_ID },
  { id: CHAT_ADMIN, workspaceId: WS_ADMIN, organizationId: ORG_ID },
];

const PIN_DB = [
  {
    id: PIN_SUB,
    chatId: CHAT_SUB,
    connectionId: CONN_GLOBAL,
    connection: { id: CONN_GLOBAL, name: "global", url: "http://mcp", transportType: "sse", enabled: true, workspaceId: null, source: "builtin", catalogEntryId: null },
  },
  {
    id: PIN_ADMIN,
    chatId: CHAT_ADMIN,
    connectionId: CONN_GLOBAL,
    connection: { id: CONN_GLOBAL, name: "global", url: "http://mcp", transportType: "sse", enabled: true, workspaceId: null, source: "builtin", catalogEntryId: null },
  },
];

function matchesProjectOrArm(row: any, arm: any): boolean {
  if (arm.createdBy !== undefined) {
    if (typeof arm.createdBy === "string") {
      return row.createdBy === arm.createdBy;
    }
    if (arm.createdBy && Array.isArray(arm.createdBy.in)) {
      return arm.createdBy.in.includes(row.createdBy);
    }
    return false;
  }
  if (arm.accessGrants?.some?.userId !== undefined) {
    return (row.accessGrants ?? []).some(
      (g: any) => g.userId === arm.accessGrants.some.userId,
    );
  }
  return false;
}

function matchesProjectWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.OR) {
    return where.OR.some((arm: any) => matchesProjectOrArm(row, arm));
  }
  return true;
}

function projectFindManyRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(PROJECT_DB.filter((row) => matchesProjectWhere(row, where)));
}

function projectFindFirstRespecting(args: any) {
  const where = args?.where ?? {};
  const found = PROJECT_DB.find((row) => matchesProjectWhere(row, where));
  return Promise.resolve(found ?? null);
}

const app = createApp();

function authFor(id: string) {
  return { Authorization: `Bearer ${generateTestToken(id)}` };
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode.value = "explicit";

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    return Promise.resolve(USER_DB.find((u) => u.id === id) ?? null);
  });

  // REAL getVisibilityScope over the mocked sponsorship table — filtered by
  // the where's sponsorId (scope resolution under test, not a stub).
  (prisma.userSponsorship.findMany as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(
      SPONSORSHIP_DB.filter(
        (r) => r.sponsorId === args?.where?.sponsorId && r.deletedAt === null,
      ).map((r) => ({ subUserId: r.subUserId })),
    ),
  );

  (prisma.project.findMany as jest.Mock).mockImplementation(projectFindManyRespecting);
  (prisma.project.findFirst as jest.Mock).mockImplementation(projectFindFirstRespecting);
  // No explicit ProjectAccess grants in the DB by default (the one grant in
  // PROJECT_DB rides the row's own accessGrants array shape).
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

  (prisma.workspace.findMany as jest.Mock).mockImplementation(workspaceFindManyRespecting);
  (prisma.workspace.findFirst as jest.Mock).mockImplementation(workspaceFindFirstRespecting);
  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(
      WORKSPACE_ACCESS_DB.find(
        (g) => g.userId === args?.where?.userId && g.workspaceId === args?.where?.workspaceId,
      ) ?? null,
    ),
  );

  // mcpPins fixtures (mounted /api/chats): chats resolve via findUnique —
  // the TENANT_READ_MODELS escape hatch, so the handler's explicit org
  // assertion (chat.organizationId !== req.organizationId) is the org gate.
  (prisma.chat.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    return Promise.resolve(CHAT_DB.find((c) => c.id === id) ?? null);
  });
  (prisma.chatMCPPin.findMany as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(PIN_DB.filter((p) => p.chatId === args?.where?.chatId)),
  );
  (prisma.chatMCPPin.findFirst as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(
      PIN_DB.find((p) => p.id === args?.where?.id && p.chatId === args?.where?.chatId) ?? null,
    ),
  );
  (prisma.chatMCPPin.create as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve({
      id: PIN_NEW,
      chatId: args?.data?.chatId,
      connectionId: args?.data?.connectionId,
      userId: args?.data?.userId,
    }),
  );
  (prisma.chatMCPPin.delete as jest.Mock).mockResolvedValue({});
  // Global connection (workspaceId null + projectId null) — usable from any
  // workspace chat (D-14 semantics).
  (prisma.mCPConnection.findFirst as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    return Promise.resolve(
      id === CONN_GLOBAL
        ? { id: CONN_GLOBAL, workspaceId: null, projectId: null }
        : null,
    );
  });
});

// ===========================================================================
// SURFACE: projects — LIST (GET /api/projects)
// ===========================================================================
describe("matrix — GET /api/projects (list)", () => {
  it("(a) agency → 200; the where's creator arm widens to `in: [self, subUser]` while the grant arm stays a caller-scoped literal (D-01)", async () => {
    const res = await request(app).get("/api/projects").set(authFor(AGENCY_ID)).expect(200);

    expect(prisma.project.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.project.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ createdBy: { in: [AGENCY_ID, SUB_ID] } });
    expect(arg.where.OR[1]).toEqual({
      accessGrants: { some: { userId: AGENCY_ID } },
    });
    expect(res.body.map((p: any) => p.id)).toEqual(
      expect.arrayContaining([PROJ_AGENCY, PROJ_SUB, PROJ_FOREIGN_GRANT]),
    );
  });

  it("(b) sub-user → 200; creator arm is self-only `in: [self]` (D-01 — the sub-user never sees the sponsor's rows)", async () => {
    const res = await request(app).get("/api/projects").set(authFor(SUB_ID)).expect(200);

    const arg = (prisma.project.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ createdBy: { in: [SUB_ID] } });
    expect(arg.where.OR[1]).toEqual({
      accessGrants: { some: { userId: SUB_ID } },
    });
    expect(res.body.map((p: any) => p.id)).toEqual([PROJ_SUB]);
  });

  it("(c) admin → 200; ADMIN-BRANCH ARG PIN — the findMany arg carries NO visibleSet arm (no OR key) — byte-invariance (D-06/SC-4)", async () => {
    const res = await request(app).get("/api/projects").set(authFor(ADMIN_ID)).expect(200);

    expect(prisma.project.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.project.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR).toBeUndefined();
    expect(arg.where.deletedAt).toBeNull();
    // Byte-invariance: the admin sees the WHOLE seeded set (all 4 rows).
    expect(res.body).toHaveLength(PROJECT_DB.length);
  });

  it("(g) where-respecting list exclusion — agency sees only creator ∈ visibleSet ∪ grant recipients; the foreign row NEVER reaches the response", async () => {
    const res = await request(app).get("/api/projects").set(authFor(AGENCY_ID)).expect(200);

    const ids = res.body.map((p: any) => p.id);
    expect(ids).toContain(PROJ_AGENCY); // creator = self (agency)
    expect(ids).toContain(PROJ_SUB); // creator = sub-user (rollup, SC-3)
    expect(ids).toContain(PROJ_FOREIGN_GRANT); // explicit grant to caller (literal arm)
    expect(ids).not.toContain(PROJ_FOREIGN); // foreign creator, no grant — query-narrowed

    // And the sub-user's own list excludes the agency row too (D-01).
    const subRes = await request(app).get("/api/projects").set(authFor(SUB_ID)).expect(200);
    expect(subRes.body.map((p: any) => p.id)).toEqual([PROJ_SUB]);
  });
});

// ===========================================================================
// SURFACE: projects — DETAIL (GET /api/projects/:id, via requireProjectAccess)
// ===========================================================================
describe("matrix — GET /api/projects/:id (detail)", () => {
  it("(d) agency opens a SUB-USER-created project → 200 (SC-3 rollup through the widened resolver arm)", async () => {
    const res = await request(app)
      .get(`/api/projects/${PROJ_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(res.body.id).toBe(PROJ_SUB);
    expect(res.body.createdBy).toBe(SUB_ID);
  });

  it("(e) sub-user opens the AGENCY-created project → 404 body { error: \"Project not found\" } (D-01: no sponsor visibility downward)", async () => {
    const res = await request(app)
      .get(`/api/projects/${PROJ_AGENCY}`)
      .set(authFor(SUB_ID))
      .expect(404);

    expect(res.body).toEqual({ error: "Project not found" });
  });

  it("(f) foreign user on a known foreign id → 404 byte-identical to the missing-id 404 (Pitfall-9 indistinguishability pin)", async () => {
    // The known id is a row CREATED BY SOMEONE ELSE (agency-owned) — the
    // foreign user's visibleSet [self] excludes it (the foreign user's OWN
    // row is legitimately visible to them).
    const foreignKnown = await request(app)
      .get(`/api/projects/${PROJ_AGENCY}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const foreignMissing = await request(app)
      .get(`/api/projects/${PROJ_MISSING}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Project not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
  });

  it("(d-admin) admin opens any project detail → 200 (admin branch byte-invariant)", async () => {
    const res = await request(app)
      .get(`/api/projects/${PROJ_FOREIGN}`)
      .set(authFor(ADMIN_ID))
      .expect(200);
    expect(res.body.id).toBe(PROJ_FOREIGN);
  });
});

// ===========================================================================
// SURFACE: projects — ACCESS MANAGEMENT (POST/DELETE /:projectId/access) —
// the CR-03/WR-06 gap closure (plan 215-07 task 3). Owner-or-admin 403 gate
// (role-grade STAYS), uuid-validated 400 arm (the mass-revoke hazard is
// structurally unreachable), organizationId stamp on the upsert create.
// ===========================================================================
describe("matrix — projects ACCESS management (manager gate + validated body + org stamp)", () => {
  beforeEach(() => {
    // The marked manager-arm existence fetch (grep-gate Part A counts it).
    (prisma.project.findFirst as jest.Mock).mockResolvedValue({
      createdBy: SUB_ID,
    });
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(USER_DB.find((u) => u.id === args?.where?.id) ?? null),
    );
  });

  it("(pr-a) read-grade grantee POSTs a grant → 403 'Insufficient permissions' and NO upsert (the role-grade gate)", async () => {
    // OTHERUSER holds a read-grade ProjectAccess on the sub-administered
    // project (requireProjectAccess's grant arm passes) — the manager gate
    // then denies the write (role-grade 403; the owner is SUB_ID).
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: FOREIGN_ID,
      projectId: PROJ_SUB,
    });

    const res = await request(app)
      .post(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(FOREIGN_ID))
      .send({ userId: GRANTEE_ID })
      .expect(403);

    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(prisma.projectAccess.upsert).not.toHaveBeenCalled();
  });

  it("(pr-b) mass-revoke regression: DELETE with body {} → 400 + ZERO deleteMany calls (the undefined-key strip is unreachable — the body is validated first)", async () => {
    const res = await request(app)
      .delete(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(ADMIN_ID))
      .send({})
      .expect(400);

    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details.userId).toBeDefined();
    expect(prisma.projectAccess.deleteMany).not.toHaveBeenCalled();
  });

  it("(pr-c) project creator grants → 200 with the organizationId stamp arg-pin (WR-06); revokes → 200 with the single-user deleteMany where", async () => {
    (prisma.projectAccess.upsert as jest.Mock).mockResolvedValue({});
    (prisma.projectAccess.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

    const grant = await request(app)
      .post(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(SUB_ID))
      .send({ userId: GRANTEE_ID })
      .expect(200);
    expect(grant.body).toEqual({ message: "Access granted" });
    expect(prisma.projectAccess.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          userId: GRANTEE_ID,
          projectId: PROJ_SUB,
          organizationId: ORG_ID,
        }),
      }),
    );

    const revoke = await request(app)
      .delete(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(SUB_ID))
      .send({ userId: GRANTEE_ID })
      .expect(200);
    expect(revoke.body).toEqual({ message: "Access revoked" });
    expect(prisma.projectAccess.deleteMany).toHaveBeenCalledWith({
      where: { userId: GRANTEE_ID, projectId: PROJ_SUB },
    });
  });

  it("(pr-d) agency manages grants on a SUB-USER-owned project → 200 grant + 200 revoke (SC-3 manager rollup through isCreatorInScope)", async () => {
    (prisma.projectAccess.upsert as jest.Mock).mockResolvedValue({});
    (prisma.projectAccess.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

    await request(app)
      .post(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(AGENCY_ID))
      .send({ userId: GRANTEE_ID })
      .expect(200);
    await request(app)
      .delete(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(AGENCY_ID))
      .send({ userId: GRANTEE_ID })
      .expect(200);
  });

  it("(pr-e) admin byte-invariance: manager gate passes on the null-fallback (NO visibleSet key), grant + revoke execute", async () => {
    (prisma.projectAccess.upsert as jest.Mock).mockResolvedValue({});
    (prisma.projectAccess.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

    await request(app)
      .post(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(ADMIN_ID))
      .send({ userId: GRANTEE_ID })
      .expect(200);
    expect(prisma.projectAccess.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ organizationId: ORG_ID }),
      }),
    );
    await request(app)
      .delete(`/api/projects/${PROJ_SUB}/access`)
      .set(authFor(ADMIN_ID))
      .send({ userId: GRANTEE_ID })
      .expect(200);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: workspaces — DETAIL (GET /api/workspaces/:id, via
// requireWorkspaceAccess + the widened resolveWorkspaceRole) — plan 01 task 2
// ===========================================================================
describe("matrix — GET /api/workspaces/:id (detail)", () => {
  it("(ws-a) agency opens a SUB-USER-owned workspace → 200 (SC-3 rollup through the widened resolver arm)", async () => {
    const res = await request(app).get(`/api/workspaces/${WS_SUB}`).set(authFor(AGENCY_ID)).expect(200);

    expect(res.body.id).toBe(WS_SUB);
    expect(res.body.project.createdBy).toBe(SUB_ID);
  });

  it("(ws-b) sub-user opens the AGENCY-owned workspace → 404 body byte-identical to the missing-id 404 (D-01 + D-05)", async () => {
    const subKnown = await request(app)
      .get(`/api/workspaces/${WS_AGENCY}`)
      .set(authFor(SUB_ID))
      .expect(404);
    const subMissing = await request(app)
      .get(`/api/workspaces/${WS_MISSING}`)
      .set(authFor(SUB_ID))
      .expect(404);

    expect(subKnown.body).toEqual({ error: "Workspace not found" });
    expect(subKnown.body).toEqual(subMissing.body);
  });

  it("(ws-c) foreign user opens the sub-user workspace → 404 'Workspace not found' (non-enumerating)", async () => {
    const res = await request(app).get(`/api/workspaces/${WS_SUB}`).set(authFor(FOREIGN_ID)).expect(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
  });

  it("(ws-d) admin opens any workspace detail → 200 ADMIN ARG PIN — no workspace call carries a visibleSet arm (D-06 byte-invariance)", async () => {
    // Phase 277 (plan 06): the legacy unfiltered admin branch is `full`-mode
    // only; explicit/none admins without a grant are 404 (adminPrivacyMatrix).
    privacyMode.value = "full";
    const res = await request(app).get(`/api/workspaces/${WS_SUB}`).set(authFor(ADMIN_ID)).expect(200);
    expect(res.body.id).toBe(WS_SUB);

    // Admin short-circuits requireWorkspaceAccess before any workspace read;
    // the ONLY findFirst is the handler's own — and it carries NO OR arm.
    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
    const arg = (prisma.workspace.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR).toBeUndefined();
    expect(arg.where.deletedAt).toBeNull();
  });

  it("(ws-e) Pitfall-10 role-grade pin — resolveWorkspaceRole grants the AGENCY 'owner' on a sub-user workspace and stays null downward", async () => {
    // The agency's rollup is an owner-GRADE (SC-3): the agency manages its
    // sub-users' resources like its own. The sub-user direction is
    // UNAFFECTED (visibleSet [self] — the sponsor's workspace is invisible).
    const agencyRole = await resolveWorkspaceRole(AGENCY_ID, WS_SUB, agencyUser);
    expect(agencyRole).toBe("owner");

    const subRole = await resolveWorkspaceRole(SUB_ID, WS_AGENCY, subUser);
    expect(subRole).toBeNull();

    const foreignRole = await resolveWorkspaceRole(FOREIGN_ID, WS_SUB, foreignUser);
    expect(foreignRole).toBeNull();
  });
});

// ===========================================================================
// SURFACE: workspaces — LIST (GET /api/workspaces) — plan 02 task 1
// ===========================================================================
describe("matrix — GET /api/workspaces (list)", () => {
  it("(wl-a) agency → 200; the where's creator arm widens to `in: [self, subUser]` while BOTH grant arms stay caller-scoped literals (D-01)", async () => {
    const res = await request(app).get("/api/workspaces").set(authFor(AGENCY_ID)).expect(200);

    expect(prisma.workspace.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ project: { createdBy: { in: [AGENCY_ID, SUB_ID] } } });
    expect(arg.where.OR[1]).toEqual({ accessGrants: { some: { userId: AGENCY_ID } } });
    expect(arg.where.OR[2]).toEqual({
      project: { accessGrants: { some: { userId: AGENCY_ID } } },
    });
    // Agency-owned (creator self) + sub-owned (rollup, SC-3) — and NOTHING
    // else: WS_FOREIGN is foreign, WS_GRANT_SUB is granted to the SUB (no
    // grant rollup), WS_ADMIN is admin-owned.
    expect(res.body.map((w: any) => w.id)).toEqual(expect.arrayContaining([WS_AGENCY, WS_SUB]));
    expect(res.body).toHaveLength(2);
  });

  it("(wl-b) sub-user → 200; creator arm is self-only `in: [self]`; the grant arms stay literal so the granted-to-sub row IS visible (D-01)", async () => {
    const res = await request(app).get("/api/workspaces").set(authFor(SUB_ID)).expect(200);

    const arg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ project: { createdBy: { in: [SUB_ID] } } });
    expect(arg.where.OR[1]).toEqual({ accessGrants: { some: { userId: SUB_ID } } });
    expect(arg.where.OR[2]).toEqual({
      project: { accessGrants: { some: { userId: SUB_ID } } },
    });
    expect(res.body.map((w: any) => w.id)).toEqual(expect.arrayContaining([WS_SUB, WS_GRANT_SUB]));
    expect(res.body).toHaveLength(2);
  });

  it("(wl-c) admin → 200; ADMIN-BRANCH ARG PIN — the findMany arg carries NO OR/visibleSet keys — byte-invariance (D-06/SC-4)", async () => {
    // Phase 277 (plan 06): `full` is the only mode retaining the unfiltered
    // legacy admin list (adminPrivacyMatrix covers explicit/none filtering).
    privacyMode.value = "full";
    const res = await request(app).get("/api/workspaces").set(authFor(ADMIN_ID)).expect(200);

    expect(prisma.workspace.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR).toBeUndefined();
    expect(arg.where.deletedAt).toBeNull();
    // Byte-invariance: the admin sees the WHOLE seeded set.
    expect(res.body).toHaveLength(WORKSPACE_DB.length);
  });

  it("(wl-d) where-respecting list exclusion — the agency never sees the foreign-owned row, and a workspace granted TO the sub-user appears in the SUB's list but NOT the agency's (no-grant-rollup pin, D-01)", async () => {
    const agencyRes = await request(app).get("/api/workspaces").set(authFor(AGENCY_ID)).expect(200);
    const agencyIds = agencyRes.body.map((w: any) => w.id);
    expect(agencyIds).toContain(WS_AGENCY); // creator = self
    expect(agencyIds).toContain(WS_SUB); // creator = sub-user (rollup, SC-3)
    expect(agencyIds).not.toContain(WS_FOREIGN); // foreign creator, no grant — query-narrowed
    expect(agencyIds).not.toContain(WS_GRANT_SUB); // grant TO the SUB does NOT roll up (D-01)

    // The same row IS in the grantee sub-user's own list (literal grant arm).
    const subRes = await request(app).get("/api/workspaces").set(authFor(SUB_ID)).expect(200);
    expect(subRes.body.map((w: any) => w.id)).toContain(WS_GRANT_SUB);
  });

  it("(wl-e) plain-user regression floor — a user with no sponsorships gets the same row set the old literal arm would select (visibleSet [self] equivalence)", async () => {
    // The foreign user has NO sponsorship rows (visibleSet [self]): the
    // widened OR-arm set selects exactly what `createdBy === self` ∪
    // caller-scoped grants selected pre-215 — here [WS_FOREIGN] (creator
    // self; no grants to them).
    const res = await request(app).get("/api/workspaces").set(authFor(FOREIGN_ID)).expect(200);

    const arg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ project: { createdBy: { in: [FOREIGN_ID] } } });
    // Old-literal equivalence set: project.createdBy === self selected BOTH
    // foreign-created rows (WS_FOREIGN and WS_GRANT_SUB — the foreign user
    // CREATED the granted row; granting it to the sub-user never hid it from
    // its creator), and no caller-scoped grant adds a third.
    expect(res.body.map((w: any) => w.id)).toEqual(expect.arrayContaining([WS_FOREIGN, WS_GRANT_SUB]));
    expect(res.body).toHaveLength(2);
  });
});

// ===========================================================================
// SURFACE: workspaces — MUTATIONS (POST create gate + grantor arms) — plan 02
// task 2. The create-gate foreign denial flips 403 → 404 "Project not found"
// (Q4 adopted, byte-identical to the missing-project arm); the four grantor
// arms widen to isCreatorInScope and their role-grade 403 STAYS (Pitfall-2).
// ===========================================================================
describe("matrix — workspaces MUTATIONS (create gate + grantor arms)", () => {
  beforeEach(() => {
    (prisma.workspace.create as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve({
        id: "99999999-0000-4000-8000-0000000000n1",
        projectId: args?.data?.projectId,
        name: args?.data?.name,
        organizationId: args?.data?.organizationId,
      }),
    );
    (prisma.workspaceAgentConfig.upsert as jest.Mock).mockResolvedValue({});
    (prisma.workspaceAccess.upsert as jest.Mock).mockResolvedValue({});
    // Local findFirst override: the create-gate bodies carry UUID-shaped
    // project ids (createWorkspaceSchema validates them) — consult the shared
    // PROJECT_DB PLUS the uuid CREATE_PROJECT_DB (the global beforeEach's
    // PROJECT_DB-only implementation never sees the uuid rows).
    (prisma.project.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      const found = [...PROJECT_DB, ...CREATE_PROJECT_DB].find((row) =>
        matchesProjectWhere(row, where),
      );
      return Promise.resolve(found ?? null);
    });
  });

  it("(wm-a) agency POSTs a workspace inside a SUB-USER-owned project → 201 (SC-3 creation through the widened isCreatorInScope gate)", async () => {
    const res = await request(app)
      .post("/api/workspaces")
      .set(authFor(AGENCY_ID))
      .send({ name: "Agency ws in sub project", projectId: PROJ_SUB_UUID })
      .expect(201);

    expect(prisma.workspace.create).toHaveBeenCalledTimes(1);
    const createArg = (prisma.workspace.create as jest.Mock).mock.calls[0][0];
    expect(createArg.data.projectId).toBe(PROJ_SUB_UUID);
    // CR-03: explicit org stamp unchanged.
    expect(createArg.data.organizationId).toBe(ORG_ID);
    expect(res.body.projectId).toBe(PROJ_SUB_UUID);
  });

  it("(wm-b) foreign POST with a KNOWN foreign projectId → 404 'Project not found' byte-identical to the missing-project 404 (D-05/Q4 body-equality pin)", async () => {
    const foreignKnown = await request(app)
      .post("/api/workspaces")
      .set(authFor(FOREIGN_ID))
      .send({ name: "Probe", projectId: PROJ_AGENCY_UUID })
      .expect(404);
    const foreignMissing = await request(app)
      .post("/api/workspaces")
      .set(authFor(FOREIGN_ID))
      .send({ name: "Probe", projectId: PROJ_MISSING_UUID })
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Project not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
    // The denial precedes any creation.
    expect(prisma.workspace.create).not.toHaveBeenCalled();
  });

  it("(wm-c) foreign POST on the grant-management route of a foreign workspace → 404 'Workspace not found' (requireWorkspaceAccess flip, plan 01)", async () => {
    const foreignKnown = await request(app)
      .post(`/api/workspaces/${WS_AGENCY}/access`)
      .set(authFor(FOREIGN_ID))
      .send({ userId: GRANTEE_ID, role: "viewer" })
      .expect(404);
    const foreignMissing = await request(app)
      .post(`/api/workspaces/${WS_MISSING}/access`)
      .set(authFor(FOREIGN_ID))
      .send({ userId: GRANTEE_ID, role: "viewer" })
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Workspace not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
    expect(prisma.workspaceAccess.upsert).not.toHaveBeenCalled();
  });

  it("(wm-d) a grant-HOLDER (WorkspaceAccess row, non-owner) on the SAME grant-management route → 403 'Access denied to this workspace' STAYS (role-grade denial — the caller already passed requireWorkspaceAccess; Pitfall-2)", async () => {
    // The SUB-user holds an explicit grant on the foreign-owned WS_GRANT_SUB:
    // the binary gate passes (they HAVE access), the owner-grade gate denies.
    const res = await request(app)
      .post(`/api/workspaces/${WS_GRANT_SUB}/access`)
      .set(authFor(SUB_ID))
      .send({ userId: GRANTEE_ID, role: "viewer" })
      .expect(403);

    expect(res.body).toEqual({ error: "Access denied to this workspace" });
    expect(prisma.workspaceAccess.upsert).not.toHaveBeenCalled();
  });

  it("(wm-e) agency POSTs a grant on a SUB-USER-owned workspace → 200 (the OPERABLE rollup pin — the agency manages its sub-users' grants, SC-3)", async () => {
    const res = await request(app)
      .post(`/api/workspaces/${WS_SUB}/access`)
      .set(authFor(AGENCY_ID))
      .send({ userId: GRANTEE_ID, role: "editor" })
      .expect(200);

    expect(res.body).toEqual({ message: "Access granted", role: "editor" });
    expect(prisma.workspaceAccess.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_workspaceId: { userId: GRANTEE_ID, workspaceId: WS_SUB } },
        create: expect.objectContaining({ role: "editor", organizationId: ORG_ID }),
      }),
    );
  });
});

// ===========================================================================
// SURFACE: documents — LIST (GET /api/documents, WR-04 admin-conditional
// OR-arm widened via creatorArm) — plan 03 task 1. The arm set applies to
// ALL users (no admin fork): the admin keeps the LITERAL first arm
// (creatorArm null-fallback — WR-04 byte-shape, the Pitfall-1 antidote);
// non-admins get `createdBy: { in: visibleUserIds }`.
// ===========================================================================

// Document rows — seeded ACROSS the workspace creator classes (the embedded
// workspace shapes mirror the WORKSPACE_DB rows; the workspaceId filter leg
// rides a uuid-shaped FOREIGN workspace that exists ONLY here — never added
// to WORKSPACE_DB, whose exact-length list pins (wl-a/wl-b/wl-c/wl-e) must
// stay byte-green).
const DOC_SUB = "d0c215a1-0000-4000-8000-0000000000e1";
const DOC_AGENCY = "d0c215a2-0000-4000-8000-0000000000e2";
const DOC_FOREIGN = "d0c215a3-0000-4000-8000-0000000000e3";
const DOC_GRANT_SUB = "d0c215a4-0000-4000-8000-0000000000e4";
const DOC_ADMIN = "d0c215a6-0000-4000-8000-0000000000e6";
const DOC_MISSING = "d0c215a5-0000-4000-8000-0000000000e5";
// Uuid-shaped foreign workspace for the D-09/214-D-07 filter no-match pin.
const WS_FILTER_FOREIGN = "ffff0000-0000-4000-8000-0000000000f1";

function documentRow(id: string, workspaceShape: Record<string, unknown>, createdAtISO: string, chunks: Record<string, unknown>[] = []) {
  return {
    id,
    workspaceId: workspaceShape.id as string,
    organizationId: ORG_ID,
    name: `doc-${id}.md`,
    type: "md",
    status: "completed",
    storageKey: `${ORG_ID}/uploads/${id}-doc.md`,
    filePath: `storage/uploads/${ORG_ID}/uploads/${id}-doc.md`,
    deletedAt: null,
    aclMode: "workspace",
    roleAccess: [],
    createdAt: new Date(createdAtISO),
    updatedAt: new Date(createdAtISO),
    workspace: workspaceShape,
    chunks,
    _count: { dlpEntities: 0 },
  };
}

const DOCUMENT_DB = [
  documentRow(DOC_SUB, { id: WS_SUB, projectId: PROJ_SUB, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_SUB, createdBy: SUB_ID } }, "2026-02-01T00:00:00.000Z", [
    { id: `${DOC_SUB}-0`, chunkText: "sub doc chunk", metadata: "{}" },
  ]),
  documentRow(DOC_AGENCY, { id: WS_AGENCY, projectId: PROJ_AGENCY, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_AGENCY, createdBy: AGENCY_ID } }, "2026-02-02T00:00:00.000Z"),
  documentRow(DOC_FOREIGN, { id: WS_FOREIGN, projectId: PROJ_FOREIGN, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_FOREIGN, createdBy: FOREIGN_ID } }, "2026-02-03T00:00:00.000Z"),
  // Foreign-created but workspace-GRANTED to the SUB — visible to the sub via
  // the literal grant arm, NEVER to the agency (no grant rollup, D-01).
  documentRow(DOC_GRANT_SUB, { id: WS_GRANT_SUB, projectId: PROJ_FOREIGN, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_FOREIGN, createdBy: FOREIGN_ID }, accessGrants: [{ userId: SUB_ID }] }, "2026-02-04T00:00:00.000Z"),
  documentRow(DOC_ADMIN, { id: WS_ADMIN, projectId: PROJ_ADMIN, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_ADMIN, createdBy: ADMIN_ID } }, "2026-02-05T00:00:00.000Z"),
  // The D-09 filter leg: a document inside a uuid-shaped foreign workspace.
  documentRow("d0c215a7-0000-4000-8000-0000000000e7", { id: WS_FILTER_FOREIGN, projectId: PROJ_FOREIGN, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_FOREIGN, createdBy: FOREIGN_ID } }, "2026-02-06T00:00:00.000Z"),
];

function matchesDocumentWorkspace(ws: any, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchesDocumentWorkspace(ws, m))) {
    return false;
  }
  if (where.deletedAt === null && ws.deletedAt !== null && ws.deletedAt !== undefined) {
    return false;
  }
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
    if (
      (ws.accessGrants ?? []).some(
        (g: any) => g.userId === where.accessGrants.none.userId,
      )
    ) {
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
    if (
      !(ws.project.accessGrants ?? []).some((g: any) => g.userId === some.userId)
    ) {
      return false;
    }
  }
  if (where.OR && !where.OR.some((m: any) => matchesDocumentWorkspace(ws, m))) {
    return false;
  }
  return true;
}

function matchesDocumentWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchesDocumentWhere(row, m))) {
    return false;
  }
  // The object's own keys AND together (Prisma semantics) — the scalar legs
  // must be evaluated even when an OR key is present.
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId) return false;
  if (where.createdAt !== undefined) {
    if (where.createdAt instanceof Date) {
      if (row.createdAt.getTime() !== where.createdAt.getTime()) return false;
    } else if (where.createdAt.lt !== undefined && !(row.createdAt < where.createdAt.lt)) {
      return false;
    }
  }
  if (where.id !== undefined) {
    if (typeof where.id === "string") {
      if (row.id !== where.id) return false;
    } else if (Array.isArray(where.id.in)) {
      if (!where.id.in.includes(row.id)) return false;
    } else if (where.id.lt !== undefined && !(row.id < where.id.lt)) {
      return false;
    }
  }
  if (where.aclMode !== undefined) {
    if (typeof where.aclMode === "string") {
      if (row.aclMode !== where.aclMode) return false;
    } else if (
      where.aclMode.not !== undefined &&
      row.aclMode === where.aclMode.not
    ) {
      return false;
    }
  }
  if (where.roleAccess?.some?.role !== undefined) {
    if (
      !(row.roleAccess ?? []).some(
        (r: any) => r.role === where.roleAccess.some.role,
      )
    ) {
      return false;
    }
  }
  if (where.workspace !== undefined && !matchesDocumentWorkspace(row.workspace, where.workspace)) {
    return false;
  }
  if (where.OR && !where.OR.some((m: any) => matchesDocumentWhere(row, m))) {
    return false;
  }
  return true;
}

function documentFindManyRespecting(args: any) {
  const where = args?.where ?? {};
  const rows = DOCUMENT_DB.filter((row) => matchesDocumentWhere(row, where)).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  return Promise.resolve(args?.take ? rows.slice(0, args.take) : rows);
}

function documentFindFirstRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(DOCUMENT_DB.find((row) => matchesDocumentWhere(row, where)) ?? null);
}

describe("matrix — GET /api/documents (list)", () => {
  beforeEach(() => {
    (prisma.document.findMany as jest.Mock).mockImplementation(documentFindManyRespecting);
  });

  it("(doc-a) agency → 200; the WR-04 arm's FIRST member widens to `in: [self, subUser]` while BOTH grant arms stay caller-scoped literals (D-01)", async () => {
    const res = await request(app).get("/api/documents").set(authFor(AGENCY_ID)).expect(200);

    expect(prisma.document.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ workspace: { project: { createdBy: { in: [AGENCY_ID, SUB_ID] } } } });
    expect(arg.where.OR[1]).toEqual({
      AND: [
        { aclMode: { not: "roles" } },
        {
          OR: [
            { workspace: { accessGrants: { some: { userId: AGENCY_ID } } } },
            { workspace: { project: { accessGrants: { some: { userId: AGENCY_ID } } } } },
          ],
        },
      ],
    });
    expect(arg.where.OR[2].AND[0]).toEqual({ aclMode: "roles" });
    expect(arg.where.OR[2].AND[1].OR).toHaveLength(3);
    expect(res.body.map((d: any) => d.id)).toEqual(expect.arrayContaining([DOC_AGENCY, DOC_SUB]));
    expect(res.body).toHaveLength(2);
  });

  it("(doc-b) sub-user → 200; creator arm is self-only `in: [self]`; the workspace-granted row IS visible via the literal grant arm (D-01)", async () => {
    const res = await request(app).get("/api/documents").set(authFor(SUB_ID)).expect(200);

    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ workspace: { project: { createdBy: { in: [SUB_ID] } } } });
    expect(res.body.map((d: any) => d.id)).toEqual(expect.arrayContaining([DOC_SUB, DOC_GRANT_SUB]));
    expect(res.body).toHaveLength(2);
  });

  it("(doc-c) admin → 200; ADMIN ARG-PIN (SC-4/Pitfall-1) — the first OR-arm member carries the admin id as a LITERAL string (NOT `{ in: ... }`, NOT skipped) and the grant arms stay literal — WR-04 byte-shape (D-06)", async () => {
    const res = await request(app).get("/api/documents").set(authFor(ADMIN_ID)).expect(200);

    expect(prisma.document.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.OR[0]).toEqual({ workspace: { project: { createdBy: ADMIN_ID } } });
    expect(arg.where.OR[1]).toEqual({
      AND: [
        { aclMode: { not: "roles" } },
        {
          OR: [
            { workspace: { accessGrants: { some: { userId: ADMIN_ID } } } },
            { workspace: { project: { accessGrants: { some: { userId: ADMIN_ID } } } } },
          ],
        },
      ],
    });
    expect(arg.where.OR[2].AND[0]).toEqual({ aclMode: "roles" });
    expect(arg.where.OR[2].AND[1].OR).toHaveLength(3);
    // WR-04 keeps the admin's list workspace-ACL-gated (only the
    // admin-created workspace's doc) — byte-invariance, not un-filtering.
    expect(res.body.map((d: any) => d.id)).toEqual([DOC_ADMIN]);
  });

  it("(doc-d) where-respecting list exclusion — the foreign row NEVER reaches the response, the workspace granted to the SUB appears in the SUB's list but NOT the agency's (no-grant-rollup), and a foreign workspaceId filter no-matches by construction (D-09)", async () => {
    const agencyRes = await request(app).get("/api/documents").set(authFor(AGENCY_ID)).expect(200);
    const agencyIds = agencyRes.body.map((d: any) => d.id);
    expect(agencyIds).toContain(DOC_AGENCY); // creator = self
    expect(agencyIds).toContain(DOC_SUB); // creator = sub-user (rollup, SC-3)
    expect(agencyIds).not.toContain(DOC_FOREIGN); // foreign creator, no grant — query-narrowed
    expect(agencyIds).not.toContain(DOC_GRANT_SUB); // grant TO the SUB does NOT roll up (D-01)
    expect(agencyIds).not.toContain(DOC_ADMIN); // admin-created — outside the lattice

    // The same granted row IS in the grantee sub-user's own list.
    const subRes = await request(app).get("/api/documents").set(authFor(SUB_ID)).expect(200);
    expect(subRes.body.map((d: any) => d.id)).toContain(DOC_GRANT_SUB);

    // 214 D-07 letteral (D-09): a foreign workspaceId filter no-matches by
    // construction — the AND-composed where (workspaceId ∪-filter + OR arms)
    // can never select a row the OR arms do not already admit.
    const filterRes = await request(app)
      .get(`/api/documents?workspaceId=${WS_FILTER_FOREIGN}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(filterRes.body).toEqual([]);
  });

  it("(doc-e) envelope regression pin — ?limit switches to the {items, nextCursor} envelope with the widened arm INSIDE where, and the legacy bare-array mode stays byte-shaped", async () => {
    const envelopeRes = await request(app).get("/api/documents?limit=2").set(authFor(AGENCY_ID)).expect(200);
    expect(Array.isArray(envelopeRes.body)).toBe(false);
    expect(envelopeRes.body.items.map((d: any) => d.id)).toEqual([DOC_AGENCY, DOC_SUB]); // createdAt DESC
    expect(typeof envelopeRes.body.nextCursor).toBe("string");

    // The cursor page composes the keyset predicate under AND with the
    // widened OR-arm (the pagination pin) — the next page is empty.
    const page2 = await request(app)
      .get(`/api/documents?limit=2&cursor=${encodeURIComponent(envelopeRes.body.nextCursor)}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(page2.body.items).toEqual([]);
    expect(page2.body.nextCursor).toBeNull();

    // Legacy mode (no params): the bare array survives byte-shaped.
    const legacyRes = await request(app).get("/api/documents").set(authFor(AGENCY_ID)).expect(200);
    expect(Array.isArray(legacyRes.body)).toBe(true);
    expect(legacyRes.body.map((d: any) => d.id)).toEqual([DOC_AGENCY, DOC_SUB]);
  });
});

// ===========================================================================
// SURFACE: documents — DETAIL/MUTATIONS (GET /:id + /text + PUT /text +
// DELETE + bulk-delete: the SEVEN widened tri-checks + the D-05 403→404
// flips) — plan 03 task 2. The tri-check's owner arm widens to creator ∈
// visibleSet; every flipped denial reuses the route's own not-found body
// verbatim (Pitfall-9).
// ===========================================================================
describe("matrix — documents DETAIL + MUTATIONS (tri-check widened, D-05 flips)", () => {
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    (prisma.document.findMany as jest.Mock).mockImplementation(documentFindManyRespecting);
    (prisma.document.findFirst as jest.Mock).mockImplementation(documentFindFirstRespecting);
    (prisma.document.update as jest.Mock).mockResolvedValue({});
    (prisma.document.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.documentChunk.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
    (prisma.$transaction as jest.Mock).mockImplementation(async (args: any) =>
      Array.isArray(args) ? Promise.all(args) : args,
    );
    mockProviderPut.mockResolvedValue({ key: "k", size: 10 });
    mockProviderGet.mockResolvedValue(Buffer.from("edited body"));
    // The fire-and-forget dispatch/cleanup chains answer 2xx locally (a real
    // Response so the multipart POST arm's resp.json() also resolves).
    fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 200 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  /** The envelope's requestId is DESIGNED to differ per request — identity
   *  compares the envelope minus the correlation id (the pin proves the two
   *  denials carry the same code/message shape). */
  const errorEnvelopeWithoutRequestId = (body: any) => {
    const { requestId, ...rest } = body?.error ?? {};
    return rest;
  };

  it("(dt-a) agency GETs a SUB-USER document detail → 200 (SC-3 read rollup through the widened tri-check)", async () => {
    const res = await request(app).get(`/api/documents/${DOC_SUB}`).set(authFor(AGENCY_ID)).expect(200);
    expect(res.body.id).toBe(DOC_SUB);
    expect(res.body.workspace.project.createdBy).toBe(SUB_ID);
  });

  it("(dt-b) agency GET /text + PUT /text + DELETE the same sub-user document → all 2xx (SC-3 edit-grade rollup)", async () => {
    const textRes = await request(app).get(`/api/documents/${DOC_SUB}/text`).set(authFor(AGENCY_ID)).expect(200);
    expect(textRes.body.text).toBe("sub doc chunk");

    const putRes = await request(app)
      .put(`/api/documents/${DOC_SUB}/text`)
      .set(authFor(AGENCY_ID))
      .send({ body: "agency-edited text" })
      .expect(202);
    expect(putRes.body).toEqual({ documentId: DOC_SUB, status: "reindexing" });

    const deleteRes = await request(app).delete(`/api/documents/${DOC_SUB}`).set(authFor(AGENCY_ID)).expect(200);
    expect(deleteRes.body).toEqual({ message: "Document deleted" });
  });

  it("(dt-c) sub-user on the AGENCY document → 404 'Document not found' byte-identical (minus requestId) to the missing-id 404 (D-01 downward + D-05)", async () => {
    const subKnown = await request(app).get(`/api/documents/${DOC_AGENCY}`).set(authFor(SUB_ID)).expect(404);
    const subMissing = await request(app).get(`/api/documents/${DOC_MISSING}`).set(authFor(SUB_ID)).expect(404);

    expect(subKnown.body.error.code).toBe("document_not_found");
    expect(subKnown.body.error.message).toBe("Document not found");
    expect(errorEnvelopeWithoutRequestId(subKnown.body)).toEqual(errorEnvelopeWithoutRequestId(subMissing.body));
  });

  it("(dt-d) foreign user on a known foreign id → 404 envelope byte-identical to the missing-id 404 (Pitfall-9 body-equality pin)", async () => {
    const foreignKnown = await request(app).get(`/api/documents/${DOC_AGENCY}`).set(authFor(FOREIGN_ID)).expect(404);
    const foreignMissing = await request(app).get(`/api/documents/${DOC_MISSING}`).set(authFor(FOREIGN_ID)).expect(404);

    expect(foreignKnown.body.error).toEqual(
      expect.objectContaining({ code: "document_not_found", message: "Document not found" }),
    );
    expect(errorEnvelopeWithoutRequestId(foreignKnown.body)).toEqual(errorEnvelopeWithoutRequestId(foreignMissing.body));
  });

  it("(dt-e) bulk-delete with mixed ids (own + foreign) → 200 with failed[] carrying 'Document not found' for the foreign id (no existence confirmation)", async () => {
    const res = await request(app)
      .post("/api/documents/bulk-delete")
      .set(authFor(AGENCY_ID))
      .send({ documentIds: [DOC_AGENCY, DOC_FOREIGN] })
      .expect(200);

    expect(res.body.deleted).toEqual([DOC_AGENCY]);
    expect(res.body.failed).toEqual([{ id: DOC_FOREIGN, error: "Document not found" }]);
  });

  it("(dt-admin) admin GETs the admin-created document → 200 and the tri-check resolved NO sponsorship query (D-06 null-fallback arg-pin)", async () => {
    const res = await request(app).get(`/api/documents/${DOC_ADMIN}`).set(authFor(ADMIN_ID)).expect(200);
    expect(res.body.id).toBe(DOC_ADMIN);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: chat pins (mcpPins — mounted /api/chats; the D-08 EXCEPTION:
// inline tri-check REPLICAS, no resolver consumption) — plan 01 task 3
// ===========================================================================
describe("matrix — mcpPins (/api/chats/:chatId/pins — inline replicas widened)", () => {
  it("(pin-a) agency GETs the pins of a chat in a sub-user-owned workspace → 200 (the list rides the widened GET replica)", async () => {
    const res = await request(app).get(`/api/chats/${CHAT_SUB}/pins`).set(authFor(AGENCY_ID)).expect(200);
    expect(res.body.map((p: any) => p.id)).toEqual([PIN_SUB]);
  });

  it("(pin-b) foreign user GETs the same chat's pins → 404 'Chat not found' byte-identical to the missing-chat 404 (Pitfall-9)", async () => {
    const foreignKnown = await request(app)
      .get(`/api/chats/${CHAT_SUB}/pins`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const missingChat = await request(app)
      .get(`/api/chats/${CHAT_MISSING}/pins`)
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Chat not found" });
    expect(foreignKnown.body).toEqual(missingChat.body);
  });

  it("(pin-c) agency POSTs a pin → 201; foreign POSTs to the same chat → 404 'Chat not found' body-equal", async () => {
    const agencyRes = await request(app)
      .post(`/api/chats/${CHAT_SUB}/pins`)
      .set(authFor(AGENCY_ID))
      .send({ connectionId: CONN_GLOBAL })
      .expect(201);
    expect(agencyRes.body.connectionId).toBe(CONN_GLOBAL);

    const foreignKnown = await request(app)
      .post(`/api/chats/${CHAT_SUB}/pins`)
      .set(authFor(FOREIGN_ID))
      .send({ connectionId: CONN_GLOBAL })
      .expect(404);
    const missingChat = await request(app)
      .post(`/api/chats/${CHAT_MISSING}/pins`)
      .set(authFor(FOREIGN_ID))
      .send({ connectionId: CONN_GLOBAL })
      .expect(404);
    expect(foreignKnown.body).toEqual({ error: "Chat not found" });
    expect(foreignKnown.body).toEqual(missingChat.body);
  });

  it("(pin-d) agency DELETEs a pin → 200; foreign DELETEs a pin on the same chat → 404 body-equal (denial fires BEFORE the pin lookup)", async () => {
    const agencyRes = await request(app)
      .delete(`/api/chats/${CHAT_SUB}/pins/${PIN_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(agencyRes.body).toEqual({ message: "Pin removed" });

    (prisma.chatMCPPin.findFirst as jest.Mock).mockClear();
    const foreignKnown = await request(app)
      .delete(`/api/chats/${CHAT_SUB}/pins/${PIN_SUB}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const missingChat = await request(app)
      .delete(`/api/chats/${CHAT_MISSING}/pins/${PIN_SUB}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    expect(foreignKnown.body).toEqual({ error: "Chat not found" });
    expect(foreignKnown.body).toEqual(missingChat.body);
    // The tri-check denial precedes the pin lookup (no existence oracle).
    expect(prisma.chatMCPPin.findFirst).not.toHaveBeenCalled();
  });

  it("(pin-e) admin → 200/201/200 on all three (the replica has NO admin bypass — the null-fallback keeps the admin's literal creator comparison byte-invariant)", async () => {
    const listRes = await request(app).get(`/api/chats/${CHAT_ADMIN}/pins`).set(authFor(ADMIN_ID)).expect(200);
    expect(listRes.body.map((p: any) => p.id)).toEqual([PIN_ADMIN]);

    const createRes = await request(app)
      .post(`/api/chats/${CHAT_ADMIN}/pins`)
      .set(authFor(ADMIN_ID))
      .send({ connectionId: CONN_GLOBAL })
      .expect(201);
    expect(createRes.body.id).toBe(PIN_NEW);

    const deleteRes = await request(app)
      .delete(`/api/chats/${CHAT_ADMIN}/pins/${PIN_ADMIN}`)
      .set(authFor(ADMIN_ID))
      .expect(200);
    expect(deleteRes.body).toEqual({ message: "Pin removed" });
  });

  it("(pin-f) the D-05 flip is role-blind on this replica: a NON-CREATOR admin → 404 'Chat not found' (no admin arm exists here; scope null keeps the literal comparison)", async () => {
    const res = await request(app)
      .get(`/api/chats/${CHAT_SUB}/pins`)
      .set(authFor(ADMIN_ID))
      .expect(404);
    expect(res.body).toEqual({ error: "Chat not found" });
  });
});
// ===========================================================================
// SURFACE: uploads — GATES (assertWorkspaceAccess widened + flipped to the
// non-enumerating 404; assertArchiveAccess widened; the three "denied"
// caller arms collapsed onto "Archive not found") — plan 04 task 1. The
// stage/assign routes run through the REAL app: permission gate, the graded
// write gate in SHADOW (the matrix getSetting default), then the widened
// gates in-handler. URL-stage bodies (JSON) ride the stage route's URL
// branch — no multipart/quota surface needed to prove the GATES.
// ===========================================================================

// Archive rows — the KB-archive dimension (global entity, no workspaceId;
// assertArchiveAccess reads it via findUnique). Owned across the creator
// classes; ARCHIVE_MISSING never exists (the byte-equality probe).
const ARCHIVE_SUB = "a2150001-0000-4000-8000-0000000000d1";
const ARCHIVE_AGENCY = "a2150002-0000-4000-8000-0000000000d2";
const ARCHIVE_FOREIGN = "a2150003-0000-4000-8000-0000000000d3";
const ARCHIVE_MISSING = "a2150004-0000-4000-8000-0000000000d4";

const ARCHIVE_DB = [
  { id: ARCHIVE_SUB, name: "sub-archive", createdBy: SUB_ID, organizationId: ORG_ID, deletedAt: null },
  { id: ARCHIVE_AGENCY, name: "agency-archive", createdBy: AGENCY_ID, organizationId: ORG_ID, deletedAt: null },
  { id: ARCHIVE_FOREIGN, name: "foreign-archive", createdBy: FOREIGN_ID, organizationId: ORG_ID, deletedAt: null },
];

// UploadDraft rows — the draft-ownership dimension (uploadedBy is the
// creator column; plan 04 task 2 widens the arms on it).
const DRAFT_SUB = "e2150001-0000-4000-8000-0000000000f1";
const DRAFT_FOREIGN = "e2150002-0000-4000-8000-0000000000f2";
const DRAFT_ADMIN = "e2150003-0000-4000-8000-0000000000f3";
const DRAFT_NEW = "e2150009-0000-4000-8000-0000000000f9";
// Task 2 (drafts surface): the agency's own draft + the foreign draft parked
// in the sub-owned workspace + the missing-id probe.
const DRAFT_AGENCY = "e2150004-0000-4000-8000-0000000000f4";
const DRAFT_FOREIGN_SUBWS = "e2150005-0000-4000-8000-0000000000f5";
const DRAFT_MISSING = "e2150006-0000-4000-8000-0000000000f6";

function uploadDraftRow(id: string, uploadedBy: string, workspaceId: string) {
  return {
    id,
    uploadedBy,
    workspaceId,
    organizationId: ORG_ID,
    deletedAt: null,
    parseStatus: "uploaded",
    originalName: `${id}.md`,
    fileSize: 10,
    mimeType: "text/markdown",
    expiresAt: new Date("2026-12-01T00:00:00.000Z"),
    ragEnabled: false,
    kbEnabled: false,
    ragJobId: null,
    kbJobId: null,
    assignedArchiveId: null,
    // New-layout key (isDraftStorageKey true, no "storage/" legacy substring)
    // → the DELETE cleanup rides the MOCKED provider, never the real fs.
    storageKey: `${ORG_ID}/users/up-${uploadedBy.slice(-4)}/uploads/drafts/${id}-f.md`,
    filePath: `storage/uploads/drafts/${id}`,
  };
}

const UPLOADDRAFT_DB = [
  uploadDraftRow(DRAFT_SUB, SUB_ID, WS_SUB),
  uploadDraftRow(DRAFT_FOREIGN, FOREIGN_ID, WS_FOREIGN),
  uploadDraftRow(DRAFT_ADMIN, ADMIN_ID, WS_ADMIN),
  // Task 2 (drafts surface): the agency's OWN draft (in its own workspace)
  // + a foreign-owned draft parked in the SUB-owned workspace (the /pending
  // where-respecting exclusion pin).
  uploadDraftRow(DRAFT_AGENCY, AGENCY_ID, WS_AGENCY),
  uploadDraftRow(DRAFT_FOREIGN_SUBWS, FOREIGN_ID, WS_SUB),
];

// Uuid-shaped workspaces for the STAGE cases (createUploadDraftUrlSchema
// validates workspaceId as a uuid — the non-uuid fixture ids above would 400
// at parse before the gates are ever reached). These ride a describe-local
// extension of the workspace matcher (the plan-02 CREATE_PROJECT_DB pattern)
// — the shared WORKSPACE_DB and its exact-length list pins stay untouched.
const WS_SUB_UUID = "0c215001-0000-4000-8000-0000000000c1";
const WS_FOREIGN_UUID = "0c215002-0000-4000-8000-0000000000c2";
const WS_MISSING_UUID = "0c215003-0000-4000-8000-0000000000c3";
const STAGE_WORKSPACE_DB = [
  { id: WS_SUB_UUID, projectId: PROJ_SUB, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_SUB, createdBy: SUB_ID } },
  { id: WS_FOREIGN_UUID, projectId: PROJ_FOREIGN, organizationId: ORG_ID, deletedAt: null, project: { id: PROJ_FOREIGN, createdBy: FOREIGN_ID } },
];

describe("matrix — uploads GATES (assertWorkspaceAccess + assertArchiveAccess widened, D-05 flips)", () => {
  beforeEach(() => {
    (prisma.uploadDraft.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(UPLOADDRAFT_DB.find((d) => d.id === args?.where?.id) ?? null),
    );
    (prisma.uploadDraft.create as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve({ id: DRAFT_NEW, ...args?.data }),
    );
    (prisma.archive.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(ARCHIVE_DB.find((a) => a.id === args?.where?.id) ?? null),
    );
    // The stage route's upload-toggle arm: ALLOW_NON_ADMIN_UPLOAD "true" so
    // the gate cases reach the SCOPE layer, not the policy denial (the
    // policy 403 "Uploads are restricted to admins..." STAYS — Pitfall-2 —
    // pinned in uploads.test.ts, not re-pinned here).
    (getSetting as jest.Mock).mockImplementation((key: string) =>
      key === "ALLOW_NON_ADMIN_UPLOAD" ? { key, value: "true" } : { key, value: "false" },
    );
    // The assign route's source-file guard: bytes present → the guard never
    // fires and the flow reaches the archive arm + dispatch.
    mockProviderExists.mockResolvedValue(true);
    (dispatchUploadDraft as jest.Mock).mockResolvedValue({
      ragResult: null,
      kbResult: { status: "fulfilled", value: { kbJobId: "job-1" } },
      parseStatus: "assigned",
    });
    // Describe-local workspace extension: the stage cases carry uuid-shaped
    // workspace ids (Zod-gated) — consult the shared WORKSPACE_DB PLUS the
    // uuid STAGE_WORKSPACE_DB (the global beforeEach's PROJECT_DB-only
    // pattern, plan 02 idiom).
    (prisma.workspace.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      const found = [...WORKSPACE_DB, ...STAGE_WORKSPACE_DB].find((row) =>
        matchesWorkspaceWhere(row, where),
      );
      return Promise.resolve(found ?? null);
    });
  });

  it("(up-a) agency URL-stages into a SUB-USER-owned workspace with a sub-user-owned KB archive → 201 (assertWorkspaceAccess AND assertArchiveAccess both pass the widened arms, SC-3); the create-time uploadedBy stays the LITERAL caller (D-01)", async () => {
    const res = await request(app)
      .post("/api/uploads")
      .set(authFor(AGENCY_ID))
      .send({
        sourceType: "url",
        workspaceId: WS_SUB_UUID,
        url: "https://example.com/agency-stage",
        archiveId: ARCHIVE_SUB,
        ocrMode: "text",
      })
      .expect(201);

    // The gate's workspace read: findFirst by id — NO OR arm (the widened
    // owner comparison is POST-fetch via isCreatorInScope).
    const wsArg = (prisma.workspace.findFirst as jest.Mock).mock.calls[0][0];
    expect(wsArg.where).toEqual({ id: WS_SUB_UUID, deletedAt: null });
    // D-01 prohibition evidence: the create-time uploadedBy is the literal
    // caller id (assignment semantics, NOT a widened arm).
    const createArg = (prisma.uploadDraft.create as jest.Mock).mock.calls[0][0];
    expect(createArg.data.uploadedBy).toBe(AGENCY_ID);
    expect(createArg.data.assignedArchiveId).toBe(ARCHIVE_SUB);
    expect(res.body.originalName).toBe("https://example.com/agency-stage");
  });

  it("(up-b) agency assigns its SUB-USER's draft to the sub-user-owned KB archive → 200 (the IDOR arm's widening skips the workspace fallback AND assertArchiveAccess passes the lattice arm — SC-3)", async () => {
    const res = await request(app)
      .post(`/api/uploads/${DRAFT_SUB}/assign`)
      .set(authFor(AGENCY_ID))
      .send({ rag: false, kb: true, archiveId: ARCHIVE_SUB })
      .expect(200);

    expect(dispatchUploadDraft).toHaveBeenCalledTimes(1);
    expect(res.body.id).toBe(DRAFT_SUB);
    expect(res.body.kbResult).toBe("fulfilled");
  });

  it("(up-c) foreign user stages into the SAME (sub-user-owned) workspace → 404 'Workspace not found' byte-identical to the missing-workspace 404 (D-02 widening + D-05 flip)", async () => {
    const foreignKnown = await request(app)
      .post("/api/uploads")
      .set(authFor(FOREIGN_ID))
      .send({
        sourceType: "url",
        workspaceId: WS_SUB_UUID,
        url: "https://example.com/probe",
        archiveId: ARCHIVE_SUB,
        ocrMode: "text",
      })
      .expect(404);
    const foreignMissing = await request(app)
      .post("/api/uploads")
      .set(authFor(FOREIGN_ID))
      .send({
        sourceType: "url",
        workspaceId: WS_MISSING_UUID,
        url: "https://example.com/probe",
        archiveId: ARCHIVE_SUB,
        ocrMode: "text",
      })
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Workspace not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
    // The denial precedes any draft creation (no existence confirmation).
    expect(prisma.uploadDraft.create).not.toHaveBeenCalled();
  });

  it("(up-d) foreign user assigns to a FOREIGN-owned archive → 404 'Archive not found' byte-identical to the missing-archive 404 (D-04b + D-05)", async () => {
    const foreignKnown = await request(app)
      .post(`/api/uploads/${DRAFT_FOREIGN}/assign`)
      .set(authFor(FOREIGN_ID))
      .send({ rag: false, kb: true, archiveId: ARCHIVE_AGENCY })
      .expect(404);
    const foreignMissing = await request(app)
      .post(`/api/uploads/${DRAFT_FOREIGN}/assign`)
      .set(authFor(FOREIGN_ID))
      .send({ rag: false, kb: true, archiveId: ARCHIVE_MISSING })
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Archive not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
    expect(dispatchUploadDraft).not.toHaveBeenCalled();
  });

  it("(up-e) admin assigns its OWN draft to a FOREIGN-owned archive → 200 (the D-06a admin bypass stays byte-identical) and NO sponsorship query fires (terminal arm, D-06)", async () => {
    const res = await request(app)
      .post(`/api/uploads/${DRAFT_ADMIN}/assign`)
      .set(authFor(ADMIN_ID))
      .send({ rag: false, kb: true, archiveId: ARCHIVE_FOREIGN })
      .expect(200);

    expect(dispatchUploadDraft).toHaveBeenCalledTimes(1);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(up-f) admin stages into a FOREIGN-owned workspace → 404 'Workspace not found' byte-equal to missing (the local gate's admin NON-bypass decision is unchanged — only the denial shape flipped, D-05)", async () => {
    const adminKnown = await request(app)
      .post("/api/uploads")
      .set(authFor(ADMIN_ID))
      .send({
        sourceType: "url",
        workspaceId: WS_FOREIGN_UUID,
        url: "https://example.com/admin-probe",
        archiveId: ARCHIVE_FOREIGN,
        ocrMode: "text",
      })
      .expect(404);
    const adminMissing = await request(app)
      .post("/api/uploads")
      .set(authFor(ADMIN_ID))
      .send({
        sourceType: "url",
        workspaceId: WS_MISSING_UUID,
        url: "https://example.com/admin-probe",
        archiveId: ARCHIVE_FOREIGN,
        ocrMode: "text",
      })
      .expect(404);

    expect(adminKnown.body).toEqual({ error: "Workspace not found" });
    expect(adminKnown.body).toEqual(adminMissing.body);
    expect(prisma.uploadDraft.create).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: uploads — DRAFTS (the /pending creator arm + the FIVE id-scoped
// hide-arms widened to creator ∈ visibleSet, D-01; the denial bodies stay
// byte-identical "Draft not found"; the admin terminal keeps the literal
// self-id filter/comparison — byte-invariant) — plan 04 task 2.
// ===========================================================================
describe("matrix — uploads DRAFTS (pending rollup + hide-arms widened, D-01)", () => {
  beforeEach(() => {
    (prisma.uploadDraft.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(UPLOADDRAFT_DB.find((d) => d.id === args?.where?.id) ?? null),
    );
    // Where-respecting /pending list — the arg-pins and the query-narrowed
    // exclusion ride THIS matcher (the PATTERNS §H2 discipline).
    (prisma.uploadDraft.findMany as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      return Promise.resolve(
        UPLOADDRAFT_DB.filter((row) => {
          if (where.deletedAt === null && row.deletedAt !== null) return false;
          if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId) return false;
          const arm = where.uploadedBy;
          if (arm !== undefined) {
            if (typeof arm === "string" && row.uploadedBy !== arm) return false;
            if (arm && typeof arm === "object" && Array.isArray(arm.in) && !arm.in.includes(row.uploadedBy)) return false;
          }
          return true;
        }),
      );
    });
    (prisma.uploadDraft.update as jest.Mock).mockResolvedValue({});
    (prisma.archive.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(ARCHIVE_DB.find((a) => a.id === args?.where?.id) ?? null),
    );
    (getSetting as jest.Mock).mockImplementation((key: string) =>
      key === "ALLOW_NON_ADMIN_UPLOAD" ? { key, value: "true" } : { key, value: "false" },
    );
    mockProviderExists.mockResolvedValue(true);
    (dispatchUploadDraft as jest.Mock).mockResolvedValue({
      ragResult: null,
      kbResult: { status: "fulfilled", value: { kbJobId: "job-1" } },
      parseStatus: "assigned",
    });
  });

  it("(dr-a) agency GET /pending on a SUB-USER-owned workspace → 200; the where's uploadedBy arm widens to `in: [self, subUser]` (SC-3) and the foreign-owned draft parked in the SAME workspace is QUERY-NARROWED out (D-01)", async () => {
    const res = await request(app)
      .get(`/api/uploads/pending?workspaceId=${WS_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(prisma.uploadDraft.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.uploadDraft.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.uploadedBy).toEqual({ in: [AGENCY_ID, SUB_ID] });
    expect(arg.where.workspaceId).toBe(WS_SUB);
    expect(arg.where.deletedAt).toBeNull();
    // The lifecycle keys stay absent (the 71-06 CR-01/CR-02 contract).
    expect(arg.where).not.toHaveProperty("ragEnabled");
    expect(arg.where).not.toHaveProperty("kbEnabled");
    expect(arg.where).not.toHaveProperty("parseStatus");
    // The sub-user's draft IS in the agency's pending panel (SC-3 rollup)…
    expect(res.body.map((d: any) => d.id)).toEqual([DRAFT_SUB]);
    // …and the foreign draft parked in the same workspace is not.
  });

  it("(dr-b) agency DELETE + retry its SUB-USER's draft → both 2xx (the widened hide-arms make the rollup OPERABLE, SC-3); the retry rides the widened /assign-family IDOR arm", async () => {
    const deleteRes = await request(app)
      .delete(`/api/uploads/${DRAFT_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(deleteRes.body).toEqual({ message: "Draft deleted" });

    const retryRes = await request(app)
      .post(`/api/uploads/${DRAFT_SUB}/retry`)
      .set(authFor(AGENCY_ID))
      .send({ rag: false, kb: false })
      .expect(200);
    expect(dispatchUploadDraft).toHaveBeenCalledTimes(1);
    expect(retryRes.body.id).toBe(DRAFT_SUB);
  });

  it("(dr-c) sub-user on the AGENCY's draft id (DELETE) → 404 'Draft not found' byte-identical to the missing-draft 404 (D-01 downward + D-08 byte-identity)", async () => {
    const subKnown = await request(app)
      .delete(`/api/uploads/${DRAFT_AGENCY}`)
      .set(authFor(SUB_ID))
      .expect(404);
    const subMissing = await request(app)
      .delete(`/api/uploads/${DRAFT_MISSING}`)
      .set(authFor(SUB_ID))
      .expect(404);

    expect(subKnown.body).toEqual({ error: "Draft not found" });
    expect(subKnown.body).toEqual(subMissing.body);
  });

  it("(dr-d) foreign user on a known foreign draft id (DELETE) → 404 'Draft not found' byte-equal to the missing-draft case (non-enumerating)", async () => {
    const foreignKnown = await request(app)
      .delete(`/api/uploads/${DRAFT_AGENCY}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const foreignMissing = await request(app)
      .delete(`/api/uploads/${DRAFT_MISSING}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Draft not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
  });

  it("(dr-e) admin GET /pending on its own workspace → 200; ADMIN ARG-PIN — the where's uploadedBy arm is the LITERAL admin id string, NOT `{ in: ... }` (creatorArm null-fallback byte-invariance, D-06/SC-4)", async () => {
    const res = await request(app)
      .get(`/api/uploads/pending?workspaceId=${WS_ADMIN}`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    const arg = (prisma.uploadDraft.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.uploadedBy).toBe(ADMIN_ID);
    expect(res.body.map((d: any) => d.id)).toEqual([DRAFT_ADMIN]);
  });

  it("(dr-f) admin DELETE of a foreign (sub-user-owned) draft → 404 'Draft not found' (byte-invariant — admins were never able to open foreign drafts)", async () => {
    const res = await request(app)
      .delete(`/api/uploads/${DRAFT_SUB}`)
      .set(authFor(ADMIN_ID))
      .expect(404);
    expect(res.body).toEqual({ error: "Draft not found" });
    // The admin terminal resolved NO sponsorship query anywhere in the flow.
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: archives — the phase's zero-scope surface gains its FIRST per-user
// arm (D-04/D-04b/D-06; A3/Q3): list/detail ride the service's optional
// visibleUserIds param (the routes resolve the scope ONCE — server-derived
// doctrine), and the mutations resolve via the SCOPED getArchive BEFORE the
// permission gate's write. The REAL archiveService runs over
// where-respecting prisma mocks (PATTERNS §H2) — exclusion is proven
// end-to-end. Reads stay WITHOUT a permission gate (D-04: the user scope is
// ADDED, the gate is NOT changed). Plan 05 task 1.
// ===========================================================================

function matchesArchiveWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.createdBy !== undefined) {
    if (typeof where.createdBy === "string") {
      if (row.createdBy !== where.createdBy) return false;
    } else if (where.createdBy && Array.isArray(where.createdBy.in)) {
      if (!where.createdBy.in.includes(row.createdBy)) return false;
    } else {
      return false;
    }
  }
  return true;
}

function archiveFindManyRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(ARCHIVE_DB.filter((row) => matchesArchiveWhere(row, where)));
}

function archiveFindFirstRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(ARCHIVE_DB.find((row) => matchesArchiveWhere(row, where)) ?? null);
}

describe("matrix — GET /api/archives (list — the D-04 service param)", () => {
  beforeEach(() => {
    (prisma.archive.findMany as jest.Mock).mockImplementation(archiveFindManyRespecting);
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
  });

  it("(ar-a) agency → 200; the where's creator arm widens to `in: [self, subUser]` (D-04 — the phase's zero-scope surface)", async () => {
    const res = await request(app).get("/api/archives").set(authFor(AGENCY_ID)).expect(200);

    expect(prisma.archive.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.archive.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toEqual({ in: [AGENCY_ID, SUB_ID] });
    expect(arg.where.deletedAt).toBeNull();
    // SC-3 rollup: the agency sees its own + its sub-user's archives.
    expect(res.body.map((a: any) => a.id)).toEqual(
      expect.arrayContaining([ARCHIVE_AGENCY, ARCHIVE_SUB]),
    );
  });

  it("(ar-b) sub-user → 200; creator arm is self-only `in: [self]` (D-01 — no sponsor visibility downward)", async () => {
    const res = await request(app).get("/api/archives").set(authFor(SUB_ID)).expect(200);

    const arg = (prisma.archive.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toEqual({ in: [SUB_ID] });
    expect(res.body.map((a: any) => a.id)).toEqual([ARCHIVE_SUB]);
  });

  it("(ar-c) admin → 200; ADMIN ARG-PIN — the where carries NO createdBy key (byte-invariance, D-06/SC-4) and NO sponsorship query fires (terminal arm)", async () => {
    const res = await request(app).get("/api/archives").set(authFor(ADMIN_ID)).expect(200);

    expect(prisma.archive.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.archive.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({ deletedAt: null });
    // Byte-invariance: the admin sees the WHOLE seeded set.
    expect(res.body).toHaveLength(ARCHIVE_DB.length);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(ar-d) exclusion — the agency's list returns agency+sub rows only; the foreign-owned archive NEVER reaches the response (query-narrowed, not post-filtered)", async () => {
    const res = await request(app).get("/api/archives").set(authFor(AGENCY_ID)).expect(200);

    const ids = res.body.map((a: any) => a.id);
    expect(ids).toContain(ARCHIVE_AGENCY); // creator = self
    expect(ids).toContain(ARCHIVE_SUB); // creator = sub-user (rollup, SC-3)
    expect(ids).not.toContain(ARCHIVE_FOREIGN); // foreign creator — query-narrowed

    // And the sub-user's own list excludes the agency row too (D-01).
    const subRes = await request(app).get("/api/archives").set(authFor(SUB_ID)).expect(200);
    expect(subRes.body.map((a: any) => a.id)).toEqual([ARCHIVE_SUB]);
  });
});

describe("matrix — GET /api/archives/:id (detail — D-04b foreign id 404 non-enumerating)", () => {
  beforeEach(() => {
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
  });

  it("(ar-e) agency opens the SUB-USER archive → 200 (SC-3 read rollup)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(res.body.id).toBe(ARCHIVE_SUB);
    expect(res.body.createdBy).toBe(SUB_ID);
  });

  it("(ar-f) sub-user on the AGENCY archive → 404 'Archive not found' byte-identical to the missing-id 404 (D-01 downward + D-04b)", async () => {
    const subKnown = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}`)
      .set(authFor(SUB_ID))
      .expect(404);
    const subMissing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}`)
      .set(authFor(SUB_ID))
      .expect(404);

    expect(subKnown.body).toEqual({ error: "Archive not found" });
    expect(subKnown.body).toEqual(subMissing.body);
  });

  it("(ar-g) foreign user on a known foreign archive → 404 byte-identical to the missing-id 404 (Pitfall-9 indistinguishability pin)", async () => {
    const foreignKnown = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const foreignMissing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(foreignKnown.body).toEqual({ error: "Archive not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
  });
});

describe("matrix — archives MUTATIONS (the scoped getArchive guard precedes the gated write, A3/Q3)", () => {
  beforeEach(() => {
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
    (prisma.archive.update as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve({ id: args?.where?.id, ...args?.data }),
    );
    (prisma.archivePage.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
  });

  it("(ar-h) agency PUT + DELETE + reindex on a SUB-USER archive → all 2xx (SC-3 mutations operable through the widened ownership arm)", async () => {
    const putRes = await request(app)
      .put(`/api/archives/${ARCHIVE_SUB}`)
      .set(authFor(AGENCY_ID))
      .send({ name: "Agency-renamed archive" })
      .expect(200);
    expect(putRes.body.name).toBe("Agency-renamed archive");

    const deleteRes = await request(app)
      .delete(`/api/archives/${ARCHIVE_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(deleteRes.body).toEqual({ message: "Archive deleted successfully" });

    const reindexRes = await request(app)
      .post(`/api/archives/${ARCHIVE_SUB}/reindex`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(reindexRes.body).toEqual({ message: "Reindex complete", reindexed: 0, errors: [] });
  });

  it("(ar-i) sub-user AND foreign user PUT on a non-owned archive → 404 'Archive not found' byte-equal to the missing-id 404 (D-04b non-enumerating)", async () => {
    // The probe id is an archive CREATED BY SOMEONE ELSE (agency-owned —
    // the plan-01 matrix convention: the foreign caller's OWN row is
    // legitimately visible to them).
    for (const actor of [SUB_ID, FOREIGN_ID]) {
      const known = await request(app)
        .put(`/api/archives/${ARCHIVE_AGENCY}`)
        .set(authFor(actor))
        .send({ name: "probe" })
        .expect(404);
      const missing = await request(app)
        .put(`/api/archives/${ARCHIVE_MISSING}`)
        .set(authFor(actor))
        .send({ name: "probe" })
        .expect(404);

      expect(known.body).toEqual({ error: "Archive not found" });
      expect(known.body).toEqual(missing.body);
      // The denial precedes the mutation — the row is never updated.
      expect(prisma.archivePage.updateMany).not.toHaveBeenCalled();
    }
  });

  it("(ar-j) admin PUT on the FOREIGN archive → 200 (D-06 bypass byte-invariance) — the scoped resolve's findFirst carries NO createdBy key and NO sponsorship query fires", async () => {
    const res = await request(app)
      .put(`/api/archives/${ARCHIVE_FOREIGN}`)
      .set(authFor(ADMIN_ID))
      .send({ name: "Admin-renamed archive" })
      .expect(200);
    expect(res.body.name).toBe("Admin-renamed archive");

    // calls[0] = the scoped getArchive guard — the admin's where is
    // byte-identical to pre-215 (id + deletedAt only, no per-user arm).
    const guardArg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(guardArg.where.createdBy).toBeUndefined();
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(ar-k) plain-user POST /api/archives still auto-owns (createdBy = caller) — the creation path is byte-invariant (D-07/Pitfall-8: the slug-collision probe stays a global slug lookup)", async () => {
    (prisma.archive.create as jest.Mock).mockResolvedValue({
      id: "aa150000-0000-4000-8000-000000000001",
      slug: "matrix-archive",
      name: "Matrix archive",
      createdBy: SUB_ID,
    });

    const res = await request(app)
      .post("/api/archives")
      .set(authFor(SUB_ID))
      .send({ name: "Matrix archive" })
      .expect(201);

    const createArg = (prisma.archive.create as jest.Mock).mock.calls[0][0];
    expect(createArg.data.createdBy).toBe(SUB_ID);
    expect(createArg.data.name).toBe("Matrix archive");
    expect(res.body.createdBy).toBe(SUB_ID);
    // Pitfall-8: the slug-collision loop probes the GLOBAL slug uniqueness
    // (slug key only — no per-user arm added to the create path).
    const slugProbeArg = (prisma.archive.findUnique as jest.Mock).mock.calls[0][0];
    expect(Object.keys(slugProbeArg.where)).toEqual(["slug"]);
  });
});

// ===========================================================================
// SURFACE: wiki run arms (wikiChat /api/wiki-write + wikilinks /api/wiki-edits)
// — the run-creator arms WIDEN via creatorArm (A2/Q2: the run arm is kept AND
// widened, not replaced) and every archiveId-bearing route gains the D-04b
// scoped archive resolve FIRST (404 non-enumerating, no soft empty list).
// Plan 05 task 2. The REAL route handlers run over where-respecting mocks.
// ===========================================================================

const ARCHIVE_ADMIN = "a2150005-0000-4000-8000-0000000000d5";
// WikiEditRun rows — the run-creator dimension over the seeded archives.
const RUN_SUB_SUBARCH = "b2150001-0000-4000-8000-0000000000e1";
const RUN_AGENCY_SUBARCH = "b2150002-0000-4000-8000-0000000000e2";
const RUN_FOREIGN_SUBARCH = "b2150003-0000-4000-8000-0000000000e3";
const RUN_MISSING = "b2150004-0000-4000-8000-0000000000e4";
const RUN_SUB_APPLIED = "b2150005-0000-4000-8000-0000000000e5";
const RUN_AGENCY_AGYARCH = "b2150006-0000-4000-8000-0000000000e6";
const RUN_ADMIN_ADMARCH = "b2150007-0000-4000-8000-0000000000e7";

const WIKI_RUN_DB = [
  { id: RUN_SUB_SUBARCH, archiveId: ARCHIVE_SUB, createdBy: SUB_ID, pageSlug: "sub-page", status: "PENDING", previewJson: { commitHash: "c-sub" }, createdAt: new Date("2026-01-01T00:00:01.000Z"), updatedAt: new Date("2026-01-01T00:00:01.000Z") },
  { id: RUN_AGENCY_SUBARCH, archiveId: ARCHIVE_SUB, createdBy: AGENCY_ID, pageSlug: "agency-page", status: "PENDING", previewJson: { commitHash: "c-agency" }, createdAt: new Date("2026-01-01T00:00:02.000Z"), updatedAt: new Date("2026-01-01T00:00:02.000Z") },
  { id: RUN_FOREIGN_SUBARCH, archiveId: ARCHIVE_SUB, createdBy: FOREIGN_ID, pageSlug: "foreign-page", status: "PENDING", previewJson: { commitHash: "c-foreign" }, createdAt: new Date("2026-01-01T00:00:03.000Z"), updatedAt: new Date("2026-01-01T00:00:03.000Z") },
  { id: RUN_SUB_APPLIED, archiveId: ARCHIVE_SUB, createdBy: SUB_ID, pageSlug: "sub-page", status: "APPLIED", previewJson: { commitHash: "c-applied" }, createdAt: new Date("2026-01-01T00:00:04.000Z"), updatedAt: new Date("2026-01-01T00:00:04.000Z") },
  { id: RUN_AGENCY_AGYARCH, archiveId: ARCHIVE_AGENCY, createdBy: AGENCY_ID, pageSlug: "agency-page", status: "PENDING", previewJson: { commitHash: "c-agy-arch" }, createdAt: new Date("2026-01-01T00:00:05.000Z"), updatedAt: new Date("2026-01-01T00:00:05.000Z") },
  { id: RUN_ADMIN_ADMARCH, archiveId: ARCHIVE_ADMIN, createdBy: ADMIN_ID, pageSlug: "admin-page", status: "PENDING", previewJson: { commitHash: "c-admin" }, createdAt: new Date("2026-01-01T00:00:06.000Z"), updatedAt: new Date("2026-01-01T00:00:06.000Z") },
];

// ARCHIVE_ADMIN joins the seeded set (the admin approve arg-pin rides an
// ADMIN-owned archive — today's admin run arm is the literal selfId, so the
// admin's own run on their own archive is the byte-invariance probe).
ARCHIVE_DB.push({ id: ARCHIVE_ADMIN, name: "admin-archive", createdBy: ADMIN_ID, organizationId: ORG_ID, deletedAt: null });

function matchesCreatorArm(arm: any, creator: string): boolean {
  if (typeof arm === "string") {
    return creator === arm;
  }
  if (arm && Array.isArray(arm.in)) {
    return arm.in.includes(creator);
  }
  return false;
}

function matchesRunWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.archiveId !== undefined && row.archiveId !== where.archiveId) return false;
  if (where.pageSlug !== undefined && row.pageSlug !== where.pageSlug) return false;
  if (where.createdBy !== undefined && !matchesCreatorArm(where.createdBy, row.createdBy)) return false;
  // The RELATION arm (approve/reject/undo): archive: { createdBy: arm } —
  // the run's archive creator resolves from the seeded ARCHIVE_DB.
  const archiveArm = where.archive?.createdBy;
  if (archiveArm !== undefined) {
    const archiveCreator = ARCHIVE_DB.find((a) => a.id === row.archiveId)?.createdBy ?? "";
    if (!matchesCreatorArm(archiveArm, archiveCreator)) return false;
  }
  return true;
}

function runFindFirstRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(WIKI_RUN_DB.find((row) => matchesRunWhere(row, where)) ?? null);
}

function runFindManyRespecting(args: any) {
  const where = args?.where ?? {};
  return Promise.resolve(
    WIKI_RUN_DB.filter((row) => matchesRunWhere(row, where)).sort(
      (a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime(),
    ),
  );
}

describe("matrix — wiki run arms (wikiChat approve/reject/undo + history, D-04/A2-Q2)", () => {
  beforeEach(() => {
    (prisma.wikiEditRun.findFirst as jest.Mock).mockImplementation(runFindFirstRespecting);
    (prisma.wikiEditRun.findMany as jest.Mock).mockImplementation(runFindManyRespecting);
    (prisma.wikiEditRun.update as jest.Mock).mockResolvedValue({});
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
  });

  it("(wk-a) agency history on the SUB-USER archive → 200 incl. sub-user runs (rollup); the run-creator arm widens to `in: [self, subUser]` and the foreign-created run on the SAME archive is query-narrowed out (A2/Q2)", async () => {
    const res = await request(app)
      .get(`/api/wiki-write/history/${ARCHIVE_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(prisma.wikiEditRun.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.wikiEditRun.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toEqual({ in: [AGENCY_ID, SUB_ID] });
    expect(arg.where.archiveId).toBe(ARCHIVE_SUB);
    const ids = res.body.map((r: any) => r.id);
    expect(ids).toContain(RUN_SUB_SUBARCH); // sub-user run (rollup, SC-3)
    expect(ids).toContain(RUN_AGENCY_SUBARCH); // own run
    expect(ids).not.toContain(RUN_FOREIGN_SUBARCH); // foreign creator — query-narrowed
  });

  it("(wk-b) agency APPROVES a sub-user's run → 200 (SC-3 operable); the run findFirst's RELATION arm widens to `archive.createdBy in [self, subUser]` while keeping its createdBy nesting", async () => {
    const res = await request(app)
      .post(`/api/wiki-write/${RUN_SUB_SUBARCH}/approve`)
      .set(authFor(AGENCY_ID))
      .send({ runId: RUN_SUB_SUBARCH })
      .expect(200);

    expect(res.body).toEqual({ success: true, commitHash: "matrix-commit" });
    expect(prisma.wikiEditRun.findFirst).toHaveBeenCalledTimes(1);
    const arg = (prisma.wikiEditRun.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.id).toBe(RUN_SUB_SUBARCH);
    expect(arg.where.archive).toEqual({ createdBy: { in: [AGENCY_ID, SUB_ID] } });
  });

  it("(wk-c) agency REJECTS a sub-user's run → 200 'Edit rejected' (SC-3)", async () => {
    const res = await request(app)
      .post(`/api/wiki-write/${RUN_SUB_SUBARCH}/reject`)
      .set(authFor(AGENCY_ID))
      .send({ runId: RUN_SUB_SUBARCH })
      .expect(200);
    expect(res.body).toEqual({ message: "Edit rejected" });
    // 249-11: the route must delegate to the arbiter, never write the status
    // itself — an unconditional update could overwrite APPLIED.
    expect(rejectWikiEdit).toHaveBeenCalledWith(RUN_SUB_SUBARCH, AGENCY_ID);
  });

  it("(wk-d) agency UNDOES a sub-user's APPLIED run → 200 (SC-3); revertWikiEdit rides the widened run arm", async () => {
    const res = await request(app)
      .post(`/api/wiki-write/${RUN_SUB_APPLIED}/undo`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(res.body).toEqual({ success: true });
  });

  it("(wk-e) sub-user history on the AGENCY archive → 404 'Archive not found' byte-equal to the missing-archive 404 (D-04b: the archive arm comes FIRST — no soft empty list anymore)", async () => {
    const subKnown = await request(app)
      .get(`/api/wiki-write/history/${ARCHIVE_AGENCY}`)
      .set(authFor(SUB_ID))
      .expect(404);
    const subMissing = await request(app)
      .get(`/api/wiki-write/history/${ARCHIVE_MISSING}`)
      .set(authFor(SUB_ID))
      .expect(404);

    expect(subKnown.body).toEqual({ error: "Archive not found" });
    expect(subKnown.body).toEqual(subMissing.body);
    // The run query never runs behind a denied archive resolve.
    expect(prisma.wikiEditRun.findMany).not.toHaveBeenCalled();
  });

  it("(wk-f) sub-user approve on the AGENCY-created run (agency archive) → 404 'Wiki edit run not found' byte-equal to the missing-run 404 (the widened run arm denies downward — D-01)", async () => {
    const subKnown = await request(app)
      .post(`/api/wiki-write/${RUN_AGENCY_AGYARCH}/approve`)
      .set(authFor(SUB_ID))
      .send({ runId: RUN_AGENCY_AGYARCH })
      .expect(404);
    const subMissing = await request(app)
      .post(`/api/wiki-write/${RUN_MISSING}/approve`)
      .set(authFor(SUB_ID))
      .send({ runId: RUN_MISSING })
      .expect(404);

    expect(subKnown.body).toEqual({ error: "Wiki edit run not found" });
    expect(subKnown.body).toEqual(subMissing.body);
  });

  it("(wk-g) FOREIGN archiveId on history / resolve / maintenance → 404 'Archive not found' (D-04b closes every soft-empty/leaky arm; non-enumerating)", async () => {
    // The archive ids below are foreign TO THE FOREIGN user (owned by the
    // agency/sub-user); the missing id is the byte-equality probe.
    const historyKnown = await request(app)
      .get(`/api/wiki-write/history/${ARCHIVE_AGENCY}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const historyMissing = await request(app)
      .get(`/api/wiki-write/history/${ARCHIVE_MISSING}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    expect(historyKnown.body).toEqual({ error: "Archive not found" });
    expect(historyKnown.body).toEqual(historyMissing.body);

    const resolveKnown = await request(app)
      .post("/api/wikilinks/resolve")
      .set(authFor(FOREIGN_ID))
      .send({ slugs: ["some-page"], archiveId: ARCHIVE_AGENCY })
      .expect(404);
    expect(resolveKnown.body).toEqual({ error: "Archive not found" });

    const maintenanceKnown = await request(app)
      .get(`/api/wikilinks/maintenance/${ARCHIVE_AGENCY}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const maintenanceMissing = await request(app)
      .get(`/api/wikilinks/maintenance/${ARCHIVE_MISSING}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    expect(maintenanceKnown.body).toEqual({ error: "Archive not found" });
    expect(maintenanceKnown.body).toEqual(maintenanceMissing.body);
  });

  it("(wk-h) admin byte-invariance arg-pins — the history archive resolve carries NO createdBy key, the run arm stays the LITERAL admin id (null-fallback), approve of the admin's own run → 200, and NO sponsorship query fires (D-06/SC-4)", async () => {
    const historyRes = await request(app)
      .get(`/api/wiki-write/history/${ARCHIVE_SUB}`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    const archiveArg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(archiveArg.where.createdBy).toBeUndefined();
    const runArg = (prisma.wikiEditRun.findMany as jest.Mock).mock.calls[0][0];
    expect(runArg.where.createdBy).toBe(ADMIN_ID);
    // Today's admin history = own runs on any archive — byte-invariant (empty
    // here: no admin-created run sits on the sub archive).
    expect(historyRes.body).toEqual([]);

    const approveRes = await request(app)
      .post(`/api/wiki-write/${RUN_ADMIN_ADMARCH}/approve`)
      .set(authFor(ADMIN_ID))
      .send({ runId: RUN_ADMIN_ADMARCH })
      .expect(200);
    expect(approveRes.body).toEqual({ success: true, commitHash: "matrix-commit" });
    const findFirstArg = (prisma.wikiEditRun.findFirst as jest.Mock).mock.calls[0][0];
    expect(findFirstArg.where.archive).toEqual({ createdBy: ADMIN_ID });
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: wikilinks resolve — the CR-01 gap closure (plan 215-07 task 1).
// The body-less resolve is a 400 schema arm (archiveId REQUIRED); the
// service-level body-less arm is lattice-scoped via the caller's visibleSet
// (Display-side chat resolver) with the admin terminal byte-invariant (D-06).
// ===========================================================================

describe("matrix — POST /api/wikilinks/resolve (CR-01 closure: the body-less arm is a schema 400, never a cross-org lookup)", () => {
  it("(wk-i) resolve WITHOUT archiveId → 400 with fieldErrors, BEFORE any prisma call — for the foreign user AND the agency (the schema rejects the body, no prisma.archive.findFirst hit)", async () => {
    (prisma.archive.findFirst as jest.Mock).mockClear();

    const foreign = await request(app)
      .post("/api/wikilinks/resolve")
      .set(authFor(FOREIGN_ID))
      .send({ slugs: ["patient-intake-2024"] })
      .expect(400);
    const agency = await request(app)
      .post("/api/wikilinks/resolve")
      .set(authFor(AGENCY_ID))
      .send({ slugs: ["patient-intake-2024"] })
      .expect(400);

    expect(foreign.body.error).toBe("Invalid request body");
    expect(foreign.body.details.archiveId).toBeDefined();
    expect(agency.body.error).toBe("Invalid request body");
    // The 400 arm fires at the schema — no archive fetch happens.
    expect(prisma.archive.findFirst).not.toHaveBeenCalled();
  });

  it("(wk-j) service-level body-less arm arg-pins BOTH branch shapes — non-admin carries archive.createdBy ∈ visibleUserIds, admin carries NO key (null-fallback, D-06)", async () => {
    // Direct service-level pin (the route can no longer reach the body-less
    // arm post-CR-01; the chat.ts display-side consumers do).
    const { resolveWikilinks } = require("../services/wikiLinkService") as {
      resolveWikilinks: typeof import("../services/wikiLinkService").resolveWikilinks;
    };
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([]);

    await resolveWikilinks(["some-page"], undefined, ["u-1", "u-2"]);
    const nonAdmin = (prisma.archivePage.findMany as jest.Mock).mock.calls.at(-1)?.[0];
    expect(nonAdmin.where.archive).toEqual({ createdBy: { in: ["u-1", "u-2"] } });

    await resolveWikilinks(["some-page"], undefined, null);
    const adminArg = (prisma.archivePage.findMany as jest.Mock).mock.calls.at(-1)?.[0];
    expect(adminArg.where.archive).toBeUndefined();

    // The archiveId-present path stays byte-identical (the arm never moves).
    await resolveWikilinks(["some-page"], ARCHIVE_SUB, ["u-9"]);
    const scopedArg = (prisma.archivePage.findMany as jest.Mock).mock.calls.at(-1)?.[0];
    expect(scopedArg.where.archiveId).toBe(ARCHIVE_SUB);
    expect(scopedArg.where.archive).toBeUndefined();
  });
});

// ===========================================================================
// SURFACE: archive export + import job-status + archive pages + copy-from-doc
// — the remaining sub-routers (plan 06 task 1). The export/import owner arms
// WIDEN via isCreatorInScope (SC-3) and their binary denials flip 403 → the
// files' own 404 not-found shapes (D-05, non-enumerating); the pages routes
// gain the D-04b scoped archive resolve (pages inherit transitively — no
// per-page arm, D-04); copy-from-doc's per-document access-denied mapping
// flips to the missing-document 404 shape (D-05).
// ===========================================================================

import { exportArchiveAsZip, exportArchiveAsPdf } from "../services/archiveExportService";
// Plan 06 task 2 (search/index/graph surfaces): scope-arm pins only — the
// graph builder and the wiki indexer are stubbed at the top of the file.
import { indexAllWikiPages } from "../services/wikiEmbeddingService";
import { buildArchiveGraph } from "../services/archiveGraphService";

// ImportJob rows — the job-ownership dimension (createdBy is the creator
// column; the widened isCreatorInScope denies downward per D-01).
const IMPORT_JOB_SUB = "c2150001-0000-4000-8000-0000000000a1";
const IMPORT_JOB_FOREIGN = "c2150002-0000-4000-8000-0000000000a2";

const IMPORT_JOB_DB = [
  { id: IMPORT_JOB_SUB, archiveId: ARCHIVE_SUB, createdBy: SUB_ID, organizationId: ORG_ID, status: "PROCESSING", result: null, error: null },
  { id: IMPORT_JOB_FOREIGN, archiveId: ARCHIVE_AGENCY, createdBy: AGENCY_ID, organizationId: ORG_ID, status: "PROCESSING", result: null, error: null },
];

describe("matrix — GET /api/archives/:id/export (owner arm widened, D-05 flip)", () => {
  beforeEach(() => {
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
  });

  it("(ex-a) agency exports the SUB-USER archive → 200 zip (SC-3 rollup through the widened owner arm)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}/export?format=zip`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(exportArchiveAsZip).toHaveBeenCalledWith(ARCHIVE_SUB, expect.anything());
    expect(exportArchiveAsPdf).not.toHaveBeenCalled();
    expect(res.text).toBe("matrix-zip");
  });

  it("(ex-b) foreign user exports a non-owned archive → 404 byte-equal to the missing-id 404 (D-04b scoped resolve + D-05 flip — the 403 'Insufficient permissions' is gone)", async () => {
    const known = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}/export?format=zip`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const missing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}/export?format=zip`)
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(known.body).toEqual({ error: "Archive not found" });
    expect(known.body).toEqual(missing.body);
    expect(exportArchiveAsZip).not.toHaveBeenCalled();
  });

  it("(ex-c) admin exports the FOREIGN archive → 200 (D-06 admin arm byte-invariant); the scoped resolve's where carries NO createdBy key and NO sponsorship query fires", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_FOREIGN}/export?format=pdf`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(exportArchiveAsPdf).toHaveBeenCalledWith(ARCHIVE_FOREIGN, expect.anything());
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

describe("matrix — GET /api/archives/import/:jobId (owner arm widened, D-05 flip)", () => {
  beforeEach(() => {
    (prisma.archiveImportJob.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(IMPORT_JOB_DB.find((j) => j.id === args?.where?.id) ?? null),
    );
  });

  it("(im-a) agency reads the SUB-USER import job → 200 (SC-3 rollup through the widened owner arm)", async () => {
    const res = await request(app)
      .get(`/api/archives/import/${IMPORT_JOB_SUB}`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(res.body.id).toBe(IMPORT_JOB_SUB);
    expect(res.body.archiveId).toBe(ARCHIVE_SUB);
    expect(res.body.status).toBe("PROCESSING");
  });

  it("(im-b) foreign job-status → 404 byte-equal to the missing-job 404 (D-05 flip — the 403 'Insufficient permissions' is gone)", async () => {
    const known = await request(app)
      .get(`/api/archives/import/${IMPORT_JOB_FOREIGN}`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const missing = await request(app)
      .get("/api/archives/import/c2150003-0000-4000-8000-0000000000a3")
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(known.body).toEqual({ error: "Import job not found" });
    expect(known.body).toEqual(missing.body);
  });

  it("(im-c) admin reads a FOREIGN job → 200 (D-06 admin arm byte-invariant)", async () => {
    const res = await request(app)
      .get(`/api/archives/import/${IMPORT_JOB_FOREIGN}`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.id).toBe(IMPORT_JOB_FOREIGN);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

// Page row for the pages describe (the REAL archivePageService.getPage/getPages
// run over these stubs — the FS layer stays out: frontmatter null skips the
// Fonti migration).
const MATRIX_PAGE_SUB = {
  id: "e2150101-0000-4000-8000-0000000000p1",
  archiveId: ARCHIVE_SUB,
  slug: "sub-page",
  title: "Sub page",
  bodyText: "Sub page body",
  frontmatter: null,
  category: "entities",
  deletedAt: null,
};

describe("matrix — archivePages sub-routers (D-04b scoped resolve; pages inherit transitively)", () => {
  beforeEach(() => {
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.archivePage.findFirst as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(
        (args?.where?.archiveId === ARCHIVE_SUB && args?.where?.slug === "sub-page"
          ? MATRIX_PAGE_SUB
          : null),
      ),
    );
  });

  it("(pg-a) agency lists the SUB-USER archive's pages → 200 (SC-3 — the archive-scope arm is transitive, no per-page arm)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}/pages`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(res.body).toEqual([]);
    // The scoped resolve carries the creator-in-set arm (D-04b).
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toEqual({ in: [AGENCY_ID, SUB_ID] });
  });

  it("(pg-b) foreign archiveId on page LIST + DETAIL + WRITE → 404 'Archive not found' byte-equal to the missing-id 404 (D-04b non-enumerating on every pages route)", async () => {
    // The probe ids are archives CREATED BY SOMEONE ELSE relative to the
    // foreign caller (plan-01 matrix convention).
    const listKnown = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}/pages`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const listMissing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}/pages`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    expect(listKnown.body).toEqual({ error: "Archive not found" });
    expect(listKnown.body).toEqual(listMissing.body);

    const detailKnown = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}/pages/sub-page`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const detailMissing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}/pages/sub-page`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    expect(detailKnown.body).toEqual({ error: "Archive not found" });
    expect(detailKnown.body).toEqual(detailMissing.body);

    const writeKnown = await request(app)
      .post(`/api/archives/${ARCHIVE_AGENCY}/pages`)
      .set(authFor(FOREIGN_ID))
      .send({})
      .expect(404);
    const writeMissing = await request(app)
      .post(`/api/archives/${ARCHIVE_MISSING}/pages`)
      .set(authFor(FOREIGN_ID))
      .send({})
      .expect(404);
    expect(writeKnown.body).toEqual({ error: "Archive not found" });
    expect(writeKnown.body).toEqual(writeMissing.body);
    // The denial precedes any page work — no page row is ever created.
    expect(prisma.archivePage.create).not.toHaveBeenCalled();
  });

  it("(pg-c) admin byte-invariance — foreign archiveId page LIST → 200 (no per-user arm), the resolve's where carries NO createdBy key and NO sponsorship query fires (D-06/SC-4)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_FOREIGN}/pages`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body).toEqual([]);
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(pg-e) agency opens the SUB-USER archive's page DETAIL → 200 (SC-3 — the detail route inherits the archive's access transitively, D-04)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}/pages/sub-page`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(res.body.slug).toBe("sub-page");
    expect(res.body.title).toBe("Sub page");
  });

  it("(pg-d) admin WRITE arg-pin — an invalid body 400s AFTER the resolve ran; the resolve's where carries NO createdBy key (D-06 byte-invariance of the resolve shape)", async () => {
    await request(app)
      .post(`/api/archives/${ARCHIVE_FOREIGN}/pages`)
      .set(authFor(ADMIN_ID))
      .send({ title: 123 })
      .expect(400);

    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(arg.where.id).toBe(ARCHIVE_FOREIGN);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
    // The denial order: no page work behind an invalid body.
    expect(prisma.archivePage.create).not.toHaveBeenCalled();
  });
});

// Document rows for the copy-from-doc per-document mapping-flip pins (D-05).
const COPYDOC_FOREIGN = "f2150001-0000-4000-8000-0000000000a1";

describe("matrix — POST /:archiveId/copy-from-doc (per-document access-denied mapping flipped, D-05)", () => {
  beforeEach(() => {
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  });

  it("(cp-a) foreign documentId on the start route → 404 'Document not found: <id>' byte-equal to the missing-document case for the SAME id (D-05 — the pre-215 403 'Access denied' is gone); no job is created", async () => {
    // The SAME probed id rides both DB states: first a foreign-owned
    // document (existence known to "the DB"), then a missing row — the
    // mapped bodies must be byte-identical (the id-bearing shape keeps the
    // indistinguishability per-id: the caller learns nothing either way).
    let foreignState = true;
    (prisma.document.findFirst as jest.Mock).mockImplementation(() => {
      if (foreignState) {
        return Promise.resolve({
          id: COPYDOC_FOREIGN,
          workspaceId: "ws-doc-1",
          workspace: { id: "ws-doc-1", projectId: "proj-doc-1", project: { createdBy: FOREIGN_ID } },
        });
      }
      return Promise.resolve(null);
    });

    const known = await request(app)
      .post(`/api/archives/${ARCHIVE_SUB}/copy-from-doc`)
      .set(authFor(AGENCY_ID))
      .send({ documentId: COPYDOC_FOREIGN })
      .expect(404);

    foreignState = false;
    const missing = await request(app)
      .post(`/api/archives/${ARCHIVE_SUB}/copy-from-doc`)
      .set(authFor(AGENCY_ID))
      .send({ documentId: COPYDOC_FOREIGN })
      .expect(404);

    expect(known.body).toEqual({ error: "Document not found: " + COPYDOC_FOREIGN });
    expect(known.body).toEqual(missing.body);
    expect(prisma.archiveImportJob.create).not.toHaveBeenCalled();
  });

  it("(cp-b) admin on a foreign-created document → 404 'Document not found: <id>' (the check is role-blind — no admin bypass, matching the mcpPins posture — D-01 null-fallback literal)", async () => {
    (prisma.document.findFirst as jest.Mock).mockResolvedValue({
      id: COPYDOC_FOREIGN,
      workspaceId: "ws-doc-1",
      workspace: { id: "ws-doc-1", projectId: "proj-doc-1", project: { createdBy: AGENCY_ID } },
    });

    const res = await request(app)
      .post(`/api/archives/${ARCHIVE_SUB}/copy-from-doc`)
      .set(authFor(ADMIN_ID))
      .send({ documentId: COPYDOC_FOREIGN })
      .expect(404);

    expect(res.body).toEqual({ error: "Document not found: " + COPYDOC_FOREIGN });
    expect(prisma.archiveImportJob.create).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: archive search/index/graph/config/schema-templates — the LAST
// sub-routers (plan 06 task 2). Every archiveId-bearing route gains the D-04b
// scoped archive resolve (foreign → 404 "Archive not found", non-enumerating);
// search's same-org closure (D-04); the archiveIndex admin idiom normalizes —
// a deliberate BEHAVIOR FIX: the pre-215 capital-A case-mismatch meant admins
// were 403'd on foreign archives, now they pass (200 "Indexing started").
// ===========================================================================

jest.mock("../services/wikiEmbeddingService", () => ({
  indexAllWikiPages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../services/archiveGraphService", () => ({
  buildArchiveGraph: jest.fn().mockResolvedValue({ nodes: [], edges: [] }),
}));

const APPLY_TEMPLATE_ID = "b2150101-0000-4000-8000-0000000000t1";

describe("matrix — archiveSearch / archiveIndex / archiveGraph / archiveConfig / archiveSchemaTemplates (the last sub-routers, D-04b)", () => {
  beforeEach(() => {
    (prisma.archive.findFirst as jest.Mock).mockImplementation(archiveFindFirstRespecting);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
    (prisma.archiveConfig.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.archiveConfig.upsert as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve({ id: "cfg-matrix", ...args?.data?.create }),
    );
    (prisma.archiveConfig.delete as jest.Mock).mockResolvedValue({});
    (prisma.archiveSchemaTemplate.findUnique as jest.Mock).mockResolvedValue({
      id: APPLY_TEMPLATE_ID,
      name: "Matrix template",
      config: {},
    });
  });

  it("(sr-a) agency SEARCH on the SUB-USER archive → 200 (SC-3; the per-user arm composes UNDER scopeToOrg's org assertion)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}/search?query=probe`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(res.body).toEqual([]);
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    // The user arm composes INSIDE the scopeToOrg-merged where.
    expect(arg.where.createdBy).toEqual({ in: [AGENCY_ID, SUB_ID] });
    expect(arg.where.organizationId).toBe(ORG_ID);
  });

  it("(sr-b) SAME-ORG closure — a foreign user's search for the AGENCY archive → 404 byte-equal to the missing-archive 404 (D-04: the same-org foreign-user archive is no longer searchable; CR-04's cross-org arm untouched)", async () => {
    const known = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}/search?query=probe`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const missing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}/search?query=probe`)
      .set(authFor(FOREIGN_ID))
      .expect(404);

    expect(known.body).toEqual({ error: "Archive not found" });
    expect(known.body).toEqual(missing.body);
    // The raw FTS query NEVER runs behind a denied archive resolve.
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("(sr-c) admin SEARCH on the FOREIGN archive → 200; the resolve's where carries NO createdBy key and NO sponsorship query fires (D-06/SC-4)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_FOREIGN}/search?query=probe`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body).toEqual([]);
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(arg.where.organizationId).toBe(ORG_ID);
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(ix-a) agency INDEX on the SUB-USER archive → 200 'Indexing started' (SC-3 through the widened arm)", async () => {
    const res = await request(app)
      .post(`/api/archives/${ARCHIVE_SUB}/index`)
      .set(authFor(AGENCY_ID))
      .expect(200);

    expect(res.body.message).toBe("Indexing started");
    // QT-2: the metering principal (the acting agency user) rides as arg 2
    expect(indexAllWikiPages).toHaveBeenCalledWith(ARCHIVE_SUB, "agency-215-0000-4000-8000-0000000000a1");
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toEqual({ in: [AGENCY_ID, SUB_ID] });
  });

  it("(ix-b) sub-user INDEX on the AGENCY archive → 404 'Archive not found' byte-equal to the missing-archive 404 (D-04b/D-01 downward)", async () => {
    const known = await request(app)
      .post(`/api/archives/${ARCHIVE_AGENCY}/index`)
      .set(authFor(SUB_ID))
      .expect(404);
    const missing = await request(app)
      .post(`/api/archives/${ARCHIVE_MISSING}/index`)
      .set(authFor(SUB_ID))
      .expect(404);

    expect(known.body).toEqual({ error: "Archive not found" });
    expect(known.body).toEqual(missing.body);
    expect(indexAllWikiPages).not.toHaveBeenCalled();
  });

  it("(ix-c) admin INDEX on the FOREIGN archive → 200 'Indexing started' — THE Phase-215 behavior fix (the pre-215 capital-A idiom never matched the lowercase role and denied admins 403; the normalized isAdmin arm restores the D-06a bypass) + arg-pin (no createdBy key, no sponsorship query)", async () => {
    const res = await request(app)
      .post(`/api/archives/${ARCHIVE_FOREIGN}/index`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body.message).toBe("Indexing started");
    // QT-2: principal arg-pin (the admin arm — restored Phase-215 access)
    expect(indexAllWikiPages).toHaveBeenCalledWith(ARCHIVE_FOREIGN, "admin-001");
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(gr-a) agency GRAPH on the SUB-USER archive → 200; foreign GRAPH on the AGENCY archive → 404 byte-equal to the missing-archive 404 (D-04b — the file's first 404 shape)", async () => {
    const agencyRes = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}/graph`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(agencyRes.body).toEqual({ nodes: [], edges: [] });
    expect(buildArchiveGraph).toHaveBeenCalledWith(ARCHIVE_SUB);

    const foreignKnown = await request(app)
      .get(`/api/archives/${ARCHIVE_AGENCY}/graph`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    const foreignMissing = await request(app)
      .get(`/api/archives/${ARCHIVE_MISSING}/graph`)
      .set(authFor(FOREIGN_ID))
      .expect(404);
    expect(foreignKnown.body).toEqual({ error: "Archive not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
    expect(buildArchiveGraph).not.toHaveBeenCalledWith(ARCHIVE_AGENCY);
  });

  it("(cf-a) agency GET+PUT config on the SUB-USER archive → 2xx; foreign GET/PUT/DELETE config on the AGENCY archive → 404 byte-equal (D-04b — pre-215 a row-less/foreign id returned the EMPTY config 200; that leak is closed)", async () => {
    const agencyGet = await request(app)
      .get(`/api/archives/${ARCHIVE_SUB}/config`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(agencyGet.body).toEqual({ rawSourcesImmutable: true });

    const agencyPut = await request(app)
      .put(`/api/archives/${ARCHIVE_SUB}/config`)
      .set(authFor(AGENCY_ID))
      .send({ agentPersona: "conservative" })
      .expect(200);
    expect(agencyPut.body).toEqual({ message: "Config updated successfully" });
    const upsertsAfterAgencyPut = (prisma.archiveConfig.upsert as jest.Mock).mock.calls.length;
    expect(upsertsAfterAgencyPut).toBe(1);

    for (const actor of [SUB_ID, FOREIGN_ID]) {
      const getKnown = await request(app)
        .get(`/api/archives/${ARCHIVE_AGENCY}/config`)
        .set(authFor(actor))
        .expect(404);
      const getMissing = await request(app)
        .get(`/api/archives/${ARCHIVE_MISSING}/config`)
        .set(authFor(actor))
        .expect(404);
      expect(getKnown.body).toEqual({ error: "Archive not found" });
      expect(getKnown.body).toEqual(getMissing.body);

      const putKnown = await request(app)
        .put(`/api/archives/${ARCHIVE_AGENCY}/config`)
        .set(authFor(actor))
        .send({ agentPersona: "conservative" })
        .expect(404);
      expect(putKnown.body).toEqual({ error: "Archive not found" });
      // The denial precedes the write — no upsert beyond the agency's own.
      expect((prisma.archiveConfig.upsert as jest.Mock).mock.calls.length).toBe(upsertsAfterAgencyPut);

      const deleteKnown = await request(app)
        .delete(`/api/archives/${ARCHIVE_AGENCY}/config`)
        .set(authFor(actor))
        .expect(404);
      expect(deleteKnown.body).toEqual({ error: "Archive not found" });
      expect(prisma.archiveConfig.delete).not.toHaveBeenCalled();
    }
  });

  it("(cf-b) admin config byte-invariance — GET config on the FOREIGN archive → 200 with the resolve arg-pin (no createdBy key, no sponsorship query)", async () => {
    const res = await request(app)
      .get(`/api/archives/${ARCHIVE_FOREIGN}/config`)
      .set(authFor(ADMIN_ID))
      .expect(200);

    expect(res.body).toEqual({ rawSourcesImmutable: true });
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(tp-a) apply — agency applies a template to the SUB-USER archive → 200; foreign apply to the AGENCY archive → 404 byte-equal to the missing-archive 404 (D-04b 'templates' — the last no-ownership-check route closed)", async () => {
    const agencyRes = await request(app)
      .post(`/api/archive-schema-templates/${APPLY_TEMPLATE_ID}/apply`)
      .set(authFor(AGENCY_ID))
      .send({ archiveId: ARCHIVE_SUB })
      .expect(200);
    expect(agencyRes.body.message).toBe("Template applied successfully");

    const foreignKnown = await request(app)
      .post(`/api/archive-schema-templates/${APPLY_TEMPLATE_ID}/apply`)
      .set(authFor(FOREIGN_ID))
      .send({ archiveId: ARCHIVE_AGENCY })
      .expect(404);
    const foreignMissing = await request(app)
      .post(`/api/archive-schema-templates/${APPLY_TEMPLATE_ID}/apply`)
      .set(authFor(FOREIGN_ID))
      .send({ archiveId: ARCHIVE_MISSING })
      .expect(404);
    expect(foreignKnown.body).toEqual({ error: "Archive not found" });
    expect(foreignKnown.body).toEqual(foreignMissing.body);
    // The template upsert NEVER runs behind a denied archive resolve.
    expect(prisma.archiveConfig.upsert).toHaveBeenCalledTimes(1); // the agency apply only
  });

  it("(tp-b) admin apply byte-invariance — the FOREIGN archive applies → 200; the resolve's where carries NO createdBy key and NO sponsorship query fires (D-06/SC-4)", async () => {
    const res = await request(app)
      .post(`/api/archive-schema-templates/${APPLY_TEMPLATE_ID}/apply`)
      .set(authFor(ADMIN_ID))
      .send({ archiveId: ARCHIVE_FOREIGN })
      .expect(200);

    expect(res.body.message).toBe("Template applied successfully");
    const arg = (prisma.archive.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.createdBy).toBeUndefined();
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// SURFACE: Phase 274 (D-10/D-11) — document access source pins. No divergent
// inline tri-check may remain in the document / chat-attachment decision
// files; document-id decisions route through the shared accessService
// predicates. D-11 exclusions (mcpPins, archives, wikilinks tri-checks) are
// NOT pinned or touched here; uploads.ts keeps its workspace-level
// assertWorkspaceAccess tri-check (explicit Phase 274 deferral).
// ===========================================================================
describe("matrix — Phase 274 document access source pins (D-10/D-11)", () => {
  const SERVER_SRC = path.resolve(__dirname, "..");
  const DIVERGENT_TRI_CHECK_RE =
    /!isProjectOwner\s*&&\s*!hasWorkspaceAccess\s*&&\s*!hasProjectAccess/;
  const readServerSource = (rel: string) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8");

  it("(d10-a) documents.ts routes document access through assertDocumentAccess/documentAccessWhere and carries no inline tri-check", () => {
    const source = readServerSource("routes/documents.ts");
    expect(source).toMatch(/\bassertDocumentAccess\b/);
    expect(source).toMatch(/\bdocumentAccessWhere\b/);
    expect(source).not.toMatch(DIVERGENT_TRI_CHECK_RE);
    expect(source).not.toMatch(/\bisProjectOwner\b/);
  });

  it("(d10-b) chatPrivacyLedger.ts routes the document arm through assertDocumentAccess and carries no inline tri-check", () => {
    const source = readServerSource("routes/chatPrivacyLedger.ts");
    expect(source).toMatch(/\bassertDocumentAccess\b/);
    expect(source).not.toMatch(DIVERGENT_TRI_CHECK_RE);
    expect(source).not.toMatch(/\bisProjectOwner\b/);
  });

  it("(d10-c) documentAttachmentService.ts filters through documentAccessWhere and carries no inline tri-check", () => {
    const source = readServerSource("services/documentAttachmentService.ts");
    expect(source).toMatch(/\bdocumentAccessWhere\b/);
    expect(source).not.toMatch(DIVERGENT_TRI_CHECK_RE);
    expect(source).not.toMatch(/\bisProjectOwner\b/);
  });
});

// ===========================================================================
// SURFACE: Phase 278 (D-06/D-07) — per-role document ACL parity matrix.
//
// Pins the shared ACL predicate across list/detail/text/attachment-status/
// unmask: restricted rows are omitted from lists and denied with the exact
// missing-document 404 document_not_found envelope (never 403), creator and
// full-mode admin arms stay allowed, explicit/none admins are filtered, and
// WorkspaceAccess-over-ProjectAccess precedence + soft-deleted-workspace
// denial hold in BOTH detail and list.
// ===========================================================================
const ACL_WS_RESTRICTED = "a2780001-0000-4000-8000-000000000001";
const ACL_WS_CREATOR = "a2780002-0000-4000-8000-000000000002";
const ACL_WS_ADMIN = "a2780003-0000-4000-8000-000000000003";
const ACL_WS_PREC_VIEWER = "a2780004-0000-4000-8000-000000000004";
const ACL_WS_PREC_EDITOR = "a2780005-0000-4000-8000-000000000005";
const ACL_WS_SOFT = "a2780006-0000-4000-8000-000000000006";

const ACL_PROJ_RESTRICTED = "b2780001-0000-4000-8000-000000000001";
const ACL_PROJ_CREATOR = "b2780002-0000-4000-8000-000000000002";
const ACL_PROJ_ADMIN = "b2780003-0000-4000-8000-000000000003";
const ACL_PROJ_PREC_VIEWER = "b2780004-0000-4000-8000-000000000004";
const ACL_PROJ_PREC_EDITOR = "b2780005-0000-4000-8000-000000000005";
const ACL_PROJ_SOFT = "b2780006-0000-4000-8000-000000000006";

const ACL_DOC_RESTRICTED = "c2780001-0000-4000-8000-000000000001";
const ACL_DOC_CREATOR = "c2780002-0000-4000-8000-000000000002";
const ACL_DOC_ADMIN = "c2780003-0000-4000-8000-000000000003";
const ACL_DOC_PREC_VIEWER = "c2780004-0000-4000-8000-000000000004";
const ACL_DOC_PREC_EDITOR = "c2780005-0000-4000-8000-000000000005";
const ACL_DOC_SOFT = "c2780006-0000-4000-8000-000000000006";
const ACL_DOC_OPEN = "c2780007-0000-4000-8000-000000000007";
const ACL_DOC_MISSING = "c2780009-0000-4000-8000-000000000009";

type AclDocRow = {
  id: string;
  workspaceId: string;
  organizationId: string;
  name: string;
  type: string;
  status: string;
  deletedAt: null;
  aclMode: string;
  roleAccess: Array<{ role: string }>;
  createdAt: Date;
  updatedAt: Date;
  workspace: {
    id: string;
    projectId: string;
    organizationId: string;
    deletedAt: Date | null;
    project: { id: string; createdBy: string; accessGrants?: Array<{ userId: string }> };
    accessGrants?: Array<{ userId: string; role?: string }>;
  };
  chunks: Array<{ id: string; chunkText: string; metadata: string }>;
  _count: { dlpEntities: number };
};

function aclDocRow(
  id: string,
  wsId: string,
  projId: string,
  createdBy: string,
  opts: {
    aclMode?: string;
    roles?: string[];
    wsGrants?: Array<{ userId: string; role?: string }>;
    projectGrants?: Array<{ userId: string }>;
    wsDeletedAt?: Date | null;
  } = {},
): AclDocRow {
  return {
    id,
    workspaceId: wsId,
    organizationId: ORG_ID,
    name: `acl-${id}.md`,
    type: "md",
    status: "completed",
    deletedAt: null,
    aclMode: opts.aclMode ?? "workspace",
    roleAccess: (opts.roles ?? []).map((role) => ({ role })),
    createdAt: new Date("2026-02-10T00:00:00.000Z"),
    updatedAt: new Date("2026-02-10T00:00:00.000Z"),
    workspace: {
      id: wsId,
      projectId: projId,
      organizationId: ORG_ID,
      deletedAt: opts.wsDeletedAt ?? null,
      project: {
        id: projId,
        createdBy,
        ...(opts.projectGrants ? { accessGrants: opts.projectGrants } : {}),
      },
      ...(opts.wsGrants ? { accessGrants: opts.wsGrants } : {}),
    },
    chunks: [{ id: `${id}-0`, chunkText: `text-${id}`, metadata: "{}" }],
    _count: { dlpEntities: 0 },
  };
}

const ACL_DOCUMENT_DB: AclDocRow[] = [
  aclDocRow(ACL_DOC_RESTRICTED, ACL_WS_RESTRICTED, ACL_PROJ_RESTRICTED, FOREIGN_ID, {
    aclMode: "roles",
    roles: [],
    wsGrants: [{ userId: SUB_ID, role: "viewer" }],
  }),
  aclDocRow(ACL_DOC_OPEN, ACL_WS_RESTRICTED, ACL_PROJ_RESTRICTED, FOREIGN_ID, {
    aclMode: "workspace",
    wsGrants: [{ userId: SUB_ID, role: "viewer" }],
  }),
  aclDocRow(ACL_DOC_CREATOR, ACL_WS_CREATOR, ACL_PROJ_CREATOR, AGENCY_ID, {
    aclMode: "roles",
    roles: [],
  }),
  aclDocRow(ACL_DOC_ADMIN, ACL_WS_ADMIN, ACL_PROJ_ADMIN, FOREIGN_ID, {
    aclMode: "roles",
    roles: [],
    wsGrants: [{ userId: ADMIN_ID, role: "viewer" }],
  }),
  aclDocRow(ACL_DOC_PREC_VIEWER, ACL_WS_PREC_VIEWER, ACL_PROJ_PREC_VIEWER, FOREIGN_ID, {
    aclMode: "roles",
    roles: ["editor"],
    wsGrants: [{ userId: SUB_ID, role: "viewer" }],
    projectGrants: [{ userId: SUB_ID }],
  }),
  aclDocRow(ACL_DOC_PREC_EDITOR, ACL_WS_PREC_EDITOR, ACL_PROJ_PREC_EDITOR, FOREIGN_ID, {
    aclMode: "roles",
    roles: ["editor"],
    wsGrants: [{ userId: SUB_ID, role: "editor" }],
    projectGrants: [{ userId: SUB_ID }],
  }),
  aclDocRow(ACL_DOC_SOFT, ACL_WS_SOFT, ACL_PROJ_SOFT, FOREIGN_ID, {
    aclMode: "roles",
    roles: ["viewer"],
    wsGrants: [{ userId: SUB_ID, role: "viewer" }],
    wsDeletedAt: new Date("2026-01-01T00:00:00.000Z"),
  }),
];

const ACL_WORKSPACE_ROWS = [
  { id: ACL_WS_RESTRICTED, projectId: ACL_PROJ_RESTRICTED, createdBy: FOREIGN_ID, deletedAt: null },
  { id: ACL_WS_CREATOR, projectId: ACL_PROJ_CREATOR, createdBy: AGENCY_ID, deletedAt: null },
  { id: ACL_WS_ADMIN, projectId: ACL_PROJ_ADMIN, createdBy: FOREIGN_ID, deletedAt: null },
  { id: ACL_WS_PREC_VIEWER, projectId: ACL_PROJ_PREC_VIEWER, createdBy: FOREIGN_ID, deletedAt: null },
  { id: ACL_WS_PREC_EDITOR, projectId: ACL_PROJ_PREC_EDITOR, createdBy: FOREIGN_ID, deletedAt: null },
  { id: ACL_WS_SOFT, projectId: ACL_PROJ_SOFT, createdBy: FOREIGN_ID, deletedAt: new Date("2026-01-01T00:00:00.000Z") },
];

const ACL_WORKSPACE_ACCESS_ROWS = [
  { userId: SUB_ID, workspaceId: ACL_WS_RESTRICTED, role: "viewer" },
  { userId: ADMIN_ID, workspaceId: ACL_WS_ADMIN, role: "viewer" },
  { userId: SUB_ID, workspaceId: ACL_WS_PREC_VIEWER, role: "viewer" },
  { userId: SUB_ID, workspaceId: ACL_WS_PREC_EDITOR, role: "editor" },
  { userId: SUB_ID, workspaceId: ACL_WS_SOFT, role: "viewer" },
];

const ACL_PROJECT_ACCESS_ROWS = [
  { userId: SUB_ID, projectId: ACL_PROJ_PREC_VIEWER },
  { userId: SUB_ID, projectId: ACL_PROJ_PREC_EDITOR },
];

function aclMatchesRoleFilter(
  grantRole: string | undefined,
  whereRole: string | { in?: string[] } | undefined,
): boolean {
  if (whereRole === undefined) return true;
  if (typeof whereRole === "string") return grantRole === whereRole;
  if (Array.isArray(whereRole.in)) return grantRole !== undefined && whereRole.in.includes(grantRole);
  return false;
}

describe("matrix — Phase 278 document ACL parity (list, detail, text, attachment-status, unmask)", () => {
  const errorEnvelopeWithoutRequestId = (body: any) => {
    const { requestId, ...rest } = body?.error ?? {};
    return rest;
  };

  beforeEach(() => {
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "ADMIN_PRIVACY_MODE") return { value: privacyMode.value };
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "true" };
      return { value: "false" };
    });
    (prisma.document.findMany as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      const rows = ACL_DOCUMENT_DB.filter((row) => matchesDocumentWhere(row, where)).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
      return Promise.resolve(args?.take ? rows.slice(0, args.take) : rows);
    });
    (prisma.document.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      return Promise.resolve(ACL_DOCUMENT_DB.find((row) => matchesDocumentWhere(row, where)) ?? null);
    });
    (prisma.documentRoleAccess.findMany as jest.Mock).mockImplementation((args: any) => {
      const row = ACL_DOCUMENT_DB.find((d) => d.id === args?.where?.documentId);
      return Promise.resolve(row ? row.roleAccess.map((r) => ({ role: r.role })) : []);
    });
    (prisma.workspace.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      const row = ACL_WORKSPACE_ROWS.find((w) => {
        if (where.id !== undefined && w.id !== where.id) return false;
        if (where.deletedAt === null && w.deletedAt !== null) return false;
        return true;
      });
      return Promise.resolve(
        row
          ? { id: row.id, deletedAt: row.deletedAt, project: { id: row.projectId, createdBy: row.createdBy } }
          : null,
      );
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      const row = ACL_WORKSPACE_ACCESS_ROWS.find(
        (g) =>
          g.userId === where.userId &&
          g.workspaceId === where.workspaceId &&
          aclMatchesRoleFilter(g.role, where.role),
      );
      return Promise.resolve(row ?? null);
    });
    (prisma.projectAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      const row = ACL_PROJECT_ACCESS_ROWS.find(
        (g) => g.userId === where.userId && g.projectId === where.projectId,
      );
      return Promise.resolve(row ?? null);
    });
  });

  it("(acl-list) list omits roles-empty restricted documents for a non-creator while keeping workspace-mode and editor-granted rows", async () => {
    const res = await request(app).get("/api/documents").set(authFor(SUB_ID)).expect(200);
    const ids = res.body.map((d: any) => d.id);

    expect(ids).toContain(ACL_DOC_OPEN);
    expect(ids).toContain(ACL_DOC_PREC_EDITOR);
    expect(ids).not.toContain(ACL_DOC_RESTRICTED);
    expect(ids).not.toContain(ACL_DOC_PREC_VIEWER);
    expect(ids).not.toContain(ACL_DOC_SOFT);
    expect(ids).not.toContain(ACL_DOC_CREATOR);
    expect(ids).not.toContain(ACL_DOC_ADMIN);
  });

  it("(acl-404) detail, text, attachment-status and unmask?unmask=true return the byte-identical 404 document_not_found for restricted vs missing with no 403", async () => {
    const endpoints = [
      (id: string) => `/api/documents/${id}`,
      (id: string) => `/api/documents/${id}/text`,
      (id: string) => `/api/documents/${id}/attachment-status`,
      (id: string) => `/api/documents/${id}/text?unmask=true`,
    ];

    for (const buildPath of endpoints) {
      const restricted = await request(app)
        .get(buildPath(ACL_DOC_RESTRICTED))
        .set(authFor(SUB_ID));
      const missing = await request(app)
        .get(buildPath(ACL_DOC_MISSING))
        .set(authFor(SUB_ID));

      expect(restricted.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(restricted.body.error.code).toBe("document_not_found");
      expect(restricted.body.error.message).toBe("Document not found");
      expect(errorEnvelopeWithoutRequestId(restricted.body)).toEqual(
        errorEnvelopeWithoutRequestId(missing.body),
      );
    }
  });

  it("(acl-creator) the project creator keeps access to a roles-mode empty-ACL document in detail and list", async () => {
    const detail = await request(app)
      .get(`/api/documents/${ACL_DOC_CREATOR}`)
      .set(authFor(AGENCY_ID))
      .expect(200);
    expect(detail.body.id).toBe(ACL_DOC_CREATOR);

    const list = await request(app).get("/api/documents").set(authFor(AGENCY_ID)).expect(200);
    expect(list.body.map((d: any) => d.id)).toContain(ACL_DOC_CREATOR);
  });

  it("(acl-admin) full-mode admin keeps access while explicit/none admins are filtered out of detail and list", async () => {
    privacyMode.value = "full";
    const fullDetail = await request(app)
      .get(`/api/documents/${ACL_DOC_ADMIN}`)
      .set(authFor(ADMIN_ID))
      .expect(200);
    expect(fullDetail.body.id).toBe(ACL_DOC_ADMIN);
    const fullList = await request(app).get("/api/documents").set(authFor(ADMIN_ID)).expect(200);
    expect(fullList.body.map((d: any) => d.id)).toEqual(
      expect.arrayContaining([ACL_DOC_ADMIN, ACL_DOC_RESTRICTED]),
    );

    for (const mode of ["explicit", "none"] as const) {
      privacyMode.value = mode;
      await request(app)
        .get(`/api/documents/${ACL_DOC_ADMIN}`)
        .set(authFor(ADMIN_ID))
        .expect(404);
      const list = await request(app).get("/api/documents").set(authFor(ADMIN_ID)).expect(200);
      expect(list.body.map((d: any) => d.id)).not.toContain(ACL_DOC_ADMIN);
    }
  });

  it("(acl-precedence-deny) WorkspaceAccess viewer shadows ProjectAccess and an editor ACL row is denied in both detail and list", async () => {
    const detail = await request(app)
      .get(`/api/documents/${ACL_DOC_PREC_VIEWER}`)
      .set(authFor(SUB_ID))
      .expect(404);
    expect(detail.body.error.code).toBe("document_not_found");

    const list = await request(app).get("/api/documents").set(authFor(SUB_ID)).expect(200);
    expect(list.body.map((d: any) => d.id)).not.toContain(ACL_DOC_PREC_VIEWER);
  });

  it("(acl-precedence-allow) WorkspaceAccess editor satisfies an editor ACL row in both detail and list", async () => {
    const detail = await request(app)
      .get(`/api/documents/${ACL_DOC_PREC_EDITOR}`)
      .set(authFor(SUB_ID))
      .expect(200);
    expect(detail.body.id).toBe(ACL_DOC_PREC_EDITOR);

    const list = await request(app).get("/api/documents").set(authFor(SUB_ID)).expect(200);
    expect(list.body.map((d: any) => d.id)).toContain(ACL_DOC_PREC_EDITOR);
  });

  it("(acl-soft-deleted-workspace) a grant and matching viewer ACL row in a soft-deleted workspace are denied in both detail and list", async () => {
    const detail = await request(app)
      .get(`/api/documents/${ACL_DOC_SOFT}`)
      .set(authFor(SUB_ID))
      .expect(404);
    expect(detail.body.error.code).toBe("document_not_found");

    const list = await request(app).get("/api/documents").set(authFor(SUB_ID)).expect(200);
    expect(list.body.map((d: any) => d.id)).not.toContain(ACL_DOC_SOFT);
  });
});
