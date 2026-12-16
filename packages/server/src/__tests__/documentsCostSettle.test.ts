// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The collector terminal callback's
 * ledger arm, end-to-end through the REAL `costQuotaService`:
 *
 *  - a `completed` callback with usage and NO pending hold still writes ONE
 *    priced `WorkspaceTokenUsage` row (the durable `uploadDraft` attribution
 *    supplies the owner);
 *  - the settle carries the declared `holdKind` for both walls;
 *  - a RETRIED terminal callback is idempotent: the conditional `document`
 *    transition (`updateMany` → `count`) is the only guard, so one row and at
 *    most one settle survive and the retry still answers 200 with the
 *    re-read document;
 *  - a cancelled row suppresses the terminal arm (200, unchanged, no row);
 *  - no hold + no attribution ⇒ no row, still 200.
 *
 * Harness mutates documentStatusDraftGuard.test.ts (prisma/env/settings mocks)
 * and quotaRoutes.test.ts (the seam is a spy). `costQuotaService` is left REAL
 * so the ledger row is written by production code, exactly like the route.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: unknown) => where,
  };
});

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

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(async () => ({ value: "" })),
}));
jest.mock("../services/ftsService", () => ({
  initPostgreSQLFTS: jest.fn(),
  MULTI_CONFIG_TSVECTOR: "to_tsvector('english', t)",
}));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/ragOcrService", () => ({
  extractTextFromPdf: jest.fn(),
  extractTextFromImage: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

jest.mock("../services/modelPricingService", () => {
  const actual = jest.requireActual<typeof import("../services/modelPricingService")>("../services/modelPricingService");
  return {
    ...actual,
    getModelPricingForUser: jest.fn(),
  };
});

jest.mock("../services/billedCostStamperRegistry", () => ({
  // The resolver is SYNCHRONOUS and returns the stamping function; the stamp
  // itself is async (production does `await resolve...()(totalCost)`).
  resolveBilledCostStamper: jest.fn(() => async (totalCost: unknown) => ({ billedCost: totalCost })),
}));

// The seam is a spy; `costQuotaService` stays REAL (the settle helpers are the
// production code under test). `hasCostEnforcementProvider` true routes
// `findPendingHoldByDocumentId` through the enforcement double.
jest.mock("../services/costEnforcementSeam", () => ({
  resolveCostEnforcement: jest.fn(),
  hasCostEnforcementProvider: jest.fn(() => true),
  isCostEnforcementExpected: jest.fn(() => false),
  getCostEnforcementPosture: jest.fn(() => ({
    mode: "provider",
    providerPresent: true,
    missingMembers: [],
    warningLatched: false,
  })),
}));

import request from "supertest";
import express from "express";
import { Prisma } from "@prisma/client";
import documentsRouter from "../routes/documents";
import prisma from "../utils/prisma";
import { getModelPricingForUser } from "../services/modelPricingService";
import { resolveCostEnforcement } from "../services/costEnforcementSeam";

const COLLECTOR_SECRET = "test-collector-secret-for-unit-tests";

const app = express();
app.use(express.json());
app.use("/api/documents", documentsRouter);

interface Enforcement {
  findPendingHoldByDocumentId: jest.Mock;
  settleCostHold: jest.Mock;
}

const enforcement: Enforcement = {
  findPendingHoldByDocumentId: jest.fn(async () => null),
  settleCostHold: jest.fn(async () => undefined),
};

const mockedPrisma = prisma as unknown as {
  document: { findUnique: jest.Mock; updateMany: jest.Mock; update: jest.Mock };
  uploadDraft: { findFirst: jest.Mock };
  workspaceTokenUsage: { create: jest.Mock };
};

const docFixture = (overrides: Record<string, unknown> = {}) => ({
  id: "doc-1",
  workspaceId: "ws-1",
  organizationId: "org-1",
  storageKey: null,
  filePath: null,
  status: "completed",
  chunkCount: 3,
  ...overrides,
});

const PRICING = {
  inputCostPerToken: new Prisma.Decimal("0.000001"),
  outputCostPerToken: new Prisma.Decimal(0),
  currency: "USD",
};

function callback(body: Record<string, unknown>) {
  return request(app)
    .put("/api/documents/doc-1/status")
    .set("x-collector-secret", COLLECTOR_SECRET)
    .send(body);
}

const USAGE = { promptTokens: 100, model: "text-embedding-3-small", providerId: "openai" };

