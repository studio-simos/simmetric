// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { logEvent } from "./eventLogService";
import { resolveArchiveOrganizationId } from "./archiveOrg";
// quick 20261006-ingest-hold-channels (QT-2): the OCR ingest wall — the vision
// pipeline consumes PAID tokens per page; the reserve/settle ride the user's
// hold-and-settle budget (estimate-grade metering).
import { reserveUsageHold, settleCostHold, settleOcrRunHold, getFallbackRatesCents, fallbackCost, centsRound } from "./costQuotaService";
import { QuotaError } from "./quotaService";

/** quick QT-2 (20261006-ingest-hold-channels): conservative per-page vision
 * input-token budget — image + prompt ≈ 2000 tokens (no per-model vision
 * pricing exists; the reserve is estimate-grade by design). */
const OCR_FALLBACK_INPUT_TOKENS_PER_PAGE = 2000;
import fs from "fs/promises";
import path from "path";

// Phase 185 D-09: jobs run OUTSIDE the request ALS — org is resolved FROM THE
// ROW (never the ambient tenant-context read); ambient ALS reads in jobs are
// bugs (Pitfall 8).
// Disposition: OcrJob rows carry organizationId (Phase 182); the pipeline's
// file IO is archive-local (storage/archives/<archiveId>) and its model/config
// resolution is global getSetting — no org-scoped provider call exists today,
// so no per-row org consumption is needed. When one is added, read
// row.organizationId (the full-row loads here already carry it) — never the
// ambient store. resetStaleJobs/getActiveJobCount/getNextPendingJob/
// cleanupOrphanedRawFiles operate platform-level across ALL orgs by design
// (orphan recovery + concurrency limiting + disk reclamation — absent ALS
// store semantics, 185-01 spike probe 9: the scoped extension skips absent
// stores, so these updateMany/count/findFirst queries are NOT silently
// narrowed).

// ---------------------------------------------------------------------------
// Result shape helpers — reduces `as any` proliferation on Prisma JsonValue
// ---------------------------------------------------------------------------

export interface OcrJobResultData {
  qualityScore?: number;
  totalTokens?: number;
  totalDurationMs?: number;
  hasUnverified?: boolean;
  /** 260829-lkq: count of pages whose markdown carries a [FAILED: marker */
  failedPages?: number;
  sourceUrl?: string;
  contentHash?: string;
  // D-13: draft filePath for unified-upload KB leg (set by createOcrJob)
  filePath?: string;
  isDraftSource?: boolean;
  // D-14: optional mimeType hint for image branch detection in processOcrJob
  mimeType?: string;
  pageResults?: Array<{
    pageNumber: number;
    markdown: string;
    imagePath?: string;
    tokensUsed: number;
    durationMs: number;
    /** Phase 205 D-14: time-to-first-token passthrough (additive optional) */
    ttftMs?: number;
  }>;
  qualityScoreDetail?: { overall: number; breakdown: string };
  credibilityScore?: { score: number; explanation: string; signals?: Record<string, boolean> };
  extractedTitle?: string;
  originalFileName?: string;
  siteName?: string | null;
  fileName?: string;
  approved?: boolean;
  approvedAt?: string;
  approvedBy?: string;
  rejected?: boolean;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectionReason?: string | null;
  userCorrectedScore?: number;
}

/**
 * Safely parse an OcrJob.result JSON column into a typed object.
 */
export function parseOcrJobResult(
  result: unknown
): OcrJobResultData {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return {};
  }
  return result as OcrJobResultData;
}

/**
 * Create a new OcrJob in PENDING status.
 *
 * @param archiveId - Target archive ID
 * @param type - Job type: "OCR" or "URL"
 * @param userId - Creator user ID
 * @param sourceFileName - Optional source filename (for OCR jobs)
 * @param modelName - Optional model name (for OCR jobs)
 * @param sourceUrl - Optional source URL (for URL jobs, stored in result JSON)
 * @param ocrMode - Optional OCR mode (text, table, figure, generic)
 * @param customInstructions - Optional custom instructions for the OCR job
 * @param filePath - Optional draft filePath (D-13, unified-upload KB leg).
 *   When provided, the pipeline reads the file from this path directly and
 *   skips fs.unlink (Pitfall 2 — the draft file must survive for the RAG leg
 *   of a "both" fan-out). Persisted in result JSON as { filePath, isDraftSource: true }.
 */
