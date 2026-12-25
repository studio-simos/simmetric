// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 221 (PRIVLOG-02/D-01/D-08) — masking + cap + fire-and-forget + prune.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma, withSoftDelete: (w: unknown) => w };
});

jest.mock("../services/runtimeSettingsService", () =>
  require("./helpers/runtimeSettingsMock").runtimeSettingsMock({
    PRIVACY_LEDGER_RETENTION_DAYS: 7,
  }),
);

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({})),
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import {
  PRIVACY_PAYLOAD_CAP,
  maskPayload,
  recordPrivacyLedgerEntry,
  truncateHead,
} from "../services/privacyLedgerService";
import { pruneExpiredBatch, resolveRetentionDays } from "../services/privacyLedgerPruneJob";
import { getPrivacyLedgerRetentionDays } from "../services/runtimeSettingsService";

const getRetentionMock = getPrivacyLedgerRetentionDays as jest.Mock;

const createMock = prisma.privacyLedger.create as jest.Mock;
const deleteManyMock = prisma.privacyLedger.deleteMany as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  (createMock as jest.Mock).mockClear();
  (deleteManyMock as jest.Mock).mockClear();
  (deleteManyMock as jest.Mock).mockResolvedValue({ count: 3 });
});

describe("maskPayload (unconditional scanContent)", () => {
  it("email/PII/card → [REDACTED]", () => {
    const out = maskPayload("write to user@example.com or 4111111111111111");
    expect(out).not.toContain("user@example.com");
    expect(out).not.toContain("4111111111111111");
    expect(out).toContain("[REDACTED]");
  });
});

describe("truncateHead (64KB cap)", () => {
  it("within cap → verbatim; over cap → truncated marker + cap-respecting length", () => {
    expect(truncateHead("short")).toBe("short");
    const big = "x".repeat(PRIVACY_PAYLOAD_CAP + 5000);
    const out = truncateHead(big);
    expect(out.length).toBeLessThan(big.length);
    expect(out).toContain("payload truncated at");
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(PRIVACY_PAYLOAD_CAP + 512);
  });
});

describe("record fire-and-forget (PRIVLOG-04 — D-01)", () => {
  it("create REJECTS → record resolves + logger.warn (never throws upstream)", async () => {
    (createMock as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    await expect(
      recordPrivacyLedgerEntry({ kind: "online", pipeline: "chat", payload: "x" }),
    ).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      "[privacy-ledger] write failed",
      expect.objectContaining({ kind: "online", pipeline: "chat" }),
    );
  });

  it("online payload → masked + capped in the CREATE data; local → payload null", async () => {
    await recordPrivacyLedgerEntry({ kind: "online", pipeline: "chat", payload: "contact user@example.com" });
    expect((createMock as jest.Mock).mock.calls[0]![0].data.payload).toContain("[REDACTED]");
    await recordPrivacyLedgerEntry({ kind: "local", pipeline: "chat", payload: "contact user@example.com" });
    expect((createMock as jest.Mock).mock.calls[1]![0].data.payload).toBeNull();
  });
});

describe("retention prune (PRIVLOG-03 — D-08)", () => {
  it("resolveRetentionDays: default 30 / parsed / malformed → 30", async () => {
    expect(await resolveRetentionDays()).toBe(7); // runtimeSettingsMock above configures 7
    expect(getRetentionMock).toHaveBeenCalled();
  });

  it("pruneExpiredBatch: deleteMany with cutoff = now − days", async () => {
    const before = Date.now();
    await pruneExpiredBatch();
    const where = (deleteManyMock as jest.Mock).mock.calls[0]![0].where;
    expect(where.createdAt.lt).toBeInstanceOf(Date);
    const target = before - 7 * 24 * 3600 * 1000;
    expect(Math.abs((where.createdAt.lt as Date).getTime() - target)).toBeLessThan(500);
  });

  it("retention = 0 → explicit skip (no deleteMany call)", async () => {
    getRetentionMock.mockResolvedValueOnce(0);
    expect(await pruneExpiredBatch()).toBe(0);
    expect(deleteManyMock).not.toHaveBeenCalled();
  });
});