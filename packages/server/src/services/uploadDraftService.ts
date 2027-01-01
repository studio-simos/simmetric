// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 69 — Unified Upload fan-out orchestrator.
 *
 * Composes the existing RAG leg (`forwardToCollector` from `documents.ts`,
 * INT-01 reuse — collector contract byte-identical) and the existing KB leg
 * (`dispatchUploadToArchive` from `archiveImportService.ts`, INT-02 reuse)
 * behind a `Promise.allSettled` fan-out so per-leg failure does not
 * invalidate the other leg (D-69-05).
 *
 * Soft FK on `UploadDraft` (`ragJobId` / `kbJobId`) are `String?` plain
 * (schema.prisma ~1030-1031), NOT Prisma `@relation` — per-leg status is
 * derived on-demand via manual `findUnique` lookup (D-69-03 corrected,
 * Pitfall 3). `parseStatus = "done"` is derived lazily in
 * `enrichDraftWithLegStatus` (Pitfall 6 — no callback-driven trigger).
 */
import fs from "fs";
import path from "path";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { forwardToCollector } from "../routes/documents";
import { dispatchUploadToArchive } from "./archiveImportService";
import { attachHoldToDocument, releaseIngestHold, type QuotaHoldAttach } from "./costQuotaService";
import { createOcrJob, cancelOcrJob } from "./ocrJobService";
import { resolveArchiveOrganizationId } from "./archiveOrg";
import { getSetting } from "./systemConfigService";
import { attributionHorizonExpiry } from "./quotaService"; // storage gap-close (2026-10-06): durable attribution horizon
import { getStorageProvider } from "./storageProvider";
import { isDraftsPath } from "../utils/fileUtils";
import { partitionDocumentIdsByAccess, type AccessContext } from "./accessService";
// Phase 210 (FILEORG-01, D-03): the OCR persistent copy resolves per-user at
// write time — the folder resolver is the Plan 210-01 fail-soft seam.
import { resolveUserFolder } from "./storage/userStorageKeys";
import type { UploadDraft } from "@prisma/client";
import type { AssignDraftInput } from "@simmetric-chat/shared";
import { deriveDocumentName } from "@simmetric-chat/shared";

/**
 * Phase 184 (SAAS-03, D-06): layout test for a draft's storageKey — a row is
 * NEW-LAYOUT when a key is set and it is NOT the legacy path-as-key backfill
 * (which always contains "storage/"). New-layout rows read/exist through the
 * provider; legacy rows keep the fs arms byte-identical.
 */
function isNewLayoutKey(draft: Pick<UploadDraft, "storageKey">): boolean {
  return Boolean(draft.storageKey) && !draft.storageKey!.includes("storage/");
}

/**
 * Read the staged draft bytes (D-06): new-layout rows go through the
 * provider (`provider.get(storageKey)` — the staged tmp was unlinked after
 * put, so reading the old path would ENOENT on S3-backed rows, Pitfall 2);
 * legacy rows keep the exact fs.readFileSync shape. Buffer parity preserves
 * both dispatch legs' memory profile.
 */
async function readDraftSourceBuffer(draft: UploadDraft): Promise<Buffer> {
  if (isNewLayoutKey(draft)) {
    const provider = await getStorageProvider(draft.organizationId);
    return provider.get(draft.storageKey!);
  }
  return fs.readFileSync(draft.filePath);
}

/**
 * Persistent OCR-copy directory (quick 260829-jv7 D-02): the KB leg writes
 * a fail-safe copy of the staged draft here before dispatching the OcrJob
 * (naming below at the copy line — `${draft.id}_${draft.originalName}`).
 * Hoisted to module scope so the /retry+/assign restore helper
 * (tryRestoreDraftFromOcrCopy) resolves the SAME directory the writer
 * uses. process.cwd()-relative, mirroring DRAFTS_DIR convention.
 *
 * Phase 184 (D-07): the directory itself stays LocalFS — it is an
 * auxiliary recovery copy for drafts, not a user-serving surface.
 *
 * Phase 210 (FILEORG-01, D-03): this module-scope path is now the LEGACY
 * RESTORE-ONLY source (pre-210 rows' copies still live here, byte-identical
 * read). New writes go through resolveOcrCopyDir below — the per-user
 * `storage/uploads/ocr-sources/{org}/users/{folder}/` destination resolved
 * at write time (it depends on draft.organizationId + draft.uploadedBy).
 * The copy stays INSIDE the existing storage/uploads/ prefix — no new
 * top-level storage namespace is invented (RESEARCH Open Q5 / Pitfall 9:
 * a top-level storage/ocr-sources v2 path would misfire the legacy arm).
 */
const OCR_SOURCES_DIR = path.resolve(process.cwd(), "storage", "ocr-sources");

