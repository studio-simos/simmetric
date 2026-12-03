// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 248 (CORE-02 / UNMASK-05, D-20) — DLP unmask prune job.
 *
 * Pins the retention contract's two halves:
 *   - the resolver: default on unset/`""`/non-numeric, absolute floor on
 *     `0`/negatives/anything below 90, no off switch;
 *   - the prune: a bounded selection (take 1000, oldest first, always a
 *     `createdAt` lower bound) deleted by id only, and a bounded batch loop.
 *
 * Mock boundary: `systemConfigService.getSetting` (the per-tick config read)
 * and `utils/prisma.dlpUnmaskEvent`. The logger is mocked so the warning
 * assertions count one line per fallback.
 */

import "./helpers/setupEnv";

// ─── Mocks ───────────────────────────────────────────────────────────────────

// NOTE: mock objects live INSIDE the factory — @swc/jest hoists ESM imports
// above the outer `const`s, so a factory referencing an outer handle hits the
// TDZ when the job module is imported (the chatMessageReaperJob.test.ts shape).
jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    dlpUnmaskEvent: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock the jobQueue seam, NOT pg-boss directly (Pattern 3).
jest.mock("../services/jobQueue", () => ({
  __esModule: true,
  getBoss: jest.fn(),
  createQueue: jest.fn().mockResolvedValue(undefined),
  schedule: jest.fn().mockResolvedValue(undefined),
}));

import fs from "fs";
import path from "path";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { logger } from "../utils/logger";
import { getBoss, createQueue, schedule } from "../services/jobQueue";
import {
  resolveUnmaskRetentionDays,
  pruneExpiredBatch,
  pruneAllBatches,
  initDlpUnmaskPruneScheduler,
} from "../services/dlpUnmaskPruneJob";

const puMockFindMany = prisma.dlpUnmaskEvent.findMany as jest.Mock;
const puMockDeleteMany = prisma.dlpUnmaskEvent.deleteMany as jest.Mock;
const mockGetSetting = getSetting as jest.Mock;
const mockWarn = logger.warn as jest.Mock;
const mockInfo = logger.info as jest.Mock;
const mockError = logger.error as jest.Mock;
const mockGetBoss = getBoss as jest.Mock;
const mockCreateQueue = createQueue as jest.Mock;
const mockSchedule = schedule as jest.Mock;