export async function createOcrJob(
  archiveId: string,
  type: "OCR" | "URL",
  userId: string,
  sourceFileName?: string,
  modelName?: string,
  sourceUrl?: string,
  ocrMode?: string,
  customInstructions?: string,
  filePath?: string,
) {
  // D-08: UncheckedCreateInput accepts the scalar FKs (archiveId, createdBy)
  // directly, matching the existing object-literal shape. The checked
  // OcrJobCreateInput requires relation connects (`archive: { connect }`),
  // which would force a structural rewrite — out of scope for this type-only
  // refactor. The `result` sub-field is JSON, narrowed via InputJsonValue.
  const data: Prisma.OcrJobUncheckedCreateInput = {
    archiveId,
    // Audit fix: inherit the archive's org explicitly — the column defaults
    // to DEFAULT_ORG_ID, which hid the row from its own tenant.
    organizationId: await resolveArchiveOrganizationId(archiveId),
    type,
    status: "PENDING",
    createdBy: userId,
    sourceFileName,
    modelName,
    ocrMode,
    customInstructions,
  };

  // Build result JSON: merge sourceUrl (URL jobs) and filePath (draft sources).
  // Spread existing keys first so filePath/isDraftSource do NOT overwrite sourceUrl.
  const result: Record<string, unknown> = {};
  if (type === "URL" && sourceUrl) {
    result.sourceUrl = sourceUrl;
  }
  if (filePath) {
    result.filePath = filePath;
    result.isDraftSource = true;
  }
  if (Object.keys(result).length > 0) {
    // D-08: `result` is a plain Record<string, unknown>; the OcrJob.result
    // column is Prisma.JsonValue (InputJsonValue at write time). The
    // accumulated object literal is JSON-serializable by construction
    // (string + boolean values only), so the narrowing cast is honest.
    data.result = result as Prisma.InputJsonValue;
  }

  const job = await prisma.ocrJob.create({ data });

  // Fire-and-forget event log
  logEvent("ocr_job", job.id, "job.created", userId, {
    archiveId,
    type,
  }).catch((err: Error) => {
    logger.error("[ocr] Failed to log job creation event", {
      jobId: job.id,
      error: err.message,
    });
  });

  return job;
}

/**
 * Start an OcrJob — sets status to PROCESSING.
 *
 * @param jobId - Job ID to start
 * @param totalPages - Total number of pages to process
 */
