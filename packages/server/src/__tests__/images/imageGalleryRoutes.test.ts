// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-09/D-21) — GET /api/workspaces/:wid/images, gallery
 * mode.
 *
 * Pins the workspace-scoped list: succeeded-only, soft-deleted excluded,
 * whole-workspace (never actor-filtered), newest-first, keyset-paginated with
 * an opaque `(createdAt, id)` cursor. The chat mode (with `chatId`) is pinned
 * separately in `imageChatList.test.ts`.
 */
// @ts-nocheck

import "../helpers/setupEnv";

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: any) => where,
  };
});

jest.mock("../../config/env", () => ({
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

jest.mock("../../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../../agent/orchestrator", () => ({
  runAgent: jest.fn(),
  runAgentStreaming: jest.fn(),
}));

jest.mock("../../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(() => ({ value: "" })),
}));
jest.mock("../../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../../agent/builtinSkills", () => ({}));
jest.mock("../../services/templateService", () => ({ seedTemplates: jest.fn() }));

jest.mock("../../filters/filterChain", () => ({
  __esModule: true,
  runInlet: jest.fn(async (ctx: { message: string }) => ctx),
}));

jest.mock("../../services/costQuotaService", () => ({
  __esModule: true,
  reserveCostQuota: jest.fn(),
  settleCostHold: jest.fn(),
}));

jest.mock("../../services/jobQueue", () => ({
  __esModule: true,
  send: jest.fn(),
  getBoss: jest.fn(() => null),
  createQueue: jest.fn(),
  schedule: jest.fn(),
}));

jest.mock("../../services/storageProvider", () => {
  const actual = jest.requireActual("../../services/storageProvider");
  return { __esModule: true, ...actual, getStorageProvider: jest.fn() };
});

jest.mock("../../services/images/a1111Adapter", () => ({
  a1111Adapter: { generate: jest.fn() },
}));

jest.mock("../../services/images/imageNormalize", () => ({
  normalizeImage: jest.fn(),
  removeNormalizedImage: jest.fn(),
}));

jest.mock("../../services/encryptionService", () => ({
  decrypt: jest.fn(() => "decrypted-key"),
}));

import request from "supertest";
import { imageGalleryListResponseSchema } from "@simmetric-chat/shared";
import { createApp } from "../../index";
import { generateTestToken } from "../helpers/mockAuth";
import prisma from "../../utils/prisma";
import { isFeatureEnabled } from "../../services/licenseService";

const WS_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const REQUEST_ID = "bbbbbbbb-0000-4000-8000-0000000000b1";
const IMG_1 = "cccccccc-0000-4000-8000-0000000000c1";
const IMG_2 = "cccccccc-0000-4000-8000-0000000000c2";
const IMG_3 = "cccccccc-0000-4000-8000-0000000000c3";

const imageUser = {
  id: "user-image-001",
  username: "imageuser",
  email: "imageuser@test.com",
  passwordHash: "hashed",
  roles: [
    {
      role: {
        name: "user",
        permissions: [
          { permissionName: "image:generate" },
          { permissionName: "workspace:read" },
        ],
      },
    },
  ],
};

function authFor(userId: string) {
  return { Authorization: `Bearer ${generateTestToken(userId)}` };
}

function galleryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: IMG_1,
    organizationId: "org-default",
    workspaceId: WS_ID,
    chatId: null,
    userId: "someone-else",
    requestId: REQUEST_ID,
    providerId: "prov-1",
    model: "sd15",
    engine: "a1111",
    status: "succeeded",
    progress: 100,
    prompt: "MASKED:draw a cat",
    negativePrompt: null,
    params: { unitCents: 2, currency: "USD", index: 0 },
    storageKey: "org-default/users/abc/images/img-1.png",
    mimeType: "image/png",
    sizeBytes: 14,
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

const app = createApp();

beforeEach(() => {
  jest.clearAllMocks();
  (isFeatureEnabled as jest.Mock).mockReturnValue(true);

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(args?.where?.id === imageUser.id ? imageUser : null),
  );
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "org-default",
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WS_ID,
    organizationId: "org-default",
    projectId: "proj-1",
    project: { id: "proj-1", createdBy: imageUser.id },
  });
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.workspaceAccess.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findMany as jest.Mock).mockResolvedValue([]);

  (prisma.generatedImage.findMany as jest.Mock).mockResolvedValue([]);
});

