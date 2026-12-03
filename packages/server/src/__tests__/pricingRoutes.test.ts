// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 203 (MCC-01, 203-02 Task 2) — pricing route trio battery.
 *
 * PUT/GET/RESET /:providerId/models/:modelId/pricing — provider:write/read
 * gated, Zod-validated, cache-invalidating, audit-logged (T-203-03).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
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

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

import "./helpers/setupEnv";

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = "u-admin";
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (req: any, _res: any, next: any) => {
    req.organizationId = "org-default";
    next();
  },
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: () => (_req: any, _res: any, next: any) => next(),
}));

// Phase 219 section gate: the default is pass-through; the gate test below
// makes it answer the real 403 shape. The route imports ONLY
// assertSectionModify from this module.
const mockSectionGate = jest.fn();
jest.mock("../services/visibilityService", () => ({
  assertSectionModify: (section: string) => (req: any, res: any, next: any) =>
    mockSectionGate(section, req, res, next),
}));

jest.mock("../services/modelPricingService", () => ({
  getModelPricing: jest.fn(),
  calculateCost: jest.fn(),
  invalidatePricingCache: jest.fn(),
  invalidatePricingCacheAll: jest.fn(),
}));

import express from "express";
import request from "supertest";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";
import { invalidatePricingCache } from "../services/modelPricingService";
import providersRoutes from "../routes/providers";

const mockGetPricing = require("../services/modelPricingService").getModelPricing as jest.Mock;
const mockInvalidate = invalidatePricingCache as jest.Mock;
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
  name: "gpt-x",
  inputCostPerToken: null,
  outputCostPerToken: null,
  currency: null,
  lastCostUpdated: null,
  lastCostUpdatedBy: null,
};

beforeEach(() => {
  mockGetPricing.mockReset();
  mockInvalidate.mockReset();
  mockLogEvent.mockReset();
  mockSectionGate.mockReset();
  // Default: the section gate passes (the happy-path battery exercises the
  // handler, not the gate). The dedicated gate test re-arms it.
  mockSectionGate.mockImplementation((_section: string, _req: any, _res: any, next: any) =>
    next(),
  );
  (prisma.providerModel.findUnique as jest.Mock).mockReset();
  (prisma.providerModel.update as jest.Mock).mockReset();
  (prisma.provider.findUnique as jest.Mock).mockReset();
  (prisma.provider.findFirst as jest.Mock).mockReset();
  // The parent provider is visible to the caller's tenant by default; the
  // scoping test below makes the scoped read answer null.
  (prisma.provider.findFirst as jest.Mock).mockResolvedValue({ id: "prov-1" });
});

describe("PUT /:providerId/models/:modelId/pricing (MCC-01, D3/D6)", () => {
  it("valid body → updates rates + stamps audit columns + invalidates cache + audits", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      inputCostPerToken: "0.0000015",
      outputCostPerToken: "0.000006",
      currency: "USD",
      lastCostUpdated: new Date(),
      lastCostUpdatedBy: "u-admin",
    });
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      inputCostPerToken: "0.0000015",
      outputCostPerToken: "0.000006",
      currency: "USD",
      lastCostUpdated: new Date(),
      lastCostUpdatedBy: "u-admin",
    });

    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ inputCostPerToken: 0.0000015, outputCostPerToken: 0.000006, currency: "USD" });

    expect(res.status).toBe(200);
    expect(res.body.currency).toBe("USD");
    expect(mockInvalidate).toHaveBeenCalledWith("prov-1", "gpt-x");
    expect(mockLogEvent).toHaveBeenCalledWith(
      "provider", "prov-1", "model.cost.updated", expect.anything(),
      expect.objectContaining({ modelId: "model-1" }),
    );
  });

  it("invalid body (negative) → 400 {error, details} (E2)", async () => {
    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ inputCostPerToken: -1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it("unknown model → 404", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(null);
    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ inputCostPerToken: 0.0000015 });
    expect(res.status).toBe(404);
  });
});

describe("GET /:providerId/models/:modelId/pricing", () => {
  it("returns the current pricing surface (JSON-safe)", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      inputCostPerToken: "0.0000015",
      outputCostPerToken: "0.000006",
      currency: "USD",
      lastCostUpdated: new Date("2026-09-24T10:00:00Z"),
      lastCostUpdatedBy: "u-admin",
    });
    const res = await request(pricingApp()).get("/api/providers/prov-1/models/model-1/pricing");
    expect(res.status).toBe(200);
    expect(res.body.inputCostPerToken).toBe(0.0000015);
    expect(res.body.currency).toBe("USD");
  });

  it("GET su una riga legacy senza prezzi risponde 0/USD", async () => {
    // quick 261116-ojl: under the default-0 policy a row whose columns are
    // still null (legacy, pre-backfill) reads as 0 / 0 / USD, never null.
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);

    const res = await request(pricingApp()).get("/api/providers/prov-1/models/model-1/pricing");

    expect(res.status).toBe(200);
    expect(res.body.inputCostPerToken).toBe(0);
    expect(res.body.outputCostPerToken).toBe(0);
    expect(res.body.currency).toBe("USD");
  });
});