/**
 * Phase 210 (FILEORG-01, D-03): v2 OCR persistent-copy destination.
 * Write-time resolution because the destination depends on
 * draft.organizationId + draft.uploadedBy. The copy stays LocalFS-only per
 * 184 D-07. It lives INSIDE the existing `storage/uploads/` prefix — no
 * new top-level storage namespace is invented (RESEARCH Open Q5).
 */
function resolveOcrCopyDir(organizationId: string, userFolder: string): string {
  return path.resolve(
    process.cwd(),
    "storage", "uploads", "ocr-sources", organizationId, "users", userFolder,
  );
}

/**
 * Restore a staged draft file from the persistent OCR copy (quick
 * 260829-jv7 D-02, bonus recovery for the incident d6ef3403 class).
 *
 * Called by the /retry and /assign source-file guards (routes/uploads.ts)
 * BEFORE failing: when the staged file under storage/uploads/drafts/ is
 * gone (deleted by a pre-guard callback bug, an operator, etc.) but the
 * KB leg's persistent copy exists at
 * `OCR_SOURCES_DIR/<draft.id>_<draft.originalName>` — the exact naming
 * the dispatchKbLeg writer uses — the file is copied back and the
 * dispatch flow proceeds instead of a 400 fail-fast.
 *
 * Gates (defense-in-depth, T-JV7-02):
 *   - "text/url" drafts are a no-op (no disk artifacts by design)
 *   - the resolved draft.filePath MUST be a drafts path (isDraftsPath) —
 *     the restore never writes outside storage/uploads/drafts/
 *   - the copy source is a server-generated path (UUID draft id + the
 *     stage-time-sanitized originalName — sanitizeFileName at
 *     uploads.ts:409), so no traversal vector on the source side
 *     (T-JV7-03 residual risk accepted)
 *
 * Phase 184 (D-07): this restore stays LocalFS-ONLY. The route guards
 * (uploads.ts, Phase 184 Task 1) gate on the row's storageKey first — for
 * new-layout (S3-backed) rows the restore arm returns false (an S3 object
 * cannot be copied back from the LocalFS OCR-sources dir; S3-backed draft
 * restore is flagged Parte II) and the 400 stays byte-identical. Legacy
 * rows keep the exact copy-back behavior (isDraftsPath passes, physical
 * gate intact).
 *
 * Always returns a boolean — the whole body is guarded so it never
 * throws (the caller treats false as "restore impossible, keep the 400").
 */
