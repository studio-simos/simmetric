// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for chatSearchService.indexChatMessageVector (Phase 276, SEARCH-01, D-02).
 *
 * Covers:
 *  - SQL shape: UPDATE "chat_messages", "searchVectorMulti", stored "content"
 *  - shared MULTI_CONFIG_TSVECTOR injected (all seven configs, no portuguese)
 *  - messageId bound as a parameter (never inlined in the SQL template)
 *  - best-effort error path: logs warn and resolves (never rejects)
 *  - idempotent: two calls issue the same UPDATE shape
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
import { indexChatMessageVector } from "../services/chatSearchService";
import { MULTI_CONFIG_TSVECTOR } from "../services/ftsService";

function sqlTemplate(call: unknown[]): string {
  return (call[0] as string[]).join("?");
}

function rawFragmentFrom(call: unknown[]): { strings: string[] } | undefined {
  return call
    .slice(1)
    .find(
      (v: unknown) =>
        typeof v === "object" &&
        v !== null &&
        Array.isArray((v as { strings?: unknown }).strings),
    ) as { strings: string[] } | undefined;
}

describe("indexChatMessageVector", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
  });

  it("updates searchVectorMulti from the stored content row", async () => {
    await indexChatMessageVector("msg-1");

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const call = (prisma.$executeRaw as jest.Mock).mock.calls[0];
    const sql = sqlTemplate(call);

    expect(sql).toContain('UPDATE "chat_messages"');
    expect(sql).toContain('"searchVectorMulti"');
    expect(sql).toContain('"content"');
    expect(sql).toContain('WHERE cm."id" =');
  });

  it("injects the shared 7-config MULTI_CONFIG_TSVECTOR fragment", async () => {
    await indexChatMessageVector("msg-1");

    const call = (prisma.$executeRaw as jest.Mock).mock.calls[0];
    const fragment = rawFragmentFrom(call);
    expect(fragment).toBeDefined();
    expect(fragment!.strings.join("")).toBe(MULTI_CONFIG_TSVECTOR);

    for (const config of ["english", "italian", "german", "french", "spanish", "russian", "simple"]) {
      expect(fragment!.strings.join("")).toContain(`to_tsvector('${config}', t)`);
    }
    expect(fragment!.strings.join("")).not.toContain("portuguese");
  });

  it("binds the message id as a value and never inlines it in the SQL", async () => {
    const messageId = "6f1c9d1a-1111-4222-8333-444455556666";
    await indexChatMessageVector(messageId);

    const call = (prisma.$executeRaw as jest.Mock).mock.calls[0];
    const values = call.slice(1);
    expect(values).toContain(messageId);
    expect(sqlTemplate(call)).not.toContain(messageId);
  });

  it("logs a warning and resolves when the UPDATE rejects", async () => {
    (prisma.$executeRaw as jest.Mock).mockRejectedValueOnce(new Error("db unavailable"));

    await expect(indexChatMessageVector("msg-fail")).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      "[chat-search] failed to update searchVectorMulti",
      expect.objectContaining({ messageId: "msg-fail", error: "db unavailable" }),
    );
  });

  it("is idempotent: two calls issue the same UPDATE shape", async () => {
    await indexChatMessageVector("msg-2");
    await indexChatMessageVector("msg-2");

    const calls = (prisma.$executeRaw as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(sqlTemplate(calls[0])).toBe(sqlTemplate(calls[1]));
    expect(rawFragmentFrom(calls[0])!.strings).toEqual(rawFragmentFrom(calls[1])!.strings);
    expect(calls[0].slice(1)).toContain("msg-2");
    expect(calls[1].slice(1)).toContain("msg-2");
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
