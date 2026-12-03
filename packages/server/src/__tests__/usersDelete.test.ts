// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * usersDelete — the delete-user contract (UI feature backstop).
 *
 * The Settings user-management arm now OFFERS delete (AlertDialog-confirmed);
 * the server route (DELETE /api/users/:id, requireAdmin) must hold this
 * contract for the REAL targets — users with CREATED work artifacts whose
 * RESTRICT FKs previously 500'd the hard delete (the route worked only for
 * pristine users):
 *  1. self-delete → 400
 *  2. created work artifacts → ownership TRANSFERRED to the acting admin
 *     (MIGRATION_SAFETY.md: never wipe data — projects/archives/widgets/
 *     connectors/jobs survive under the admin's authorship)
 *  3. personal chain stays delete-only (D-08 personal-workspace identity)
 *  4. unknown id → 404 (P2025)
 *  5. the audit log lands (user.deleted)
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: Record<string, unknown>) => where,
  };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    ENCRYPTION_KEY: "0".repeat(64),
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
  getSetting: jest.fn(async () => ({ value: "false" })),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock("../services/avatarService", () => ({
  // Phase 259 (PROF-01): the route builds a per-request parser from the
  // resolved cap — the mock factory returns a no-op middleware.
  createAvatarUpload: () => ({
    single: jest.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
  }),
  resizeAvatar: jest.fn(),
  deleteOldAvatars: jest.fn(async () => undefined),
  removeAvatarFiles: jest.fn(async () => undefined),
}));

// Phase 259 (PROF-01): the upload middleware resolves the cap per request —
// pin it so the route never reaches the real config cascade.
jest.mock("../services/avatarPolicyService", () => ({
  safeGetAvatarMaxBytes: jest.fn(async () => 512 * 1024),
}));
jest.mock("../services/personalWorkspaceService", () => ({
  createPersonalWorkspace: jest.fn(async () => ({ id: "ws-personal" })),
  PersonalWorkspaceConflictError: class extends Error {},
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";

const app = createApp();

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";

const adminUser = {
  id: ADMIN_ID,
  username: "admin",
  email: "admin@test.local",
  avatar: null,
  forcePasswordChange: false,
  roles: [{ role: { id: "role-admin", name: "admin", permissions: [{ permissionName: "admin:settings" }] } }],
};

const targetUser = {
  id: TARGET_ID,
  username: "agency_e2e_x",
  email: "x@test.local",
  avatar: null,
  forcePasswordChange: false,
  roles: [{ role: { id: "role-wa", name: "Web Agency", permissions: [] } }],
};

const deletedUserRow = { id: TARGET_ID, username: "agency_e2e_x", email: "x@test.local" };

beforeEach(() => {
  jest.clearAllMocks();
  // authMiddleware's user lookup: BOTH call shapes (findFirst + findUnique)
  // answer the ADMIN fixture; roles/permission resolution rides the embedded
  // include shape.
  (prisma.user.findFirst as jest.Mock).mockResolvedValue(adminUser);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
  });
  (prisma.$transaction as jest.Mock).mockImplementation((ops: unknown) =>
    Array.isArray(ops) ? Promise.resolve(ops.map(() => ({ count: 1 }))) : Promise.resolve({}),
  );
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.user.delete as jest.Mock).mockResolvedValue(deletedUserRow);
  (prisma.project.findMany as jest.Mock).mockResolvedValue([]);
});

function deleteAsAdmin(id: string) {
  // harness idiom (documentIdor): token carries the USER ID — the REAL
  // authMiddleware re-hydrates req.user via prisma.user.findUnique (mocked to
  // the admin fixture in beforeEach).
  const { generateTestToken } = jest.requireActual("./helpers/mockAuth");
  return request(app)
    .delete(`/api/users/${id}`)
    .set("Authorization", `Bearer ${generateTestToken(ADMIN_ID)}`);
}

describe("DELETE /api/users/:id — delete-user contract", () => {
  it("self-delete is refused with 400", async () => {
    const res = await deleteAsAdmin(ADMIN_ID);
    expect(res.status).toBe(400);
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it("created work artifacts are TRANSFERRED to the acting admin (no FK 500, no wipe)", async () => {
    // The personal-chain lookup finds NOTHING (non-personal arm rides the
    // updateMany below); every transfer updateMany fires against the admin id.
    const res = await deleteAsAdmin(TARGET_ID);
    if (res.status !== 200) console.error("DEBUG_BODY", JSON.stringify(res.body));
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe("agency_e2e_x");
    for (const del of [
      prisma.project.updateMany,
      prisma.archive.updateMany,
      prisma.archivePage.updateMany,
      prisma.widget.updateMany,
      prisma.htmlSnippet.updateMany,
      prisma.chatConnector.updateMany,
      prisma.ocrJob.updateMany,
      prisma.archiveImportJob.updateMany,
      prisma.synthesisRun.updateMany,
      prisma.wikiEditRun.updateMany,
      prisma.backupDestination.updateMany,
    ]) {
      expect(del).toHaveBeenCalledWith(
        expect.objectContaining({ data: { createdBy: ADMIN_ID } }),
      );
    }
    // the project transfer EXCLUDES the personal chain (deleted, not transferred)
    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { createdBy: TARGET_ID, isPersonal: false },
      data: { createdBy: ADMIN_ID },
    });
    // the audit row lands
    expect(logEvent).toHaveBeenCalledWith(
      "user",
      TARGET_ID,
      "user.deleted",
      ADMIN_ID,
      expect.objectContaining({ username: "agency_e2e_x" }),
    );
    // relation cleanup still runs
    expect(prisma.userRole.deleteMany).toHaveBeenCalledWith({ where: { userId: TARGET_ID } });
    expect(prisma.projectAccess.deleteMany).toHaveBeenCalledWith({ where: { userId: TARGET_ID } });
    expect(prisma.workspaceAccess.deleteMany).toHaveBeenCalledWith({ where: { userId: TARGET_ID } });
  });

  it("unknown id → 404 (P2025 mapped)", async () => {
    (prisma.user.delete as jest.Mock).mockRejectedValue(Object.assign(new Error("missing"), { code: "P2025" }));
    const res = await deleteAsAdmin(TARGET_ID);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("User not found");
  });
});