export function tryRestoreDraftFromOcrCopy(
  draft: Pick<UploadDraft, "id" | "originalName" | "mimeType" | "filePath">,
): boolean {
  try {
    if (draft.mimeType === "text/url") {
      return false;
    }
    const target = path.resolve(draft.filePath);
    // isDraftsPath gate: restore writes ONLY inside storage/uploads/drafts/.
    if (!isDraftsPath(target)) {
      return false;
    }
    const copyPath = path.join(OCR_SOURCES_DIR, `${draft.id}_${draft.originalName}`);
    if (!fs.existsSync(copyPath)) {
      return false;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(copyPath, target);
    logger.info("[uploadDraftService] Restored staged draft from persistent OCR copy", {
      draftId: draft.id,
      filePath: draft.filePath,
      copyPath,
    });
    return true;
  } catch (err: unknown) {
    logger.warn("[uploadDraftService] OCR-copy restore failed", {
      draftId: draft.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * 71-02 D-13/D-14: OCR-eligible MIME set. PDF + 4 image MIME types dispatch
 * via createOcrJob (OcrJob with draft.filePath) instead of the collector
 * archive-page parse path. The OcrJob is processed asynchronously by the
 * initOcrPipelineScheduler (10s poll); the auto-approve hook in
 * ocrPipeline.ts flips the associated ArchiveImportJob to COMPLETED + creates
 * an ArchivePage when the OcrJob terminates (Q4 event-driven, Pitfall 5).
 */
const KB_OCR_IMAGE_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
]);

function isOcrEligible(mimeType: string): boolean {
  return mimeType === "application/pdf" || KB_OCR_IMAGE_MIME.has(mimeType);
}

/**
 * Map a draft's original file name to the `Document.type` enum used by
 * `forwardToCollector` (documents.ts:313-323). Mirrors the table in the
 * existing `/api/documents/upload` handler so the RAG leg feeds the
 * collector the same `docType` it would receive on a direct upload
 * (INT-01 byte-identical contract).
 *
 * 261205-jg3 (D-06): image drafts intentionally fall back to "txt" here —
 * the image decision is made inside `forwardToCollector` from the draft's
 * `sourceMimeType`, NEVER from this extension-derived docType. An image
 * therefore reaches the collector as the OCR-extracted `.txt`.
 */
function deriveDocType(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase().replace(".", "");
  const typeMap: Record<string, string> = {
    pdf: "pdf",
    md: "md",
    txt: "txt",
    csv: "csv",
    docx: "docx",
    xlsx: "xlsx",
  };
  return typeMap[ext] || "txt";
}

/**
 * RAG leg — reuses `forwardToCollector` (INT-01).
 *
 * 1. Resolve embedding model + ocr model defaults from SystemConfig (same
 *    sources as `documents.ts:262-263,342-343`).
 * 2. Create a `Document` row with `status: "pending"` mirroring the field
 *    set used by the existing upload route (documents.ts:327-338).
 * 3. `await forwardToCollector(...)` — the collector HTTP dispatch is
 *    fire-and-forget in the legacy upload path (void + .catch), but here
 *    we `await` because `Promise.allSettled` needs the leg's terminal
 *    state to record per-leg success/failure (D-69-05).
 * 4. Persist the soft FK `ragJobId = document.id` and `ragEnabled = true`
 *    on the draft.
 *
 * Re-throws on any error — `Promise.allSettled` in `dispatchUploadDraft`
 * isolates per-leg failure; do NOT swallow here.
 */
interface RagPreparedDispatch {
  documentId: string;
  workspaceName: string;
  embeddingModel: string;
  ocrModel: string;
  docType: string;
}

/**
 * Pre-dispatch half of the RAG leg: resolve settings, create the pending
 * Document row, attach the reserved holds and persist the draft↔document
 * link. Any throw here leaves the ingest undispatched — `dispatchRagLeg`
 * releases the reserved holds in that case.
 */
async function prepareRagDispatch(
  draft: UploadDraft,
  hold?: QuotaHoldAttach,
): Promise<RagPreparedDispatch> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: draft.workspaceId },
    select: { id: true, name: true },
  });
  if (!workspace) {
    throw new Error(`Workspace ${draft.workspaceId} not found for draft ${draft.id}`);
  }

  const modelSetting = await getSetting("EMBEDDING_MODEL");
  const embeddingModel = modelSetting.value || "Xenova/all-MiniLM-L6-v2";
  const ocrModelSetting = await getSetting("OCR_DEFAULT_MODEL");
  const ocrModel = ocrModelSetting.value || "glm-ocr:latest";
  const docType = deriveDocType(draft.originalName);

  // cacheKey mirrors documents.ts:326 — unique per upload attempt.
  const cacheKey = `${path.basename(draft.filePath)}-${Date.now()}`;
  // Phase 184 (SAAS-03, D-05): the Document SHARES the draft's staged file —
  // it carries the draft's storageKey so forwardToCollector's D-06 reads
  // (pdf pre-check / OCR / FormData blob) resolve provider bytes for
  // new-layout rows. filePath stays (additive policy).
  const document = await prisma.document.create({
    data: {
      workspaceId: draft.workspaceId,
      // Phase 211 (DOCS-01, D-02): the draft arm mints the display name
      // through the locked seam — the RAW staged name when present, the
      // legacy sanitized staged name for legacy rows (null raw,
      // byte-identical). The PATH surfaces (storageKey, cacheKey,
      // OCR-copy restore at :116) keep consuming the sanitized
      // originalName — untouched here.
      name: deriveDocumentName(
        { fileName: draft.originalNameRaw ?? draft.originalName },
        "upload",
      ),
      type: docType,
      filePath: draft.filePath,
      storageKey: draft.storageKey,
      cacheKey,
      chunkCount: 0,
      embeddingModel,
      status: "pending",
      fileSize: draft.fileSize,
    },
  });

  // 260829-fty: `deleteSourceOnFailure: false` — the staged file is
  // DRAFT-OWNED (storage/uploads/drafts/<A5-prefix>); if the collector leg
  // fails, forwardToCollector's WR-02 cleanup must NOT unlink it, or every
  // future retry ENOENTs and even the manual re-upload/DELETE recovery
  // paths lose their evidence. Only the 24h reaper (uploadDraftReaperJob,
  // A5 prefix guard) and the DELETE route may remove draft files.
  //
  // Phase 184 (D-06): the key + org ride the seam-1 options signature so
  // the source bytes resolve via provider.get(storageKey) for new-layout
  // rows (the staged tmp was unlinked after put — reading the old path
  // would ENOENT). deleteSourceOnFailure: false is preserved VERBATIM.
  // quick FT-1 (20261006-draft-leg-holds): BOTH walls' holds ride the
  // documentId — the collector's terminal callback (PUT /:documentId/status)
  // settles cost + tokens the same way it settles direct uploads (D-02
  // metering loop); the holds were reserved at the commit DOOR (the route's
  // 409 gate) — attach here, after the row exists.
  // Phase 37 (MONEY-07) / ADV-07 (D-04): attach always forwards the hold's
  // dispatch identity (possibly undefined); the facade owns the legacy
  // two-argument provider call when none was minted. The outer guards keep
  // empty hold ids out of the facade.
  if (hold?.costHoldId) {
    await attachHoldToDocument(hold.costHoldId, document.id, hold.dispatchId);
  }
  if (hold?.tokenHoldId) {
    await attachHoldToDocument(hold.tokenHoldId, document.id, hold.dispatchId);
  }

  // Audit fix: persist the leg's job ids BEFORE the long ingest starts. The
  // update used to run only after `forwardToCollector` resolved (full
  // parse→chunk→embed), so an aborted/timed-out assign lost the draft↔document
  // link and a retry created a duplicate Document.
  await prisma.uploadDraft.update({
    where: { id: draft.id },
    data: { ragJobId: document.id, ragEnabled: true },
  });

  return {
    documentId: document.id,
    workspaceName: workspace.name,
    embeddingModel,
    ocrModel,
    docType,
  };
}

