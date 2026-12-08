// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-13/D-23/T-264-11) — the daily image retention reaper.
 *
 * Pins the strict-older boundary (`cutoff - 1ms` purged, `cutoff` kept), the
 * OFF arms, idempotence against an already-purged row, the bounded tombstone
 * sweep (`storageKey` cleared only on a successful purge), a failed purge
 * leaving the key for the next tick, and the pg-boss registration contract
 * (createQueue before schedule, catch-and-resolve handler).
 */

import "../helpers/setupEnv";

jest.mock("../../utils/prisma", () => {
  const prisma = {
    generatedImage: {
      findMany: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
  };
  return {
    __esModule: true,
    default: prisma,
    withSoftDelete: (where: unknown) => where,
  };
});

jest.mock("../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../../services/images/imageBytePurgeJob", () => ({
  purgeImageBytes: jest.fn(async () => true),
}));

jest.mock("../../services/jobQueue", () => ({
  getBoss: jest.fn(),
  createQueue: jest.fn(async () => undefined),
  schedule: jest.fn(async () => undefined),
}));

import prisma from "../../utils/prisma";
import { logger } from "../../utils/logger";
import { getSetting } from "../../services/systemConfigService";
import { purgeImageBytes } from "../../services/images/imageBytePurgeJob";
import { createQueue, getBoss, schedule } from "../../services/jobQueue";
import {
  IMAGE_RETENTION_CRON,
  IMAGE_RETENTION_QUEUE,
  initImageRetentionScheduler,
  runImageRetentionCycle,
} from "../../services/images/imageRetentionJob";

const mockFindMany = prisma.generatedImage.findMany as jest.Mock;
const mockUpdateMany = prisma.generatedImage.updateMany as jest.Mock;
const mockGetSetting = getSetting as unknown as jest.Mock;
const mockPurge = purgeImageBytes as unknown as jest.Mock;
const mockGetBoss = getBoss as unknown as jest.Mock;
const mockCreateQueue = createQueue as unknown as jest.Mock;
const mockSchedule = schedule as unknown as jest.Mock;
const mockLogger = logger as unknown as { warn: jest.Mock; error: jest.Mock; info: jest.Mock };

const NOW = new Date("2026-12-08T03:00:00.000Z");
const MS_PER_DAY = 86_400_000;
const DAYS = 7;
const CUTOFF = new Date(NOW.getTime() - DAYS * MS_PER_DAY);

interface Row {
  id: string;
  organizationId: string;
  storageKey: string | null;
  createdAt: Date;
  deletedAt: Date | null;
}

let db: Row[] = [];

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    organizationId: "org-1",
    storageKey: `key-${overrides.id}`,
    createdAt: new Date(CUTOFF.getTime() - 1000),
    deletedAt: null,
    ...overrides,
  };
}

function pick(r: Row) {
  return { id: r.id, organizationId: r.organizationId, storageKey: r.storageKey };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  db = [];

  mockGetSetting.mockResolvedValue({ value: String(DAYS) });
  mockPurge.mockResolvedValue(true);
  mockCreateQueue.mockResolvedValue(undefined);
  mockSchedule.mockResolvedValue(undefined);

  mockFindMany.mockImplementation(
    async (args: {
      where:
        | { createdAt: { lt: Date }; deletedAt: null }
        | { deletedAt: { not: null }; storageKey: { not: null } };
    }) => {
      const where = args.where;
      if ("createdAt" in where) {
        const cutoff = where.createdAt.lt.getTime();
        return db
          .filter((r) => r.deletedAt === null && r.createdAt.getTime() < cutoff)
          .map(pick);
      }
      return db
        .filter((r) => r.deletedAt !== null && r.storageKey !== null)
        .map(pick);
    },
  );

  mockUpdateMany.mockImplementation(
    async (args: {
      where: { id?: string; deletedAt?: null; storageKey?: string };
      data: Record<string, unknown>;
    }) => {
      const where = args.where;
      let count = 0;
      for (const r of db) {
        if (where.id !== undefined && r.id !== where.id) continue;
        if (where.deletedAt === null && r.deletedAt !== null) continue;
        if (where.storageKey !== undefined && r.storageKey !== where.storageKey) continue;
        Object.assign(r, args.data);
        count += 1;
      }
      return { count };
    },
  );
});

afterEach(() => {
  jest.useRealTimers();
});

describe("runImageRetentionCycle — OFF arms", () => {
  it.each(["", "0", "abc", "-3"])(
    "skips the expiry pass but still reclaims tombstones for %p (CR-02)",
    async (value) => {
      mockGetSetting.mockResolvedValue({ value });
      await expect(runImageRetentionCycle()).resolves.toEqual({ purged: 0 });
      // CR-02: the ONLY selection is the tombstone-reclaim sweep — no expiry
      // pass runs, but the reclaim backstop must never be skipped.
      expect(mockFindMany).toHaveBeenCalledTimes(1);
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: { not: null }, storageKey: { not: null } },
        }),
      );
      expect(mockPurge).not.toHaveBeenCalled();
    },
  );

  it("reclaims a tombstoned row's bytes with retention OFF (CR-02)", async () => {
    mockGetSetting.mockResolvedValue({ value: "" });
    const tomb = {
      ...row({ id: "tomb-off" }),
      deletedAt: new Date(NOW),
      storageKey: "org/users/u/images/tomb-off.png",
    };
    db = [tomb];

    await runImageRetentionCycle();

    expect(mockPurge).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tomb-off" }),
    );
    expect(tomb.storageKey).toBeNull();
  });
});

