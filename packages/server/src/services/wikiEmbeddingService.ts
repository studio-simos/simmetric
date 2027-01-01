// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import axios from "axios";
import { Prisma } from "@prisma/client";
import { DEFAULT_ORG_ID } from "@simmetric-chat/shared";
import { getEnv } from "../config/env";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import crypto from "crypto";
import { getSetting } from "./systemConfigService";
import { getWikiEmbedTimeoutMs } from "./runtimeSettingsService";
import { MULTI_CONFIG_TSVECTOR } from "./ftsService";
// quick 20261006-ingest-hold-channels (QT-2): the wiki/archive-page embed
// dispatch consumes PAID embedding tokens when the provider is cloud — the
// page embed is metered on the ACTING user's hold-and-settle budget.
import { reserveIngestHold, settleCostHold, settleEmbedRunHold } from "./costQuotaService";
import { QuotaError } from "./quotaService";

/**
 * Index one wiki/archive page (collector embed dispatch + local FTS).
 *
 * quick QT-2 — optional `principal` (LAST positional, additive): when it is
 * set (the MANUAL reindex route) the page's embed cost is reserved on that
 * user's budget BEFORE the dispatch (breach → QuotaError 409, the page is
 * not indexed) and settled AFTER the index completes (estimate-grade settle:
 * the collector embed arm has no usage payload — the reserve IS the charge,
 * same semantics as the ingest-hold); a failed dispatch refunds the hold.
 * When NO principal rides (the hourly consistency healer — owner-neutral
 * system maintenance) the arm stays UN-metered by design.
 */