describe("PUT /api/documents/:id/status — terminal ledger settle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    enforcement.findPendingHoldByDocumentId.mockResolvedValue(null);
    enforcement.settleCostHold.mockResolvedValue(undefined);
    (resolveCostEnforcement as jest.Mock).mockReturnValue(enforcement);
    (getModelPricingForUser as jest.Mock).mockResolvedValue(PRICING);
    mockedPrisma.document.updateMany.mockResolvedValue({ count: 1 });
    mockedPrisma.document.findUnique.mockResolvedValue(docFixture());
    mockedPrisma.uploadDraft.findFirst.mockResolvedValue(null);
    mockedPrisma.workspaceTokenUsage.create.mockResolvedValue({});
  });

  it("Test 1: completed + usage, NO hold, attribution u1 → ONE priced row, no seam settle", async () => {
    mockedPrisma.uploadDraft.findFirst.mockResolvedValue({ uploadedBy: "u1" });

    const res = await callback({ status: "completed", usage: USAGE });

    expect(res.status).toBe(200);
    expect(mockedPrisma.uploadDraft.findFirst).toHaveBeenCalledWith({
      where: { ragJobId: "doc-1" },
      select: { uploadedBy: true },
    });
    expect(mockedPrisma.workspaceTokenUsage.create).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.workspaceTokenUsage.create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        organizationId: "org-1",
        userId: "u1",
        workspaceId: "ws-1",
        model: "text-embedding-3-small",
        promptTokens: 100,
        totalTokens: 100,
      }),
    );
    // Empty hold id: nothing to settle through the seam.
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("Test 2: a cost hold passes holdKind \"cost\" and the token wall \"tokens\"", async () => {
    enforcement.findPendingHoldByDocumentId.mockResolvedValue({
      id: "hold-cost",
      tokenHoldId: "hold-tok",
      userId: "u1",
    });

    const res = await callback({ status: "completed", usage: USAGE });

    expect(res.status).toBe(200);
    expect(enforcement.settleCostHold).toHaveBeenCalledWith(
      "hold-cost",
      expect.any(Number),
      expect.objectContaining({ holdKind: "cost" }),
    );
    expect(enforcement.settleCostHold).toHaveBeenCalledWith(
      "hold-tok",
      null,
      expect.objectContaining({ holdKind: "tokens" })
    );
  });

  it("Test 2b (MONEY-07): a terminal callback with a valid UUID dispatchId passes it to findPendingHoldByDocumentId", async () => {
    const dispatchId = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
    mockedPrisma.uploadDraft.findFirst.mockResolvedValue({ uploadedBy: "u1" });

    const res = await callback({ status: "completed", usage: USAGE, dispatchId });

    expect(res.status).toBe(200);
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledTimes(1);
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledWith("doc-1", dispatchId);
    expect(enforcement.findPendingHoldByDocumentId.mock.calls[0]).toHaveLength(2);
  });

  it("Test 2c (MONEY-07): a terminal callback without dispatchId calls findPendingHoldByDocumentId with one argument", async () => {
    mockedPrisma.uploadDraft.findFirst.mockResolvedValue({ uploadedBy: "u1" });

    const res = await callback({ status: "completed", usage: USAGE });

    expect(res.status).toBe(200);
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledTimes(1);
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledWith("doc-1");
    expect(enforcement.findPendingHoldByDocumentId.mock.calls[0]).toHaveLength(1);
  });

  it("Test 3: a RETRIED terminal callback writes ONE row and one settle; the retry answers 200 with the re-read document", async () => {
    mockedPrisma.uploadDraft.findFirst.mockResolvedValue({ uploadedBy: "u1" });
    mockedPrisma.document.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const first = await callback({ status: "completed", usage: USAGE });
    expect(first.status).toBe(200);
    expect(mockedPrisma.workspaceTokenUsage.create).toHaveBeenCalledTimes(1);

    const retry = await callback({ status: "completed", usage: USAGE });
    expect(retry.status).toBe(200);
    // The losing arm still answers with the FULL re-read row (never a 500).
    expect(retry.body).toEqual(expect.objectContaining({ id: "doc-1", status: "completed" }));
    // No second row, no second settle.
    expect(mockedPrisma.workspaceTokenUsage.create).toHaveBeenCalledTimes(1);
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("Test 4: a terminal callback on an already-cancelled document is suppressed (200, no write)", async () => {
    mockedPrisma.document.findUnique.mockResolvedValue({ id: "doc-1", status: "cancelled" });

    const res = await callback({ status: "completed", usage: USAGE });

    expect(res.status).toBe(200);
    expect(mockedPrisma.document.updateMany).not.toHaveBeenCalled();
    expect(mockedPrisma.workspaceTokenUsage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("Test 5: no attribution and no hold → no row, still 200", async () => {
    mockedPrisma.uploadDraft.findFirst.mockResolvedValue(null);

    const res = await callback({ status: "completed", usage: USAGE });

    expect(res.status).toBe(200);
    expect(mockedPrisma.workspaceTokenUsage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("Test 6 (WR-01): a late progress callback cannot reopen a terminal document", async () => {
    // The terminal guard turns the progress write into a count-0 no-op; the
    // pre-read snapshot is NOT the guard (the write itself is conditional).
    mockedPrisma.document.updateMany.mockResolvedValue({ count: 0 });
    mockedPrisma.document.findUnique.mockResolvedValue(docFixture({ status: "completed" }));

    const res = await callback({ status: "processing", progress: 42 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ id: "doc-1", status: "completed" }));
    expect(mockedPrisma.document.updateMany).toHaveBeenCalledWith({
      where: { id: "doc-1", status: { notIn: ["completed", "failed", "cancelled"] } },
      data: expect.objectContaining({ status: "processing", progress: 42 }),
    });
    // No unconditional write, no ledger row for a progress notify.
    expect(mockedPrisma.document.update).not.toHaveBeenCalled();
    expect(mockedPrisma.workspaceTokenUsage.create).not.toHaveBeenCalled();

    // A following terminal retry (also count 0) is still a no-op.
    mockedPrisma.document.updateMany.mockResolvedValue({ count: 0 });
    const retry = await callback({ status: "completed", usage: USAGE });
    expect(retry.status).toBe(200);
    expect(mockedPrisma.workspaceTokenUsage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });
});
