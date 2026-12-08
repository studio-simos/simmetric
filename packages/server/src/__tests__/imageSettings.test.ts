// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-11/D-12/D-13, T-264-08) — the dedicated image settings
 * write surface.
 *
 * Pins:
 *  1. PUT /api/system/settings/images writes BOTH keys, stores the empty
 *     sentinel for `null`, and echoes the effective values;
 *  2. an `organizationId` query param is an explicit 400 (both keys are
 *     instance-global);
 *  3. a non-admin is 403 and nothing is written;
 *  4. the generic bulk route still rejects both keys at the schema boundary;
 *  5. a DIRECT `updateSettings` call bypassing the route schema rejects both
 *     keys (defence in depth — the dedicated route is the sole write path).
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

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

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

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: unknown, _res: unknown, next: () => void) => {
    const r = req as { userId: string; user: unknown };
    r.userId = "user-1";
    r.user = {
      id: "user-1",
      roles: [
        {
          role: {
            id: "role-admin",
            name: "admin",
            permissions: [{ permissionName: "admin:settings" }],
          },
        },
      ],
    };
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/rbac", () => ({
  requireAdmin: (
    req: { headers: Record<string, string> },
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void,
  ) => {
    // A header opts ONE request out of the admin gate so the 403 arm is
    // testable without swapping the whole middleware.
    if (req.headers["x-test-non-admin"] === "1") {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  },
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireWorkspaceAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireWorkspaceWriteAccess: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireWorkspaceRead: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireProjectAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveWorkspaceRole: jest.fn(async () => null),
}));

jest.mock("../utils/auth", () => ({
  isAdmin: jest.fn(() => true),
  getEffectivePermissions: jest.fn(() => []),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

jest.mock("../services/redisService", () => ({
  getRedis: jest.fn(() => null),
}));

jest.mock("../services/licenseService", () => ({
  getLicenseInfo: jest.fn(() => ({ valid: true, plan: "community" })),
  // The service also exports other symbols; the router only reaches this one.
}));

jest.mock("../services/encryptionService", () => ({
  encrypt: jest.fn((value: string) => `enc:${value}`),
  decrypt: jest.fn((value: string) => value),
}));

jest.mock("../services/mailService", () => ({ sendTestEmail: jest.fn() }));
jest.mock("../services/vectorDbProbeService", () => ({ probeMilvusConnection: jest.fn() }));
jest.mock("../services/providerService", () => ({ resolveOllamaUrl: jest.fn() }));
jest.mock("../services/uiLanguagePolicyService", () => ({ setUiLanguagePolicy: jest.fn() }));
jest.mock("../services/avatarPolicyService", () => ({ setAvatarCap: jest.fn() }));

import express from "express";
import request from "supertest";
import { bulkSetConfigSchema } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import settingsRoutes from "../routes/settings";
import { logEvent } from "../services/eventLogService";
import { updateSettings } from "../services/systemConfigService";

const app = express();
app.use(express.json());
app.use("/api/system/settings", settingsRoutes);

function putImages(body: unknown, query = "") {
  return request(app)
    .put(`/api/system/settings/images${query}`)
    .send(body as object);
}

const mockCreate = prisma.systemConfig.create as jest.Mock;
const mockFindFirst = prisma.systemConfig.findFirst as jest.Mock;
const mockFindMany = prisma.systemConfig.findMany as jest.Mock;
const mockLogEvent = logEvent as unknown as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockFindFirst.mockResolvedValue(null);
  mockFindMany.mockResolvedValue([]);
  mockCreate.mockImplementation(async ({ data }: { data: { key: string; value: string } }) => ({
    id: `cfg-${data.key}`,
    ...data,
  }));
});

describe("PUT /api/system/settings/images", () => {
  it("writes both keys and echoes the effective values", async () => {
    const res = await putImages({ retentionDays: 30, quotaMb: 512 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ retentionDays: 30, quotaMb: 512 });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { key: "image_retention_days", value: "30", organizationId: null },
    });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { key: "image_quota_mb", value: "512", organizationId: null },
    });
    // Every write is audited at the instance scope.
    expect(mockLogEvent).toHaveBeenCalledTimes(2);
    expect(mockLogEvent).toHaveBeenCalledWith(
      "system_config",
      "image_retention_days",
      "config.updated",
      "user-1",
      { key: "image_retention_days", organizationId: null },
    );
    expect(mockLogEvent).toHaveBeenCalledWith(
      "system_config",
      "image_quota_mb",
      "config.updated",
      "user-1",
      { key: "image_quota_mb", organizationId: null },
    );
  });

  it("stores the empty sentinel for null and reads it back as OFF / unlimited", async () => {
    const res = await putImages({ retentionDays: null, quotaMb: null });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ retentionDays: null, quotaMb: null });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { key: "image_retention_days", value: "", organizationId: null },
    });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { key: "image_quota_mb", value: "", organizationId: null },
    });
  });

  it("treats a stored 0 quota as unlimited in the echo", async () => {
    const res = await putImages({ retentionDays: 7, quotaMb: 0 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ retentionDays: 7, quotaMb: null });
    expect(mockCreate).toHaveBeenCalledWith({
      data: { key: "image_quota_mb", value: "0", organizationId: null },
    });
  });

  it("rejects an organizationId query param with 400 and writes nothing", async () => {
    const res = await putImages({ retentionDays: 30, quotaMb: 512 }, "?organizationId=org-1");
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/organizationId/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("rejects an organizationId body key through the strict schema", async () => {
    const res = await putImages({ retentionDays: 30, quotaMb: 512, organizationId: "org-1" });
    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("is 403 for a non-admin and writes nothing", async () => {
    const res = await request(app)
      .put("/api/system/settings/images")
      .set("x-test-non-admin", "1")
      .send({ retentionDays: 30, quotaMb: 512 });

    expect(res.status).toBe(403);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe("the generic bulk route cannot write the image keys", () => {
  function messagesFor(key: string): string[] {
    const result = bulkSetConfigSchema.safeParse({ configs: [{ key, value: "30" }] });
    expect(result.success).toBe(false);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  }

  it("rejects image_retention_days at the schema boundary", () => {
    expect(
      messagesFor("image_retention_days").some((message) =>
        message.includes("PUT /api/system/settings/images"),
      ),
    ).toBe(true);
  });

  it("rejects image_quota_mb at the schema boundary", () => {
    expect(
      messagesFor("image_quota_mb").some((message) =>
        message.includes("PUT /api/system/settings/images"),
      ),
    ).toBe(true);
  });
});

describe("updateSettingsInner (defence in depth)", () => {
  it("rejects both image keys for a direct service caller", async () => {
    const result = await updateSettings([
      { key: "image_retention_days", value: "30" },
      { key: "image_quota_mb", value: "512" },
    ]);

    expect(result.rejected).toEqual(
      expect.arrayContaining(["image_retention_days", "image_quota_mb"]),
    );
    expect(result.updated).toHaveLength(0);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