describe("runImageRetentionCycle — strict-older boundary", () => {
  it("purges a row at cutoff - 1ms and keeps a row exactly at the cutoff", async () => {
    const older = row({ id: "older", createdAt: new Date(CUTOFF.getTime() - 1) });
    const exact = row({ id: "exact", createdAt: CUTOFF });
    db = [older, exact];

    const summary = await runImageRetentionCycle();

    expect(summary.purged).toBe(1);
    expect(older.deletedAt).toEqual(NOW);
    // The successful purge cleared the key in the SAME step.
    expect(older.storageKey).toBeNull();
    // The exact-boundary row is untouched.
    expect(exact.deletedAt).toBeNull();
    expect(exact.storageKey).toBe("key-exact");

    expect(mockPurge).toHaveBeenCalledWith({
      id: "older",
      organizationId: "org-1",
      storageKey: "key-older",
    });
  });

  it("is idempotent: a second tick on an already-purged row writes nothing", async () => {
    const older = row({ id: "older" });
    db = [older];

    await runImageRetentionCycle();
    mockUpdateMany.mockClear();

    const second = await runImageRetentionCycle();

    expect(second.purged).toBe(0);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("keeps storageKey out of the write when there was nothing to purge", async () => {
    const noKey = row({ id: "no-key", storageKey: null });
    db = [noKey];
    mockPurge.mockResolvedValue(false); // no key → skipped

    const summary = await runImageRetentionCycle();

    expect(summary.purged).toBe(1);
    expect(noKey.deletedAt).toEqual(NOW);
    const data = mockUpdateMany.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty("storageKey");
  });

  it("retains storageKey when the byte purge fails so the sweep retries", async () => {
    const failing = row({ id: "failing", storageKey: "key-failing" });
    db = [failing];
    mockPurge.mockRejectedValue(new Error("provider down"));

    const summary = await runImageRetentionCycle();

    expect(summary.purged).toBe(1);
    expect(failing.deletedAt).toEqual(NOW);
    expect(failing.storageKey).toBe("key-failing");
    expect(mockLogger.warn).toHaveBeenCalled();
  });
});

describe("runImageRetentionCycle — bounded tombstone sweep", () => {
  it("reclaims an already-tombstoned row's bytes and clears the key", async () => {
    const tomb = row({ id: "tomb", deletedAt: new Date(NOW.getTime() - 1000) });
    db = [tomb];

    const summary = await runImageRetentionCycle();

    // The row was already tombstoned: it is a reclaim, not a new purge.
    expect(summary.purged).toBe(0);
    expect(tomb.deletedAt).not.toBeNull(); // unchanged
    expect(tomb.storageKey).toBeNull();
    const reclaimCall = mockUpdateMany.mock.calls.find(
      (call) => (call[0] as { where: { storageKey?: string } }).where.storageKey === "key-tomb",
    );
    expect(reclaimCall).toBeDefined();
  });

  it("selects zero tombstone rows after a successful reclaim", async () => {
    const tomb = row({ id: "tomb", deletedAt: new Date(NOW.getTime() - 1000) });
    db = [tomb];

    await runImageRetentionCycle();
    const secondSweep = await mockFindMany({ where: { deletedAt: { not: null }, storageKey: { not: null } } });

    expect(secondSweep).toEqual([]);
  });
});

describe("initImageRetentionScheduler", () => {
  it("registers createQueue BEFORE schedule and the work handler", async () => {
    const work = jest.fn(async () => undefined);
    mockGetBoss.mockReturnValue({ work });

    await initImageRetentionScheduler();

    expect(mockCreateQueue).toHaveBeenCalledWith(IMAGE_RETENTION_QUEUE);
    expect(mockSchedule).toHaveBeenCalledWith(IMAGE_RETENTION_QUEUE, IMAGE_RETENTION_CRON);
    expect(work).toHaveBeenCalledWith(IMAGE_RETENTION_QUEUE, expect.any(Function));
    expect(mockCreateQueue.mock.invocationCallOrder[0]).toBeLessThan(
      mockSchedule.mock.invocationCallOrder[0]!,
    );
  });

  it("is offline (warning, no crash) when pg-boss is unavailable", async () => {
    mockGetBoss.mockReturnValue(null);

    await initImageRetentionScheduler();

    expect(mockCreateQueue).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it("the work handler catches a failing cycle instead of re-throwing", async () => {
    let handler: ((jobs: unknown[]) => Promise<void>) | undefined;
    const work = jest.fn(async (_queue: string, fn: (jobs: unknown[]) => Promise<void>) => {
      handler = fn;
    });
    mockGetBoss.mockReturnValue({ work });
    // Force the cycle to throw at its first read.
    mockFindMany.mockRejectedValueOnce(new Error("db down"));

    await initImageRetentionScheduler();
    expect(handler).toBeDefined();

    await expect(handler!([{ id: "job-1" }])).resolves.toBeUndefined();
    expect(mockLogger.error).toHaveBeenCalled();
  });
});
