// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * chatCreatedByBackfill — deterministic, idempotent startup backfill (Phase
 * 274, D-02).
 *
 * Populates `chats.createdBy` for legacy rows where it is still NULL. Mirrors
 * `searchVectorMultiBackfill` (D-02): runs once at server startup, only
 * touches rows whose `createdBy` is NULL, and is a no-op when nothing needs
 * resolving.
 *
 * Deterministic resolution order (D-02):
 *   1. PrivacyLedger: if the chat has `privacy_ledger` rows with a non-null
 *      `userId`, `createdBy` = the `userId` of the OLDEST row ordered by
 *      `(createdAt ASC, id ASC)` (the `DISTINCT ON (pl."chatId")` selection).
 *   2. Connector chats: otherwise, if the chat has a `connector_sessions` row
 *      pointing at it, `createdBy` = the widget/connector service-account id
 *      (the same `getServiceAccountId` lookup used by `sessionResolver.ts`).
 *   3. Unresolved: the row stays explicitly NULL — no creator is invented.
 *
 * D-02 residual gap (fail-closed): rows with no PrivacyLedger `userId` and no
 * connector session (e.g. legacy anonymous widget chats with zero ledger rows)
 * stay NULL and are therefore denied by `canAccessChat` to the role-less
 * service account — no invented creator. The `remainingNull` count surfaces
 * that population in the final log line.
 *
 * Idempotency contract: every UPDATE is guarded by `"createdBy" IS NULL`, so a
 * second run returns `{ updated: 0, ledgerUpdated: 0, connectorUpdated: 0 }`
 * whenever every resolvable row already carries an owner. Rows with a
 * non-null `createdBy` are never touched.
 *
 * Batching: each UPDATE is bounded by `LIMIT 500` (T-274-02 — keeps every
 * statement bounded; the loop repeats until zero rows are affected).
 */
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getServiceAccountId } from "./connectors/sessionResolver";

const BATCH_SIZE = 500;

/**
 * Backfill `chats.createdBy` for all resolvable rows where it is NULL, in
 * bounded batches, until no rows remain. Startup-synchronous.
 *
 * @returns `{ updated, ledgerUpdated, connectorUpdated, remainingNull }`
 *   `updated` = ledgerUpdated + connectorUpdated; `remainingNull` = rows still
 *   without a deterministic owner (left NULL).
 */
export async function backfillChatCreatedBy(): Promise<{
  updated: number;
  ledgerUpdated: number;
  connectorUpdated: number;
  remainingNull: number;
}> {
  let ledgerUpdated = 0;
  let connectorUpdated = 0;

  // Step 1 (PrivacyLedger): assign the oldest ledger userId per chat.
  // `oldest` picks one row per chat by (createdAt ASC, id ASC); the candidate
  // subquery bounds the work to 500 chats that still have createdBy NULL and
  // at least one non-null ledger userId.
  for (;;) {
    const res = await prisma.$executeRaw`
      UPDATE "chats" c
      SET "createdBy" = oldest."userId"
      FROM (
        SELECT DISTINCT ON (pl."chatId") pl."chatId", pl."userId"
        FROM "privacy_ledger" pl
        WHERE pl."chatId" IS NOT NULL
          AND pl."userId" IS NOT NULL
        ORDER BY pl."chatId", pl."createdAt" ASC, pl."id" ASC
      ) oldest
      WHERE c."id" = oldest."chatId"
        AND c."createdBy" IS NULL
        AND c."id" IN (
          SELECT c2."id"
          FROM "chats" c2
          WHERE c2."createdBy" IS NULL
            AND EXISTS (
              SELECT 1 FROM "privacy_ledger" pl2
              WHERE pl2."chatId" = c2."id"
                AND pl2."userId" IS NOT NULL
            )
          ORDER BY c2."id"
          LIMIT ${BATCH_SIZE}
        )
    `;
    if (res === 0) break;
    ledgerUpdated += res;
    logger.debug("[backfill] chatCreatedBy ledger batch", {
      module: "backfill",
      event: "chat_created_by_backfill_batch",
      step: "ledger",
      batchUpdated: res,
      total: ledgerUpdated,
    });
  }

  // Step 2 (connector chats): assign the widget/connector service account.
  const serviceUserId = await getServiceAccountId();
  for (;;) {
    const res = await prisma.$executeRaw`
      UPDATE "chats" c
      SET "createdBy" = ${serviceUserId}
      WHERE c."createdBy" IS NULL
        AND c."id" IN (
          SELECT c2."id"
          FROM "chats" c2
          WHERE c2."createdBy" IS NULL
            AND EXISTS (
              SELECT 1 FROM "connector_sessions" cs
              WHERE cs."chatId" = c2."id"
            )
          ORDER BY c2."id"
          LIMIT ${BATCH_SIZE}
        )
    `;
    if (res === 0) break;
    connectorUpdated += res;
    logger.debug("[backfill] chatCreatedBy connector batch", {
      module: "backfill",
      event: "chat_created_by_backfill_batch",
      step: "connector",
      batchUpdated: res,
      total: connectorUpdated,
    });
  }

  // Step 3 (unresolved): count the rows left without a deterministic owner.
  // Never invent a creator — these stay NULL (D-02).
  const remainingNull = await prisma.chat.count({ where: { createdBy: null } });

  const updated = ledgerUpdated + connectorUpdated;

  logger.info("[backfill] chatCreatedBy backfill complete", {
    module: "backfill",
    event: "chat_created_by_backfill",
    updated,
    ledgerUpdated,
    connectorUpdated,
    remainingNull,
  });

  return { updated, ledgerUpdated, connectorUpdated, remainingNull };
}
