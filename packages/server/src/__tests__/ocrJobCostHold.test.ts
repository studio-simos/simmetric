// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 20261006-ingest-hold-channels (QT-2) + token-wall (QT-4) — the OCR
 * ingest-wall pins:
 *  - startOcrJob reserves BOTH walls on the job's createdBy (the € estimate =
 *    the fallback rates × conservative per-page input tokens; the token
 *    estimate = the same page-tokens count) via reserveUsageHold and persists
 *    both hold ids in the job's result JSON (no schema change);
 *  - an EXHAUSTED wall flips the job FAILED with a quota message + rethrow;
 *  - unlimited principals reserve NOTHING (no result-JSON churn);
 *  - the terminal arms settle from the persisted holds: complete → the cost
 *    estimate-grade + the token EXACT (the pipeline's reported totalTokens);
 *    fail/cancel → refund (0) both walls.
 *
 * Mock idiom: the costQuotaService factory is SELF-CONTAINED (jest.fn inside
 * the factory — no outer-const references: imports hoist above consts under
 * the SWC emit, so a factory that dereferences outer consts at factory time
 * dies TDZ and jest silently serves the REAL module) — the tests grab the
 * singletons through the mocked module's exports.
 */
jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    ocrJob: {
      findUnique: jest.fn(),
      update: jest.fn(async () => ({})),
      // CompleteOcrJob's conditional transition.
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  },
}));
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../services/eventLogService", () => ({
  __esModule: true,
  logEvent: jest.fn(async () => undefined),
}));
jest.mock("../services/quotaService", () => ({
  __esModule: true,
  QuotaError: class QuotaError extends Error {},
}));
jest.mock("../services/costQuotaService", () => {
  const actual = jest.requireActual("../services/costQuotaService");
  const { Prisma } = require("@prisma/client");
  return {
    __esModule: true,
    ...actual,
    // the QT-4 dual-wall reserve + the QT-2/FT-2 settles = the mocked seams
    reserveUsageHold: jest.fn(),
    settleCostHold: jest.fn(async () => undefined as unknown as void),
    settleOcrRunHold: jest.fn(async () => undefined as unknown as void),
    getFallbackRatesCents: jest.fn(async () => ({
      // 5€/1M input + 15€/1M output (the DEFAULT_FALLBACK constants' values)
      inputCentsPerMillion: new Prisma.Decimal(500),
      outputCentsPerMillion: new Prisma.Decimal(1500),
    })),
  };
});

import prisma from "../utils/prisma";
import { startOcrJob, completeOcrJob, failOcrJob, cancelOcrJob } from "../services/ocrJobService";
import { QuotaError } from "../services/quotaService";
import { reserveUsageHold, settleCostHold, settleOcrRunHold } from "../services/costQuotaService";

const mockReserveUsageHold = reserveUsageHold as jest.Mock;
const mockSettleCostHold = settleCostHold as jest.Mock;
const mockSettleOcrRunHold = settleOcrRunHold as jest.Mock;

const JOB_ID = "6c9c5e4d-1b2a-4c3d-8e9f-0a1b2c3d4e5f";
const USER_A = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