export async function indexWikiPage(
  archiveId: string,
  pageId: string,
  slug: string,
  title: string,
  bodyText: string,
  principal?: string,
  // Audit fix: force a re-dispatch even when content hash + provider match —
  // a slug rename keeps the content but must refresh the vector metadata's
  // pageSlug (citations/links otherwise point at the old slug).
  force = false,
) {
  const env = getEnv();
  const contentHash = crypto.createHash("sha256").update(bodyText).digest("hex");

  // G-131-17: resolve the current vector provider once per call — SystemConfig
  // wins, env fallback, hard default — mirrors the collector's
  // fetchVectorDbConfig precedence (vectorStore.ts:830). Persisted so the
  // hourly wiki-consistency job can detect provider-switch strandings.
  const currentProvider = (await getSetting("VECTOR_DB_PROVIDER")).value || getEnv().VECTOR_DB_PROVIDER || "lancedb";

  // CR-02 (2026-12-13 review): the collector's wiki-pages route re-embeds EVERY
  // call — it deletes the page's vectors and embeds every chunk before it
  // answers. Dispatching a page that is already indexed at this content and
  // provider therefore pays the provider while the conditional transition
  // below reports count 0; the old code then skipped the settle, leaving the
  // spend unmetered. An unchanged reindex is a true no-op: skip before the
  // reserve AND before the dispatch.
  const indexed = await prisma.archivePage.findUnique({
    where: { id: pageId },
    select: { vectorContentHash: true, vectorProvider: true },
  });
  if (!force && indexed && indexed.vectorContentHash === contentHash && indexed.vectorProvider === currentProvider) {
    logger.info(
      "[wiki-embedding] page already indexed at this content/provider — no dispatch, no settle",
      { pageId },
    );
    return;
  }

  // quick QT-2: the cost wall — reserve on the acting principal (when given)
  // before ANY paid work; breach stops this page's index with the standard
  // 409 QuotaError family.
  let costHoldId = "";
  let tokenHoldId = "";
  if (principal) {
    const hold = await reserveIngestHold(principal, Buffer.byteLength(bodyText, "utf8"));
    costHoldId = hold.costHoldId;
    tokenHoldId = hold.tokenHoldId;
  }
  try {

  // 260721-lrm (D-01): Read the admin-configured EMBEDDING_MODEL system
  // setting and pass it to the collector so archive wiki pages are embedded
  // with the same model the query side uses (hybridSearchService.ts:296).
  // Restores ingest↔query symmetry — archives were the only ingest path
  // not honoring the admin setting. Missing setting → undefined → collector
  // falls back to its configured default (backward-compat).
  const embeddingModelSetting = await getSetting("EMBEDDING_MODEL");
  const embeddingModel = embeddingModelSetting.value || undefined;

  // 2026-09-21 incident: the old hardcoded 60s aborted large wiki pages
  // mid-embedding (local CPU Xenova), surfacing as hourly
  // "[consistency] Reindex failed ... timeout of 60000ms exceeded" log
  // spam with 0 pages healed. WIKI_EMBED_TIMEOUT_MS (default 30 min;
  // 0 = no cap) mirrors COLLECTOR_INGEST_TIMEOUT_MS's operator posture.
  const wikiTimeoutMs = await getWikiEmbedTimeoutMs();

  const embedResponse = await axios.post(`${env.COLLECTOR_URL}/api/ingest/wiki-pages`, {
    archiveId, pageId, slug, title, bodyText, contentHash, embeddingModel,
  }, {
    ...(wikiTimeoutMs > 0 ? { timeout: wikiTimeoutMs } : {}),
    headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
  });
  // quick FT-2: capture the usage the collector returned (additive; absent =
  // the estimate-grade arm below)
  const respUsage = (embedResponse.data as Record<string, unknown> | undefined)?.usage as
    { embeddingTokens?: number; model?: string } | undefined;
  let reportedUsage: { embeddingTokens: number; model: string } | null = null;
  if (respUsage && typeof respUsage.embeddingTokens === "number" && respUsage.embeddingTokens > 0) {
    reportedUsage = { embeddingTokens: respUsage.embeddingTokens, model: respUsage.model ?? "unknown" };
  }

  // Maintain the tsvector FTS column (quick 260811-lxh) — best-effort,
  // non-blocking: the vector index is the primary path; FTS lag is
  // preferable to failing the index call. NUL-byte sanitize first: Postgres
  // rejects 0x00 in text columns (SQLSTATE 22021) and wiki page bodies come
  // from markdown imports that may carry embedded NULs.
  const safeBodyText = bodyText.replaceAll("\u0000", "");
  try {
    await prisma.$executeRaw`
      UPDATE "archive_pages" ap
      SET "searchVector" = to_tsvector('english', ${safeBodyText}),
          "searchVectorMulti" = (
            SELECT ${Prisma.raw(MULTI_CONFIG_TSVECTOR)}
            FROM (SELECT ${safeBodyText}::text AS t) AS t
          )
      WHERE ap."id" = ${pageId}
    `;
  } catch (err: unknown) {
    logger.warn("[wiki-embedding] Failed to update searchVector", {
      pageId,
      error: (err as Error).message,
    });
  }

  // The hash write stays a CONDITIONAL transition so a concurrent caller
  // cannot overwrite a newer hash; the idempotency guard for the PAID dispatch
  // is the unchanged-content early return at the top of this function (the
  // collector re-embeds every call, so the count alone would not have been a
  // sound guard). The `null` arms are mandatory: SQL `{ not: x }` does not
  // match NULL, so without them a first index (null hash/provider) would take
  // `count === 0`. A provider switch still re-embeds.
  const transition = await prisma.archivePage.updateMany({
    where: {
      id: pageId,
      OR: [
        { vectorContentHash: { not: contentHash } },
        { vectorContentHash: null },
        { vectorProvider: { not: currentProvider } },
        { vectorProvider: null },
      ],
    },
    data: { vectorContentHash: contentHash, vectorProvider: currentProvider, lastIndexedAt: new Date() },
  });

  // quick QT-2 + FT-2: when the collector REPORTED the embed's cloud usage
  // the settle goes through the LEDGER (settleEmbedRunHold: the row priced —
  // SC-4 fallback when unpriced, never free; the estimate w/o a priced row
  // would evaporate at the reconcile) + the token wall's EXACT true-up; the
  // no-usage arms keep the estimate-grade settle (the local embeds' reserve
  // = 0 → net-zero by construction). Every path here follows a dispatched
  // (paid) collector call, so the settle runs even when the metadata
  // transition lost a race; the unchanged-content retry never dispatches and
  // therefore never settles (CR-02, 2026-12-13 review).
  if (transition.count === 0) {
    // The metadata write lost a concurrency race — but the collector call
    // above DID perform the paid embed, so this call's usage still settles.
    // The idempotent-retry guard lives in the early return above, where an
    // unchanged page never dispatches at all (CR-02, 2026-12-13 review).
    logger.info(
      "[wiki-embedding] index metadata written by a concurrent call — settling this call's real usage",
      { pageId },
    );
  }
  if (reportedUsage && principal) {
    // 267 (WR-05): the ledger row carries the OWNING archive's organization,
    // resolved FROM THE ROW — jobs run outside the request ALS, so
    // getTenantContext() must never be consulted here. Archive.organizationId
    // is non-null (schema default); an unresolvable row falls back to
    // DEFAULT_ORG_ID inside settleEmbedRunHold.
    const archiveOrg = await prisma.archive.findUnique({
      where: { id: archiveId },
      select: { organizationId: true },
    });
    await settleEmbedRunHold(costHoldId, tokenHoldId, principal, {
      embeddingTokens: reportedUsage.embeddingTokens,
      model: reportedUsage.model,
      workspaceId: `archive:${archiveId}`,
      organizationId: archiveOrg?.organizationId ?? DEFAULT_ORG_ID,
    });
  } else {
    if (costHoldId) await settleCostHold(costHoldId, null, { holdKind: "cost" });
    if (tokenHoldId) await settleCostHold(tokenHoldId, null, { holdKind: "tokens" });
  }

  logger.info(`[wiki-embedding] Indexed page ${pageId} for archive ${archiveId}`);
  } catch (err) {
    // refund both walls — the embed never landed
    if (costHoldId) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
    if (tokenHoldId) await settleCostHold(tokenHoldId, 0, { holdKind: "tokens" });
    throw err;
  }
}

