// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for chatSearchVectorMultiBackfill (Phase 276, SEARCH-01, D-03).
 *
 * Covers:
 *  - idempotency: loop terminates when a batch returns 0 rows
 *  - batching: each UPDATE is bounded by LIMIT 500
 *  - the WHERE guard: `"searchVectorMulti" IS NULL`
 *  - soft-delete alignment: message + parent chat `"deletedAt" IS NULL`
 *  - the multi-config expression is the shared MULTI_CONFIG_TSVECTOR fragment
 *  - result accumulation: `{ messages }` counts and final structured log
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

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { backfillChatSearchVectorMulti } from "../services/chatSearchVectorMultiBackfill";
import { MULTI_CONFIG_TSVECTOR } from "../services/ftsService";

describe("backfillChatSearchVectorMulti", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("terminates when a batch returns 0 rows and accumulates counts", async () => {
    // 500, 500, 0 → 1000
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(0);

    const result = await backfillChatSearchVectorMulti();

    expect(result).toEqual({ messages: 1000 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it("is a no-op when nothing needs backfilling", async () => {
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(0);

    const result = await backfillChatSearchVectorMulti();

    expect(result).toEqual({ messages: 0 });
    // one probe, then stop
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("is idempotent: a second run after the first updates nothing yields { messages: 0 }", async () => {
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    const first = await backfillChatSearchVectorMulti();
    const second = await backfillChatSearchVectorMulti();

    expect(first).toEqual({ messages: 500 });
    expect(second).toEqual({ messages: 0 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it("guards every UPDATE with the IS NULL predicate, soft-delete filters, chat join and LIMIT 500", async () => {
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(0);

    await backfillChatSearchVectorMulti();

    const calls = (prisma.$executeRaw as jest.Mock).mock.calls;
    expect(calls).toHaveLength(1);

    const call = calls[0];
    // Prisma 7 tagged template: (strings[], ...values)
    const sql = (call[0] as string[]).join("?");
    expect(sql).toContain('UPDATE "chat_messages"');
    expect(sql).toContain('"searchVectorMulti" IS NULL');
    expect(sql).toContain('JOIN "chats"');
    expect(sql).toContain('cm2."deletedAt" IS NULL');
    expect(sql).toContain('c."deletedAt" IS NULL');
    expect(sql).toContain('"content"');
    expect(sql).toContain("LIMIT ?");
    // The batch size is interpolated as the bound value (500).
    const values = call.slice(1);
    expect(values).toContain(500);
  });

  it("uses the shared 7-config MULTI_CONFIG_TSVECTOR fragment", async () => {
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(0);

    await backfillChatSearchVectorMulti();

    const calls = (prisma.$executeRaw as jest.Mock).mock.calls;
    const values = calls[0].slice(1);
    // The fragment is embedded via Prisma.raw — it arrives as an interpolation
    // value (an object with `strings`/`values`), not as SQL text in the template.
    const fragment = values.find(
      (v: unknown) =>
        typeof v === "object" &&
        v !== null &&
        Array.isArray((v as { strings?: unknown }).strings),
    ) as { strings: string[] } | undefined;
    expect(fragment).toBeDefined();
    const fragmentSql = fragment!.strings.join("?");
    expect(fragmentSql).toContain("to_tsvector('english', t)");
    expect(fragmentSql).toContain("to_tsvector('italian', t)");
    expect(fragmentSql).toContain("to_tsvector('russian', t)");
    expect(fragmentSql).toContain("to_tsvector('simple', t)");
    // Sanity: the shared fragment is the 7-config concat.
    expect(MULTI_CONFIG_TSVECTOR).toContain("to_tsvector('spanish', t)");
  });

  it("logs totals and the final structured summary with messages", async () => {
    (prisma.$executeRaw as jest.Mock)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(0);

    await backfillChatSearchVectorMulti();

    expect(logger.info).toHaveBeenCalledWith(
      "[backfill] chatSearchVectorMulti batch: 500 rows (total 500)",
    );
    expect(logger.info).toHaveBeenCalledWith(
      "[backfill] chatSearchVectorMulti backfill complete",
      {
        module: "backfill",
        event: "chat_search_vector_multi_backfill",
        messages: 500,
      },
    );
  });
});
