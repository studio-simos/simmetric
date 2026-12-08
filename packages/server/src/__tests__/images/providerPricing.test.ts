// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-01, D-03, T-263-18) — per-image pricing round-trip.
 *
 * The image price must survive a token-only edit (a zeroed price would make
 * generation free), GET must return the stored value with the same
 * no-configured-price-means-zero rule as tokens, and reset must write 0.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./../helpers/mockPrisma");
  const { prisma } = createMockPrisma();
  (prisma as any).providerModel = {
    ...(prisma as any).providerModel,
    findUnique: jest.fn(),
    update: jest.fn(),
  };
  (prisma as any).provider = {
    ...(prisma as any).provider,
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  };
  return { __esModule: true, default: prisma };
});

jest.mock("../../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

import "./../helpers/setupEnv";

jest.mock("../../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = "u-admin";
    next();
  },
}));

jest.mock("../../middleware/tenantContext", () => ({
  tenantContextMiddleware: (req: any, _res: any, next: any) => {
    req.organizationId = "org-default";
    next();
  },
}));

jest.mock("../../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock("../../services/visibilityService", () => ({
  assertSectionModify: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock("../../services/modelPricingService", () => ({
  getModelPricing: jest.fn(),
  calculateCost: jest.fn(),
  invalidatePricingCache: jest.fn(),
  invalidatePricingCacheAll: jest.fn(),
}));

import express from "express";
import request from "supertest";
import prisma from "../../utils/prisma";
import { logEvent } from "../../services/eventLogService";
import providersRoutes from "../../routes/providers";

const mockLogEvent = logEvent as jest.Mock;

function pricingApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/providers", providersRoutes);
  return app;
}

const MODEL_ROW = {
  id: "model-1",
  providerId: "prov-1",
  name: "sd-model",
  inputCostPerToken: null,
  outputCostPerToken: null,
  pricePerImage: null,
  currency: null,
  lastCostUpdated: null,
  lastCostUpdatedBy: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.provider.findFirst as jest.Mock).mockResolvedValue({ id: "prov-1" });
  (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);
});

describe("PUT pricing — pricePerImage persistence (D-03)", () => {
  it("persists a supplied per-image price and returns it", async () => {
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      pricePerImage: "0.0150000000",
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      currency: "USD",
    });

    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ pricePerImage: 0.015 });

    expect(res.status).toBe(200);
    expect(res.body.pricePerImage).toBe(0.015);
    const data = (prisma.providerModel.update as jest.Mock).mock.calls[0][0].data;
    expect(data.pricePerImage).toBe(0.015);
    expect(mockLogEvent).toHaveBeenCalledWith(
      "provider",
      "prov-1",
      "model.cost.updated",
      expect.anything(),
      expect.objectContaining({ pricePerImage: 0.015 }),
    );
  });

  it("a token-only edit does NOT touch the stored per-image price", async () => {
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      pricePerImage: "0.0150000000",
      inputCostPerToken: "0.0000015",
      outputCostPerToken: 0,
      currency: "USD",
    });

    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ inputCostPerToken: 0.0000015 });

    expect(res.status).toBe(200);
    const data = (prisma.providerModel.update as jest.Mock).mock.calls[0][0].data;
    // Absence — not `undefined` or 0 — is what leaves the column untouched.
    expect(data).not.toHaveProperty("pricePerImage");
    const auditPayload = mockLogEvent.mock.calls[0][4];
    expect(auditPayload).not.toHaveProperty("pricePerImage");
    // The GET still reports the image price that was never overwritten.
    expect(res.body.pricePerImage).toBe(0.015);
  });

  it("rejects a negative per-image price with 400", async () => {
    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ pricePerImage: -0.01 });
    expect(res.status).toBe(400);
    expect(prisma.providerModel.update).not.toHaveBeenCalled();
  });
});

describe("GET pricing — pricePerImage read rule", () => {
  it("returns the stored per-image value", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      pricePerImage: "0.0150000000",
      currency: "USD",
    });

    const res = await request(pricingApp()).get(
      "/api/providers/prov-1/models/model-1/pricing",
    );

    expect(res.status).toBe(200);
    expect(res.body.pricePerImage).toBe(0.015);
  });

  it("reports 0 for an unset per-image price (no NULL-N/A)", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);

    const res = await request(pricingApp()).get(
      "/api/providers/prov-1/models/model-1/pricing",
    );

    expect(res.status).toBe(200);
    expect(res.body.pricePerImage).toBe(0);
  });
});

describe("POST pricing/reset — pricePerImage returns to 0", () => {
  it("writes pricePerImage 0 alongside the token defaults", async () => {
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      pricePerImage: 0,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      currency: "USD",
    });

    const res = await request(pricingApp()).post(
      "/api/providers/prov-1/models/model-1/pricing/reset",
    );

    expect(res.status).toBe(200);
    expect(prisma.providerModel.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pricePerImage: 0 }),
      }),
    );
  });
});
