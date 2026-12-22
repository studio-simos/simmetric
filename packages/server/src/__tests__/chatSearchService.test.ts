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
import { indexChatMessageVector, searchChatMessages } from "../services/chatSearchService";
import type { AccessContext } from "../services/accessService";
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

// ---------------------------------------------------------------------------
// searchChatMessages (Phase 276, SEARCH-02, D-05/D-06)
// ---------------------------------------------------------------------------

interface SqlFragmentLike {
  strings: readonly string[];
  values?: readonly unknown[];
}

function isSqlFragment(value: unknown): value is SqlFragmentLike {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as SqlFragmentLike).strings)
  );
}

/** Flatten a tagged-template call (including nested Prisma.sql/Sql objects). */
function flattenSqlCall(args: unknown[]): { sql: string; values: unknown[] } {
  const parts: string[] = [];
  const bound: unknown[] = [];
  const visit = (strings: readonly string[], values: readonly unknown[]) => {
    strings.forEach((chunk, index) => {
      parts.push(chunk);
      if (index < values.length) {
        const value = values[index];
        if (isSqlFragment(value)) {
          visit(value.strings, value.values ?? []);
        } else {
          parts.push("?");
          bound.push(value);
        }
      }
    });
  };
  visit(args[0] as readonly string[], args.slice(1));
  return { sql: parts.join(""), values: bound };
}

const WS = "aaaaaaaa-0000-4000-8000-0000000000aa";
const ORG = "org-276";
const ACTOR = "user-276";

function makeCtx(visibleUserIds: string[] | null): AccessContext {
  return {
    actor: { userId: ACTOR, organizationId: ORG },
    mode: "explicit",
    isAdmin: visibleUserIds === null,
    bypassAdmin: false,
    scope: { visibleUserIds },
    isServiceAccount: false,
  } as AccessContext;
}

function contentRow(overrides: Record<string, unknown> = {}) {
  return {
    chatId: "chat-1",
    chatTitle: "Support chat",
    messageId: "msg-1",
    role: "user",
    snippet: "<<hello>> world",
    createdAt: new Date("2026-12-22T10:00:00.000Z"),
    match: "content",
    ...overrides,
  };
}

function titleRow(overrides: Record<string, unknown> = {}) {
  return {
    chatId: "chat-2",
    chatTitle: "Hello Title Chat",
    createdAt: new Date("2026-12-22T11:00:00.000Z"),
    match: "title",
    ...overrides,
  };
}

function queryCalls(): unknown[][] {
  return (prisma.$queryRaw as jest.Mock).mock.calls;
}