export async function startOcrJob(jobId: string, totalPages: number) {
  // quick QT-2: THE OCR ingest wall — vision pages consume PAID tokens (the
  // vision model); the estimate derives from the EXISTING fallback rates × a
  // conservative per-page input-token budget (no per-model vision pricing
  // exists — estimate-grade metering, the same grade as the size-based
  // ingest-hold). The principal = the job's createdBy (the user whose ingest
  // it is). Breach → the job flips FAILED and the wall blocks the ingest.
  const job = await prisma.ocrJob.findUnique({ where: { id: jobId }, select: { createdBy: true, result: true } });
  let costHoldId = "";
  let tokenHoldId = "";
  if (job) {
    const estimatedTokens = totalPages * OCR_FALLBACK_INPUT_TOKENS_PER_PAGE;
    try {
      const rates = await getFallbackRatesCents();
      const est = fallbackCost(rates, estimatedTokens, 0);
      // quick QT-4: the DUAL wall — the € budget + the token-count budget in
      // ONE reserve (the token estimate = the raw page-tokens count).
      const hold = await reserveUsageHold(job.createdBy, {
        estimateCents: centsRound(est.totalCost),
        estimateTokens: estimatedTokens,
      });
      costHoldId = hold.costHoldId;
      tokenHoldId = hold.tokenHoldId;
    } catch (err: unknown) {
      if (err instanceof QuotaError) {
        await prisma.ocrJob.update({
          where: { id: jobId },
          data: { status: "FAILED", error: "Cost quota reached — OCR ingest stopped (plan budget exhausted)" },
        });
        logger.warn(`[ocr] Job ${jobId} blocked at start: cost quota exhausted`, { jobId, totalPages });
        throw err; // the worker's failure arm records the terminal state again (idempotent)
      }
      throw err;
    }
  }

  await prisma.ocrJob.update({
    where: { id: jobId },
    data: {
      status: "PROCESSING",
      totalPages,
      currentPage: 1,
      progress: 0,
      // QT-2: persist the hold id in the job's result JSON (no schema change —
      // the terminal arms read it back for the settle/refund).
      ...(costHoldId || tokenHoldId
        ? {
            result: {
              ...(job?.result && typeof job.result === "object" && !Array.isArray(job.result)
                ? (job.result as Record<string, unknown>)
                : {}),
              costHoldId,
              ...(tokenHoldId ? { tokenHoldId } : {}),
            } as Prisma.InputJsonValue,
          }
        : {}),
    },
  });

  logger.info("[ocr] Job started", { jobId, totalPages, costHoldId: costHoldId || undefined });
}

/**
 * Update job progress during processing.
 * Progress is clamped to 0-100 range.
 *
 * @param jobId - Job ID to update
 * @param data - Progress data: processedPages, progress (0-100), currentPage
 */
export async function updateJobProgress(
  jobId: string,
  data: { processedPages: number; progress: number; currentPage: number }
) {
  const clampedProgress = Math.max(0, Math.min(100, data.progress));

  await prisma.ocrJob.update({
    where: { id: jobId },
    data: {
      processedPages: data.processedPages,
      progress: clampedProgress,
      currentPage: data.currentPage,
    },
  });

  // quick 260918-p3h (D-2): mirror the OCR page-loop progress onto the
  // owning ArchiveImportJob so the KB leg surfaces a live % in the pending
  // panel. Keyed on the server-side OcrJob id read from our own row
  // (never client input) — same raw-SQL disposition class as the
  // document_chunks unnest write (T-185-10 / T-P3H-05): reachable only from
  // server-internal pipeline code with an id proven same-org upstream.
  // Wrapped best-effort: standalone OCR jobs have no AIJ — a miss must
  // never fail the progress write.
  try {
    await prisma.$executeRaw`
      UPDATE "archive_import_jobs"
      SET "progress" = ${clampedProgress}
      WHERE "result"->>'ocrJobId' = ${jobId} AND "status" = 'PROCESSING'
    `;
  } catch (mirrorErr: unknown) {
    const mirrorMessage = mirrorErr instanceof Error ? mirrorErr.message : String(mirrorErr);
    logger.warn("[ocr] AIJ progress mirror failed (best-effort)", {
      jobId,
      error: mirrorMessage,
    });
  }
}

/**
 * quick 260918-p3h (D-3): cooperative cancellation for a running OCR job.
 * Loads the job; null when missing (404-shape at the route); returns the job
 * UNCHANGED when already terminal (CANCELLED/COMPLETED/FAILED — idempotent);
 * else flips to CANCELLED(+cancelledAt, error message). The running
 * pipeline's between-page getOcrJobStatus check then trips and the pipeline
 * stops WITHOUT the failOcrJob side effects (OcrJobCancelledError arm).
 *
 * @param jobId - Job ID to cancel
 * @param message - Reason stored in the error column
 * @returns The updated job, the unchanged job (already terminal), or null when not found
 */
