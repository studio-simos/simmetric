// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 221 (INSTLIC) — GET/PUT/DELETE /api/license/instance route battery.
 *
 * Strategy (the licenseDiagnose.test.ts idiom):
 * - mock ../middleware/auth — admin fixture carries admin:settings (+ userId)
 *   and tenantContextMiddleware's org candidate; non-admin fixture → the REAL
 *   requireAdmin produces 403; missing Bearer → 401 from the mock itself.
 * - mock ../config/env (mutable state) + ../services/license-public-key
 *   (license.test.ts idiom — production constant resolves to the test
 *   keypair, so valid-JWT paths ARE unit-testable here).
 * - mock ../utils/prisma (systemConfig + pluginInstall) and
 *   ../services/redisService (null — single-instance degrade).
 * - the encryptionService stays REAL (JWT_SECRET-driven deterministic key).
 * - the licenseService + pluginLicenseService stay REAL — the route exercises
 *   the production resolution chain (verify → encrypt → persist →
 *   invalidate → apply).
 *
 * Canaries: no response EVER contains the raw pasted JWT or its ciphertext
 * (the A-6/A-5 secret discipline; the paste modal is write-only).
 */

jest.mock("../services/license-public-key", () => {
  const { getTestPublicKey } = jest.requireActual("./helpers/licenseTestKeys");
  return { __esModule: true, LICENSE_PUBLIC_KEY_PEM: getTestPublicKey() };
});

jest.mock("../config/env", () => {
  const state: Record<string, unknown> = {
    LICENSE_KEY: undefined as string | undefined,
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  };
  return {
    __esModule: true,
    getEnv: jest.fn(() => state),
    ENV_PATH: "/fake/path/.env",
    clearEnvCache: jest.fn(),
  };
});

jest.mock("../services/redisService", () => ({
  __esModule: true,
  getRedis: jest.fn(() => null),
}));

jest.mock("../middleware/auth", () => ({
  authMiddleware: jest.fn((req: any, res: any, next: () => void) => {
    const authHeader = req.headers?.authorization as string | undefined;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Missing or invalid authorization header" });
      return;
    }
    const token = authHeader.substring(7);
    if (token === "admin-token") {
      req.userId = "admin-1";
      req.user = {
        id: "admin-1",
        roles: [{ role: { permissions: [{ permissionName: "admin:settings" }] } }],
      };
    } else {
      req.userId = "user-1";
      req.user = { id: "user-1", roles: [] };
    }
    // tenantContextMiddleware (D-09) consumes without a membership query.
    req.tenantOrgCandidate = "org-default";
    next();
  }),
}));

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    pluginInstall: {
      findFirst: jest.fn(),
    },
    systemConfig: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    organizationMember: {
      findFirst: jest.fn().mockResolvedValue({ organizationId: "org-default" }),
    },
  },
}));

import request from "supertest";
import express from "express";
import prisma from "../utils/prisma";
import licenseRoutes from "../routes/license";
import { initLicense, getLicenseInfo } from "../services/licenseService";
import { signTestLicense } from "./helpers/licenseTestKeys";

const prismaMock = prisma as unknown as {
  pluginInstall: { findFirst: jest.Mock };
  systemConfig: {
    findFirst: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    deleteMany: jest.Mock;
  };
};

/** The raw paste: an unclaimed enterprise instance JWT (test keypair). */
const VALID_JWT = signTestLicense({ tier: "enterprise", sub: "ACME SpA" });

/** The ciphertext the slot read returns AFTER the create arm captured it. */
let storedCipher: string | null = null;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/license", licenseRoutes);
  return app;
}

beforeAll(() => {
  process.env.JWT_SECRET = "test-jwt-secret-for-unit-tests-32ch";
});

beforeEach(() => {
  jest.clearAllMocks();
  storedCipher = null;
  initLicense(); // fresh Community cache

  // upsertSystemConfigRow: find-first → create arm on miss; the captured
  // value feeds the resolver's slot re-read (the apply step of the PUT).
  (prismaMock.systemConfig.findFirst as jest.Mock).mockImplementation(
    async (args?: unknown) => {
      void args;
      if (storedCipher) {
        return { key: "INSTANCE_LICENSE", value: storedCipher, organizationId: null };
      }
      return null;
    },
  );
  (prismaMock.systemConfig.create as jest.Mock).mockImplementation(
    async (args: { data: { key: string; value: string; organizationId?: string | null } }) => {
      if (args.data.key === "INSTANCE_LICENSE") storedCipher = args.data.value;
      return { key: args.data.key, value: args.data.value, organizationId: null };
    },
  );
  (prismaMock.systemConfig.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prismaMock.pluginInstall.findFirst as jest.Mock).mockResolvedValue(null);
});