describe("PUT /:providerId/models/:modelId/pricing — default 0 (quick 261116-ojl)", () => {
  it("PUT con i campi omessi scrive il default 0/USD e lo restituisce come 0", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);
    // Plain numeric zeros on purpose: they are falsy, so the retired
    // `updated.x ? … : null` ternary would answer null and this case is
    // genuinely red before the null-safe `!= null` read.
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      currency: "USD",
    });

    const res = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.inputCostPerToken).toBe(0);
    expect(res.body.outputCostPerToken).toBe(0);
    expect(res.body.currency).toBe("USD");
    expect(prisma.providerModel.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          inputCostPerToken: 0,
          outputCostPerToken: 0,
          currency: "USD",
        }),
      }),
    );
  });
});

describe("POST /:providerId/models/:modelId/pricing/reset (E3 idempotent)", () => {
  it("reset restores the default 0/USD -> invalidate + audit", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);
    (prisma.providerModel.update as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      currency: "USD",
    });
    const res = await request(pricingApp())
      .post("/api/providers/prov-1/models/model-1/pricing/reset");
    expect(res.status).toBe(200);
    expect(mockInvalidate).toHaveBeenCalled();
    expect(mockLogEvent).toHaveBeenCalled();
    expect(prisma.providerModel.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          inputCostPerToken: 0,
          outputCostPerToken: 0,
          currency: "USD",
        }),
      }),
    );
  });

  it("reset su un prezzo gia 0 -> 200 (idempotente)", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue({
      ...MODEL_ROW,
      inputCostPerToken: null,
      outputCostPerToken: null,
    });
    (prisma.providerModel.update as jest.Mock).mockResolvedValue(MODEL_ROW);
    const res = await request(pricingApp())
      .post("/api/providers/prov-1/models/model-1/pricing/reset");
    expect(res.status).toBe(200);
  });
});

describe("tenant scoping via the parent provider (T-185-10 404-hide)", () => {
  it("a provider outside the caller's tenant → 404 on PUT/GET/reset and no update", async () => {
    // The tenant extension AND-merges organizationId into findFirst reads, so
    // a null answer means the provider is not visible to this caller.
    (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue(MODEL_ROW);

    const put = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ inputCostPerToken: 0.0000015 });
    expect(put.status).toBe(404);
    expect(put.body).toEqual({ error: "Model not found" });

    const get = await request(pricingApp()).get(
      "/api/providers/prov-1/models/model-1/pricing",
    );
    expect(get.status).toBe(404);
    expect(get.body).toEqual({ error: "Model not found" });

    const reset = await request(pricingApp()).post(
      "/api/providers/prov-1/models/model-1/pricing/reset",
    );
    expect(reset.status).toBe(404);
    expect(reset.body).toEqual({ error: "Model not found" });

    // The scoped parent read short-circuits: the model row is never read and
    // the write never happens.
    expect(prisma.providerModel.findUnique).not.toHaveBeenCalled();
    expect(prisma.providerModel.update).not.toHaveBeenCalled();
  });
});

describe("assertSectionModify (llm)", () => {
  it("a denied section gate → 403 { error, section } on PUT and reset, handler never ran", async () => {
    mockSectionGate.mockImplementation((_section: string, _req: any, res: any) => {
      res.status(403).json({ error: "Section modify denied", section: "llm" });
    });

    const put = await request(pricingApp())
      .put("/api/providers/prov-1/models/model-1/pricing")
      .send({ inputCostPerToken: 0.0000015 });
    expect(put.status).toBe(403);
    expect(put.body).toEqual({ error: "Section modify denied", section: "llm" });

    const reset = await request(pricingApp()).post(
      "/api/providers/prov-1/models/model-1/pricing/reset",
    );
    expect(reset.status).toBe(403);
    expect(reset.body).toEqual({ error: "Section modify denied", section: "llm" });

    expect(mockSectionGate).toHaveBeenCalledWith(
      "llm",
      expect.anything(),
      expect.anything(),
      expect.any(Function),
    );
    expect(prisma.providerModel.findUnique).not.toHaveBeenCalled();
    expect(prisma.providerModel.update).not.toHaveBeenCalled();
  });
});