export async function cancelOcrJob(jobId: string, message = "Cancelled by user") {
  const job = await prisma.ocrJob.findUnique({ where: { id: jobId } });
  if (!job) {
    return null;
  }
  if (job.status === "CANCELLED" || job.status === "COMPLETED" || job.status === "FAILED") {
    logger.info("[ocr] Cancel skipped: job already terminal", { jobId, status: job.status });
    return job;
  }
  const updated = await prisma.ocrJob.update({
    where: { id: jobId },
    data: { status: "CANCELLED", cancelledAt: new Date(), error: message },
  });

  // quick QT-2: the ingest stopped by the user — refund the holds.
  const { costHoldId, tokenHoldId } = await jobRunHolds(jobId);
  if (costHoldId) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
  if (tokenHoldId) await settleCostHold(tokenHoldId, 0, { holdKind: "tokens" });

  logger.info("[ocr] Job cancelled", { jobId });
  return updated;
}

/**
 * quick QT-2 (20261006-ingest-hold-channels): read the job's cost hold
 * from the persisted result JSON (no schema change — startOcrJob stores it
 * inside the existing result blob). "" = no hold (unlimited principal or
 * pre-hold failure site).
 */
async function jobRunHolds(jobId: string): Promise<{
  createdBy: string;
  modelName: string | null;
  costHoldId: string;
  tokenHoldId: string;
  totalTokens: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  workspaceId: string | null;
  /** 267 (WR-05): the job row's owning organization — the metering tenant. */
  organizationId: string | null;
}> {
  const job = await prisma.ocrJob.findUnique({ where: { id: jobId }, select: { createdBy: true, modelName: true, result: true, organizationId: true } });
  const r = job?.result;
  const rec = r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : ({} as Record<string, unknown>);
  const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
  return {
    createdBy: job?.createdBy ?? "",
    modelName: job?.modelName ?? null,
    costHoldId: str(rec.costHoldId) ?? "",
    tokenHoldId: str(rec.tokenHoldId) ?? "",
    totalTokens: num(rec.totalTokens),
    promptTokens: num(rec.promptTokens),
    completionTokens: num(rec.completionTokens),
    workspaceId: str(rec.workspaceId),
    organizationId: job?.organizationId ?? null,
  };
}

/**
 * quick 260918-p3h (D-3): minimal status read for the OCR pipeline's
 * cooperative cancellation check (select-status-only projection).
 *
 * @param jobId - Job ID to read
 * @returns The OcrJobStatus value, or null when the job is missing
 */
export async function getOcrJobStatus(jobId: string): Promise<string | null> {
  const job = await prisma.ocrJob.findUnique({
    where: { id: jobId },
    select: { status: true },
  });
  return job?.status ?? null;
}

/**
 * Complete an OcrJob — sets status to COMPLETED with final result.
 *
 * @param jobId - Job ID to complete
 * @param result - Final result metadata
 */
export async function completeOcrJob(
  jobId: string,
  result: {
    totalPages?: number;
    qualityScore?: number;
    totalTokens?: number;
    // quick FT-2 (20261006-ocr-pricing): the usage-ledger split + the vision
    // model — the settle reads them for the WorkspaceTokenUsage row + the
    // token wall's exact true-up.
    promptTokens?: number;
    completionTokens?: number;
    model?: string;
    totalDurationMs?: number;
    hasUnverified?: boolean;
    /** 260829-lkq: pages that ended with a [FAILED: marker (truthful summaries) */
    failedPages?: number;
  },
  fullResult?: Record<string, unknown>
) {
  const resultToStore = (fullResult ?? result) as Prisma.InputJsonValue;
  // The completion is a CONDITIONAL
  // transition from a non-terminal state. The transitioned count is the only
  // idempotency guard — a retried completion of an already-terminal run must
  // not settle a second time (and, with the empty-hold arm enabled, must not
  // write a second priced row).
  const transition = await prisma.ocrJob.updateMany({
    where: { id: jobId, status: { in: ["PENDING", "PROCESSING"] } },
    data: {
      status: "COMPLETED",
      progress: 100,
      result: resultToStore,
      processedPages: result.totalPages,
    },
  });
  if (transition.count === 0) {
    // The run is already terminal (retry or a race) — no second settle.
    logger.info("[ocr] Complete skipped: job already terminal", { jobId });
    return;
  }

  // quick QT-2/QT-4 + FT-2 (20261006-ocr-pricing): the OCR settle through the
  // LEDGER — the usage row (priced / SC-4 fallback-priced when unpriced —
  // never free: a settled estimate with no priced row would evaporate at the
  // reconcile) + BOTH walls trued-up (the cost = the row's cents; the tokens
  // = the raw p+c sum). The zero-token CPU runs settle 0, no row.
  const run = await jobRunHolds(jobId);
  await settleOcrRunHold(run.costHoldId, run.tokenHoldId, run.createdBy, {
    promptTokens: result.promptTokens ?? run.promptTokens ?? 0,
    completionTokens: result.completionTokens ?? run.completionTokens ?? 0,
    model: result.model ?? run.modelName ?? "",
    workspaceId: run.workspaceId,
    // 267 (WR-05): the ledger row carries the job row's organization, never
    // the schema default and never the request ALS (jobs run outside it).
    organizationId: run.organizationId,
  });

  // Fire-and-forget event log
  logEvent("ocr_job", jobId, "job.completed", null, {
    ...result,
  }).catch((err: Error) => {
    logger.error("[ocr] Failed to log job completion event", {
      jobId,
      error: err.message,
    });
  });

  logger.info("[ocr] Job completed", { jobId, ...result });
}

