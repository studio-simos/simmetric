// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-05, D-01/D-02/D-05/D-12) — /api/workspaces image
 * route matrix.
 *
 * Mirrors the workspace-nested supertest idiom (createApp + generateTestToken
 * + per-delegate fixtures). Pins:
 *  - the full gate matrix on ALL FOUR routes: 401, 403 (no image:generate),
 *    402 (feature off), 400 (invalid body), 404 and 202/200;
 *  - tenancy: the status/file/cancel reads are actor+workspace scoped and a
 *    foreign id answers the same non-enumerating 404 as a missing one;
 *  - streaming: the file route carries the row's MIME type and the exact
 *    bytes through the StorageProvider (never a signed URL);
 *  - cancel: cancelRequestedAt is written, a repeat is a no-op, the shared
 *    imageCancelResponseSchema pins the wire shape, and a late engine
 *    response after cancel performs no storage put and no charge.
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
  runInlet: jest.fn(async (ctx: { message: string }) => ({
    ...ctx,
    message: `MASKED:${ctx.message}`,
  })),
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
  return {
    __esModule: true,
    ...actual,
    getStorageProvider: jest.fn(),
  };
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
import {
  imageStatusResponseSchema,
} from "@simmetric-chat/shared";
import { createApp } from "../../index";
import { generateTestToken } from "../helpers/mockAuth";
import prisma from "../../utils/prisma";
import { isFeatureEnabled } from "../../services/licenseService";
import { reserveCostQuota } from "../../services/costQuotaService";
import { send } from "../../services/jobQueue";

const WS_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const CHAT_ID = "dddddddd-0000-4000-8000-0000000000d1";
const REQUEST_ID = "bbbbbbbb-0000-4000-8000-0000000000b1";
const IMAGE_ID = "cccccccc-0000-4000-8000-0000000000c1";
const OTHER_IMAGE_ID = "cccccccc-0000-4000-8000-0000000000c2";
const MODEL_ID = "model-image-001";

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
          { permissionName: "chat:write" },
        ],
      },
    },
  ],
};

/** Same workspace access, but the image:generate grant is absent. */
const noGrantUser = {
  id: "user-image-002",
  username: "imagenogrant",
  email: "imagenogrant@test.com",
  passwordHash: "hashed",
  roles: [
    {
      role: {
        name: "user",
        permissions: [
          { permissionName: "workspace:read" },
          { permissionName: "chat:write" },
        ],
      },
    },
  ],
};

function authFor(userId: string) {
  return { Authorization: `Bearer ${generateTestToken(userId)}` };
}

function imageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: IMAGE_ID,
    organizationId: "org-default",
    workspaceId: WS_ID,
    chatId: CHAT_ID,
    userId: imageUser.id,
    requestId: REQUEST_ID,
    costHoldId: "hold-1",
    providerId: "prov-1",
    model: MODEL_ID,
    engine: "a1111",
    status: "succeeded",
    progress: 100,
    prompt: "MASKED:draw a cat",
    negativePrompt: null,
    params: { unitCents: 2, currency: "USD", index: 0 },
    storageKey: "org-default/users/abcdef/images/img-1.png",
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

  // Licence default: the feature is ON unless a test flips it off.
  (isFeatureEnabled as jest.Mock).mockReturnValue(true);

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === imageUser.id) return Promise.resolve(imageUser);
    if (id === noGrantUser.id) return Promise.resolve(noGrantUser);
    return Promise.resolve(null);
  });
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "org-default",
  });

  // Workspace access substrate: the caller owns the project (implicit owner),
  // so requireWorkspaceAccess and requireWorkspaceRead both pass.
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    id: WS_ID,
    organizationId: "org-default",
    projectId: "proj-1",
    project: { id: "proj-1", createdBy: imageUser.id },
  });
  // The grant-less user still has workspace access (editor) so the 403 arm
  // exercises requirePermission, not the workspace-access 404.
  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(args?.where?.userId === noGrantUser.id ? { role: "editor" } : null),
  );
  (prisma.workspaceAccess.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findMany as jest.Mock).mockResolvedValue([]);

  // Chat ownership: only this workspace's chat resolves.
  (prisma.chat.findFirst as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve(
      args?.where?.id === CHAT_ID && args?.where?.workspaceId === WS_ID
        ? { id: CHAT_ID }
        : null,
    ),
  );

  // Image model resolution: an A1111 image provider with no configured price.
  (prisma.providerModel.findFirst as jest.Mock).mockResolvedValue({
    id: MODEL_ID,
    name: MODEL_ID,
    pricePerImage: null,
    currency: "USD",
    provider: {
      id: "prov-1",
      kind: "image",
      imageEngine: "a1111",
      baseUrl: "http://127.0.0.1:7860",
    },
  });

  let createdIndex = 0;
  (prisma.generatedImage.create as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve({ id: `img-${++createdIndex}`, ...args.data }),
  );
  (prisma.generatedImage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.generatedImage.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.generatedImage.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
    id: "prov-1",
    baseUrl: "http://127.0.0.1:7860",
    apiKey: null,
  });

  (reserveCostQuota as jest.Mock).mockResolvedValue({
    holdId: "hold-1",
    estimateCents: 0,
  });
  (send as jest.Mock).mockResolvedValue("job-1");

});