describe("OCR ingest wall (QT-2/QT-4)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.ocrJob.update as jest.Mock).mockResolvedValue({});
    (prisma.ocrJob.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  });

  it("startOcrJob with a bounded principal → the DUAL reserve + both hold ids persisted in the result JSON", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({ createdBy: USER_A, result: { sourceUrl: "x" } });
    mockReserveUsageHold.mockResolvedValue({ costHoldId: "hold-1", tokenHoldId: "hold-tok", estimateCents: 12 });

    await startOcrJob(JOB_ID, 12);

    // QT-4: the reserve carries BOTH estimates — 12 pages × 2000 input tokens
    // = 24000 tokens × 5€/1M = 12 cents (the SAME wall input, both meters)
    expect(mockReserveUsageHold).toHaveBeenCalledWith(USER_A, { estimateCents: 12, estimateTokens: 24000 });
    const updateArg = (prisma.ocrJob.update as jest.Mock).mock.calls[0][0];
    expect(updateArg.data.status).toBe("PROCESSING");
    expect((updateArg.data.result as Record<string, unknown>).costHoldId).toBe("hold-1");
    expect((updateArg.data.result as Record<string, unknown>).tokenHoldId).toBe("hold-tok");
    expect((updateArg.data.result as Record<string, unknown>).sourceUrl).toBe("x"); // prior JSON preserved
    expect(mockSettleCostHold).not.toHaveBeenCalled();
  });

  it("startOcrJob on an EXHAUSTED budget → the job flips FAILED with a quota message + QuotaError rethrow", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({ createdBy: USER_A, result: null });
    mockReserveUsageHold.mockRejectedValue(new QuotaError(409, { error: "Cost quota reached", quota: "cost" }));

    await expect(startOcrJob(JOB_ID, 12)).rejects.toBeInstanceOf(QuotaError);
    expect((prisma.ocrJob.update as jest.Mock).mock.calls[0][0].data.status).toBe("FAILED");
    expect((prisma.ocrJob.update as jest.Mock).mock.calls[0][0].data.error).toContain("Cost quota");
    // no PROCESSING write ever lands
    expect((prisma.ocrJob.update as jest.Mock).mock.calls[0][0].data.status).not.toBe("PROCESSING");
  });

  it("startOcrJob for an UNLIMITED principal → the reserve NOOP, NO result-JSON merge", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({ createdBy: USER_A, result: null });
    mockReserveUsageHold.mockResolvedValue({ costHoldId: "", tokenHoldId: "", estimateCents: 0 });

    await startOcrJob(JOB_ID, 5);

    const updateArg = (prisma.ocrJob.update as jest.Mock).mock.calls[0][0];
    expect(updateArg.data.status).toBe("PROCESSING");
    expect(updateArg.data.result).toBeUndefined(); // no empty-JSON churn
  });

  it("completeOcrJob settles through the LEDGER: the usage row arm reads createdBy/model/splits (FT-2)", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({
      createdBy: USER_A,
      modelName: "glm-ocr:latest",
      result: { costHoldId: "hold-1", tokenHoldId: "hold-tok", promptTokens: 8000, completionTokens: 7000, workspacetId: undefined, workspaceId: "ws-111", totalTokens: 99000 },
    });

    await completeOcrJob(JOB_ID, { totalPages: 12, totalTokens: 99000, promptTokens: 8000, completionTokens: 7000, model: "glm-ocr:latest" });

    expect(mockSettleOcrRunHold).toHaveBeenCalledWith(
      "hold-1",
      "hold-tok",
      USER_A,
      expect.objectContaining({ promptTokens: 8000, completionTokens: 7000, model: "glm-ocr:latest", workspaceId: "ws-111" }),
    );
  });

  it("267 (WR-05): completeOcrJob supplies the job row's organization to the settle", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({
      createdBy: USER_A,
      modelName: "glm-ocr:latest",
      organizationId: "org-A",
      result: { costHoldId: "hold-1", tokenHoldId: "hold-tok", promptTokens: 8000, completionTokens: 7000 },
    });

    await completeOcrJob(JOB_ID, { totalPages: 12 });

    expect(mockSettleOcrRunHold).toHaveBeenCalledWith(
      "hold-1",
      "hold-tok",
      USER_A,
      expect.objectContaining({ organizationId: "org-A" }),
    );
  });

  it("completeOcrJob's settle degrades when the args lack the splits (the fallback reads the job's result)", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({
      createdBy: USER_A,
      modelName: "glm-ocr:latest",
      result: { costHoldId: "hold-1", tokenHoldId: "hold-tok", promptTokens: 8000, completionTokens: 7000 },
    });

    await completeOcrJob(JOB_ID, { totalPages: 12 });

    expect(mockSettleOcrRunHold).toHaveBeenCalledWith(
      "hold-1",
      "hold-tok",
      USER_A,
      expect.objectContaining({ promptTokens: 8000, completionTokens: 7000, model: "glm-ocr:latest" }),
    );
  });

  it("failOcrJob + cancelOcrJob refund BOTH holds (0)", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({ result: { costHoldId: "hold-1", tokenHoldId: "hold-tok" } });

    await failOcrJob(JOB_ID, "pipeline crashed");
    expect(mockSettleCostHold).toHaveBeenCalledWith("hold-1", 0, { holdKind: "cost" });
    expect(mockSettleCostHold).toHaveBeenCalledWith("hold-tok", 0, { holdKind: "tokens" });

    jest.clearAllMocks();
    (prisma.ocrJob.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({ status: "PROCESSING", result: { costHoldId: "hold-1", tokenHoldId: "hold-tok" } });
    await cancelOcrJob(JOB_ID, "user cancelled");
    expect(mockSettleCostHold).toHaveBeenCalledWith("hold-1", 0, { holdKind: "cost" });
    expect(mockSettleCostHold).toHaveBeenCalledWith("hold-tok", 0, { holdKind: "tokens" });
  });

  it("A RETRIED completion does not settle twice — the transitioned count is the guard", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({
      createdBy: USER_A,
      modelName: "glm-ocr:latest",
      result: { costHoldId: "hold-1", tokenHoldId: "hold-tok", promptTokens: 8000, completionTokens: 7000, workspaceId: "ws-111" },
    });

    // First terminal callback wins the transition → one settle.
    (prisma.ocrJob.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    await completeOcrJob(JOB_ID, { totalPages: 12 });
    expect(mockSettleOcrRunHold).toHaveBeenCalledTimes(1);

    // Retry finds an already-terminal run → no second settle.
    (prisma.ocrJob.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    await completeOcrJob(JOB_ID, { totalPages: 12 });
    expect(mockSettleOcrRunHold).toHaveBeenCalledTimes(1);
  });

  it("the terminal arms are no-ops without holds (pre-hold failure sites)", async () => {
    (prisma.ocrJob.findUnique as jest.Mock).mockResolvedValue({ result: null });

    await failOcrJob(JOB_ID, "file missing");
    expect(mockSettleCostHold).not.toHaveBeenCalled();
  });
});