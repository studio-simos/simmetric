// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * chatSearchVectorMultiBackfill — idempotent startup backfill (Phase 276,
 * SEARCH-01, D-03).
 *
 * Populates the `searchVectorMulti` column (7-config concatenated tsvector:
 * english||italian||german||french||spanish||russian||simple) on
 * `chat_messages` for rows where it is still NULL. Mirrors
 * `searchVectorMultiBackfill` (D-03): runs once at server startup, only
 * touches rows that need correction, and is a no-op when there is nothing to
 * fix.
 *
 * Idempotency contract: the `WHERE ... "searchVectorMulti" IS NULL` guard
 * means re-execution after the first run returns `{ messages: 0 }`.
 *
 * Batching: each statement is bounded by `LIMIT 500` (T-276-03 — keeps every
 * UPDATE bounded; the loop repeats until zero rows are affected).
 *
 * Soft-delete alignment (D-03): only rows whose own `deletedAt` is NULL AND
 * whose parent chat has `deletedAt` IS NULL are indexed — tombstoned messages
 * and messages in tombstoned chats are never modified, keeping the invariant
 * "indexed = live canonical".
 *
 * The multi-config expression is the shared `MULTI_CONFIG_TSVECTOR` fragment
 * from ftsService.ts (single source of truth). The fragment is parameterized on
 * the column alias `t`; the correlated subquery binds the row's canonical
 * `content` column to `t` so the expression is evaluated per-row by Postgres.
 */
import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { MULTI_CONFIG_TSVECTOR } from "./ftsService";

const BATCH_SIZE = 500;

/**
 * Backfill `searchVectorMulti` for all live chat messages where it is NULL, in
 * bounded batches, until no rows remain. Startup-synchronous.
 *
 * @returns `{ messages }` — rows updated.
 */
export async function backfillChatSearchVectorMulti(): Promise<{
  messages: number;
}> {
  let messages = 0;

  for (;;) {
    const res = await prisma.$executeRaw`
      UPDATE "chat_messages" cm
      SET "searchVectorMulti" = (
        SELECT ${Prisma.raw(MULTI_CONFIG_TSVECTOR)}
        FROM (SELECT cm."content"::text AS t) AS t
      )
      WHERE cm."id" IN (
        SELECT cm2."id"
        FROM "chat_messages" cm2
        JOIN "chats" c ON c."id" = cm2."chatId"
        WHERE cm2."searchVectorMulti" IS NULL
          AND cm2."deletedAt" IS NULL
          AND c."deletedAt" IS NULL
        LIMIT ${BATCH_SIZE}
      )
    `;
    if (res === 0) break;
    messages += res;
    logger.info(
      `[backfill] chatSearchVectorMulti batch: ${res} rows (total ${messages})`,
    );
  }

  logger.info("[backfill] chatSearchVectorMulti backfill complete", {
    module: "backfill",
    event: "chat_search_vector_multi_backfill",
    messages,
  });

  return { messages };
}