describe("GET /api/workspaces/:workspaceId/images (gallery mode)", () => {
  it("401 without authentication", async () => {
    const res = await request(app).get(`/api/workspaces/${WS_ID}/images`);
    expect(res.status).toBe(401);
  });

  it("402 when image_generation is disabled", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images`)
      .set(authFor(imageUser.id));
    expect(res.status).toBe(402);
  });

  it("lists every workspace succeeded row, not only the caller's", async () => {
    (prisma.generatedImage.findMany as jest.Mock).mockResolvedValue([
      galleryRow(),
      galleryRow({ id: IMG_2, userId: "another-member" }),
    ]);

    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images`)
      .set(authFor(imageUser.id));

    expect(res.status).toBe(200);
    expect(imageGalleryListResponseSchema.safeParse(res.body).success).toBe(true);

    const call = (prisma.generatedImage.findMany as jest.Mock).mock.calls[0][0];
    expect(call.where).toMatchObject({
      workspaceId: WS_ID,
      status: "succeeded",
      deletedAt: null,
    });
    // Whole-workspace scope: no actor filter in the gallery where.
    expect(call.where.userId).toBeUndefined();
    // Newest-first with the id tiebreaker for a total order.
    expect(call.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    // Over-fetch one row to derive nextCursor.
    expect(call.take).toBe(25);

    expect(res.body.items.map((row: { imageId: string }) => row.imageId)).toEqual([
      IMG_1,
      IMG_2,
    ]);
    expect(res.body.nextCursor).toBeNull();
  });

  it("derives an opaque nextCursor from limit+1 rows and composes the keyset on the next page", async () => {
    (prisma.generatedImage.findMany as jest.Mock).mockResolvedValueOnce([
      galleryRow({ id: IMG_3, createdAt: new Date("2026-12-08T09:00:00Z") }),
      galleryRow({ id: IMG_2, createdAt: new Date("2026-12-08T08:30:00Z") }),
      galleryRow({ id: IMG_1, createdAt: new Date("2026-12-08T08:00:00Z") }),
    ]);

    const first = await request(app)
      .get(`/api/workspaces/${WS_ID}/images?limit=2`)
      .set(authFor(imageUser.id));

    expect(first.status).toBe(200);
    expect(first.body.items.map((row: { imageId: string }) => row.imageId)).toEqual([
      IMG_3,
      IMG_2,
    ]);
    expect(typeof first.body.nextCursor).toBe("string");
    // Base64url, not a readable (createdAt, id) pair.
    expect(first.body.nextCursor).not.toContain("|");
    expect(first.body.nextCursor).not.toContain(":");

    (prisma.generatedImage.findMany as jest.Mock).mockResolvedValueOnce([
      galleryRow({ id: IMG_1, createdAt: new Date("2026-12-08T08:00:00Z") }),
    ]);

    const second = await request(app)
      .get(
        `/api/workspaces/${WS_ID}/images?limit=2&cursor=${encodeURIComponent(
          first.body.nextCursor,
        )}`,
      )
      .set(authFor(imageUser.id));

    expect(second.status).toBe(200);
    expect(second.body.items.map((row: { imageId: string }) => row.imageId)).toEqual([
      IMG_1,
    ]);
    expect(second.body.nextCursor).toBeNull();

    const call = (prisma.generatedImage.findMany as jest.Mock).mock.calls.at(-1)[0];
    expect(call.where.AND).toBeDefined();
    // (createdAt DESC, id DESC): strictly older, or the same instant with a
    // smaller id — the tiebreaker that makes two identical createdAt values
    // neither repeat nor skip across the boundary.
    expect(call.where.AND[0].OR).toEqual([
      { createdAt: { lt: new Date("2026-12-08T08:30:00Z") } },
      {
        AND: [
          { createdAt: new Date("2026-12-08T08:30:00Z") },
          { id: { lt: IMG_2 } },
        ],
      },
    ]);
  });

  it("400 invalid_query for an out-of-range limit and never queries the DB", async () => {
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images?limit=0`)
      .set(authFor(imageUser.id));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_query");
    expect(prisma.generatedImage.findMany).not.toHaveBeenCalled();
  });

  it("400 invalid_cursor for a cursor that does not decode", async () => {
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images?cursor=not-a-cursor`)
      .set(authFor(imageUser.id));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_cursor");
  });
});