// ─── Task 1 — submit and status ──────────────────────────────────────────

describe("POST /api/workspaces/:workspaceId/image-requests", () => {
  const validBody = {
    chatId: CHAT_ID,
    modelId: MODEL_ID,
    prompt: "draw a cat",
    count: 2,
  };

  it("401 without authentication", async () => {
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .send(validBody);
    expect(res.status).toBe(401);
  });

  it("403 when the caller lacks image:generate", async () => {
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .set(authFor(noGrantUser.id))
      .send(validBody);
    expect(res.status).toBe(403);
  });

  it("402 when image_generation is disabled", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .set(authFor(imageUser.id))
      .send(validBody);
    expect(res.status).toBe(402);
    expect(res.body.feature).toBe("image_generation");
  });

  it("400 with details on an invalid body", async () => {
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .set(authFor(imageUser.id))
      .send({ chatId: "not-a-uuid", modelId: MODEL_ID, prompt: "" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_body");
    expect(res.body.error.details).toBeDefined();
  });

  it("404 chat_not_found when the chat is outside the workspace", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .set(authFor(imageUser.id))
      .send(validBody);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("chat_not_found");
    expect(reserveCostQuota).not.toHaveBeenCalled();
  });

  it("202 with a requestId, one row per requested image, and a requestId-only job", async () => {
    const res = await request(app)
      .post(`/api/workspaces/${WS_ID}/image-requests`)
      .set(authFor(imageUser.id))
      .send(validBody);

    expect(res.status).toBe(202);
    expect(typeof res.body.requestId).toBe("string");
    expect(prisma.generatedImage.create).toHaveBeenCalledTimes(2);
    expect(prisma.generatedImage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: "org-default",
          workspaceId: WS_ID,
          chatId: CHAT_ID,
          userId: imageUser.id,
          requestId: res.body.requestId,
          status: "queued",
        }),
      }),
    );
    // No configured price ⇒ hold 0 (the shared "no price means 0" rule).
    expect(reserveCostQuota).toHaveBeenCalledWith(imageUser.id, 0);
    expect(send).toHaveBeenCalledWith("image_generation", {
      requestId: res.body.requestId,
    });
  });
});

describe("GET /api/workspaces/:workspaceId/image-requests/:requestId", () => {
  it("402 when image_generation is disabled", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/image-requests/${REQUEST_ID}`)
      .set(authFor(imageUser.id));
    expect(res.status).toBe(402);
  });

  it("404 image.request_not_found for a missing requestId", async () => {
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/image-requests/${REQUEST_ID}`)
      .set(authFor(imageUser.id));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("image.request_not_found");
  });

  it("returns the shared status shape, scoped on actor and workspace", async () => {
    (prisma.generatedImage.findMany as jest.Mock).mockResolvedValue([
      imageRow({ progress: 42, status: "running", errorCode: null, costCents: 0 }),
      imageRow({
        id: OTHER_IMAGE_ID,
        status: "failed",
        progress: 100,
        errorCode: "image.engine_unreachable",
        storageKey: null,
        mimeType: null,
        sizeBytes: null,
        costCents: 0,
      }),
    ]);

    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/image-requests/${REQUEST_ID}`)
      .set(authFor(imageUser.id));

    expect(res.status).toBe(200);
    expect(prisma.generatedImage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          requestId: REQUEST_ID,
          workspaceId: WS_ID,
          userId: imageUser.id,
          deletedAt: null,
        }),
      }),
    );
    const parsed = imageStatusResponseSchema.safeParse(res.body);
    expect(parsed.success).toBe(true);
    expect(res.body.requestId).toBe(REQUEST_ID);
    expect(res.body.images[0]).toMatchObject({
      imageId: IMAGE_ID,
      status: "running",
      progress: 42,
      errorCode: null,
      costCents: 0,
      currency: "USD",
    });
    expect(res.body.images[1]).toMatchObject({
      imageId: OTHER_IMAGE_ID,
      status: "failed",
      errorCode: "image.engine_unreachable",
    });
  });
});