/** Feed the resolver a raw stored value, as `getSetting` would resolve it. */
function settingValue(value: string): void {
  mockGetSetting.mockResolvedValue({
    key: "DLP_UNMASK_RETENTION_DAYS",
    value,
    readOnly: false,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  puMockFindMany.mockResolvedValue([]);
  puMockDeleteMany.mockResolvedValue({ count: 0 });
  delete process.env.DLP_UNMASK_RETENTION_DAYS;
});

// ─── resolveUnmaskRetentionDays ──────────────────────────────────────────────

describe("resolveUnmaskRetentionDays — default and absolute floor (D-20)", () => {
  it.each(["", "abc", "not-a-number"])("value %p → 365 (default, with one warning)", async (raw) => {
    settingValue(raw);

    await expect(resolveUnmaskRetentionDays()).resolves.toBe(365);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it.each(["0", "-5", "30", "89"])("value %p → 90 (below the floor, with one warning)", async (raw) => {
    settingValue(raw);

    await expect(resolveUnmaskRetentionDays()).resolves.toBe(90);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it.each(["90", "120", "365"])("value %p → the parsed integer, no warning", async (raw) => {
    settingValue(raw);

    await expect(resolveUnmaskRetentionDays()).resolves.toBe(Number(raw));
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("value 4000 → clamped to the 3650-day ceiling with one warning", async () => {
    settingValue("4000");

    await expect(resolveUnmaskRetentionDays()).resolves.toBe(3650);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it("re-reads the config on every call (never cached at module load)", async () => {
    settingValue("120");
    await expect(resolveUnmaskRetentionDays()).resolves.toBe(120);

    settingValue("200");
    await expect(resolveUnmaskRetentionDays()).resolves.toBe(200);

    expect(mockGetSetting).toHaveBeenCalledTimes(2);
    expect(mockGetSetting).toHaveBeenCalledWith("DLP_UNMASK_RETENTION_DAYS");
  });
});

// ─── pruneExpiredBatch ───────────────────────────────────────────────────────

describe("pruneExpiredBatch — bounded selection, id-scoped delete", () => {
  it("selects at most 1000 ids inside a createdAt lower bound and deletes only those ids", async () => {
    settingValue("120");
    puMockFindMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    puMockDeleteMany.mockResolvedValue({ count: 2 });

    const before = Date.now();
    await expect(pruneExpiredBatch()).resolves.toBe(2);
    const after = Date.now();

    expect(puMockFindMany).toHaveBeenCalledTimes(1);
    const findArgs = puMockFindMany.mock.calls[0]![0];
    expect(findArgs.select).toEqual({ id: true });
    expect(findArgs.take).toBe(1000);
    expect(findArgs.orderBy).toEqual({ createdAt: "asc" });

    // The lower bound is present and equals now - 120 days (within the test's
    // own wall-clock window).
    expect(findArgs.where.createdAt.lt).toBeInstanceOf(Date);
    const expectedLow = before - 120 * 86_400_000;
    const expectedHigh = after - 120 * 86_400_000;
    const cutoffMs = findArgs.where.createdAt.lt.getTime();
    expect(cutoffMs).toBeGreaterThanOrEqual(expectedLow);
    expect(cutoffMs).toBeLessThanOrEqual(expectedHigh);

    expect(puMockDeleteMany).toHaveBeenCalledTimes(1);
    expect(puMockDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ["a", "b"] } } });
  });

  it("never calls deleteMany when the selection is empty", async () => {
    settingValue("120");
    puMockFindMany.mockResolvedValue([]);

    await expect(pruneExpiredBatch()).resolves.toBe(0);

    expect(puMockDeleteMany).not.toHaveBeenCalled();
  });
});

// ─── pruneAllBatches ─────────────────────────────────────────────────────────

describe("pruneAllBatches — bounded loop", () => {
  /** A full batch of 1000 ids (the selection is always capped). */
  function fullBatch(): { id: string }[] {
    return Array.from({ length: 1000 }, (_, i) => ({ id: `id-${i}` }));
  }

  it("stops at the first empty batch", async () => {
    settingValue("120");
    puMockFindMany
      .mockResolvedValueOnce(fullBatch())
      .mockResolvedValueOnce([{ id: "last" }])
      .mockResolvedValueOnce([]);
    puMockDeleteMany
      .mockResolvedValueOnce({ count: 1000 })
      .mockResolvedValueOnce({ count: 1 });

    await expect(pruneAllBatches(10)).resolves.toBe(1001);

    // Three selections: full, partial, empty — the empty batch ends the loop.
    expect(puMockFindMany).toHaveBeenCalledTimes(3);
    expect(puMockDeleteMany).toHaveBeenCalledTimes(2);
  });

  it("stops at the batch bound even when every batch is full", async () => {
    settingValue("120");
    puMockFindMany.mockResolvedValue(fullBatch());
    puMockDeleteMany.mockResolvedValue({ count: 1000 });

    await expect(pruneAllBatches(3)).resolves.toBe(3000);

    expect(puMockFindMany).toHaveBeenCalledTimes(3);
    expect(puMockDeleteMany).toHaveBeenCalledTimes(3);
  });

  it("stops immediately when the first batch is empty", async () => {
    settingValue("120");
    puMockFindMany.mockResolvedValue([]);

    await expect(pruneAllBatches(10)).resolves.toBe(0);

    expect(puMockFindMany).toHaveBeenCalledTimes(1);
    expect(puMockDeleteMany).not.toHaveBeenCalled();
  });
});

// ─── initDlpUnmaskPruneScheduler ─────────────────────────────────────────────

describe("initDlpUnmaskPruneScheduler — hourly pg-boss cron, no fallback timer", () => {
  function fakeBoss() {
    return { work: jest.fn().mockResolvedValue(undefined) };
  }

  it("getBoss() === null → warns and registers nothing (no timer)", async () => {
    mockGetBoss.mockReturnValue(null);

    await initDlpUnmaskPruneScheduler();

    expect(mockWarn).toHaveBeenCalledWith(
      "[dlp-unmask-prune] pg-boss unavailable — retention disabled (no fallback timer)",
    );
    expect(mockCreateQueue).not.toHaveBeenCalled();
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it("registers the literal queue name and cron expression", async () => {
    const boss = fakeBoss();
    mockGetBoss.mockReturnValue(boss);

    await initDlpUnmaskPruneScheduler();

    expect(mockCreateQueue).toHaveBeenCalledWith("dlp-unmask-prune");
    expect(mockSchedule).toHaveBeenCalledWith("dlp-unmask-prune", "17 * * * *");
    expect(boss.work).toHaveBeenCalledTimes(1);
    expect(boss.work.mock.calls[0]![0]).toBe("dlp-unmask-prune");
    expect(mockInfo).toHaveBeenCalledWith("[dlp-unmask-prune] scheduler registered (hourly)");
  });

  it("the worker runs the bounded prune", async () => {
    const boss = fakeBoss();
    mockGetBoss.mockReturnValue(boss);
    settingValue("120");
    puMockFindMany.mockResolvedValue([]);

    await initDlpUnmaskPruneScheduler();
    const worker = boss.work.mock.calls[0]![1] as () => Promise<void>;
    await worker();

    // pruneAllBatches reached the batch selection — the worker is wired to
    // the prune, not a no-op.
    expect(puMockFindMany).toHaveBeenCalledTimes(1);
    expect(mockError).not.toHaveBeenCalled();
  });

  it("the worker swallows a thrown prune error into one logger.error", async () => {
    const boss = fakeBoss();
    mockGetBoss.mockReturnValue(boss);
    settingValue("120");
    puMockFindMany.mockRejectedValue(new Error("db down"));

    await initDlpUnmaskPruneScheduler();
    const worker = boss.work.mock.calls[0]![1] as () => Promise<void>;
    await expect(worker()).resolves.toBeUndefined();

    expect(mockError).toHaveBeenCalledTimes(1);
    expect(mockError).toHaveBeenCalledWith("[dlp-unmask-prune] cycle failed", {
      error: "db down",
    });
  });

  it("the module contains no setInterval / setTimeout fallback", () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../services/dlpUnmaskPruneJob.ts"),
      "utf8",
    );

    expect(source).not.toMatch(/setInterval/);
    expect(source).not.toMatch(/setTimeout/);
  });

  it("index.ts awaits the scheduler immediately after initPrivacyLedgerPruneScheduler", () => {
    const indexSource = fs.readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
    const lines = indexSource.split("\n");
    const ledgerLine = lines.findIndex((l) =>
      /^\s*await\s+initPrivacyLedgerPruneScheduler\s*\(\s*\)/.test(l),
    );
    const dlpLine = lines.findIndex((l) =>
      /^\s*await\s+initDlpUnmaskPruneScheduler\s*\(\s*\)/.test(l),
    );

    expect(ledgerLine).toBeGreaterThanOrEqual(0);
    expect(dlpLine).toBeGreaterThan(ledgerLine);
  });
});
