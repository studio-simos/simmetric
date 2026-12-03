// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (COSTS-02/03 + CLOUD-02 + COSTS-01, Plan 03 / VALIDATION W0) —
 * route battery: sponsor-scoped pricing put/delete/copy (404 on cross-scope,
 * never self-service), invalidate-on-every-mutation, copy = pricing only
 * (keys untouched), SPONSOR-SCOPED enablement (quick 7: admin or the target's
 * active sponsor — self-service refused, cross-scope 404-scoped-miss;
 * was admin-only CLOUD-02), and strictly self-service own keys with
 * masked-only disclosure.
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    $transaction: jest.fn(),
    userSponsorship: { findFirst: jest.fn() },
    userModelPricing: { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn(), createMany: jest.fn() },
    userModelAccess: { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn() },
    provider: { findUnique: jest.fn() },
    userProviderKey: { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn(), findUnique: jest.fn() },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../services/encryptionService", () => ({
  encrypt: jest.fn((v: string) => `encrypted:${v}`),
  decrypt: jest.fn((v: string) => v.replace(/^encrypted:/, "")),
  maskApiKey: jest.fn((v: string | null) => (v ? `masked:${v.slice(-4)}` : null)),
}));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock("../services/modelPricingService", () => ({
  invalidatePricingCacheForUser: jest.fn(),
  invalidatePricingCacheForUserAll: jest.fn(),
}));
jest.mock("../services/providerService", () => ({
  probeProviderKey: jest.fn(async () => ({ verified: true })),
}));
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: { userId?: string; user?: { isAdminActor?: boolean }; headers: Record<string, unknown> }, _res: unknown, next: () => void) => {
    req.userId = (req.headers["x-test-user"] as string) ?? undefined;
    req.user = { isAdminActor: req.headers["x-test-admin"] === "1" };
    next();
  },
}));
jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock("../middleware/rbac", () => ({
  // requirePermission + requireAdmin are DIRECT middlewares in the real rbac
  // module (not factories) — requirePermission here is a PASS-THROUGH (the
  // middleware permission gate itself is exercised in the rbac unit battery);
  // the route battery exercises the HANDLER-level sponsor-scope resolution.
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock("../utils/auth", () => ({
  isAdmin: (user: { isAdminActor?: boolean } | undefined) => !!user?.isAdminActor,
}));

import express from "express";
import request from "supertest";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";
import { invalidatePricingCacheForUser, invalidatePricingCacheForUserAll } from "../services/modelPricingService";
import { probeProviderKey } from "../services/providerService";
import userModelsRoutes, { meProviderKeysRouter } from "../routes/userModels";

const USER_A = "f47ac10b-58cc-4372-a567-0e02b2c3d479"; // sponsor / target
const USER_B = "0f14d0ab-58cc-4a62-a9e4-1ed26688389b"; // sub-user (sponsored by A)
const USER_C = "3f2504e0-4f89-41d3-9a0c-0305e82c3301"; // unrelated
const PROV_1 = "c9bf9e57-1685-4c89-bafb-ff5af830be8a"; // provider (uuid — schema-validated)
const PROV_MISSING = "a3bb189e-8bf9-4888-9912-ace4e6543002"; // provider never found by the mock

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/users", userModelsRoutes);
  app.use("/api/me", meProviderKeysRouter);
  return app;
}

describe("Phase 209 route battery (Plan 03)", () => {
  let app: express.Express;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("per-user pricing — sponsor-scoped writes (COSTS-02)", () => {
    test("admin PUT converts per-1M → per-token, upserts, invalidates, audits", async () => {
      (prisma.userModelPricing.upsert as jest.Mock).mockResolvedValue({
        inputCostPerToken: "0.0000050000",
        outputCostPerToken: "0.0000150000",
        currency: "EUR",
      });
      const res = await request(app)
        .put(`/api/users/${USER_B}/models/prov-1/gpt-x/pricing`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "1")
        .send({ inputCostPerMillion: 5, outputCostPerMillion: 15, currency: "EUR" });
      expect(res.status).toBe(200);
      expect(prisma.userModelPricing.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId_providerId_modelName: { userId: USER_B, providerId: "prov-1", modelName: "gpt-x" } },
          update: expect.objectContaining({
            inputCostPerToken: "0.0000050000",
            outputCostPerToken: "0.0000150000",
            currency: "EUR",
          }),
        }),
      );
      expect(invalidatePricingCacheForUser).toHaveBeenCalledWith(USER_B, "prov-1", "gpt-x");
      expect(logEvent).toHaveBeenCalledWith("user", USER_B, "user.modelPricing.updated", USER_A, expect.anything());
    });

    test("sponsor PUT on OWN sub-user → 200", async () => {
      (prisma.userModelPricing.upsert as jest.Mock).mockResolvedValue({
        inputCostPerToken: "0.0000050000", outputCostPerToken: null, currency: null,
      });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      const res = await request(app)
        .put(`/api/users/${USER_B}/models/prov-1/gpt-x/pricing`)
        .set("x-test-user", USER_A)
        .send({ inputCostPerMillion: 5 });
      expect(res.status).toBe(200);
      expect(prisma.userSponsorship.findFirst).toHaveBeenCalledWith({
        where: { sponsorId: USER_A, subUserId: USER_B, deletedAt: null },
      });
    });

    test("cross-scope target → 404 (scoped-miss, never 403)", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .put(`/api/users/${USER_C}/models/prov-1/gpt-x/pricing`)
        .set("x-test-user", USER_A) // non-admin sponsor, target not sponsored
        .send({ inputCostPerMillion: 5 });
      expect(res.status).toBe(404);
      expect(prisma.userModelPricing.upsert).not.toHaveBeenCalled();
    });

    test("self-target pricing → 404 (NOT self-service, D-09)", async () => {
      const res = await request(app)
        .put(`/api/users/${USER_A}/models/prov-1/gpt-x/pricing`)
        .set("x-test-user", USER_A)
        .send({ inputCostPerMillion: 5 });
      expect(res.status).toBe(404);
      expect(prisma.userSponsorship.findFirst).not.toHaveBeenCalled();
    });

    test("DELETE invalidates + audits", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      const res = await request(app)
        .delete(`/api/users/${USER_B}/models/prov-1/gpt-x/pricing`)
        .set("x-test-user", USER_A);
      expect(res.status).toBe(200);
      expect(prisma.userModelPricing.deleteMany).toHaveBeenCalledWith({
        where: { userId: USER_B, providerId: "prov-1", modelName: "gpt-x" },
      });
      expect(invalidatePricingCacheForUser).toHaveBeenCalledWith(USER_B, "prov-1", "gpt-x");
    });
  });

  describe("copy-config (COSTS-03, D-11)", () => {
    test("bulk-replaces pricing in one transaction; cache swept; keys NEVER copied", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.$transaction as jest.Mock).mockImplementation(async (cb) =>
        cb({
          userModelPricing: {
            findMany: jest.fn().mockResolvedValue([
              { providerId: "prov-1", modelName: "gpt-x", inputCostPerToken: "0.0000050000", outputCostPerToken: "0.0000150000", currency: "EUR" },
            ]),
            deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
            createMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
        }),
      );
      const res = await request(app)
        .post(`/api/users/${USER_B}/pricing/copy`)
        .set("x-test-user", USER_A)
        .send({ sourceUserId: USER_A, targetUserId: USER_B });
      expect(res.status).toBe(200);
      expect(res.body.copied).toBe(1);
      expect(invalidatePricingCacheForUserAll).toHaveBeenCalledWith(USER_B);
      expect(logEvent).toHaveBeenCalledWith("user", USER_B, "user.modelPricing.copied", USER_A, expect.objectContaining({ sourceUserId: USER_A }));
      // keys are NEVER copied (D-11)
      expect(prisma.userProviderKey.deleteMany).not.toHaveBeenCalled();
    });

    test("cross-scope SOURCE or TARGET → 404", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockImplementation((args: { where: { sponsorId: string; subUserId: string } }) =>
        Promise.resolve(args.where.subUserId === USER_B ? { id: "link-1" } : null),
      );
      const res = await request(app)
        .post(`/api/users/${USER_B}/pricing/copy`)
        .set("x-test-user", USER_A)
        .send({ sourceUserId: USER_C, targetUserId: USER_B }); // source NOT in scope
      expect(res.status).toBe(404);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("enablement routes (CLOUD-02, quick 7) — admin or sponsor-of-target", () => {
    test("sponsor PUT cloud-model-mode on OWN sub-user → 200 + update", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: USER_B });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      const res = await request(app)
        .put(`/api/users/${USER_B}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .send({ mode: "custom" });
      expect(res.status).toBe(200);
      expect(prisma.userSponsorship.findFirst).toHaveBeenCalledWith({
        where: { sponsorId: USER_A, subUserId: USER_B, deletedAt: null },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: USER_B }, data: { cloudModelMode: "custom" } });
      expect(logEvent).toHaveBeenCalledWith("user", USER_B, "user.cloudModelMode.updated", USER_A, { mode: "custom", actorIsAdmin: false });
    });

    test("PUT cloud-model-mode by admin → 200 (unchanged admin arm) + audit", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: USER_B });
      const res = await request(app)
        .put(`/api/users/${USER_B}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "1")
        .send({ mode: "custom" });
      expect(res.status).toBe(200);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: USER_B }, data: { cloudModelMode: "custom" } });
      expect(logEvent).toHaveBeenCalledWith("user", USER_B, "user.cloudModelMode.updated", USER_A, { mode: "custom", actorIsAdmin: true });
    });

    test("PUT cloud-model-mode cross-scope (non-sponsor, non-admin) → 404 scoped-miss, never 403", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .put(`/api/users/${USER_C}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0") // non-admin; the middleware mock passes everyone — scope does the work
        .send({ mode: "custom" });
      expect(res.status).toBe(404);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("PUT cloud-model-mode on SELF → 404 (self-service refused, D-09 idiom)", async () => {
      const res = await request(app)
        .put(`/api/users/${USER_A}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0")
        .send({ mode: "custom" });
      expect(res.status).toBe(404);
      expect(prisma.userSponsorship.findFirst).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("PUT cloud-model-mode nonexistent target → 404 (admin arm)", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .put(`/api/users/${USER_C}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "1")
        .send({ mode: "all" });
      expect(res.status).toBe(404);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("sponsor PUT model-access (grant) on OWN sub-user → 200 + upsert on target", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ id: PROV_1 });
      const res = await request(app)
        .put(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A)
        .send({ providerId: PROV_1, modelName: "gpt-x" });
      expect(res.status).toBe(200);
      expect(prisma.userModelAccess.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId_providerId_modelName: { userId: USER_B, providerId: PROV_1, modelName: "gpt-x" } },
        }),
      );
      expect(logEvent).toHaveBeenCalledWith("user", USER_B, "user.modelAccess.granted", USER_A, expect.objectContaining({ actorIsAdmin: false }));
    });

    test("sponsor PUT model-access on unknown PROVIDER → 404 provider (after scope pass)", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .put(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A)
        .send({ providerId: PROV_MISSING, modelName: "gpt-x" });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Provider not found");
      expect(prisma.userModelAccess.upsert).not.toHaveBeenCalled();
    });

    test("sponsor PUT model-access cross-scope → 404 BEFORE the provider probe (no exist-enumeration)", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .put(`/api/users/${USER_C}/model-access`)
        .set("x-test-user", USER_A)
        .send({ providerId: PROV_1, modelName: "gpt-x" });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe("User not found");
      expect(prisma.provider.findUnique).not.toHaveBeenCalled();
      expect(prisma.userModelAccess.upsert).not.toHaveBeenCalled();
    });

    test("sponsor DELETE model-access (revoke) on OWN sub-user → 200", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      const res = await request(app)
        .delete(`/api/users/${USER_B}/model-access?providerId=${PROV_1}&modelName=${encodeURIComponent("gpt-x")}`)
        .set("x-test-user", USER_A);
      expect(res.status).toBe(200);
      expect(prisma.userModelAccess.deleteMany).toHaveBeenCalledWith({
        where: { userId: USER_B, providerId: PROV_1, modelName: "gpt-x" },
      });
      expect(logEvent).toHaveBeenCalledWith("user", USER_B, "user.modelAccess.revoked", USER_A, expect.objectContaining({ actorIsAdmin: false }));
    });

    test("sponsor DELETE model-access cross-scope → 404", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .delete(`/api/users/${USER_C}/model-access?providerId=${PROV_1}&modelName=gpt-x`)
        .set("x-test-user", USER_A);
      expect(res.status).toBe(404);
      expect(prisma.userModelAccess.deleteMany).not.toHaveBeenCalled();
    });

    test("sponsor GET model-access on OWN sub-user → 200 (mode + rows)", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({ cloudModelMode: "custom" });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.userModelAccess.findMany as jest.Mock).mockResolvedValue([{ providerId: PROV_1, modelName: "gpt-x" }]);
      const res = await request(app)
        .get(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ mode: "custom", rows: [{ providerId: PROV_1, modelName: "gpt-x" }] });
    });

    test("GET model-access cross-scope → 404 (same sponsor-scope as the writes)", async () => {
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue(null);
      const res = await request(app)
        .get(`/api/users/${USER_C}/model-access`)
        .set("x-test-user", USER_A);
      expect(res.status).toBe(404);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    test("GET model-access on SELF by a non-admin → 404 (self-service refused)", async () => {
      const res = await request(app)
        .get(`/api/users/${USER_A}/model-access`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0");
      expect(res.status).toBe(404);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });
  });

  // quick-7 follow-up (surface lattice D-09): the sponsor's WRITES are
  // ceilinged ⊆ its own visible surface — grants outside → 403 BEFORE the
  // provider probe (no exists-enumeration of foreign surfaces); mode "all"
  // refused to a bounded sponsor; revocations/mode-custom never blocked;
  // admins terminal (no ceiling, own-surface irrelevant).
  describe("enablement surface lattice (quick 7 follow-up) — sponsor writes ⊆ own surface", () => {
    /** Actor + target reads keyed on where.id (the routes do 2 findUnique). */
    const mockUsers = (opts: { sponsorMode?: string | null; targetExists?: boolean }) => {
      (prisma.user.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) => {
        if (where.id === USER_A) return { id: USER_A, cloudModelMode: opts.sponsorMode ?? null };
        if (where.id === USER_B && opts.targetExists !== false) return { id: USER_B };
        return null;
      });
    };

    test("sponsor (custom-mode) grant WITHIN its own allowlist → 200", async () => {
      mockUsers({ sponsorMode: "custom", targetExists: true });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.userModelAccess.findMany as jest.Mock).mockResolvedValue([
        { providerId: PROV_1, modelName: "gpt-x" },
      ]);
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ id: PROV_1 });
      const res = await request(app)
        .put(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0")
        .send({ providerId: PROV_1, modelName: "gpt-x" });
      expect(res.status).toBe(200);
      expect(prisma.userModelAccess.upsert).toHaveBeenCalled();
    });

    test("sponsor (custom-mode) grant OUTSIDE its own allowlist → 403 BEFORE the provider probe (no exists-enumeration)", async () => {
      mockUsers({ sponsorMode: "custom", targetExists: true });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.userModelAccess.findMany as jest.Mock).mockResolvedValue([]); // empty surface
      const res = await request(app)
        .put(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0")
        .send({ providerId: PROV_1, modelName: "gpt-x" });
      expect(res.status).toBe(403);
      expect(res.body.error).toContain("own visible surface");
      expect(prisma.provider.findUnique).not.toHaveBeenCalled();
      expect(prisma.userModelAccess.upsert).not.toHaveBeenCalled();
      expect(logEvent).not.toHaveBeenCalled();
    });

    test("sponsor (all-mode) grant → 200, the allowlist read never runs (context short-circuit)", async () => {
      mockUsers({ sponsorMode: "all", targetExists: true });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ id: PROV_1 });
      (prisma.userModelAccess.findMany as jest.Mock).mockResolvedValue([]);
      const res = await request(app)
        .put(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0")
        .send({ providerId: PROV_1, modelName: "anything" });
      expect(res.status).toBe(200);
      expect(prisma.userModelAccess.findMany).not.toHaveBeenCalled();
    });

    test("sponsor (custom-mode) PUT cloud-model-mode 'all' → 403 (cannot hand out an unbounded surface)", async () => {
      mockUsers({ sponsorMode: "custom", targetExists: true });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      const res = await request(app)
        .put(`/api/users/${USER_B}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0")
        .send({ mode: "all" });
      expect(res.status).toBe(403);
      expect(res.body.error).toContain("unbounded");
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    test("sponsor (custom-mode) PUT cloud-model-mode 'custom' → 200 (shapable, rows are surface-checked at grant time)", async () => {
      mockUsers({ sponsorMode: "custom", targetExists: true });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      const res = await request(app)
        .put(`/api/users/${USER_B}/cloud-model-mode`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0")
        .send({ mode: "custom" });
      expect(res.status).toBe(200);
      expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: USER_B }, data: { cloudModelMode: "custom" } });
    });

    test("sponsor (custom-mode) DELETE model-access outside its surface → 200 (revocation is never ceilinged)", async () => {
      mockUsers({ sponsorMode: "custom", targetExists: true });
      (prisma.userSponsorship.findFirst as jest.Mock).mockResolvedValue({ id: "link-1" });
      (prisma.userModelAccess.findMany as jest.Mock).mockResolvedValue([]);
      const res = await request(app)
        .delete(`/api/users/${USER_B}/model-access`)
        .query({ providerId: PROV_1, modelName: "never-granted" })
        .set("x-test-user", USER_A)
        .set("x-test-admin", "0");
      expect(res.status).toBe(200);
      expect(prisma.userModelAccess.deleteMany).toHaveBeenCalled();
    });

    test("admin with a custom OWN surface still grants anything — terminal authority (no ceiling, no surface read)", async () => {
      mockUsers({ sponsorMode: "custom", targetExists: true });
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ id: PROV_1 });
      const res = await request(app)
        .put(`/api/users/${USER_B}/model-access`)
        .set("x-test-user", USER_A)
        .set("x-test-admin", "1")
        .send({ providerId: PROV_1, modelName: "anything" });
      expect(res.status).toBe(200);
      // the admin arm reads NO user row (no surface read, no target read —
      // the grant route never touches prisma.user; scope + surface are
      // admin-short-circuited) and never reads the allowlist.
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.userModelAccess.findMany).not.toHaveBeenCalled();
    });
  });

  describe("own-key routes (COSTS-01) — strictly self-service", () => {
    test("PUT /api/me/provider-keys/:providerId saves the CALLER's key with masked-only response", async () => {
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ id: "prov-1" });
      const res = await request(app)
        .put("/api/me/provider-keys/prov-1")
        .set("x-test-user", USER_A)
        .send({ apiKey: "sk-live-secret" });
      expect(res.status).toBe(200);
      expect(res.body.maskedKey).toBe("masked:cret");
      expect(res.body.maskedKey).not.toContain("sk-live-secret");
      expect(prisma.userProviderKey.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId_providerId: { userId: USER_A, providerId: "prov-1" } },
        }),
      );
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain("sk-live-secret");
    });

    test("the own-key family has NO target-userId parameter (structural self-service)", async () => {
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ id: "prov-1" });
      const res = await request(app)
        .put("/api/me/provider-keys/prov-1")
        .set("x-test-user", USER_A)
        .send({ apiKey: "sk-12345678" });
      expect(res.status).toBe(200);
      // upsert keys on the AUTHENTICATED user, never a client-supplied target
      expect(prisma.userProviderKey.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId_providerId: { userId: USER_A, providerId: "prov-1" } },
        }),
      );
    });

    test("POST verify returns a structured probe result — never key material", async () => {
      (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ type: "openai", baseUrl: "https://api.openai.com" });
      (prisma.userProviderKey.findUnique as jest.Mock).mockResolvedValue({ apiKeyEncrypted: "encrypted:sk-abc" });
      (probeProviderKey as jest.Mock).mockResolvedValue({ verified: true });
      const res = await request(app)
        .post("/api/me/provider-keys/prov-1/verify")
        .set("x-test-user", USER_A);
      expect(res.status).toBe(200);
      expect(res.body.verified).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain("sk-");
    });
  });
});