// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { MULTI_CONFIG_TSVECTOR } from "./ftsService";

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