/**
 * Fail an OcrJob — sets status to FAILED with error message.
 * Error message is sanitized: no stack traces.
 *
 * @param jobId - Job ID to fail
 * @param errorMessage - Human-readable error description
 */
export async function failOcrJob(jobId: string, errorMessage: string) {
  await prisma.ocrJob.update({
    where: { id: jobId },
    data: {
      status: "FAILED",
      error: errorMessage,
    },
  });

  // quick QT-2: the ingest did NOT complete — refund the holds (many
  // pre-start failures have no hold: jobUsageHolds returns "" → no-op).
  const { costHoldId, tokenHoldId } = await jobRunHolds(jobId);
  if (costHoldId) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
  if (tokenHoldId) await settleCostHold(tokenHoldId, 0, { holdKind: "tokens" });

  logger.error("[ocr] Job failed", { jobId, error: errorMessage });
}

/**
 * Get a single OcrJob by ID.
 *
 * @param jobId - Job ID to retrieve
 * @returns OcrJob or null if not found
 */
export async function getOcrJob(jobId: string) {
  return prisma.ocrJob.findUnique({ where: { id: jobId } });
}

/**
 * Get all OcrJobs for an archive, ordered by creation date descending.
 *
 * @param archiveId - Archive ID to query
 */
export async function getOcrJobsByArchive(archiveId: string) {
  return prisma.ocrJob.findMany({
    where: { archiveId },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Delete an OcrJob by ID, verifying it belongs to the specified archive.
 * Hard-deletes the job record (OCR jobs are transient, not soft-deleted).
 *
 * @param jobId - Job ID to delete
 * @param archiveId - Expected archive ID (ownership check)
 * @returns true if deleted, false if job not found or doesn't belong to archive
 */
export async function deleteOcrJob(
  jobId: string,
  archiveId: string
): Promise<boolean> {
  const job = await prisma.ocrJob.findUnique({ where: { id: jobId } });
  if (!job || job.archiveId !== archiveId) {
    return false;
  }

  await prisma.ocrJob.delete({ where: { id: jobId } });

  // Fire-and-forget event log
  logEvent("ocr_job", jobId, "job.deleted", null, {
    archiveId,
    type: job.type,
    status: job.status,
  }).catch((err: Error) => {
    logger.error("[ocr] Failed to log job deletion event", {
      jobId,
      error: err.message,
    });
  });

  logger.info("[ocr] Job deleted", { jobId, archiveId });
  return true;
}

/**
 * Reset stale PROCESSING jobs back to PENDING.
 * Threshold: 5 minutes (300,000ms).
 * Used on server restart to recover orphaned jobs.
 *
 * @returns Number of jobs reset
 */
export async function resetStaleJobs(): Promise<number> {
  const threshold = new Date(Date.now() - 300_000); // 5 minutes ago

  const result = await prisma.ocrJob.updateMany({
    where: {
      status: "PROCESSING",
      updatedAt: { lt: threshold },
    },
    data: { status: "PENDING" },
  });

  if (result.count > 0) {
    logger.info(`[ocr] Reset ${result.count} stale jobs to PENDING`);
  }

  return result.count;
}

/**
 * Count currently processing jobs.
 * Used by concurrency limiter to cap simultaneous jobs.
 * Only counts PROCESSING (not PENDING) — PENDING jobs are waiting
 * to be dispatched, not consuming resources.
 */
export async function getActiveJobCount(): Promise<number> {
  return prisma.ocrJob.count({
    where: {
      status: "PROCESSING",
    },
  });
}

/**
 * Get the next PENDING job (oldest first).
 * Used by Bree scheduler to pick up work.
 *
 * @returns Oldest PENDING job or null
 */
export async function getNextPendingJob() {
  return prisma.ocrJob.findFirst({
    where: { status: "PENDING" },
    orderBy: { createdAt: "asc" },
  });
}

const ARCHIVES_BASE = path.resolve(process.cwd(), "storage/archives");

/**
 * Clean up orphaned raw/ files that have no corresponding OcrJob record.
 * Runs on server startup to reclaim disk space from failed/interrupted pipelines.
 *
 * Only removes files whose parent archive directory is known to the database.
 * Archive directories that do not exist in the archives table are left untouched.
 *
 * @returns Number of files removed
 */
export async function cleanupOrphanedRawFiles(): Promise<number> {
  let removedCount = 0;

  try {
    await fs.mkdir(ARCHIVES_BASE, { recursive: true });
    const archiveDirs = await fs.readdir(ARCHIVES_BASE, { withFileTypes: true });
    for (const entry of archiveDirs) {
      if (!entry.isDirectory()) continue;
      const archiveId = entry.name;

      // Verify the archive exists in the database
      const archive = await prisma.archive.findUnique({
        where: { id: archiveId },
        select: { id: true },
      });
      if (!archive) continue; // Skip unknown directories

      const rawDir = path.resolve(ARCHIVES_BASE, archiveId, "raw_sources");
      try {
        await fs.access(rawDir);
      } catch {
        continue; // No raw/ directory for this archive
      }

      const rawFiles = await fs.readdir(rawDir, { withFileTypes: true });
      for (const file of rawFiles) {
        // JOB-SCOPED raw layout: raw_sources/<jobId>/ page dirs — orphaned
        // (recurse-delete) when their job row is gone. The legacy flat file
        // cleanup below stays for pre-layout entries.
        if (file.isDirectory()) {
          const dirJob = await prisma.ocrJob.count({ where: { id: file.name } });
          if (dirJob === 0) {
            try {
              await fs.rm(path.resolve(rawDir, file.name), { recursive: true, force: true });
              removedCount++;
            } catch (rmErr: unknown) {
              const message = rmErr instanceof Error ? rmErr.message : String(rmErr);
              logger.warn("[ocr] Could not remove orphaned job raw dir", {
                dir: file.name,
                archiveId,
                error: message,
              });
            }
          }
          continue;
        }
        if (!file.isFile()) continue;

        // Check if any OcrJob references this archive
        const jobCount = await prisma.ocrJob.count({
          where: { archiveId },
        });
        if (jobCount === 0) {
          // No jobs at all for this archive — raw/ files are orphaned
          try {
            await fs.unlink(path.resolve(rawDir, file.name));
            removedCount++;
          } catch (unlinkErr: unknown) {
  const message = unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr);
            logger.warn("[ocr] Could not remove orphaned raw file", {
              file: file.name,
              archiveId,
              error: message,
            });
          }
        }
      }
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.warn("[ocr] Orphan file cleanup scan failed", { error: message });
  }

  if (removedCount > 0) {
    logger.info(`[ocr] Removed ${removedCount} orphaned raw/ files`);
  }

  return removedCount;
}