describe("searchChatMessages", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
  });

  it("binds workspace, organization, limit and sanitized query; injects shared FTS fragments", async () => {
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([contentRow()])
      .mockResolvedValueOnce([]);

    await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "hello-world",
      limit: 7,
    });

    expect(queryCalls()).toHaveLength(2);
    const content = flattenSqlCall(queryCalls()[0]!);

    expect(content.sql).toContain("websearch_to_tsquery('english', q)");
    expect(content.sql).toContain("websearch_to_tsquery('simple', q)");
    expect(content.sql).not.toContain("portuguese");
    expect(content.sql).toContain("ts_rank");
    expect(content.sql).toContain("ts_headline");
    expect(content.sql).toContain('c."deletedAt" IS NULL');
    expect(content.sql).toContain('cm."deletedAt" IS NULL');
    expect(content.sql).toContain('c."organizationId"');
    expect(content.sql).toContain('c."workspaceId"');
    expect(content.sql).toContain('cm."searchVectorMulti" @@');
    expect(content.values).toContain(WS);
    expect(content.values).toContain(ORG);
    expect(content.values).toContain(7);
    expect(content.values).toContain("hello & world");
    expect(content.sql).not.toContain("hello-world");
    // role granted → no creator arm
    expect(content.sql).not.toContain('c."createdBy"');
  });

  it("title query uses parameterized case-insensitive strpos and the same access predicates", async () => {
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([titleRow()]);

    await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "hello",
      limit: 20,
    });

    expect(queryCalls()).toHaveLength(2);
    const title = flattenSqlCall(queryCalls()[1]!);

    expect(title.sql).toContain('strpos(lower(c."name"), lower(');
    expect(title.sql).toContain('c."workspaceId"');
    expect(title.sql).toContain('c."organizationId"');
    expect(title.sql).toContain('c."deletedAt" IS NULL');
    expect(title.sql).toContain('ORDER BY c."updatedAt" DESC');
    expect(title.values).toContain(WS);
    expect(title.values).toContain(ORG);
    expect(title.values).toContain("hello");
    expect(title.sql).not.toContain("hello");
  });

  it("role null with admin-terminal scope uses c.\"createdBy\" = self id", async () => {
    await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: null,
      ctx: makeCtx(null),
      query: "hello",
      limit: 20,
    });

    expect(queryCalls()).toHaveLength(2);
    for (const call of queryCalls()) {
      const flat = flattenSqlCall(call);
      expect(flat.sql).toContain('c."createdBy" =');
      expect(flat.sql).not.toContain('c."createdBy" IN');
      expect(flat.values).toContain(ACTOR);
    }
  });

  it("role null with visible-user scope uses c.\"createdBy\" IN (visible ids)", async () => {
    await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: null,
      ctx: makeCtx([ACTOR, "sub-user-1"]),
      query: "hello",
      limit: 20,
    });

    expect(queryCalls()).toHaveLength(2);
    for (const call of queryCalls()) {
      const flat = flattenSqlCall(call);
      expect(flat.sql).toContain('c."createdBy" IN (');
      expect(flat.values).toContain(ACTOR);
      expect(flat.values).toContain("sub-user-1");
    }
  });

  it("role null with an empty visible list fails closed without querying", async () => {
    const result = await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: null,
      ctx: makeCtx([]),
      query: "hello",
      limit: 20,
    });

    expect(result).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("returns [] without SQL when the query is only sanitizer characters", async () => {
    const result = await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "&|!():*\"'><\\-",
      limit: 20,
    });

    expect(result).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("strips << / >> sentinels, preserves content tags, normalizes whitespace and caps at 200 chars", async () => {
    const longSnippet = `<<${"abc ".repeat(120)}>> <b>kept</b>`;
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([contentRow({ snippet: longSnippet })])
      .mockResolvedValueOnce([]);

    const results = await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "hello",
      limit: 20,
    });

    expect(results).toHaveLength(1);
    const snippet = results[0]!.snippet!;
    expect(snippet.length).toBeLessThanOrEqual(200);
    expect(snippet).not.toContain("<<");
    expect(snippet).not.toContain(">>");
    expect(snippet).not.toMatch(/ {2,}/);
  });

  it("strips only injected sentinels (content HTML-like tags are preserved) and maps row fields", async () => {
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([contentRow({ snippet: "<<hello>> <b>not markup</b>" })])
      .mockResolvedValueOnce([titleRow()]);

    const results = await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "hello",
      limit: 20,
    });

    expect(results[0]).toEqual({
      chatId: "chat-1",
      chatTitle: "Support chat",
      messageId: "msg-1",
      role: "user",
      snippet: "hello <b>not markup</b>",
      createdAt: "2026-12-22T10:00:00.000Z",
      match: "content",
    });
    expect(results[1]).toEqual({
      chatId: "chat-2",
      chatTitle: "Hello Title Chat",
      messageId: null,
      role: null,
      snippet: null,
      createdAt: "2026-12-22T11:00:00.000Z",
      match: "title",
    });
  });

  it("dedupes content by (chatId, messageId), excludes content chats from title query and orders content first", async () => {
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([
        contentRow(),
        contentRow(),
        contentRow({ messageId: "msg-2", snippet: "<<hello>> second" }),
      ])
      .mockResolvedValueOnce([titleRow({ chatId: "chat-1" }), titleRow({ chatId: "chat-2" })]);

    const results = await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "hello",
      limit: 10,
    });

    expect(results.map((r) => `${r.match}:${r.chatId}:${r.messageId ?? "null"}`)).toEqual([
      "content:chat-1:msg-1",
      "content:chat-1:msg-2",
      "title:chat-2:null",
    ]);

    const title = flattenSqlCall(queryCalls()[1]!);
    expect(title.sql).toContain('c."id" NOT IN (');
    expect(title.values).toContain("chat-1");
  });

  it("caps the combined result at limit and skips the title query when content fills it", async () => {
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
      contentRow({ messageId: "msg-1" }),
      contentRow({ messageId: "msg-2" }),
    ]);

    const results = await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "hello",
      limit: 2,
    });

    expect(results).toHaveLength(2);
    expect(queryCalls()).toHaveLength(1);
  });

  it("trims the query for title matching without inlining it", async () => {
    (prisma.$queryRaw as jest.Mock)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    await searchChatMessages({
      workspaceId: WS,
      organizationId: ORG,
      role: "editor",
      ctx: makeCtx([ACTOR]),
      query: "  hello  ",
      limit: 20,
    });

    const title = flattenSqlCall(queryCalls()[1]!);
    expect(title.values).toContain("hello");
    expect(title.sql).not.toContain("hello");
  });
});
