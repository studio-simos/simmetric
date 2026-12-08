// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04, D-07/D-22) — GET /api/workspaces/:wid/images?chatId=.
 *
 * Pins the dual-mode list: with `chatId` the card's reload hydration is
 * actor+workspace scoped (only the caller's rows) and carries the stored
 * DLP-masked prompt; without `chatId` the workspace gallery returns every
 * succeeded row. Both arms sit behind the `image_generation` gate.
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
const CHAT_ID = "dddddddd-0000-4000-8000-0000000000d1";
const REQUEST_ID = "bbbbbbbb-0000-4000-8000-0000000000b1";
const IMAGE_ID = "cccccccc-0000-4000-8000-0000000000c1";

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
    id: IMAGE_ID,
    organizationId: "org-default",
    workspaceId: WS_ID,
    chatId: CHAT_ID,
    userId: imageUser.id,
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

  // Workspace access substrate: the caller owns the project (implicit owner),
  // so requireWorkspaceRead passes.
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

describe("GET /api/workspaces/:workspaceId/images", () => {
  it("401 without authentication", async () => {
    const res = await request(app).get(
      `/api/workspaces/${WS_ID}/images?chatId=${CHAT_ID}`,
    );
    expect(res.status).toBe(401);
  });

  it("402 when image_generation is disabled", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images?chatId=${CHAT_ID}`)
      .set(authFor(imageUser.id));
    expect(res.status).toBe(402);
  });

  it("without a chatId returns the workspace gallery of succeeded rows, never a 400", async () => {
    (prisma.generatedImage.findMany as jest.Mock).mockResolvedValue([galleryRow()]);

    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images`)
      .set(authFor(imageUser.id));

    expect(res.status).toBe(200);
    expect(imageGalleryListResponseSchema.safeParse(res.body).success).toBe(true);

    // Workspace scope, succeeded-only, soft-deleted excluded, newest first.
    expect(prisma.generatedImage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: WS_ID,
          status: "succeeded",
          deletedAt: null,
        }),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    );
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      imageId: IMAGE_ID,
      status: "succeeded",
      prompt: "MASKED:draw a cat",
    });
    expect(res.body.nextCursor).toBeNull();
  });

  it("returns only the caller's rows, actor+chat scoped, with the stored masked prompt", async () => {
    (prisma.generatedImage.findMany as jest.Mock).mockResolvedValue([galleryRow()]);

    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/images?chatId=${CHAT_ID}`)
      .set(authFor(imageUser.id));

    expect(res.status).toBe(200);
    const parsed = imageGalleryListResponseSchema.safeParse(res.body);
    expect(parsed.success).toBe(true);

    expect(prisma.generatedImage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WS_ID,
          chatId: CHAT_ID,
          userId: imageUser.id,
          deletedAt: null,
        },
      }),
    );

    expect(res.body.items[0]).toMatchObject({
      imageId: IMAGE_ID,
      requestId: REQUEST_ID,
      chatId: CHAT_ID,
      engine: "a1111",
      prompt: "MASKED:draw a cat",
      status: "succeeded",
      progress: 100,
      costCents: 2,
      currency: "USD",
      createdAt: "2026-12-08T08:00:00.000Z",
    });
    expect(res.body.nextCursor).toBeNull();
  });
});