export async function dispatchRagLeg(draft: UploadDraft, hold?: QuotaHoldAttach): Promise<{ ragJobId: string }> {
  let prepared: RagPreparedDispatch;
  try {
    prepared = await prepareRagDispatch(draft, hold);
  } catch (err: unknown) {
    // Audit fix: a pre-dispatch failure (concurrent row-create error, DB
    // failure, missing workspace) must release the reserved holds — otherwise
    // the estimate is stranded until the TTL reaper.
    if (hold) await releaseIngestHold(hold);
    throw err;
  }
  const { documentId, workspaceName, embeddingModel, ocrModel, docType } = prepared;

  // Audit fix: the RAG ingest is fire-and-forget, like the direct-upload call
  // site (documents.ts). `forwardToCollector` owns its own failure handling
  // (marks the Document failed, cleans temp files) and never rejects; awaiting
  // it here blocked the whole `/assign` HTTP response until the collector
  // finished embedding (minutes for large files). The client polls
  // GET /api/uploads/pending for the derived leg status.
  void forwardToCollector(
    documentId,
    draft.filePath,
    draft.originalName,
    draft.workspaceId,
    workspaceName,
    embeddingModel,
    docType,
    ocrModel,
    {
      deleteSourceOnFailure: false,
      storageKey: draft.storageKey,
      organizationId: draft.organizationId,
      // 261205-jg3 (D-06): the MIME is authoritative for the image branch —
      // an image draft is OCR'd to text inside forwardToCollector instead of
      // relying on the "txt" docType fallback above.
      sourceMimeType: draft.mimeType,
      // Phase 37 (MONEY-07): ride the dispatch identity to the collector only
      // when the reserve handed one over (legacy holds keep the shape).
      ...(hold?.dispatchId !== undefined ? { dispatchId: hold.dispatchId } : {}),
    },
  ).catch((err: unknown) => {
    logger.error("[uploadDraft] RAG leg dispatch failed", {
      draftId: draft.id,
      documentId,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  return { ragJobId: documentId };
}

/**
 * KB leg — 71-02 D-13/D-14: OCR-eligible MIME (PDF + 4 images) dispatch via
 * `createOcrJob` with `draft.filePath`; non-OCR MIME (.md/.xlsx/.docx/.pptx)
 * reuse `dispatchUploadToArchive` (INT-02, collector parse-only pipeline).
 *
 * **Pitfall 4 (AIJ-first):** An ArchiveImportJob row is created FIRST with
 * `status: "PROCESSING"` before any dispatch. `kbJobId` is set to `aij.id`
 * (NOT `ocrJob.id`) so `enrichDraftWithLegStatus` (which does
 * `prisma.archiveImportJob.findUnique({ where: { id: draft.kbJobId } })`)
 * resolves the correct row.
 *
 * **OCR branch:** `createOcrJob` is called with the 9th additive arg
 * `filePath = draft.filePath` (71-01 D-13). The OcrJob is dispatched
 * asynchronously by `initOcrPipelineScheduler` (10s poll) — do NOT await
 * `processOcrJob` here. The AIJ `result.ocrJobId` is populated after
 * `createOcrJob` returns so the auto-approve hook in `ocrPipeline.ts`
 * (`completeOcrJob`/`failOcrJob`) can find the AIJ via JSON path query on
 * `result.ocrJobId` (Q4 event-driven, Pitfall 5).
 *
 * **Non-OCR branch:** `fs.readFileSync(draft.filePath)` + `dispatchUploadToArchive`
 * with `preExistingJobId = aij.id` (WARNING 3.1 locked refactor — the collector
 * parse pipeline reuses the pre-created AIJ row instead of creating a duplicate).
 *
 * Re-throws on any error — `Promise.allSettled` handles isolation.
 */
export async function dispatchKbLeg(draft: UploadDraft, archiveId: string): Promise<{ kbJobId: string }> {
  const ocrEligible = isOcrEligible(draft.mimeType);

  // Pitfall 4: ALWAYS create the AIJ row first (status PROCESSING) so the
  // pipeline is observable even before the OcrJob/collector dispatch lands.
  // For OCR-eligible MIME, seed result.ocrJobId=null — updated to ocrJob.id
  // after createOcrJob returns (the auto-approve hook looks up AIJ by this
  // JSON path). For non-OCR MIME, result stays undefined (no OCR mapping).
  const aij = await prisma.archiveImportJob.create({
    data: {
      archiveId,
      // Audit fix: inherit the archive's org explicitly (the column defaults
      // to DEFAULT_ORG_ID, which hid the row from its own tenant).
      organizationId: await resolveArchiveOrganizationId(archiveId),
      documentId: null,
      status: "PROCESSING",
      sourceFileName: draft.originalName,
      createdBy: draft.uploadedBy,
      result: ocrEligible ? { ocrJobId: null } : undefined,
    },
  });

  if (ocrEligible) {
    // D-13/D-14: dispatch via OcrJob with draft.filePath (9th additive arg).
    // The OcrJob is picked up asynchronously by initOcrPipelineScheduler.
    //
    // BUG FIX (260814-wxr): the copy is now FAIL-FAST — ocrSourcePath is the
    // persistent copy ONLY. If the draft file has been deleted (DELETE route
    // unlink or the 24h reaper) before the KB leg runs, falling back to the
    // dead path would enqueue an OcrJob the scheduler fails ~10-30s later
    // ("Draft source file not found") — a silent failure at assign time.
    // Instead the pre-created AIJ row (Pitfall 4 AIJ-first) is flipped to
    // FAILED so enrichDraftWithLegStatus treats the leg as terminal and the
    // pending list shows the failure, then the error is re-thrown for
    // Promise.allSettled per-leg isolation.
    // Phase 210 (FILEORG-01, D-03): the persistent copy resolves per-user at
    // WRITE TIME (the destination depends on draft.organizationId + the
    // fail-soft folder of draft.uploadedBy). The copy stays LocalFS-only
    // (184 D-07) and INSIDE the storage/uploads/ prefix (RESEARCH Open Q5).
    // NOTE (accepted narrowing, surfaced in the 210-03 plan): the restore
    // helper (tryRestoreDraftFromOcrCopy) reads ONLY the legacy
    // OCR_SOURCES_DIR — the per-user copy below is an operator-visible
    // audit/rescue trail for v2-staged drafts, whose auto-restore path is
    // deferred (an async restore probe would require making the helper
    // async inside sync call sites).
    const folder = await resolveUserFolder(draft.uploadedBy);
    const ocrDirForDraft = resolveOcrCopyDir(draft.organizationId, folder);
    fs.mkdirSync(ocrDirForDraft, { recursive: true });
    const persistentPath = path.resolve(ocrDirForDraft, `${draft.id}_${draft.originalName}`);
    let ocrSourcePath: string;
    try {
      // Phase 184 (D-06/D-07): the bytes are read via the provider for
      // new-layout rows (readDraftSourceBuffer) and written to the
      // OCR_SOURCES_DIR copy — the directory itself stays LocalFS (D-07:
      // recovery dir, not a serving surface). Legacy rows keep the exact
      // fs.readFileSync arm.
      const fileBuffer = await readDraftSourceBuffer(draft);
      fs.writeFileSync(persistentPath, fileBuffer);
      ocrSourcePath = persistentPath;
      logger.info("[uploadDraftService] Copied draft to persistent OCR source", {
        draftId: draft.id,
        originalPath: draft.filePath,
        persistentPath,
      });
    } catch (copyErr: unknown) {
      const msg = copyErr instanceof Error ? copyErr.message : String(copyErr);
      const message = `Draft source file not found for draft ${draft.id} (path: ${draft.filePath}) — ${msg}`;
      await prisma.archiveImportJob.update({
        where: { id: aij.id },
        data: { status: "FAILED", error: message },
      });
      logger.warn("[uploadDraftService] Draft source file missing for OCR dispatch, AIJ FAILED", {
        draftId: draft.id,
        aijId: aij.id,
        error: msg,
      });
      throw new Error(message, { cause: copyErr });
    }

    const ocrJob = await createOcrJob(
      archiveId,
      "OCR",
      draft.uploadedBy,
      draft.originalName,
      undefined, // modelName — resolved by the pipeline from SystemConfig
      undefined, // sourceUrl — N/A for file OCR
      undefined, // ocrMode — default
      undefined, // customInstructions — default
      ocrSourcePath, // 9th arg: filePath (D-13, 71-01) — persistent copy
    );

    // Populate result.ocrJobId so the auto-approve hook can find this AIJ
    // when the OcrJob terminates (Q4 event-driven lookup).
    // quick FT-2 (20261006-ocr-pricing): the DRAFT's workspace rides the
    // ocrJob's result JSON — the usage-ledger row keys it (the per-org meter
    // reads stay truthful; the draft's OCR spend lands in the right workspace
    // instead of the zero-workspace bucket).
    await prisma.ocrJob.update({
      where: { id: ocrJob.id },
      // MERGE (never replace): the create already seeded result.filePath /
      // isDraftSource — the pipeline reads them (Pitfall: a flat write would
      // lose the source path and ENOENT the first workflow read).
      data: {
        result: {
          ...((ocrJob.result ?? {}) as Record<string, unknown>),
          workspaceId: draft.workspaceId,
        },
      },
    });
    await prisma.archiveImportJob.update({
      where: { id: aij.id },
      data: { result: { ocrJobId: ocrJob.id } },
    });
  } else {
    // Non-OCR MIME: collector parse-only pipeline. Pass preExistingJobId so
    // dispatchUploadToArchive reuses the pre-created AIJ row (no duplicate).
    //
    // FAIL-FAST (260814-wxr): if the draft file was deleted before the KB
    // leg ran, a raw ENOENT would bubble up through Promise.allSettled with
    // no AIJ status update — the row would sit in PROCESSING limbo. Flip
    // the pre-created AIJ to FAILED with a clear reason, then re-throw.
    //
    // Phase 184 (D-06): readDraftSourceBuffer branches to provider.get for
    // new-layout rows; the AIJ fail-fast shape is unchanged (a provider
    // throw flips the AIJ FAILED exactly like a read ENOENT did).
    let fileBuffer: Buffer;
    try {
      fileBuffer = await readDraftSourceBuffer(draft);
    } catch (readErr: unknown) {
      const msg = readErr instanceof Error ? readErr.message : String(readErr);
      const message = `Draft source file not found for draft ${draft.id} (path: ${draft.filePath}) — ${msg}`;
      await prisma.archiveImportJob.update({
        where: { id: aij.id },
        data: { status: "FAILED", error: message },
      });
      logger.warn("[uploadDraftService] Draft source file missing for non-OCR KB dispatch, AIJ FAILED", {
        draftId: draft.id,
        aijId: aij.id,
        error: msg,
      });
      throw new Error(message, { cause: readErr });
    }
    await dispatchUploadToArchive({
      archiveId,
      userId: draft.uploadedBy,
      fileBuffer,
      fileName: draft.originalName,
      mimeType: draft.mimeType,
      preExistingJobId: aij.id,
    });
  }

  // Pitfall 4: kbJobId = aij.id (NOT ocrJob.id) — enrichDraftWithLegStatus
  // does prisma.archiveImportJob.findUnique on this id.
  await prisma.uploadDraft.update({
    where: { id: draft.id },
    data: {
      kbJobId: aij.id,
      kbEnabled: true,
      assignedArchiveId: archiveId,
    },
  });

  return { kbJobId: aij.id };
}

/**
 * 71-02 D-17: URL draft KB leg. Mirrors `dispatchKbLeg` but for URL drafts
 * stored with the `text/url` sentinel (filePath=<url>, mimeType="text/url",
 * originalName=<url>, fileSize=0). No file is read — the URL OcrJob is
 * dispatched via `createOcrJob(archiveId, "URL", ..., sourceUrl)` and picked
 * up by `processUrlJob` in `urlPipeline.ts`. The auto-approve hook fires
 * there (same `result.ocrJobId` lookup as the OCR branch) to flip the AIJ
 * to COMPLETED and create an ArchivePage from the fetched markdown.
 *
 * The URL draft is NOT yet persisted when this helper is called — the stage
 * route creates the UploadDraft row first, then invokes this helper. This
 * matches the multipart branch's order (draft row → dispatchKbLeg).
 */
export async function dispatchKbLegUrl(
  draft: UploadDraft,
  archiveId: string,
  sourceUrl: string,
  ocrMode?: string,
): Promise<{ kbJobId: string }> {
  // Pitfall 4: AIJ first (PROCESSING) so the leg is observable immediately.
  const aij = await prisma.archiveImportJob.create({
    data: {
      archiveId,
      // Audit fix: inherit the archive's org explicitly.
      organizationId: await resolveArchiveOrganizationId(archiveId),
      documentId: null,
      status: "PROCESSING",
      sourceFileName: draft.originalName,
      createdBy: draft.uploadedBy,
      result: { ocrJobId: null },
    },
  });

  // D-17: dispatch URL OcrJob — processUrlJob fetches + extracts markdown.
  const ocrJob = await createOcrJob(
    archiveId,
    "URL",
    draft.uploadedBy,
    draft.originalName,
    undefined, // modelName — URL pipeline does not use OCR models
    sourceUrl, // sourceUrl — 6th arg
    ocrMode,   // ocrMode — optional passthrough
    undefined, // customInstructions
    undefined, // filePath — N/A for URL drafts
  );

  // Populate result.ocrJobId so the auto-approve hook in urlPipeline.ts can
  // find this AIJ when the URL OcrJob terminates (Q4 event-driven lookup).
  await prisma.archiveImportJob.update({
    where: { id: aij.id },
    data: { result: { ocrJobId: ocrJob.id } },
  });

  await prisma.uploadDraft.update({
    where: { id: draft.id },
    data: {
      kbJobId: aij.id,
      kbEnabled: true,
      assignedArchiveId: archiveId,
    },
  });

  return { kbJobId: aij.id };
}

/**
 * Fan-out orchestrator — `Promise.allSettled` of the requested legs
 * (D-69-05). Per-leg failure is isolated: a rejected thunk becomes a
 * `rejected` PromiseSettledResult, the other leg still completes and
 * persists its own soft FK.
 *
 * After `allSettled` resolves, persists `parseStatus = "assigned"` on
 * the draft. The "done" derivation is on-demand in
 * `enrichDraftWithLegStatus` (Pitfall 6 — no collector-callback hook).
 *
 * Defense-in-depth: throws early if `kb === true` but `archiveId` is
 * missing. Route validation should have caught this already; the guard
 * exists so a future caller cannot bypass the route layer.
 */
export async function dispatchUploadDraft(
  draft: UploadDraft,
  targets: AssignDraftInput,
  // quick FT-1: the ingest holds reserved at the calling route's commit door
  // (the 409 wall) — only the RAG leg consumes them (attach-by-documentId);
  // the KB leg's OCR metering uses its own createdBy-driven wall.
  hold?: QuotaHoldAttach,
): Promise<{
  ragResult: PromiseSettledResult<unknown> | null;
  kbResult: PromiseSettledResult<unknown> | null;
  parseStatus: "assigned";
}> {
  if (targets.kb === true && !targets.archiveId) {
    throw new Error("archiveId is required when kb is true");
  }

  // Map each requested leg to a stable key so the settled result is read
  // back by identity, NOT by positional index. A positional `results[0] /
  // results[1]` read is wrong when only one leg is enabled: e.g.
  // `{ rag: false, kb: true }` produces a single-element `tasks` array
  // whose sole result is the KB leg, but `results[0]` would be reported as
  // `ragResult` and `results[1]` (undefined) as `kbResult` (CR-01).
  const legTasks: Array<{ key: "rag" | "kb"; promise: Promise<unknown> }> = [];
  if (targets.rag === true) {
    legTasks.push({ key: "rag", promise: dispatchRagLeg(draft, hold) });
  }
  if (targets.kb === true && targets.archiveId) {
    legTasks.push({ key: "kb", promise: dispatchKbLeg(draft, targets.archiveId) });
  }

  const results = await Promise.allSettled(legTasks.map((t) => t.promise));
  const settledByLeg: Partial<Record<"rag" | "kb", PromiseSettledResult<unknown>>> = {};
  legTasks.forEach((t, i) => {
    settledByLeg[t.key] = results[i];
  });

  await prisma.uploadDraft.update({
    where: { id: draft.id },
    data: { parseStatus: "assigned" },
  });

  return {
    ragResult: settledByLeg.rag ?? null,
    kbResult: settledByLeg.kb ?? null,
    parseStatus: "assigned",
  };
}

/**
 * Single source of truth for leg terminality (260829-h0n).
 *
 * Consumed by:
 *   - `enrichDraftWithLegStatus` (ragDone / kbDone derivation + promotion rule)
 *   - the DELETE /:id in-flight gate (`routes/uploads.ts`) — imports the
 *     exported sets instead of hand-rolling inline literals (documented
 *     anti-pattern)
 *   - tests pinning the gate behavior
 *
 * RAG_SUCCESS / KB_SUCCESS stay module-private: only the failure-aware
 * promotion rule uses them.
 *
 * RAG states mirror `Document.status` (lowercase), KB states mirror
 * `ArchiveImportJob.status` (uppercase).
 */
export const RAG_TERMINAL = new Set(["completed", "failed", "cancelled"]);
const RAG_SUCCESS = new Set(["completed"]);
export const KB_TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const KB_SUCCESS = new Set(["COMPLETED"]);

/**
 * Phase 278 (D-07): silently omit pending drafts whose referenced document
 * (`ragJobId` soft FK) exists but fails the shared document ACL predicate.
 *
 * `partitionDocumentIdsByAccess` classifies referenced ids into accessible
 * and live-but-restricted; only drafts whose `ragJobId` is in
 * `restrictedExisting` are dropped. Null/empty ids, ids pointing to a missing
 * or soft-deleted document, and accessible ids keep today's behavior (the
 * caller's `enrichDraftWithLegStatus` still resolves missing references to
 * `ragStatus: null`). No DB query fires when no draft references a document.
 */
export async function filterPendingDraftsByDocumentAccess<
  T extends { ragJobId: string | null },
>(drafts: T[], ctx: AccessContext): Promise<T[]> {
  const ragJobIds = [
    ...new Set(
      drafts
        .map((draft) => draft.ragJobId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  if (ragJobIds.length === 0) return drafts;

  const { restrictedExisting } = await partitionDocumentIdsByAccess(ctx, ragJobIds);
  if (restrictedExisting.size === 0) return drafts;

  return drafts.filter(
    (draft) => !draft.ragJobId || !restrictedExisting.has(draft.ragJobId),
  );
}

/**
 * Per-leg status derivation — manual `findUnique` lookup (D-69-03
 * corrected, Pitfall 3). `ragJobId` / `kbJobId` are `String?` plain, NOT
 * Prisma `@relation`, so a Prisma `include` of the related Document /
 * ArchiveImportJob is impossible without a migration that would violate
 * the Fase 68 freeze.
 *
 * `parseStatus = "done"` is derived on-demand here (Pitfall 6), not in
 * any collector callback:
 *   - RAG terminal states: `completed`, `failed` (Document.status).
 *   - KB terminal states:   `COMPLETED`, `FAILED` (ArchiveImportJob.status).
 *   - A leg that is not enabled (`ragEnabled=false` / `kbEnabled=false`)
 *     does not block `done` — only the requested legs must terminate.
 *
 * The `done` state is persisted lazily — only when the current
 * `draft.parseStatus !== "done"` — to avoid write storms on every poll.
 *
 * `ragStatus` / `kbStatus` are derived only, NEVER stored as columns
 * (D-69-03 — no redundant status duplication, no callback races).
 *
 * quick 260918-p3h (D-2): the selects extend with `progress` and the return
 * carries `ragProgress` / `kbProgress` (number | null) so the pending-list
 * polling payload can render a live % while a leg runs.
 */
export async function enrichDraftWithLegStatus(
  draft: UploadDraft,
): Promise<
  UploadDraft & {
    ragStatus: string | null;
    kbStatus: string | null;
    ragProgress: number | null;
    kbProgress: number | null;
    parseStatus: string;
  }
> {
  const [ragDocument, kbJob] = await Promise.all([
    draft.ragJobId
      ? prisma.document.findUnique({
          where: { id: draft.ragJobId },
          select: { id: true, status: true, progress: true },
        })
      : Promise.resolve(null),
    draft.kbJobId
      ? prisma.archiveImportJob.findUnique({
          where: { id: draft.kbJobId },
          select: { id: true, status: true, progress: true },
        })
      : Promise.resolve(null),
  ]);

  const ragStatus = ragDocument?.status ?? null;
  const kbStatus = kbJob?.status ?? null;
  const ragProgress = ragDocument?.progress ?? null;
  const kbProgress = kbJob?.progress ?? null;

  const ragDone = !draft.ragEnabled || (ragStatus !== null && RAG_TERMINAL.has(ragStatus));
  const kbDone = !draft.kbEnabled || (kbStatus !== null && KB_TERMINAL.has(kbStatus));

  // CR-02 guard: "done" is a terminal derivation ONLY for drafts that have
  // been dispatched. An unassigned draft (parseStatus "uploaded", both legs
  // still disabled) would otherwise satisfy `ragDone && kbDone` trivially
  // (both `!draft.ragEnabled` and `!draft.kbEnabled` are true) and be
  // promoted to "done" on the first GET /pending poll — which then excludes
  // it from the `parseStatus: "uploaded"` filter on the next poll, making
  // the pending list vanish. Requiring parseStatus === "assigned" means
  // only dispatched drafts (at least one leg enabled, parseStatus set to
  // "assigned" by dispatchUploadDraft) can reach "done".
  //
  // FAILURE-AWARE: "done" is set ONLY when both legs SUCCEEDED. If either
  // leg failed, the draft stays "assigned" so the user can retry the
  // failed leg via the assign route (otherwise the 409 "Draft already
  // finalized" gate blocks re-assignment and the user is stuck).
  const ragSucceeded = !draft.ragEnabled || (ragStatus !== null && RAG_SUCCESS.has(ragStatus));
  const kbSucceeded = !draft.kbEnabled || (kbStatus !== null && KB_SUCCESS.has(kbStatus));
  let parseStatus = draft.parseStatus;
  if (draft.parseStatus === "assigned" && ragDone && kbDone && ragSucceeded && kbSucceeded) {
    // users-badge storage gap-close (2026-10-06): the done persist RENEWS the
    // expiry to the attribution horizon — without it the D-13 accounting
    // (expiresAt > now filter) dropped the document's bytes from the user's
    // per-user storage usage after the stage retention, shrinking the cap to
    // a rolling window. The done row is reaper-invisible already (Invariant 2
    // selector excludes parseStatus done) and stays hidden from the pending
    // list (done filter).
    await prisma.uploadDraft.update({
      where: { id: draft.id },
      data: { parseStatus: "done", expiresAt: attributionHorizonExpiry() },
    });
    parseStatus = "done";
  }

  return { ...draft, ragStatus, kbStatus, ragProgress, kbProgress, parseStatus };
}
// quick 260918-p3h: re-export cancelOcrJob so the uploads cancel route can
// import it from one place (service-layer facade — route files already
// import from this module).
export { cancelOcrJob };