export async function indexAllWikiPages(archiveId: string, principal?: string) {
  const pages = await prisma.archivePage.findMany({
    where: { archiveId, deletedAt: null },
    select: { id: true, slug: true, title: true, bodyText: true },
  });

  for (const page of pages) {
    try {
      await indexWikiPage(archiveId, page.id, page.slug, page.title, page.bodyText, principal);
    } catch (err: unknown) {
      // quick QT-2: a quota breach (the manual-reindex wall) HALTS the loop —
      // no paid embeds beyond the budget; the system arms (no principal) never
      // throw QuotaError. Generic per-page failures keep the continue semantics.
      if (err instanceof QuotaError) throw err;
  const message = err instanceof Error ? err.message : String(err);
      logger.error(`[wiki-embedding] Failed to index page ${page.id}`, { error: message });
    }
  }

  logger.info(`[wiki-embedding] Indexed ${pages.length} pages for archive ${archiveId}`);
}

export async function deleteWikiVectors(pageId: string) {
  const env = getEnv();
  try {
    await axios.delete(`${env.COLLECTOR_URL}/api/ingest/wiki-pages/${pageId}`, {
      timeout: 10000,
      headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.warn(`[wiki-embedding] Failed to delete vectors for page ${pageId}`, { error: message });
  }
  // Best-effort: the row may already be hard-deleted (generated-pages
  // cleanup) — the vector delete above is the load-bearing step.
  try {
    await prisma.archivePage.update({
      where: { id: pageId },
      data: { vectorContentHash: null, vectorProvider: null, lastIndexedAt: null },
    });
  } catch (err: unknown) {
    logger.debug(`[wiki-embedding] vector-state reset skipped for ${pageId}`, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
