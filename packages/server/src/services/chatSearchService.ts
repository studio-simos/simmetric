// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { MULTI_CONFIG_TSVECTOR, MULTI_CONFIG_TSQUERY } from "./ftsService";
import type { AccessContext } from "./accessService";

/** Maximum characters returned in a plain-text `ts_headline` snippet. */
const SNIPPET_MAX_CHARS = 200;

/** Row shape of `searchChatMessages` (matches the shared result schema). */
export interface ChatSearchResultRow {
  chatId: string;
  chatTitle: string;
  messageId: string | null;
  role: "user" | "assistant" | "system" | null;
  snippet: string | null;
  createdAt: string;
  match: "content" | "title";
}

export interface SearchChatMessagesParams {
  workspaceId: string;
  organizationId: string;
  role: string | null;
  ctx: AccessContext;
  query: string;
  limit: number;
}

/**
 * WR-08 sanitizer (mirrors ftsService/archiveSearch): strip the full
 * `to_tsquery` metacharacter set, then AND-join the surviving terms.
 */
function sanitizeSearchQuery(query: string): string {
  return query
    .replace(/[&|!():*"'><\\-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" & ");
}

/**
 * Translate the Phase 274 access decision into a raw-SQL predicate on the
 * `chats c` alias. All workspace/organization/soft-delete predicates always
 * apply; when the actor holds no workspace role the creator scope is added
 * (admin terminal → self id; otherwise the visible-user set). An empty visible
 * set fails closed (returns `null`, caller returns `[]` — never `IN ()`).
 */
function buildAccessFragment(
  workspaceId: string,
  organizationId: string,
  role: string | null,
  ctx: AccessContext,
): Prisma.Sql | null {
  let creatorClause: Prisma.Sql = Prisma.empty;
  if (role === null) {
    const visibleUserIds = ctx.scope.visibleUserIds;
    if (visibleUserIds !== null && visibleUserIds.length === 0) {
      return null;
    }
    creatorClause =
      visibleUserIds === null
        ? Prisma.sql`AND c."createdBy" = ${ctx.actor.userId}`
        : Prisma.sql`AND c."createdBy" IN (${Prisma.join(visibleUserIds)})`;
  }
  return Prisma.sql`c."workspaceId" = ${workspaceId} AND c."organizationId" = ${organizationId} AND c."deletedAt" IS NULL ${creatorClause}`;
}

/**
 * Normalize a `ts_headline` fragment into plain text: strip ONLY the injected
 * `<<`/`>>` sentinels (never arbitrary tags that belong to the content),
 * collapse whitespace and cap at 200 characters.
 */
function normalizeSnippet(raw: unknown): string {
  const text = typeof raw === "string" ? raw : raw == null ? "" : String(raw);
  const stripped = text.replace(/<<|>>/g, "");
  const collapsed = stripped.replace(/\s+/g, " ").trim();
  return collapsed.slice(0, SNIPPET_MAX_CHARS);
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

interface ContentHitRow {
  chatId: string;
  chatTitle: string;
  messageId: string;
  role: string | null;
  snippet: string | null;
  createdAt: Date | string;
  match: string;
}

interface TitleHitRow {
  chatId: string;
  chatTitle: string;
  createdAt: Date | string;
  match: string;
}

function normalizeRole(role: string | null): "user" | "assistant" | "system" | null {
  return role === "user" || role === "assistant" || role === "system" ? role : null;
}

/**
 * Access-scoped multi-config full-text search over chat messages and titles
 * (Phase 276, SEARCH-02, D-04/D-05/D-06/D-10).
 *
 * All predicates (workspace, organization, chat/message soft-delete, Phase 274
 * access predicate) are applied inside SQL BEFORE ranking and `ts_headline`.
 * Raw SQL bypasses the Prisma tenantScope extension, so `organizationId` is
 * bound explicitly. Content matches come first (rank DESC, deterministic
 * tiebreaker), then title-only matches for chats not already returned.
 */
export async function searchChatMessages(
  params: SearchChatMessagesParams,
): Promise<ChatSearchResultRow[]> {
  const { workspaceId, organizationId, role, ctx, query, limit } = params;

  const safeQuery = sanitizeSearchQuery(query);
  if (!safeQuery) return [];
  if (limit <= 0) return [];

  const rawQuery = query.trim();
  if (!rawQuery) return [];

  const accessFragment = buildAccessFragment(workspaceId, organizationId, role, ctx);
  if (accessFragment === null) return [];

  const contentHits = await prisma.$queryRaw<ContentHitRow[]>`
    WITH q AS (
      SELECT ${Prisma.raw(MULTI_CONFIG_TSQUERY)} AS tsq
      FROM (SELECT ${safeQuery}::text AS q) AS q
    ),
    hits AS (
      SELECT
        c."id" AS "chatId",
        c."name" AS "chatTitle",
        cm."id" AS "messageId",
        cm."role" AS "role",
        cm."content" AS "content",
        cm."createdAt" AS "createdAt",
        ts_rank(cm."searchVectorMulti", (SELECT tsq FROM q)) AS "rank",
        COALESCE(cm."updatedAt", cm."createdAt") AS "sortAt"
      FROM "chat_messages" cm
      JOIN "chats" c ON c."id" = cm."chatId"
      WHERE cm."searchVectorMulti" @@ (SELECT tsq FROM q)
        AND cm."deletedAt" IS NULL
        AND ${accessFragment}
      ORDER BY "rank" DESC, "sortAt" DESC, cm."id" DESC
      LIMIT ${limit}
    )
    SELECT
      "chatId",
      "chatTitle",
      "messageId",
      "role",
      ts_headline(
        'simple',
        "content",
        (SELECT tsq FROM q),
        'StartSel=<<,StopSel=>>,MaxWords=35,MinWords=10,MaxFragments=1'
      ) AS "snippet",
      "createdAt",
      'content' AS "match"
    FROM hits
    ORDER BY "rank" DESC, "sortAt" DESC, "messageId" DESC
  `;

  const contentRows: ChatSearchResultRow[] = [];
  const seenKeys = new Set<string>();
  const contentChatIds = new Set<string>();
  for (const row of contentHits) {
    const key = `${row.chatId}:${row.messageId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    contentChatIds.add(row.chatId);
    contentRows.push({
      chatId: row.chatId,
      chatTitle: row.chatTitle,
      messageId: row.messageId,
      role: normalizeRole(row.role),
      snippet: normalizeSnippet(row.snippet),
      createdAt: toIsoString(row.createdAt),
      match: "content",
    });
  }

  if (contentRows.length >= limit) {
    return contentRows.slice(0, limit);
  }

  const remaining = limit - contentRows.length;
  const contentIdList = Array.from(contentChatIds);
  const excludeContentChats =
    contentIdList.length > 0
      ? Prisma.sql`AND c."id" NOT IN (${Prisma.join(contentIdList)})`
      : Prisma.empty;

  const titleHits = await prisma.$queryRaw<TitleHitRow[]>`
    SELECT
      c."id" AS "chatId",
      c."name" AS "chatTitle",
      c."createdAt" AS "createdAt",
      'title' AS "match"
    FROM "chats" c
    WHERE strpos(lower(c."name"), lower(${rawQuery})) > 0
      AND ${accessFragment}
      ${excludeContentChats}
    ORDER BY c."updatedAt" DESC, c."id" DESC
    LIMIT ${remaining}
  `;

  const titleRows: ChatSearchResultRow[] = [];
  for (const row of titleHits) {
    if (contentChatIds.has(row.chatId)) continue;
    titleRows.push({
      chatId: row.chatId,
      chatTitle: row.chatTitle,
      messageId: null,
      role: null,
      snippet: null,
      createdAt: toIsoString(row.createdAt),
      match: "title",
    });
  }

  return [...contentRows, ...titleRows].slice(0, limit);
}

/**
 * Recompute `ChatMessage.searchVectorMulti` from the row's stored canonical
 * `content` (Phase 276, SEARCH-01, D-02).
 *
 * The update reads the persisted `content` column (never a caller-supplied
 * string) and binds `messageId` as a parameter; the shared 7-config fragment is
 * injected via `Prisma.raw` only. Idempotent: safe to call after create or a
 * content update, and re-running produces the same tsvector.
 *
 * Best-effort: a failure is logged and does NOT throw — the message write has
 * already succeeded; a failed index leaves the row NULL so the startup backfill
 * self-heals it on the next boot (never turns a successful write into a 500).
 */
export async function indexChatMessageVector(messageId: string): Promise<void> {
  try {
    await prisma.$executeRaw`
      UPDATE "chat_messages" cm
      SET "searchVectorMulti" = (
        SELECT ${Prisma.raw(MULTI_CONFIG_TSVECTOR)}
        FROM (SELECT cm."content"::text AS t) AS t
      )
      WHERE cm."id" = ${messageId}
    `;
  } catch (err: unknown) {
    logger.warn("[chat-search] failed to update searchVectorMulti", {
      messageId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
