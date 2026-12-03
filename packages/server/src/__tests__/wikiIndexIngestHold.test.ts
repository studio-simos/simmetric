// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 20261006-ingest-hold-channels (QT-2) — the wiki/archive-page embed
 * metering pins:
 *  - WITH a principal (manual reindex route): reserve BEFORE the dispatch
 *    (bodyText bytes), estimate-grade settle after the index, refund on
 *    dispatch failure;
 *  - WITHOUT a principal (the hourly consistency healer): no reserve, no
 *    settle — owner-neutral system maintenance stays un-metered;
 *  - the indexAllWikiPages loop HALTS on the quota breach (no paid embeds
 *    past the budget) while keeping the per-page continue semantics for
 *    generic failures.
 */
import axios from "axios";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    $executeRaw: jest.fn(async () => 0),
    archivePage: {
      update: jest.fn(async () => ({})),
      findMany: jest.fn(async () => [
        { id: "p1", slug: "uno", title: "Uno", bodyText: "uno ".repeat(50) },
        { id: "p2", slug: "due", title: "Due", bodyText: "due ".repeat(50) },
        { id: "p3", slug: "tre", title: "Tre", bodyText: "tre ".repeat(50) },
      ]),
    },
  },
}));
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({ COLLECTOR_URL: "http://collector:3210", COLLECTOR_SECRET: "s", VECTOR_DB_PROVIDER: "lancedb" })),
}));
jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async () => ({ value: "lancedb" })),
}));
// QuotaError is SHARED via the module mock: the same class the service code
// imports (instanceof parity between test and implementation). The factory
// is hoisted — the class lives INSIDE it; the test imports the same binding.
jest.mock("../services/quotaService", () => ({
  __esModule: true,
  QuotaError: class QuotaError extends Error {},
}));
const mockReserveIngestHold = jest.fn<Promise<unknown>, [string, number]>();
const mockSettleCostHold = jest.fn<Promise<void>, [string, number | null]>();
const mockSettleEmbedRunHold = jest.fn<Promise<void>, [string, string, string, unknown]>();
jest.mock("../services/costQuotaService", () => ({
  __esModule: true,
  reserveIngestHold: (principal: string, bytes: number) => mockReserveIngestHold(principal, bytes),
  settleCostHold: (holdId: string, actual: number | null) => mockSettleCostHold(holdId, actual),
  settleEmbedRunHold: (costHoldId: string, tokenHoldId: string, principalId: string, usage: unknown) =>
    mockSettleEmbedRunHold(costHoldId, tokenHoldId, principalId, usage),
}));

jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn() } }));
const mockAxiosPost = axios.post as jest.Mock;

import { indexWikiPage, indexAllWikiPages } from "../services/wikiEmbeddingService";
import { settleEmbedRunHold } from "../services/costQuotaService";
import { QuotaError } from "../services/quotaService";

const BODY = "uno ".repeat(50);  // noUncheckedIndexedAccess-safe: no array indexing in assertions
const PAGES = [
  { id: "p1", slug: "uno", title: "Uno", bodyText: BODY },
  { id: "p2", slug: "due", title: "Due", bodyText: "due ".repeat(50) },
  { id: "p3", slug: "tre", title: "Tre", bodyText: "tre ".repeat(50) },
];

describe("indexWikiPage ingest-hold (QT-2)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: "ok" } });
  });

  it("principal present → reserve(bodyText bytes) before the dispatch + estimate-grade settle after the index", async () => {
    mockReserveIngestHold.mockResolvedValue({ costHoldId: "hold-1", tokenHoldId: "", estimateCents: 7 });

    await indexWikiPage("a1", "p1", "uno", "Uno", BODY, "user-1");

    expect(mockReserveIngestHold).toHaveBeenCalledWith("user-1", Buffer.byteLength(BODY, "utf8"));
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(mockSettleCostHold).toHaveBeenCalledWith("hold-1", null);
  });

  it("NO principal (the consistency-healer arm) → no reserve, no settle — system maintenance un-metered", async () => {
    await indexWikiPage("a1", "p1", "uno", "Uno", BODY);

    expect(mockReserveIngestHold).not.toHaveBeenCalled();
    expect(mockSettleCostHold).not.toHaveBeenCalled();
  });

  // quick FT-2 (20261006-ocr-pricing): the usage-LEDGER settle arm
  it("the collector's reported usage → the LEDGER settle (settleEmbedRunHold with the archive namespace)", async () => {
    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: "ok", usage: { embeddingTokens: 1234, model: "text-embedding-3-small" } } });
    mockReserveIngestHold.mockResolvedValue({ costHoldId: "hc", tokenHoldId: "ht", estimateCents: 7 });

    await indexWikiPage("a1", "p1", "uno", "Uno", "pagina", "user-1");

    expect(mockSettleEmbedRunHold).toHaveBeenCalledWith("hc", "ht", "user-1", {
      embeddingTokens: 1234,
      model: "text-embedding-3-small",
      workspaceId: "archive:a1",
    });
    // the estimate-grade settles NEVER fire in this arm
    expect(mockSettleCostHold).not.toHaveBeenCalled();
  });

  it("no usage reported → the estimate-grade settles (the local-embed arm: reserve 0 → net-zero)", async () => {
    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: "ok", chunkCount: 4 } });
    mockReserveIngestHold.mockResolvedValue({ costHoldId: "hc", tokenHoldId: "ht", estimateCents: 0 });

    await indexWikiPage("a1", "p1", "uno", "Uno", "pagina", "user-1");

    expect(mockSettleEmbedRunHold).not.toHaveBeenCalled();
    expect(mockSettleCostHold).toHaveBeenCalledWith("hc", null);
    expect(mockSettleCostHold).toHaveBeenCalledWith("ht", null);
  });

  it("dispatch failure → hold refunded (settle 0) and the error rethrown", async () => {
    mockReserveIngestHold.mockResolvedValue({ costHoldId: "hold-2", tokenHoldId: "", estimateCents: 7 });
    mockAxiosPost.mockRejectedValueOnce(new Error("collector down"));

    await expect(indexWikiPage("a1", "p1", "uno", "Uno", BODY, "user-1")).rejects.toThrow("collector down");
    expect(mockSettleCostHold).toHaveBeenCalledWith("hold-2", 0);
  });
});

describe("indexAllWikiPages quota-halt (QT-2)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosPost.mockResolvedValue({ status: 200, data: { status: "ok" } });
  });

  it("the loop HALTS on the breach — pages past the budget are never dispatched", async () => {
    // page 1 indexes fine; page 2's reserve breaches the wall
    mockReserveIngestHold
      .mockResolvedValueOnce({ costHoldId: "h1", tokenHoldId: "", estimateCents: 7 })
      .mockRejectedValueOnce(new QuotaError(409, { error: "Cost quota reached", quota: "cost" }));

    await expect(indexAllWikiPages("a1", "user-1")).rejects.toBeInstanceOf(QuotaError);
    // page 1: reserve + dispatch + settle; page 2: reserve only (breach);
    // page 3: never reached — ONE dispatch total
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(mockSettleCostHold).toHaveBeenCalledTimes(1);
    expect(mockSettleCostHold).toHaveBeenCalledWith("h1", null);
  });
});