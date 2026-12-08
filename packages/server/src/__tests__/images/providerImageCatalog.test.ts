// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04, D-03/D-28) — GET /api/providers/models/image.
 *
 * Pins the dedicated catalog: only enabled `kind="image"` providers with
 * enabled/available `isImage` models, an allowlisted projection (no apiKey,
 * baseUrl or adapter text), and a gate on `image:generate` + `image_generation`
 * — never `provider:read`.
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
import { imageModelCatalogSchema } from "@simmetric-chat/shared";
import { createApp } from "../../index";
import { generateTestToken } from "../helpers/mockAuth";
import prisma from "../../utils/prisma";
import { isFeatureEnabled } from "../../services/licenseService";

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

/** A provider-catalog reader WITHOUT the image:generate grant. */
const providerReadUser = {
  id: "user-provider-read",
  username: "providerread",
  email: "providerread@test.com",
  passwordHash: "hashed",
  roles: [
    {
      role: {
        name: "user",
        permissions: [{ permissionName: "provider:read" }],
      },
    },
  ],
};

function authFor(userId: string) {
  return { Authorization: `Bearer ${generateTestToken(userId)}` };
}

const app = createApp();

beforeEach(() => {
  jest.clearAllMocks();
  (isFeatureEnabled as jest.Mock).mockReturnValue(true);

  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === imageUser.id) return Promise.resolve(imageUser);
    if (id === providerReadUser.id) return Promise.resolve(providerReadUser);
    return Promise.resolve(null);
  });
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "org-default",
  });
  (prisma.provider.findMany as jest.Mock).mockResolvedValue([]);
});

describe("GET /api/providers/models/image", () => {
  it("401 without authentication", async () => {
    const res = await request(app).get("/api/providers/models/image");
    expect(res.status).toBe(401);
  });

  it("403 for a caller without image:generate (provider:read is not enough)", async () => {
    const res = await request(app)
      .get("/api/providers/models/image")
      .set(authFor(providerReadUser.id));
    expect(res.status).toBe(403);
  });

  it("402 when image_generation is disabled", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const res = await request(app)
      .get("/api/providers/models/image")
      .set(authFor(imageUser.id));
    expect(res.status).toBe(402);
    expect(res.body.feature).toBe("image_generation");
  });

  it("returns only image providers' isImage models, with no secrets in the body", async () => {
    (prisma.provider.findMany as jest.Mock).mockResolvedValue([
      {
        id: "prov-img",
        name: "Local A1111",
        kind: "image",
        imageEngine: "a1111",
        isEnabled: true,
        apiKey: "enc-SECRET-KEY",
        baseUrl: "http://127.0.0.1:7860",
        models: [
          {
            id: "model-1",
            name: "sd15",
            isImage: true,
            isEnabled: true,
            isAvailable: true,
            isLocal: true,
            pricePerImage: null,
          },
        ],
      },
    ]);

    const res = await request(app)
      .get("/api/providers/models/image")
      .set(authFor(imageUser.id));

    expect(res.status).toBe(200);
    const parsed = imageModelCatalogSchema.safeParse(res.body);
    expect(parsed.success).toBe(true);
    expect(res.body.models).toEqual([
      {
        id: "model-1",
        providerId: "prov-img",
        providerName: "Local A1111",
        name: "sd15",
        model: "sd15",
        engine: "a1111",
        pricePerImage: null,
        isLocal: true,
      },
    ]);

    // The query is the dedicated image arm, not the chat picker.
    expect(prisma.provider.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isEnabled: true, kind: "image" },
        include: expect.objectContaining({
          models: expect.objectContaining({
            where: { isEnabled: true, isAvailable: true, isImage: true },
          }),
        }),
      }),
    );

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("enc-SECRET-KEY");
    expect(serialized).not.toContain("127.0.0.1");
    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("baseUrl");
  });

  it("drops a provider whose engine is outside the closed vocabulary", async () => {
    (prisma.provider.findMany as jest.Mock).mockResolvedValue([
      {
        id: "prov-broken",
        name: "Broken",
        kind: "image",
        imageEngine: null,
        isEnabled: true,
        models: [{ id: "m-x", name: "x", isImage: true, isLocal: false, pricePerImage: 0 }],
      },
    ]);
    const res = await request(app)
      .get("/api/providers/models/image")
      .set(authFor(imageUser.id));
    expect(res.status).toBe(200);
    expect(res.body.models).toEqual([]);
  });
});