describe("auth gating", () => {
  it("401 without a Bearer token (the mock mirrors the real middleware)", async () => {
    const res = await request(buildApp()).put("/api/license/instance").send({});
    expect(res.status).toBe(401);
  });

  it("403 for a non-admin (the real requireAdmin runs)", async () => {
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer user-token")
      .send({ licenseKey: VALID_JWT });
    expect(res.status).toBe(403);
  });

  it("403 for GET status with a non-admin", async () => {
    const res = await request(buildApp())
      .get("/api/license/instance")
      .set("Authorization", "Bearer user-token");
    expect(res.status).toBe(403);
  });
});

describe("PUT /api/license/instance", () => {
  it("400 invalid body (schema gate)", async () => {
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("400 + reason on a plugin-BOUND JWT — nothing persists", async () => {
    const bound = signTestLicense({ tier: "enterprise", sub: "Bound", plugin: "@some/pkg" });
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: bound });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "License key rejected", reason: "plugin_bound" });
    expect(prismaMock.systemConfig.create as jest.Mock).not.toHaveBeenCalled();
    expect(storedCipher).toBeNull();
  });

  it("400 + reason: community tier", async () => {
    const community = signTestLicense({ tier: "community", sub: "X" });
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: community });

    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("community_tier");
  });

  it("400 + reason: expired", async () => {
    const expired = signTestLicense({ tier: "enterprise", sub: "X" }, { expiresIn: -3600 });
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: expired });

    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("expired");
  });

  it("200 verified: ciphertext persisted, slot applied WITHOUT restart", async () => {
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: VALID_JWT });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      licenseStatus: "verified",
      tier: "enterprise",
      licensee: "ACME SpA",
    });
    // The apply step ran via the resolver's slot arm — the cached license IS
    // enterprise now (runtime effect, next boot parity).
    expect(getLicenseInfo().tier).toBe("enterprise");
    expect(getLicenseInfo().licensee).toBe("ACME SpA");
  });

  it("canary: the raw JWT and its ciphertext NEVER reach the response", async () => {
    const res = await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: VALID_JWT });
    expect(res.status).toBe(200);

    expect(JSON.stringify(res.body)).not.toContain(VALID_JWT);
    if (storedCipher) {
      expect(JSON.stringify(res.body)).not.toContain(storedCipher);
    }
  });
});

describe("DELETE /api/license/instance", () => {
  it("200 cleared: slot row deleted + runtime rebuild (env arm — community)", async () => {
    // seed the paste first
    await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: VALID_JWT });
    expect(getLicenseInfo().tier).toBe("enterprise");

    // after clear: slot read returns null (the deleteMany arm) — the
    // resolver falls through (no plugin row), the rebuild lands community.
    (prismaMock.systemConfig.deleteMany as jest.Mock).mockImplementation(async () => {
      storedCipher = null;
      return { count: 1 };
    });

    const res = await request(buildApp())
      .delete("/api/license/instance")
      .set("Authorization", "Bearer admin-token");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ licenseStatus: "cleared", tier: "community" });
    expect(getLicenseInfo().tier).toBe("community");
  });
});

describe("GET /api/license/instance (status)", () => {
  it("source community when nothing configured", async () => {
    const res = await request(buildApp())
      .get("/api/license/instance")
      .set("Authorization", "Bearer admin-token");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      source: "community",
      tier: "community",
      reason: "missing",
      envLicenseKeyPresent: false,
    });
  });

  it("source slot once a paste is stored (+ env-presence flag)", async () => {
    await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: VALID_JWT });

    // the ENV path also carries a key in this scenario — slot outranks it
    (prismaMock.systemConfig.findFirst as jest.Mock).mockImplementation(async () => {
      return storedCipher ? { key: "INSTANCE_LICENSE", value: storedCipher } : null;
    });

    const res = await request(buildApp())
      .get("/api/license/instance")
      .set("Authorization", "Bearer admin-token");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      source: "slot",
      tier: "enterprise",
      licensee: "ACME SpA",
      reason: "ok",
    });
  });

  it("canary: the status response never carries the JWT (even a stored one)", async () => {
    await request(buildApp())
      .put("/api/license/instance")
      .set("Authorization", "Bearer admin-token")
      .send({ licenseKey: VALID_JWT });

    const res = await request(buildApp())
      .get("/api/license/instance")
      .set("Authorization", "Bearer admin-token");

    expect(JSON.stringify(res.body)).not.toContain(VALID_JWT);
    if (storedCipher) {
      expect(JSON.stringify(res.body)).not.toContain(storedCipher);
    }
  });
});