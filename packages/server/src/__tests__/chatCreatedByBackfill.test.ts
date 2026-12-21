// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for chatCreatedByBackfill (Phase 274, D-02).
 *
 * Covers:
 *  - loop termination on 0 rows; accumulation of ledger and connector counts
 *  - every UPDATE is guarded by `"createdBy" IS NULL` and bounded by LIMIT 500
 *  - PrivacyLedger step picks the oldest row (createdAt ASC, id ASC)
 *  - connector step checks `connector_sessions` and stamps the service account
 *  - a second run after no NULL rows remain is a no-op
 *  - `remainingNull` is counted via `chat.count`
 *  - the final structured log carries updated/ledgerUpdated/connectorUpdated/remainingNull
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/connectors/sessionResolver", () => ({
  getServiceAccountId: jest.fn(),
}));

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getServiceAccountId } from "../services/connectors/sessionResolver";
import { backfillChatCreatedBy } from "../services/chatCreatedByBackfill";

const SERVICE_ACCOUNT_ID = "svc-account-id";

describe("backfillChatCreatedBy", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getServiceAccountId as jest.Mock).mockResolvedValue(SERVICE_ACCOUNT_ID);
    (prisma.chat.count as jest.Mock).mockResolvedValue(0);
  });

  it("terminates when a batch returns 0 rows and accumulates ledger and connector counts", async () => {
    // ledger: 500, 500, 0 → 1000; connector: 500, 0 → 500
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(0);
    (prisma.chat.count as jest.Mock).mockResolvedValue(7);

    const result = await backfillChatCreatedBy();

    expect(result).toEqual({
      updated: 1500,
      ledgerUpdated: 1000,
      connectorUpdated: 500,
      remainingNull: 7,
    });
    // 3 ledger batches + 2 connector batches
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(5);
    expect(getServiceAccountId).toHaveBeenCalledTimes(1);
  });

  it("is a no-op on a second run when no NULL rows remain", async () => {
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(0);
    (prisma.chat.count as jest.Mock).mockResolvedValue(0);

    const result = await backfillChatCreatedBy();

    expect(result).toEqual({
      updated: 0,
      ledgerUpdated: 0,
      connectorUpdated: 0,
      remainingNull: 0,
    });
    // one probe per step (ledger + connector), then stop
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it("guards every UPDATE with the createdBy IS NULL predicate and LIMIT 500", async () => {
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(0);

    await backfillChatCreatedBy();

    const calls = (prisma.$executeRaw as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);

    for (const call of calls) {
      // Prisma 7 tagged template: (strings[], ...values)
      const sqlSegments = call[0] as string[];
      const sql = sqlSegments.join("?");
      expect(sql).toContain('UPDATE "chats"');
      expect(sql).toContain('"createdBy" IS NULL');
      expect(sql).toContain("LIMIT ?");
      // The batch size is among the interpolated values (500).
      const values = call.slice(1);
      expect(values).toContain(500);
    }
  });

  it("PrivacyLedger step orders by createdAt ASC then id ASC and picks the oldest userId", async () => {
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    await backfillChatCreatedBy();

    const ledgerSql = ((prisma.$executeRaw as jest.Mock).mock.calls[0][0] as string[]).join("?");
    expect(ledgerSql).toContain("privacy_ledger");
    expect(ledgerSql).toContain('DISTINCT ON (pl."chatId")');
    expect(ledgerSql).toContain("ORDER BY pl.\"chatId\", pl.\"createdAt\" ASC, pl.\"id\" ASC");
    expect(ledgerSql).toContain('SET "createdBy" = oldest."userId"');
  });

  it("connector step checks connector_sessions and stamps the service account id", async () => {
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    await backfillChatCreatedBy();

    const connectorCall = (prisma.$executeRaw as jest.Mock).mock.calls[1];
    const connectorSql = (connectorCall[0] as string[]).join("?");
    expect(connectorSql).toContain("connector_sessions");
    expect(connectorSql).toContain("EXISTS");
    expect(connectorSql).toContain('"createdBy" IS NULL');
    expect(connectorCall.slice(1)).toContain(SERVICE_ACCOUNT_ID);
    expect(connectorCall.slice(1)).toContain(500);
  });

  it("counts remaining NULL rows via chat.count", async () => {
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(0);
    (prisma.chat.count as jest.Mock).mockResolvedValue(3);

    const result = await backfillChatCreatedBy();

    expect(prisma.chat.count).toHaveBeenCalledWith({ where: { createdBy: null } });
    expect(result.remainingNull).toBe(3);
  });

  it("emits a structured final log with updated and remainingNull counts", async () => {
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(250)
      .mockResolvedValueOnce(0);
    (prisma.chat.count as jest.Mock).mockResolvedValue(4);

    await backfillChatCreatedBy();

    expect(logger.info).toHaveBeenCalledWith(
      "[backfill] chatCreatedBy backfill complete",
      expect.objectContaining({
        module: "backfill",
        event: "chat_created_by_backfill",
        updated: 750,
        ledgerUpdated: 500,
        connectorUpdated: 250,
        remainingNull: 4,
      }),
    );
  });
});
