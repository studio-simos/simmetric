// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response, type NextFunction } from "express";
import multer, { MulterError } from "multer";
import path from "path";
import os from "os";
import fs from "fs";
import crypto from "crypto";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
// Phase 189 (D-13, Plan 04 gate swap): the graded write gate is ENFORCED
// (bypassAdmin:false — D-04 upload normalization, Pitfall 2; the binary gate
// on this route retired with the flip). The INLINE D-04 checks on the
// document READ routes (GET /:documentId, /text, bulk-delete loop, DELETE)
// KEEP their inline access checks as the gate in BOTH modes (Plan 02's
// read-half deviation).
import { requirePermission, requireWorkspaceWriteAccess } from "../middleware/rbac";
// Phase 221 (D-05/PRIVLOG-01): the collector receipt persist (fire-and-forget).
import { recordPrivacyLedgerEntry } from "../services/privacyLedgerService";
// Phase 208 v0.2 (POL-01 — the plugin's storage blocking consult; no-op
// without the SaaS plugin / flag-off — 08-CONTEXT D-07/D-08).
import { requireStorageQuota } from "../middleware/uploadGate";
import { assertNonAdminUploadAllowed } from "../middleware/uploadGate";
import prisma, { withSoftDelete } from "../utils/prisma";
import { getEnv } from "../config/env";
import { logEvent } from "../services/eventLogService";
import { getSetting } from "../services/systemConfigService";
import { extractTextFromPdf, extractTextFromImage, cleanupOcrTextFile } from "../services/ragOcrService";
// 261205-jg3 (D-04/D-05/D-06): images are accepted ONLY as OCR-to-text.
import {
  assertImageOcrEnabled,
  isOcrImage,
  OcrDisabledError,
  OCR_IMAGE_EXT_RE,
} from "../ocr/ocrSettings";
import { logger } from "../utils/logger";
import {
  sendError,
  sendInternalServerError,
  checkIfMatch,
  encodeCursor,
  decodeCursor,
  keysetWhere,
} from "../utils/httpError";
import { getUniqueFilePath, isDraftsPath, isDraftStorageKey } from "../utils/fileUtils";
import { getPdfStandardFontDataUrl } from "../utils/pdfjsFonts";
import { describeFetchFailureCause } from "../utils/fetchDiagnostics";
import { collectorDispatchAgent } from "../utils/collectorDispatchAgent";
// Phase 207 → 216 (COST-01/03, D-03/D-09): pre-collector ingest gate = the
// HOLD-AND-SETTLE cost reservation (checkTokenQuota RETIRED — decisione
// owner); the collector's terminal callback settles the hold (D-02 metering
// loop). 409 family: { error, quota: "cost", ... } (206 D-12 idiom).
import { QuotaError } from "../services/quotaService";
import {
  // GAP-1 (2026-10-06): the per-user storage gate + the durable attribution
  // horizon for the direct-upload seam (see the /upload arm).
  checkStorageQuota,
  attributionHorizonExpiry,
} from "../services/quotaService";
import {
  reserveIngestHold,
  attachHoldToDocument,
  findPendingHoldByDocumentId,
  settleIngestHold,
  settleCostHold,
} from "../services/costQuotaService";
import { getStorageProvider } from "../services/storageProvider";
// Phase 210 (FILEORG-01, D-05): central user-scoped key builder — the single
// chokepoint for layout-v2 keys; direct-upload and replace mint via it.
import { buildUserStorageKey } from "../services/storage/userStorageKeys";
import { IngestStatusCallbackSchema, sanitizeFileName, bulkDeleteDocumentsSchema, updateDocumentTextSchema, documentListQuerySchema, deriveDocumentName, DEFAULT_UPLOAD_SIZE_MB } from "@simmetric-chat/shared";
// Phase 192 (D-10): preview unmask query contract + entity-map re-composition.
import { dlpUnmaskQuerySchema } from "@simmetric-chat/shared";
import { buildRecompositionMap, entityClassesOf, hasResidualPlaceholder, deleteEntityMap } from "../services/dlpEntityService";
// Phase 248 plan 04 (UNMASK-03): the preview arm reports what it substituted
// and records one audit event per successful unmask (D-02/D-03/D-15/D-16).
import { substituteWithReport } from "../services/dlpRecomposeService";
import { recordUnmaskEvent } from "../services/dlpUnmaskEventService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { getEffectivePermissions } from "../utils/auth";
// Phase 215 (VIS-06, D-01/D-02): the visibility-lattice helpers. The list
// OR-arm widens via creatorArm (the admin null-fallback keeps the WR-04
// literal arm byte-invariant — NO admin if/else fork) and the seven inline
// tri-checks widen via isCreatorInScope (ONE scope resolve per handler,
// never per row in the bulk-delete loop).
import { getVisibilityScope, creatorArm, isCreatorInScope } from "../services/visibilityScopeService";
import { z } from "zod";
import { isAdmin } from "../utils/auth";
import { Prisma } from "@prisma/client";
import { MULTI_CONFIG_TSVECTOR } from "../services/ftsService";

/**
 * Strip NUL bytes from text destined for a Postgres text/tsvector column
 * (2026-09-21 AI-ACT.pdf incident). pdfjs/pdf-parse emit U+0000 for glyphs
 * certain PDF font encodings cannot map; PostgreSQL rejects 0x00 with
 * SQLSTATE 22021 (`invalid byte sequence for encoding "UTF8": 0x00`) and the
 * non-blocking FTS insert failure left the document "completed" with ZERO
 * document_chunks rows → viewer "No extracted text" + FTS silently blind.
 * The collector now strips at parse time (parser.ts stripNulCharacters);
 * these server-side call sites are defense-in-depth for the precheck text
 * path (writeTempTextFile) and any chunk text crossing raw SQL.
 */
function stripNul(text: string): string {
  return text.replaceAll("\u0000", "");
}

/**
 * CR-01 (204-REVIEW) defense-in-depth: the DLP placeholder-token shape — the
 * SAME bracket syntax the masker writes (dlpDocumentService) and the frontend
 * probe reads (useDocuments DLP_PLACEHOLDER_REGEX). Case-insensitive to
 * match the system's own tolerant matcher (buildPlaceholderRegex compiles
 * with "gi" flags): a hand-written [person_1] variant is a placeholder to
 * the unmask path, so the fail-closed guard must reject it too. Kept local
 * by design: shared pins only the CLASS vocabulary (dlpDocumentScan.schema.ts
 * D-03 note) — placeholder matching must never re-declare the class list per
 * package, but the token-shape regex has three existing copies (masker
 * prefilter / frontend probe / here).
 */
const DLP_PLACEHOLDER_TOKEN_RE = /\[\s*[A-Z][A-Z_]*\s*_\s*\d+\s*\]/i;

const UPLOADS_DIR = "storage/uploads/";

/**
 * WR-01: best-effort unlink of a multer upload that landed on disk before the
 * authorization / workspace-existence checks ran. The middleware order is
 * `uploadSingle` → `requirePermission` → handler, so multer writes the file to
 * UPLOADS_DIR before `requirePermission` executes. Any 403 / 404 path inside
 * the handler that returns without creating a Document row would orphan the
 * file on disk; repeated requests can fill the disk (denial-of-service from
 * any authenticated low-privilege account). Inline `try/catch` — cleanup is
 * best-effort and must never mask the real rejection with a throw.
 */
function unlinkUploadIfPresent(req: Request): void {
  if (req.file?.path) {
    try { fs.unlinkSync(req.file.path); } catch { /* best-effort */ }
  }
}

/**
 * ADV-06 (D-01/D-02): release the holds opened by `reserveIngestHold` on a
 * pre-dispatch rejection/failure — refund both walls at 0 through the existing
 * fail-open `settleCostHold` facade (no new seam, no migration). Empty ids (the
 * unlimited/no-hold reserve answer) are a no-op; the TTL reaper stays the
 * backstop. Never called after dispatch starts: the collector callback (or the
 * reaper) owns settlement once `dispatched` flips.
 */
async function releaseReservedHolds(costHoldId: string, tokenHoldId: string): Promise<void> {
  if (costHoldId) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
  if (tokenHoldId) await settleCostHold(tokenHoldId, 0, { holdKind: "tokens" });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const uniquePath = getUniqueFilePath(UPLOADS_DIR, file.originalname);
    cb(null, path.basename(uniquePath));
  },
});

const upload = multer({
  storage,
  // MAX_UPLOAD_SIZE_MB (default 100, D-04 lineage): runtime-configurable via
  // root .env — must stay ≥ the shared createUploadDraftSchema cap (synced via
  // config/env.ts setUploadSizeLimit) and ≤ nginx client_max_body_size. The
  // ?? fallback follows the config/env.ts consumption convention (unreachable
  // in prod via the Zod default; tolerates partial env mocks — multer 2.4
  // validates limits at construction).
  limits: { fileSize: (getEnv().MAX_UPLOAD_SIZE_MB ?? DEFAULT_UPLOAD_SIZE_MB) * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMimes = [
      "application/pdf",
      "text/markdown",
      "text/plain",
      "text/csv",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      // 261205-jg3 (D-04/D-06): images are accepted, but ONLY as OCR-to-text
      // (never embedded directly). The handler gate refuses them when OCR is
      // disabled; forwardToCollector extracts the text and dispatches a .txt.
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/tiff",
    ];
    // Image extension fallback mirrors `isOcrImage` (the gate + dispatch
    // predicate): clients that label an image `application/octet-stream` must
    // reach the fail-closed OCR gate, not be rejected as an unknown MIME.
    if (
      allowedMimes.includes(file.mimetype) ||
      file.originalname.endsWith(".md") ||
      file.originalname.endsWith(".csv") ||
      OCR_IMAGE_EXT_RE.test(file.originalname)
    ) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
  },
});

const router = Router();

/**
 * Multer wrapper (T-61-04): intercepts MulterError BEFORE the route handler so
 * oversized files get a clean 413 response instead of falling through to the
 * global error handler as 500. Without this wrapper, Express 5 passes the
 * error to next() which hits the catch-all 500 handler — clients see a
 * generic 500 instead of a meaningful 413.
 */
function uploadSingle(field: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    // CR-03 (267-REVIEW): multer writes the file to UPLOADS_DIR before the
    // authorization / quota / workspace gates run, so every non-success
    // response (403 permission, 402 quota, enforced 400/403/404 workspace
    // gate, MulterError, handler early returns) must not orphan the temp
    // file. Attach an idempotent, best-effort cleanup to the response
    // lifecycle before multer starts. The handler's explicit unlinks and the
    // success-path provider.put → tmp unlink → 201 stay unchanged.
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      unlinkUploadIfPresent(req);
    };
    res.once("finish", cleanup);
    res.once("close", cleanup);
    upload.single(field)(req, res, (err: unknown) => {
      if (err instanceof MulterError && err.code === "LIMIT_FILE_SIZE") {
        return sendError(res, 413, "file_too_large", "File too large", { limit: `${getEnv().MAX_UPLOAD_SIZE_MB ?? DEFAULT_UPLOAD_SIZE_MB}MB` });
      }
      if (err) {
        return sendError(res, 400, "upload_rejected", "Upload rejected", { cause: err instanceof Error ? err.message : String(err) });
      }
      next();
    });
  };
}

/**
 * Constant-time comparison of the X-Collector-Secret header against the
 * configured secret (WR-04). String `!==` short-circuits on the first
 * differing byte, leaking the secret length/prefix via timing. The status
 * callback accepts terminal status updates from the collector, so the shared
 * secret follows the same timing-safe discipline already used for API keys.
 */
function secretEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// PUT /api/documents/:documentId/status — internal callback for collector to update status
// This route is NOT protected by authMiddleware; it uses a shared secret instead.
//
// Phase 185 (D-05/D-08, T-185-08 — BYPASS SURFACE, citeable in the org-b
// suite): the collector is a service-to-service caller with NO principal —
// the request never passes a tenant slot, so no ALS store exists. Setting
// req.tenantBypass = true inside the secret-pass branch makes the bypass
// intent EXPLICIT and citeable: any downstream route slot added later runs
// the bypass arm of tenantContextMiddleware, and the absent-store +
// extension-skip semantics (185-01 spike probe 9) keep the collector-driven
// updateMany flow unscoped. Contract byte-identical: no new status codes,
// no new response fields.
router.put("/:documentId/status", async (req: Request, res: Response) => {
  try {
    const secret = String(req.headers["x-collector-secret"] ?? "");
    if (!secretEquals(secret, getEnv().COLLECTOR_SECRET)) {
      sendError(res, 401, "unauthorized", "Unauthorized");
      return;
    }

    // D-05 bypass sentinel (see block comment above) — set ONLY after the
    // constant-time secret compare passes (never on open routes, T-185-08).
    req.tenantBypass = true;

    // Consumer-side contract validation (T-60-06). Zod failure is a hard
    // contract bug, not a transient error — no retry. Existing ad-hoc enum
    // check is superseded by the shared schema.
    const parsed = IngestStatusCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      logger.warn("[documents] contract violation (consumer)", {
        issues: parsed.error.flatten().fieldErrors,
      });
      res.status(400).json({
        error: "Invalid ingest status callback",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { status, chunkCount, statusMessage } = parsed.data;

    // quick 260918-p3h (T-P3H-04, race guard): a cancellation beats a racing
    // collector terminal callback — re-read the row FIRST and refuse
    // completed/failed over a CANCELLED row. Return 200 with the row
    // UNCHANGED (the collector treats the callback as delivered; no retry
    // storm) and skip the terminal cleanup block entirely.
    const current = await prisma.document.findUnique({
      where: { id: req.params.documentId as string },
      select: { id: true, status: true },
    });
    if (current?.status === "cancelled" && (status === "completed" || status === "failed")) {
      logger.info("[documents] terminal callback suppressed: document already cancelled", {
        documentId: req.params.documentId,
        incomingStatus: status,
      });
      res.json(current);
      return;
    }

    // quick 260918-p3h (D-2): additive progress notify — the collector PUTs
    // status "processing" with a progress % between ingest boundaries. The
    // write is idempotent with the row it races (row is already "processing").
    // Terminal statuses keep the exact legacy write path below.
    const isProgressNotify = status === "processing" && typeof parsed.data.progress === "number";

    const updateData: Prisma.DocumentUpdateInput = { status };
    if (typeof chunkCount === "number") updateData.chunkCount = chunkCount;
    if (statusMessage) updateData.statusMessage = statusMessage;
    if (typeof parsed.data.progress === "number") updateData.progress = parsed.data.progress;

    // The transition is CONDITIONAL on BOTH arms. With the empty-hold settle
    // arm enabled a retried terminal callback would write a second priced row
    // and a second refund, so the transitioned row count is the ONLY
    // idempotency guard (no migration, no idempotencyKey, no unique
    // constraint). The progress notify carries the SAME terminal guard: a late
    // or out-of-order progress callback must never reopen a document that has
    // already reached a terminal state (WR-01, 267). `transitioned` stays true
    // on the progress arm — a progress-only callback settles no hold.
    let document: Awaited<ReturnType<typeof prisma.document.findUnique>>;
    let transitioned = true;
    if (isProgressNotify) {
      await prisma.document.updateMany({
        where: {
          id: req.params.documentId as string,
          status: { notIn: ["completed", "failed", "cancelled"] },
        },
        data: updateData,
      });
      // Re-read the FULL row in every arm — a terminal document keeps its
      // stored status, and the collector still gets the unchanged row with 200
      // (no retry storm). The guard's count is deliberately not consulted:
      // the progress arm never settles.
      document = await prisma.document.findUnique({
        where: { id: req.params.documentId as string },
      });
      if (!document) {
        throw new Error("Document not found");
      }
    } else {
      const transition = await prisma.document.updateMany({
        where: {
          id: req.params.documentId as string,
          status: { notIn: ["completed", "failed", "cancelled"] },
        },
        data: updateData,
      });
      transitioned = transition.count > 0;
      // The FULL row is re-read in EVERY branch — the winning settle arm, the
      // losing retry/race arm, the cleanup block and `res.json(document)` all
      // need id/workspaceId/organizationId/storageKey/filePath. The read is
      // deliberately NOT gated on `transitioned`, so the loser still answers
      // 200 with the complete row instead of dereferencing a partial fixture.
      document = await prisma.document.findUnique({
        where: { id: req.params.documentId as string },
      });
      if (!document) {
        // The pre-port unconditional `update` threw P2025 here; keep the 500.
        throw new Error("Document not found");
      }
    }

    // Phase 216 (D-02/COST-01/03): TERMINAL settle — the collector's
    // callback carries the cloud-embedding usage (optional; set by the
    // openai arm in the collector's embed loop). Arms:
    //   completed + usage  → settleIngestHold (ONE WorkspaceTokenUsage row
    //                        priced via 203/209 resolution + hold refund)
    //   completed, no usage → settle 0 (local embedding: $0 real — never a
    //   fallback row)
    //   failed              → settle 0 (nothing durable embedded; the
    //   estimate refund leaves spent reflecting reality; the reaper is the
    //   backstop for missed callbacks)
    if (!isProgressNotify && transitioned && (status === "completed" || status === "failed")) {
      // Phase 221 (D-05/PRIVLOG-01): the collector's privacy receipt — ONE
      // origin="collector" row per REMOTE collector arm. ABSENT receipt →
      // NESSUNA riga (never invented rows). Metadata only (fire-and-forget); a
      // cancelled-terminal path suppresses below (no row for a cancelled
      // document's post-cancel callback — the pre-cancel arms already ran).
      if (parsed.data.privacy) {
        void recordPrivacyLedgerEntry({
          kind: parsed.data.privacy.online ? "online" : "local",
          origin: "collector",
          pipeline: "embed",
          providerId: parsed.data.privacy.provider,
          model: parsed.data.privacy.model,
          documentId: document.id,
          bytes: parsed.data.privacy.bytes,
          payload: null,
        });
      }
      // The durable attribution lookup
      // restores the priced ledger row on the NO-HOLD arm. When the dispatch
      // hold is gone (unlimited principal, reaped TTL, or a token-only hold)
      // the uploader still owns the spend — `uploadDraft.findFirst` by the
      // document's ragJobId is the tag's attribution horizon. A lookup throw
      // is message-only and degrades to no owner (never a 500 callback).
      const hold =
        parsed.data.dispatchId === undefined
          ? await findPendingHoldByDocumentId(document.id)
          : await findPendingHoldByDocumentId(document.id, parsed.data.dispatchId);
      let ownerUserId = hold?.userId ?? "";
      if (!hold) {
        try {
          // scope-gate: allow — attribution by the document's ragJobId for the ledger owner, not a visibility read
          const attribution = await prisma.uploadDraft.findFirst({
            where: { ragJobId: document.id },
            select: { uploadedBy: true },
          });
          ownerUserId = attribution?.uploadedBy ?? "";
        } catch (err: unknown) {
          logger.warn(
            `[documents] ingest attribution lookup failed for ${document.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (status === "completed") {
        if (ownerUserId) {
          try {
            await settleIngestHold(hold?.id ?? "", {
              embeddingTokens: parsed.data.usage?.promptTokens ?? 0,
              model: parsed.data.usage?.model ?? "",
              providerId: parsed.data.usage?.providerId ?? "",
              documentId: document.id,
              userId: ownerUserId,
              workspaceId: document.workspaceId,
              organizationId: document.organizationId ?? undefined,
            });
          } catch (err: unknown) {
            // settleIngestHold logs-and-degrades internally — this catch is
            // the route's own last-resort belt (the caller must get 200).
            logger.warn(`[documents] cost settle failed for ${document.id}: ${err instanceof Error ? err.message : String(err)}`);
          }
          // quick QT-4: the token-wall hold settles with the SAME usage (the
          // raw prompt+completion sum EXACTs the token true-up; a local
          // embedding reports 0 tokens → the hold settles 0 — net-zero).
          if (hold?.tokenHoldId) {
            try {
              await settleCostHold(hold.tokenHoldId, null, {
                holdKind: "tokens",
                tokensFallback: {
                  promptTokens: parsed.data.usage?.promptTokens ?? 0,
                  completionTokens: 0,
                  model: parsed.data.usage?.model ?? "unknown",
                },
              });
            } catch (err: unknown) {
              logger.warn(`[documents] token settle failed for ${document.id}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        }
      } else if (hold) {
        // Nothing durable embedded: refund the cost hold (never dereference
        // `hold.id` outside this guard) and the token wall when it exists.
        await settleCostHold(hold.id, 0, { holdKind: "cost" });
        if (hold.tokenHoldId) await settleCostHold(hold.tokenHoldId, 0, { holdKind: "tokens" });
      }
    }

    // Terminal-status source-file cleanup. TWO contracts in one block
    // (quick 260829-jv7 / D-01):
    //
    //   1. Direct uploads (T-69-07): the filePath is the multer tmp path
    //      under storage/uploads/ — terminal cleanup unlinks it as before
    //      (best-effort, existence-checked, semantics unchanged).
    //
    //   2. Draft-dispatched legs: the filePath is the STAGED draft file
    //      under storage/uploads/drafts/. Files there are owned SOLELY by
    //      the upload-draft lifecycle — the 24h reaper (uploadDraftReaperJob,
    //      A5 prefix guard), the DELETE /api/uploads/:id route (A5 guard),
    //      and the /retry+/assign source-file guards. Every retry creates a
    //      NEW Document row with the SAME drafts path, so a sibling's
    //      terminal callback here would erase the file under all others
    //      (incident d6ef3403) and make retry permanently unworkable.
    //      Suppression is logged at info level (observability).
    //
    //   Phase 184 (SAAS-03 D-08): the guard branches on the row's storageKey
    //   via isDraftStorageKey (trailing-sep new-layout arm + isDraftsPath
    //   legacy delegation) and the cleanup arm deletes through the provider
    //   (provider.delete(storageKey) — LocalFS legacy keys resolve
    //   byte-identically to today's unlink). Rows with a null storageKey
    //   (belt-and-braces for any pre-backfill row) keep the exact
    //   fs.existsSync+unlinkSync shape. The d6ef3403 invariant is preserved:
    //   draft-owned keys are NEVER deleted here.
    if (!isProgressNotify && (status === "completed" || status === "failed")) {
      if (document.storageKey && isDraftStorageKey(document.storageKey)) {
        logger.info(
          "[documents] terminal status callback suppressed unlink of draft-owned storage key (draft-file lifecycle invariant, 260829-jv7 D-01)",
          { documentId: document.id, storageKey: document.storageKey },
        );
      } else if (document.storageKey) {
        try {
          await (await getStorageProvider(document.organizationId ?? undefined)).delete(document.storageKey);
        } catch {
          // File cleanup is best-effort
        }
      } else if (document.filePath && isDraftsPath(document.filePath)) {
        logger.info(
          "[documents] terminal status callback suppressed unlink of draft-owned staged file (draft-file lifecycle invariant, 260829-jv7 D-01)",
          { documentId: document.id, filePath: document.filePath },
        );
      } else {
        try {
          if (document.filePath && fs.existsSync(document.filePath)) {
            fs.unlinkSync(document.filePath);
          }
        } catch {
          // File cleanup is best-effort
        }
      }
    }

    res.json(document);
  } catch (err: unknown) {
  sendInternalServerError(res, err);
  }
});

// GET /api/documents/:documentId/status — collector-secret-authed cancellation
// poll (quick 260918-p3h, T-P3H-01). Same posture as the sibling PUT above:
// constant-time secretEquals + req.tenantBypass inside the secret-pass branch.
// The collector polls this between work units (phases / embed slices) to
// observe a user cancellation. Response is LIMITED to { status, progress } —
// never name/filePath/storageKey/secrets. Defined BEFORE router.use
// (authMiddleware) exactly like the PUT.
router.get("/:documentId/status", async (req: Request, res: Response) => {
  try {
    const secret = String(req.headers["x-collector-secret"] ?? "");
    if (!secretEquals(secret, getEnv().COLLECTOR_SECRET)) {
      sendError(res, 401, "unauthorized", "Unauthorized");
      return;
    }

    // D-05 bypass sentinel — set ONLY after the constant-time secret compare
    // passes (same discipline as the PUT callback, T-185-08).
    req.tenantBypass = true;

    // T-P3H-01: minimal projection — run-state only.
    const document = await prisma.document.findUnique({
      where: { id: req.params.documentId as string },
      select: { status: true, progress: true },
    });
    if (!document) {
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }
    res.json({ status: document.status, progress: document.progress });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

/**
 * @openapi
 * /documents:
 *   get:
 *     tags: [Documents]
 *     summary: List documents accessible to the current user
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { name: workspaceId, in: query, schema: { type: string }, description: Filter by workspace }
 *     responses:
 *       200: { description: Array of documents }
 *       500: { description: Server error }
 */
// GET /api/documents — list all documents accessible to user
/**
 * @openapi
 * /documents:
 *   get:
 *     tags: [Document]
 *     summary: List documents visible to the caller (workspace-access filtered)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: workspaceId
 *         in: query
 *         schema: { type: string, format: uuid }
 *       - name: limit
 *         in: query
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 50 }
 *         description: "Opt-in cursor mode — presence of limit or cursor switches the response to the items/nextCursor envelope"
 *       - name: cursor
 *         in: query
 *         schema: { type: string }
 *         description: "Opaque keyset cursor from a previous page (base64url v1|createdAt|id)"
 *     responses:
 *       200: { description: "Legacy bare array (no cursor/limit) OR {items, nextCursor} envelope (cursor mode)" }
 *       400: { description: Invalid query parameters }
 *       500: { description: Internal error }
 */
router.get("/", async (req: Request, res: Response) => {
  try {
    // api-design sweep (2026-09-24): opt-in keyset pagination. The bare-array
    // legacy response is preserved byte-identical when NO query params are
    // present (existing consumers keep working); passing `cursor` or `limit`
    // switches to the {items, nextCursor} envelope (docs/API.md pagination).
    const listQuery = documentListQuerySchema.safeParse(req.query);
    if (!listQuery.success) {
      sendError(res, 400, "invalid_query", "Invalid query parameters", listQuery.error.flatten().fieldErrors);
      return;
    }
    const { workspaceId, cursor, limit: rawLimit } = listQuery.data;
    const envelopeMode = cursor !== undefined || rawLimit !== undefined;
    const limit = rawLimit ?? 50;

    const where: Prisma.DocumentWhereInput = { deletedAt: null };

    if (workspaceId) {
      where.workspaceId = workspaceId;
    }

    // WR-04 (D-04 consistency): the workspace-access OR filter applies to ALL
    // users including admins — same gate as GET /:id and POST /upload. The
    // previous `if (!admin)` guard let admins list documents across every
    // workspace boundary, which is inconsistent with the per-document 403 they
    // get on GET /:id and leaks document existence/metadata for workspaces the
    // admin has no access to.
    // Phase 215 (VIS-06, D-01/D-06): the arm set STILL applies to ALL users
    // (no admin if/else fork). creatorArm's admin null-fallback keeps the
    // first arm's arg a LITERAL string for admins (WR-04 byte-shape, SC-4 —
    // never skipped, never un-filtered) while non-admins get
    // `createdBy: { in: visibleUserIds }` (self ∪ sub-users). The two grant
    // arms stay literal `req.userId` for everyone (D-01: grants stay
    // caller-scoped — no rollup); the workspaceId filter, keyset composition
    // and response shapes are untouched.
    const scope = await getVisibilityScope(req.userId!, req.user);
    where.OR = [
      { workspace: { project: { createdBy: creatorArm(scope, req.userId!) } } },
      { workspace: { accessGrants: { some: { userId: req.userId! } } } },
      { workspace: { project: { accessGrants: { some: { userId: req.userId! } } } } },
    ];

    // Keyset predicate (cursor mode only): merged under AND so it composes
    // with the access OR-filter above — rows strictly AFTER the cursor in
    // (createdAt DESC, id DESC) order. The id tiebreaker makes the order
    // total (bulk-upload rows share createdAt milliseconds).
    let cursorWhere: Record<string, unknown> | null = null;
    if (cursor) {
      const decoded = decodeCursor(cursor);
      if (!decoded) {
        sendError(res, 400, "invalid_cursor", "Invalid cursor");
        return;
      }
      cursorWhere = keysetWhere("createdAt", decoded);
    }

    // Phase 192 plan 10 (Gap 3 — UI-SPEC surface 3): one query arm maps the
    // DlpEntity relation count onto each served row as dlpEntityCount — no
    // per-row client fan-out, no N+1. COUNT ONLY (no-PII discipline): entity
    // VALUES/classes never cross this route; unscanned legacy docs
    // legitimately report 0 (the chip renders nothing — dlpChip keys on
    // dlpScanState first). The Prisma _count wrapper is stripped before
    // res.json; the response stays additive (an extra field per row).
    // visibleSet: creator in scope (Phase 215 D-01 — grep-gate site)
    const documents = await prisma.document.findMany({
      where: cursorWhere ? { AND: [cursorWhere, where] } : where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: envelopeMode ? limit : undefined,
      include: {
        _count: {
          select: { dlpEntities: true },
        },
      },
    });
    const rows = documents.map(({ _count, updatedAt, ...doc }) => ({
      ...doc,
      dlpEntityCount: _count.dlpEntities,
      // api-design sweep: rows now carry updatedAt (the If-Match validator
      // for PUT /text) — additive field, legacy consumers ignore it.
      updatedAt,
    }));
    if (!envelopeMode) {
      res.json(rows);
      return;
    }
    const last = documents[documents.length - 1];
    const nextCursor = documents.length === limit && last ? encodeCursor(last.createdAt, last.id) : null;
    res.json({ items: rows, nextCursor });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

/**
 * @openapi
 * /documents/upload:
 *   post:
 *     tags: [Documents]
 *     summary: Upload a document to a workspace
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file]
 *             properties:
 *               file: { type: string, format: binary, description: "PDF, MD, TXT, CSV, DOCX, XLSX, or an image (PNG/JPEG/WEBP/TIFF — OCR-to-text only) (max 100MB)" }
 *               workspaceId: { type: string, description: Target workspace ID }
 *               embeddingModel: { type: string, example: "Xenova/all-MiniLM-L6-v2" }
 *     responses:
 *       201: { description: Document created and queued for processing }
 *       400: { description: No file or unsupported type }
 *       403: { description: Missing document:write permission }
 */
// POST /api/documents/upload — upload a document and forward to collector
router.post("/upload", uploadSingle("file"), requirePermission("document:write"), requireStorageQuota, requireWorkspaceWriteAccess({ bypassAdmin: false }), async (req: Request, res: Response) => {
  // ADV-06 (D-02): hoisted to handler scope so the outer catch can release the
  // holds on a pre-dispatch failure; `dispatched` marks the collector handoff.
  let costHoldId = "";
  let tokenHoldId = "";
  let dispatchId: string | undefined;
  let dispatched = false;
  try {
    if (!req.file) {
      sendError(res, 400, "no_file", "No file uploaded");
      return;
    }

    const workspaceId = req.body.workspaceId;
    if (!workspaceId) {
      // WR-02 (267-REVIEW): multer already wrote the file; clean it up before
      // rejecting (the response lifecycle hook is the backstop).
      unlinkUploadIfPresent(req);
      sendError(res, 400, "workspace_required", "workspaceId is required");
      return;
    }

    // IN-03: validate workspaceId as a UUID before the Prisma lookup. Prisma
    // would 404 on non-UUID input anyway, but the shared-schema convention is
    // to validate at the API boundary and return 400 with `details` so the
    // caller sees a clear validation error instead of an ambiguous 404.
    const wsIdResult = z.string().uuid("Invalid workspace ID").safeParse(workspaceId);
    if (!wsIdResult.success) {
      // WR-01: multer already wrote the file; clean it up before rejecting.
      unlinkUploadIfPresent(req);
      res.status(400).json({
        error: "Invalid workspaceId",
        details: wsIdResult.error.flatten().formErrors,
      });
      return;
    }

    // Read embedding model from system config
    const modelSetting = await getSetting("EMBEDDING_MODEL");
    const embeddingModel = modelSetting.value;

    if (!embeddingModel) {
      // WR-02 (267-REVIEW): multer already wrote the file; clean it up before
      // rejecting (the response lifecycle hook is the backstop).
      unlinkUploadIfPresent(req);
      sendError(res, 400, "embedding_not_configured", "Embedding model not configured. Please set an embedding model in Settings > LLM & Embedding.");
      return;
    }

    // Layered permission check (D-04): admin requires workspace access, bypasses
    // only the allowMemberUploads toggle. Non-admin requires both workspace access
    // AND the toggle to be enabled.
    const admin = isAdmin(req.user);

    // Workspace existence check applies to everyone (prevents FK violation on bad workspaceId)
    // visibleSet: upload tri-check widened via isCreatorInScope below (Phase 215 D-02 — grep-gate site)
    const workspace = await prisma.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      include: { project: true },
    });
    if (!workspace) {
      // WR-01: multer already wrote the file; clean it up before rejecting so
      // repeated bad-workspaceId requests don't accumulate orphans on disk.
      unlinkUploadIfPresent(req);
      sendError(res, 404, "workspace_not_found", "Workspace not found");
      return;
    }

    // D-04: workspace access check applies to ALL users (admin included).
    // Admin does NOT bypass workspace access for document uploads.
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // — the agency passes on its sub-users' workspaces (SC-3); the admin
    // null-fallback keeps the literal comparison byte-invariant (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, workspace.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: { userId: req.userId!, workspaceId },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: workspace.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // WR-01: clean up the multer upload before rejecting.
      unlinkUploadIfPresent(req);
      // Phase 215 (D-05) — the FIRST flip in this file: no-access on a known
      // workspace id is 404, indistinguishable from the missing-workspace arm
      // above; the RBAC router-level 403s are untouched. The WR-01 cleanup
      // stays BEFORE the rejection.
      sendError(res, 404, "workspace_not_found", "Workspace not found");
      return;
    }

    // D-04 (Phase 70): gate extracted to assertNonAdminUploadAllowed helper.
    // OR-semantics: ALLOW_NON_ADMIN_UPLOAD (global) || workspace.allowMemberUploads.
    // Admin bypasses the toggle but NOT workspace access (checked above).
    // WR-01: unlinkUploadIfPresent preserved BEFORE the 403 — multer already
    // wrote the file to UPLOADS_DIR; without cleanup repeated rejections fill
    // the disk (Pitfall 4, T-69-07).
    if (!(await assertNonAdminUploadAllowed(req, workspace, admin))) {
      // WR-01: clean up the multer upload before rejecting.
      unlinkUploadIfPresent(req);
      sendError(res, 403, "admin_only_uploads", "Uploads are restricted to admins in this workspace");
      return;
    }

    // 261205-jg3 (D-05): an image is OCR-to-text only — when OCR is disabled
    // refuse BEFORE the storage-quota / ingest-hold block and BEFORE any
    // Document row is created. The actionable message is user-facing and the
    // multer tmp is cleaned so repeated requests cannot fill the disk (WR-01).
    // Predicate parity with the dispatch path (`forwardToCollector` uses
    // `isOcrImage`, MIME OR extension) so a client that labels an image
    // `application/octet-stream` cannot slip past this fail-closed gate and
    // only fail later, after a Document row exists.
    if (isOcrImage(req.file.mimetype, req.file.originalname)) {
      try {
        await assertImageOcrEnabled();
      } catch (err: unknown) {
        unlinkUploadIfPresent(req);
        if (err instanceof OcrDisabledError) {
          sendError(res, 400, "image_ocr_disabled", err.message);
        } else {
          // Config-read failure: fail closed without echoing the driver
          // message (security review — internal error disclosure).
          logger.error("[documents] image OCR availability check failed", {
            error: err instanceof Error ? err.message : String(err),
          });
          sendError(res, 503, "image_ocr_unavailable", "Image OCR is temporarily unavailable");
        }
        return;
      }
    }

    // quick 260808-vzm: sanitize the client-supplied filename ONCE and use
    // it everywhere — docType detection, the stored Document.name, and the
    // name forwarded to the collector (so vector metadata and OCR titles
    // see the same sanitized name). The multer disk filename already routes
    // through getUniqueFilePath -> sanitizeFileName.
    const safeName = sanitizeFileName(req.file.originalname);

    // GAP-1 (storage-quota direct arm, 2026-10-06): the per-user GB cap NOW
    // also gates THIS seam (chat-attach + legacy direct upload) — it used to
    // consult only the SaaS enforcer, so a quota-limited user bypassed the
    // cap by attaching in chat. Fail-early: BEFORE the cost hold (a breach
    // never opens a hold) and before the provider put. Mirror of the staging
    // route's pre-check (uploads.ts) — the IN-TX re-check rides the create
    // transaction below (T-207-07 race guard parity).
    try {
      await checkStorageQuota(prisma, req.userId!, req.file.size);
    } catch (err: unknown) {
      if (err instanceof QuotaError) {
        unlinkUploadIfPresent(req);
        res.status(err.status).json(err.payload);
        return;
      }
      throw err;
    }

    // Phase 216 (COST-03, D-03 site 3 / D-02): INGEST gate = the HOLD-AND-
    // SETTLE cost reservation (the token checkTokenQuota is RETIRED —
    // decisione owner; COST-01: consumo = € per-modello reale). Reservation
    // opens BEFORE the document row (breach → no zombie rows, same 409
    // family + upload cleanup); the hold attaches to the row after creation
    // and the collector's terminal callback settles it (D-02 metering loop).
    // quick QT-4: the TOKEN wall's hold rides the same reserve (the callback
    // settles both holds — the attach below keys them both by documentId).
    try {
      const hold = await reserveIngestHold(req.userId!, req.file.size);
      costHoldId = hold.costHoldId;
      tokenHoldId = hold.tokenHoldId;
      dispatchId = hold.dispatchId;
    } catch (err: unknown) {
      if (err instanceof QuotaError) {
        unlinkUploadIfPresent(req);
        res.status(err.status).json(err.payload);
        return;
      }
      throw err;
    }

    // Determine document type from file extension
    const ext = path.extname(safeName).toLowerCase().replace(".", "");
    const typeMap: Record<string, string> = {
      pdf: "pdf",
      md: "md",
      txt: "txt",
      csv: "csv",
      docx: "docx",
      xlsx: "xlsx",
    };
    const docType = typeMap[ext] || "txt";

    // Phase 211 (DOCS-01, D-01): the DISPLAY name is the EXACT source file
    // name (spaces/accents preserved) — derived through the locked seam, not
    // sanitized. sanitizeFileName stays on the path-safety surfaces below
    // (docType detection, storageKey); the display name travels to the
    // collector via the documentName field so citations match the row (D-09).
    const documentDisplayName = deriveDocumentName({ fileName: req.file.originalname }, "upload");

    // Create document record with pending status + the durable attribution
    // row (GAP-1, 2026-10-06): the create pair rides ONE transaction with the
    // IN-TX storage re-check (T-207-07 parity — parallel direct uploads cannot
    // both consume the same remaining bytes). The attribution draft marks the
    // D-13 chain: without it the direct arm's bytes fell to the org bucket
    // (uncounted per-user) FOREVER; with it the document fileSize stays
    // attributed to the uploader (horizon expiry — done/reaper-invisible; the
    // staging arm's equivalent renewal rides the done-persist branch in
    // uploadDraftService).
    const cacheKey = `${req.file.filename}-${Date.now()}`;
    // Phase 210 (FILEORG-01, D-01/D-03/D-05): user-scoped layout v2 — the
    // direct-upload key rides the central builder (no inline template):
    // {org}/users/{username}-{code6}/uploads/{uuid}-{safeName}. The leaf has
    // NO drafts/ prefix — a direct-upload Document is terminal, so
    // isDraftStorageKey's v2 arm correctly returns false and the
    // terminal-status suppression does not fire on these rows (same as the
    // 184-arm behavior for non-draft keys). The org prefix still comes ONLY
    // from the workspace row (row's-org rule, T-184-01: never client input).
    const storageKey = await buildUserStorageKey({
      organizationId: workspace.organizationId,
      userId: req.userId!,
      purpose: "uploads",
      filename: `${crypto.randomUUID()}-${safeName}`,
    });
    // The multer file consts captured BEFORE the tx closure (TS narrowing does
    // not cross the async lambda — req.file stays possibly-undefined for the
    // checker inside).
    const fileSize = req.file.size;
    const tmpPath = req.file.path;
    const fileMime = req.file.mimetype;
    const originalRaw = req.file.originalname;
    const document = await prisma.$transaction(async (tx) => {
      await checkStorageQuota(tx, req.userId!, fileSize);
      const doc = await tx.document.create({
        data: {
          workspaceId,
          name: documentDisplayName,
          type: docType,
          filePath: tmpPath,
          storageKey,
          cacheKey,
          chunkCount: 0,
          embeddingModel,
          status: "pending",
          fileSize,
        },
      });
      // GAP-1 attribution anchor: parseStatus "done" + ragJobId(document) +
      // horizon expiresAt — reaper never selects it (done + far expiry), the
      // pending list never shows it (done), accounting counts document.fileSize
      // through it (uploadedBy) for the document's whole lifetime.
      await tx.uploadDraft.create({
        data: {
          organizationId: workspace.organizationId,
          uploadedBy: req.userId!,
          workspaceId,
          // the draft's own storage pointer points at the TERMINAL document
          // key (never a drafts/ path — the A5 reaper guard would never fire:
          // this row is never selected); filePath mirrors the provider key
          // (the multer tmp is already unlinked by the provider arm).
          filePath: storageKey,
          storageKey,
          originalName: safeName,
          originalNameRaw: originalRaw,
          fileSize,
          mimeType: fileMime,
          ragJobId: doc.id,
          ragEnabled: true,
          kbEnabled: false,
          parseStatus: "done",
          expiresAt: attributionHorizonExpiry(),
        },
      });
      return doc;
    });

    // Phase 216 (D-03): attach the dispatch hold to its row — the collector's
    // terminal callback (PUT /:documentId/status) resolves the hold by
    // documentId and settles it (D-02 metering loop). No-op unlimited.
    // Phase 37 (MONEY-07) / ADV-07 (D-04): attach always forwards the
    // dispatch identity (possibly undefined) as the third argument; the
    // facade owns the legacy two-argument provider call when none was minted.
    await attachHoldToDocument(costHoldId, document.id, dispatchId);
    // quick QT-4: the token-wall hold keys the SAME callback settle
    await attachHoldToDocument(tokenHoldId, document.id, dispatchId);

    // Phase 184 (SAAS-03, T-184-06): put AFTER the row lands — an interrupted
    // put leaves a recoverable pending/failed row (never corrupt), and a
    // retry writing the SAME key overwrites idempotently (LocalFSProvider
    // copyFileSync semantics). The multer tmp is an ingress buffer, not
    // storage: it is unlinked best-effort once the bytes are in the provider
    // (WR-01/WR-02 keep guarding the pre-row rejection paths — D-08).
    const provider = await getStorageProvider(workspace.organizationId);
    await provider.put(tmpPath, storageKey);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort ingress cleanup — the tmp is a buffer, never storage.
    }

    // Read OCR model from system config (global default)
    const ocrModelSetting = await getSetting("OCR_DEFAULT_MODEL");
    const ocrModel = ocrModelSetting.value || "glm-ocr:latest";

    // Forward to collector for processing (async — don't block the response)
    // WR-03: defensive `.catch()` at the call site. forwardToCollector is
    // fire-and-forget (no await); its body is wrapped in try/catch, but if a
    // future edit introduces an await before the try, or if logger.error /
    // fs.existsSync throws synchronously inside the catch, the rejection
    // becomes an unhandled promise rejection that under Node ≥24's default
    // `--unhandled-rejections=throw` can crash the server process.
    // ADV-06 (D-02): flip the ownership handoff immediately before dispatch
    // — the collector callback (or the TTL reaper) owns settlement from here.
    dispatched = true;
    void forwardToCollector(document.id, req.file.path, safeName, workspaceId, workspace.name, embeddingModel, docType, ocrModel, {
      storageKey,
      organizationId: workspace.organizationId,
      // Phase 211 (DOCS-01, D-09): the row's exact display name rides the
      // dispatch so the collector's chunk metadata cites the stored name.
      documentName: documentDisplayName,
      // 261205-jg3 (D-06): the MIME is authoritative for image detection
      // (the extension-derived docType is never trusted for this decision).
      sourceMimeType: req.file.mimetype,
      // Phase 37 (MONEY-07): the dispatch identity rides the multipart field
      // so the collector echoes it on the terminal status callback.
      ...(dispatchId !== undefined ? { dispatchId } : {}),
    })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        logger.error("[documents] forwardToCollector unhandled", { error: msg });
      });

    await logEvent("document", document.id, "upload", req.userId!);

    res.status(201).json(document);
  } catch (err: unknown) {
    // Phase 184 (T-184-06): an interrupted upload (provider.put throw after
    // the DB row) must not leave a dangling multer tmp — the ingress buffer
    // is cleaned here so the only durable residue is the recoverable
    // pending row. WR-01 semantics: best-effort, never masks the 500.
    // ADV-06 (D-02): a pre-dispatch failure releases both reserved holds;
    // after dispatch the collector callback owns settlement (never release).
    if (!dispatched) await releaseReservedHolds(costHoldId, tokenHoldId);
    unlinkUploadIfPresent(req);
    sendInternalServerError(res, err);
  }
});

// GET /api/documents/:documentId — get document details with status
router.get("/:documentId", async (req: Request, res: Response) => {
  try {
    // visibleSet: tri-check widened via isCreatorInScope (Phase 215 D-02/D-05 — grep-gate site)
    const document = await prisma.document.findFirst({
      where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
      include: { chunks: true, workspace: { include: { project: true } } },
    });

    if (!document) {
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // D-04 (T-61-01): workspace access check applies to ALL users including admins.
    // Unlike rbac.ts requireWorkspaceAccess (where admin bypasses), the documents
    // route applies the semantic variation: admin requires workspace access here.
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // (SC-3 rollup); the admin null-fallback keeps the literal comparison (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: { userId: req.userId!, workspaceId: document.workspaceId },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: document.workspace?.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // Phase 215 (D-05): no-access on a known id is 404 — indistinguishable
      // from the missing-document arm above; the RBAC router-level 403s are
      // untouched.
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    res.json(document);
  } catch (err: unknown) {
  sendInternalServerError(res, err);
  }
});

// GET /api/documents/:documentId/attachment-status — lightweight chat-attachment
// ingest poll ({ name, status, progress }) for the frontend attachment chip
// (attached-file-before-ingest gap-close follow-up). IDOR tri-check mirrors
// GET /:documentId exactly (D-04: admin does NOT bypass; Phase 215 D-05:
// no-access is the non-enumerating 404). The GET /:documentId contract MINUS
// the chunks — a 1.5s chip poller must never drag the full chunk payload.
router.get("/:documentId/attachment-status", async (req: Request, res: Response) => {
  try {
    // visibleSet: tri-check widened via isCreatorInScope (Phase 215 D-02/D-05 — grep-gate site)
    const document = await prisma.document.findFirst({
      where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
      include: { workspace: { include: { project: true } } },
    });

    if (!document) {
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // D-04 (T-61-01): workspace access check applies to ALL users including admins.
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // (SC-3 rollup); the admin null-fallback keeps the literal comparison (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: { userId: req.userId!, workspaceId: document.workspaceId },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: document.workspace?.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // Phase 215 (D-05): no-access on a known id is 404 — indistinguishable
      // from the missing-document arm above.
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    res.json({
      name: document.name,
      status: document.status,
      progress: document.progress,
    });
  } catch (err: unknown) {
  sendInternalServerError(res, err);
  }
});

// GET /api/documents/:documentId/text — concatenated chunk text (DOC-01)
// Returns { text, length, name, type, status } — NEVER exposes filePath.
// IDOR/soft-delete gate mirrors GET /:documentId exactly (D-04: admin does NOT bypass).
//
// Phase 192 (D-10): server-side redaction by default — the joined text is
// the chunkText AS STORED (masked post-scan, structural inheritance). The
// ?unmask=true opt-in arm re-composes placeholders from the DlpEntity map
// (decrypt via buildRecompositionMap) ONLY for callers passing the D-04
// access gate AND holding dlp:unmask via the Phase 189 single resolver
// (resolveWorkspaceRole) in a workspace with the DLP toggle on. The entity
// map loads ONLY after the access gate passes (cost + leak discipline).
router.get("/:documentId/text", async (req: Request, res: Response) => {
  try {
    // visibleSet: tri-check widened via isCreatorInScope (Phase 215 D-02/D-05 — grep-gate site)
    const document = await prisma.document.findFirst({
      where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
      include: { chunks: true, workspace: { include: { project: true } } },
    });

    if (!document) {
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // D-04 (T-78-01): workspace access check applies to ALL users including admins.
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // (SC-3 rollup); the admin null-fallback keeps the literal comparison (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: { userId: req.userId!, workspaceId: document.workspaceId },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: document.workspace?.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // Phase 215 (D-05): 404 non-enumerating, same shape as the route's own
      // missing-document arm.
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // chunkIndex is NOT a Prisma column — encoded in chunk.id as `${documentId}-${chunkIndex}`.
    // Sort client-side by parsing the trailing index segment.
    const sortedChunks = [...document.chunks].sort((a, b) => {
      const idxA = parseInt(a.id.split("-").pop()!, 10);
      const idxB = parseInt(b.id.split("-").pop()!, 10);
      return idxA - idxB;
    });

    // Phase 192 (D-10): parse the unmask opt-in — strict literal-union
    // schema (only "true"/"false" case-insensitive; ?unmask=banana is a
    // 400, never a silent unmask attempt — T-192-21). The access gate has
    // already passed above.
    const unmaskQuery = dlpUnmaskQuerySchema.safeParse(req.query);
    let unmaskRequested = false;
    if (!unmaskQuery.success) {
      sendError(res, 400, "invalid_query", "Invalid query parameter", unmaskQuery.error.flatten().fieldErrors);
      return;
    }
    unmaskRequested = unmaskQuery.data.unmask === true;

    let text = sortedChunks.map((c) => c.chunkText).join("\n\n");

    if (unmaskRequested) {
      // Unmask arm — the workspace toggle gates the whole DLP surface
      // (toggle-off → masked text, never an error: the server enforces,
      // the UI hides — UI-SPEC rule). resolveWorkspaceRole is the Phase 189
      // single-resolver contract (admin bypass rides its admin arm; never
      // a parallel role check — role resolution happens ONLY through the
      // resolver, never a direct access-row read here).
      const ws = await prisma.workspace.findUnique({
        where: { id: document.workspaceId },
        select: { dlpDocumentScanEnabled: true },
      });
      if (ws?.dlpDocumentScanEnabled) {
        const role = await resolveWorkspaceRole(req.userId!, document.workspaceId, req.user);
        if (role) {
          const perms = getEffectivePermissions(req.user);
          if (perms.includes("dlp:unmask")) {
            // Permission held — load the entity map (ONLY now, post-gate)
            // and re-substitute per chunk. Unresolvable placeholders stay
            // literal (partial unmask, never an error).
            const map = await buildRecompositionMap([document.id]);
            if (map.size > 0) {
              // Phase 248 plan 04 (D-16/D-17): substitute per chunk and report
              // what ACTUALLY happened — a multi-chunk preview sums the
              // occurrences and unions the substituted placeholders, then
              // derives the classes ONCE from that union.
              const union = new Set<string>();
              let occurrences = 0;
              const parts: string[] = [];
              for (const chunk of sortedChunks) {
                const substitution = substituteWithReport(chunk.chunkText, map);
                for (const placeholder of substitution.placeholders) union.add(placeholder);
                occurrences += substitution.occurrences;
                parts.push(substitution.text);
              }
              text = parts.join("\n\n");

              // One row per successful unmask (UNMASK-03); a map whose tokens
              // appear in no chunk substituted nothing and writes nothing
              // (D-03). The seam is fail-open — it never blocks this response.
              if (union.size > 0) {
                const placeholders = [...union].sort();
                await recordUnmaskEvent({
                  // UNMASK-06: the resource tenant, not the actor's membership
                  // org — a platform admin acting cross-org must not file the
                  // owning org's unmask under their own organization.
                  organizationId: document.organizationId || req.organizationId!,
                  workspaceId: document.workspaceId,
                  actorUserId: req.userId!,
                  surface: "preview",
                  documentIds: [document.id],
                  placeholders,
                  entityClasses: entityClassesOf(placeholders),
                  distinctCount: placeholders.length,
                  occurrences,
                  outcome: hasResidualPlaceholder(text) ? "partial" : "full",
                });
              }
            }
          }
        }
      }
      // Any unmask-miss arm (toggle off / no role / no permission) falls
      // through with the MASKED text — a 200 with masked content, never a
      // 4xx oracle distinguishing entitlement from content.
    }

    res.json({
      text,
      length: text.length,
      name: document.name,
      type: document.type,
      status: document.status,
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

/**
 * @openapi
 * /documents/:documentId/text:
 *   put:
 *     tags: [Documents]
 *     summary: Edit a document's extracted text (body-only) and re-index
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { name: documentId, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [body]
 *             properties:
 *               body: { type: string, minLength: 1, description: The edited full text }
 *     responses:
 *       202: { description: Edit accepted — re-index dispatched (async completion via the collector callback) }
 *       400: { description: Invalid request body (missing/empty body) or an edited body that still contains DLP placeholders on a scanned document }
 *       404: { description: Document not found (missing, soft-deleted, or no owner/workspace/project access — non-enumerating, Phase 215 D-05; owner/editor role grading still denies) }
 *       409: { description: Document is not completed, or a DLP scan is currently in progress (fail-closed) }
 */
// PUT /api/documents/:documentId/text — body-only edit + stored-file rewrite
// through the storage provider + FULL re-dispatch via forwardToCollector
// (Phase 204, DEBT-SW-05 / FEAT-01 SHIP v1.6).
//
// The edit loop: edited text → os.tmpdir() ingress buffer → provider.put
// (NEVER direct fs — S3 rows break; uploads.ts:542-547 seam) → re-dispatch
// through forwardToCollector so the collector re-chunks, the status callback
// rebuilds FTS chunks (documents.ts:1464-1511) and the DLP enqueue hook fires
// (documents.ts:1532). Text-type rows (md/txt/csv) overwrite the SAME
// storageKey (LocalFS put is overwrite-idempotent); binary-type rows ride the
// pdf→txt swap precedent (documents.ts:1283-1288) — a NEW .txt key + row
// { storageKey, filePath, type: "txt" } persisted BEFORE dispatch (the status
// callback's updateData never touches `type`).
//
// DLP re-scan arm (Phase 192 × edit — the P2 landmine): scanDocument skips
// on the dlpScannedAt marker (dlpDocumentService.ts:358-361) and nothing on
// the live path ever cleared it — an edit of a scanned document would land
// the (possibly PII-bearing) edited text UNMASKED in FTS/vectors. The update
// therefore clears dlpScannedAt + dlpScanState IN THE SAME UPDATE as the
// edit, and deleteEntityMap refreshes the stale placeholder rows — the
// completion hook's enqueue re-scans the edited text (marker-clear is
// paired with the re-dispatch, never a bare clear). Toggle-off workspaces
// are inert: the hook reads the toggle, no branch needed here.
router.put("/:documentId/text", requirePermission("document:write"), async (req: Request, res: Response) => {
  // ADV-06 (D-02): hoisted to handler scope so the outer catch can release the
  // holds on a pre-dispatch failure; `dispatched` marks the collector handoff.
  let costHoldId = "";
  let tokenHoldId = "";
  let dispatchId: string | undefined;
  let dispatched = false;
  try {
    // 1. Body validation (archivePages.ts:205 shape — shared schema, safeParse)
    const parsed = updateDocumentTextSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "invalid_body", "Invalid request body", parsed.error.flatten().fieldErrors);
      return;
    }
    const editedBody = parsed.data.body;

    // Phase 216 (COST-03, D-03 site 4 / D-02): re-ingestion rides the same
    // HOLD-AND-SETTLE contract as the first dispatch — the reservation opens
    // before the row mutation/202 (a breached re-dispatch must not stage work
    // it will never run) and the attach keys the collector callback's settle.
    // quick QT-4: the token wall rides the same reserve (attach + callback).
    try {
      const hold = await reserveIngestHold(req.userId!, Buffer.byteLength(editedBody, "utf8"));
      costHoldId = hold.costHoldId;
      tokenHoldId = hold.tokenHoldId;
      dispatchId = hold.dispatchId;
    } catch (err: unknown) {
      if (err instanceof QuotaError) {
        res.status(err.status).json(err.payload);
        return;
      }
      throw err;
    }

    // 2. IDOR/soft-delete gate — mirrors the /text read route EXACTLY
    // (workspace + project include for the D-04 access triple-check).
    // visibleSet: tri-check widened via isCreatorInScope (Phase 215 D-02/D-05 — grep-gate site)
    const document = await prisma.document.findFirst({
      where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
      include: { workspace: { include: { project: true } } },
    });
    if (!document) {
      // Phase 216: the hold opened before this lookup — a 404 must NOT leak
      // its reservation (settle 0, refund the estimate; D-03). ADV-06: both
      // walls release through the route-local helper.
      await releaseReservedHolds(costHoldId, tokenHoldId);
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }
    // api-design sweep (2026-09-24): optional optimistic concurrency — the
    // caller MAY pass `If-Match: "<updatedAt>"` (the value every serialized
    // row carries) to refuse silent last-write-wins over a concurrent edit.
    // Absent header = check skipped (non-breaking); mismatch = 409 with the
    // current state so the caller can re-read and retry.
    const precondition = checkIfMatch(req.header("if-match"), document.updatedAt);
    if (precondition === "stale") {
      await releaseReservedHolds(costHoldId, tokenHoldId);
      sendError(res, 409, "stale_version", "Document was modified by another editor", {
        currentUpdatedAt: document.updatedAt.toISOString(),
      });
      return;
    }

    // D-04 (T-78-01): workspace access check applies to ALL users including
    // admins — mirrored from the GET /:documentId/text gate, PLUS the WR-02
    // role grading: a workspaceAccess row with role "viewer" (the column
    // default) must NOT grant text rewrites — the edit re-enters the RAG
    // corpus with attacker-supplied text. This mirrors the upload path's
    // editor-grade intent (requireWorkspaceWriteAccess under graded
    // enforcement) without mounting it: the middleware resolves the
    // workspaceId from the path/body/query (resolveRequestWorkspaceId), and
    // this route carries only :documentId. Role resolution stays through the
    // single-resolver columns (owner/editor filter here; the project-owner
    // arm below covers the implicit owner).
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // (SC-3 rollup); the admin null-fallback keeps the literal comparison (D-06).
    // The WR-02 role grading below (owner/editor row filter) is UNCHANGED —
    // the role-grade intent stays; only the id-scoped no-access denial shape
    // flips (D-05).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: {
        userId: req.userId!,
        workspaceId: document.workspaceId,
        role: { in: ["owner", "editor"] },
      },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: document.workspace?.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // Phase 215 (D-05): 404 non-enumerating, same shape as the route's own
      // missing-document arm.
      await releaseReservedHolds(costHoldId, tokenHoldId);
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // 3. Only settled "completed" documents are editable — a pending/
    // processing row is mid-ingest (the re-dispatch would race it), a failed
    // row needs a re-upload/reindex first.
    if (document.status !== "completed") {
      await releaseReservedHolds(costHoldId, tokenHoldId);
      sendError(res, 409, "document_not_completed", "Document is not completed");
      return;
    }

    // WR-03 (204-REVIEW) fail-closed race guard: the DLP marker
    // (dlpScannedAt) is stamped only at scan END (dlpDocumentService:514),
    // so an edit issued while a scan is IN FLIGHT would pass the completed
    // check with isDlpScanned === false — no marker clear, no re-scan — and
    // the racing scan's masked-chunk UPDATEs (keyed on the OLD chunk ids)
    // can miss the freshly rewritten chunks, persisting unmasked PII with
    // dlpScannedAt subsequently set so nothing ever re-scans it. An active
    // scan makes the row non-editable (fail-closed 409, mirroring the
    // eval-gate 409 shape).
    if (document.dlpScanState === "scanning") {
      await releaseReservedHolds(costHoldId, tokenHoldId);
      sendError(res, 409, "document_scanning", "Document is being DLP-scanned");
      return;
    }

    // 4. DLP re-scan arm (P2 + CR-01): a previously-scanned row MUST have its
    // marker cleared in the same update as the edit, paired with the
    // re-dispatch below — clearing alone (no re-scan) would reintroduce
    // unmasked PII (T-204-06). The entity-map refresh (deleteEntityMap,
    // below) deletes stale placeholder rows so the re-scan's writeEntityMap
    // rebuilds a clean map.
    // CR-01 fail-closed guard (the UI is never the gate): a scanned row whose
    // edited body still CONTAINS placeholder tokens is rejected — saving the
    // masked-text skeleton would persist it as the new source AND (before
    // this guard) delete the entity map, the only copy of the originals, with
    // no re-scan recovery (scanDocument's prefilter skips placeholder-bearing
    // chunks as "already masked"). Unmask-right holders get the real text via
    // the frontend's unmask prefill (DocumentViewerPage startEdit); without
    // unmask rights the masked skeleton is simply not editable.
    const isDlpScanned = Boolean(document.dlpScannedAt);
    if (isDlpScanned) {
      if (DLP_PLACEHOLDER_TOKEN_RE.test(editedBody)) {
        await releaseReservedHolds(costHoldId, tokenHoldId);
        sendError(res, 400, "dlp_placeholder_edit", "Edited body still contains DLP placeholders");
        return;
      }
      // WR-01 (204-REVIEW): deleteEntityMap runs AFTER the successful
      // provider.put + row update (step 6 below) — never here. A failed
      // provider.put must leave the entity map intact: the row stays
      // completed with dlpScannedAt set, so the map is still the ONLY
      // re-composition source for the (unmodified) masked text; deleting it
      // up front would brick unmask on a retryable failure. The window where
      // the map is stale relative to the edited text (until the re-scan
      // rewrites it) is tolerated by buildRecompositionMap's duplicate-row
      // map-overwrite (dlpEntityService.ts:113-114).
    }

    // 5. Stored-file rewrite through the storage provider (T-204-07: keys
    // compose ONLY from server-side values — org id + uuid + sanitized name;
    // the schema is body-only so no client input ever reaches the key).
    const workspace = document.workspace;
    const TEXT_TYPES = new Set(["md", "txt", "csv"]);
    const isTextType = TEXT_TYPES.has(document.type);
    // Legacy null-key rows (pre-M6 backfill) carry the cwd-relative filePath
    // as the effective key (LocalFS legacy arm resolves it).
    const sameKey = document.storageKey ?? document.filePath;
    // Phase 210 (FILEORG-01, D-03 / RESEARCH Gray Area 1): ACTOR-folder
    // semantics — the REPLACING user's folder, NOT the original uploader's
    // (re-keying to the original folder would add a User lookup on the
    // replace path and contradict D-03; quota attribution rides req.userId
    // directly, never the folder). The mint is provider-agnostic via the
    // Plan 210-01 builder; the sameKey text-type arm below stays
    // byte-identical (text rows keep writing their ORIGINAL key — legacy or
    // v2, whichever the row already carries).
    const newStorageKey = await buildUserStorageKey({
      organizationId: document.organizationId,
      userId: req.userId!,
      purpose: "uploads",
      filename: `${crypto.randomUUID()}-${sanitizeFileName(
        isTextType ? document.name : document.name.replace(/\.[^.]+$/, "") + ".txt",
      )}`,
    });
    const targetKey = isTextType ? sameKey : newStorageKey;

    // Edited text → os.tmpdir() ingress buffer (writeSourceBufferToTemp
    // precedent). The only fs writes on this route are the buffer + its
    // best-effort unlink — every durable byte rides provider.put.
    const tmpPath = path.join(os.tmpdir(), `doc-edit-${crypto.randomUUID()}.txt`);
    fs.writeFileSync(tmpPath, editedBody, "utf-8");

    try {
      const provider = await getStorageProvider(document.organizationId);
      await provider.put(tmpPath, targetKey);

      // 6. Persist the edit bookkeeping BEFORE dispatch: the re-index reset
      // (status "pending" — forwardToCollector's guarded processing claim
      // flips pending→processing, and a completed row would count 0 and
      // silently skip the dispatch), the binary-type swap (the status
      // callback's updateData never touches type/storageKey/filePath), and
      // the DLP marker-clear for scanned rows.
      const updateData: Record<string, unknown> = {
        status: "pending",
        statusMessage: null,
      };
      if (!isTextType) {
        // filePath mirrors the LocalFS legacy-arm resolution of the new key
        // (path.resolve("storage/uploads", key)) — S3-backed rows don't rely
        // on filePath; the column stays additive-correct for LocalFS reads.
        updateData.storageKey = targetKey;
        updateData.filePath = `storage/uploads/${targetKey}`;
        updateData.type = "txt";
      }
      if (isDlpScanned) {
        updateData.dlpScannedAt = null;
        updateData.dlpScanState = null;
      }
      await prisma.document.update({
        where: { id: document.id },
        data: updateData,
      });

      // WR-01: the entity-map refresh lands HERE — only after the put + the
      // marker-clear update both succeeded (the marker-clear rides the same
      // update as the edit, so a failure before this point leaves the row
      // completed + dlpScannedAt set with the map intact; the edit is simply
      // retryable). Non-fatal: a failed refresh must not 500 an edit whose
      // durable bytes already landed — the re-scan rebuilds the map from the
      // edited text regardless; until then stale rows are tolerated (see the
      // WR-01 comment in step 4).
      if (isDlpScanned) {
        try {
          await deleteEntityMap(document.id);
        } catch (mapErr: unknown) {
          logger.error("[documents] deleteEntityMap refresh failed after edit (continuing)", {
            documentId: document.id,
            error: mapErr instanceof Error ? mapErr.message : String(mapErr),
          });
        }
      }

      if (isTextType) {
        // The ingress buffer is not storage: the dispatch reads the row's key
        // through the provider (sourceKey set), so the tmp is unlinked
        // best-effort once the bytes are in the provider (uploads.ts:542-547
        // precedent). Binary swaps keep the tmp until after dispatch too —
        // same rule applies below via the shared best-effort unlink.
        try { fs.unlinkSync(tmpPath); } catch { /* best-effort ingress cleanup */ }
      }

      await logEvent("document", document.id, "document.edited", req.userId!);

      // MONEY-09 (D-01): attach the holds to the row only AFTER every gate
      // (If-Match, workspace/project access, completion status, scanning, DLP
      // placeholder), the durable row update and logEvent — immediately before
      // the ownership handoff. A rejected or unauthorized request never binds a
      // hold to the document; every pre-dispatch rejection already released the
      // reservation at 0.
      // Phase 216 (D-02): the collector re-dispatch's terminal callback settles
      // through the same arm as the first dispatch.
      // Phase 37 (MONEY-07) / ADV-07 (D-04): attach always forwards the dispatch
      // identity (possibly undefined); the facade owns the legacy two-argument
      // provider call when none was minted.
      await attachHoldToDocument(costHoldId, document.id, dispatchId);
      // quick QT-4: the token-wall hold keys the same callback settle
      await attachHoldToDocument(tokenHoldId, document.id, dispatchId);

      // 7. FULL re-dispatch (fire-and-forget) — the response is 202 BEFORE
      // the collector answers; async completion rides the status callback.
      // deleteSourceOnFailure:false — the just-edited stored source MUST
      // survive a transient dispatch failure (the forwardToCollector failure
      // arm provider.deletes the sourceKey when true; the edit flow's
      // recovery path is admin reembed-documents re-reading the STORED file
      // — Pitfall 3 — so destroying it would brick the edit). Same
      // opt-out the draft leg chose for draft-owned sources (260829-fty).
      // WR-03: defensive .catch at the call site (Node ≥24 unhandled
      // rejections) — a rejection never 500s the already-written 202.
      // ADV-06 (D-02): flip the ownership handoff immediately before dispatch
      // — the collector callback (or the TTL reaper) owns settlement from here.
      dispatched = true;
      void forwardToCollector(
        document.id,
        tmpPath,
        isTextType ? document.name : newStorageKey.split("/").pop() ?? document.name,
        document.workspaceId,
        workspace?.name ?? "",
        document.embeddingModel,
        "txt",
        "",
        {
          deleteSourceOnFailure: false,
          storageKey: targetKey,
          organizationId: document.organizationId,
          // Phase 37 (MONEY-07): the dispatch identity rides the multipart
          // field so the collector echoes it on the terminal callback.
          ...(dispatchId !== undefined ? { dispatchId } : {}),
        },
      )
        .catch((e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          logger.error("[documents] forwardToCollector unhandled (document text edit)", {
            documentId: document.id,
            error: msg,
          });
        })
        .finally(() => {
          // Best-effort ingress cleanup for BOTH arms (text/binary) — the
          // dispatch read the source through the provider (sourceKey set).
          try { fs.unlinkSync(tmpPath); } catch { /* best-effort */ }
        });

      res.status(202).json({ documentId: document.id, status: "reindexing" });
    } catch (putErr: unknown) {
      // An interrupted provider.put (before any dispatch) must not leave a
      // dangling ingress buffer; the row is untouched (still completed) —
      // the edit simply failed, retryable.
      try { fs.unlinkSync(tmpPath); } catch { /* best-effort */ }
      throw putErr;
    }
  } catch (err: unknown) {
    // ADV-06 (D-02): a pre-dispatch failure releases both reserved holds;
    // after dispatch the collector callback owns settlement (never release).
    if (!dispatched) await releaseReservedHolds(costHoldId, tokenHoldId);
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[documents] Document text edit failed:", { documentId: req.params.documentId, error: message });
    sendInternalServerError(res, err);
  }
});

// POST /api/documents/bulk-delete — soft-delete up to 500 documents in ONE request
// (Quick 260815-gak). Replaces the N+1 sequential DELETE loop in DocumentsPage
// that exhausted the production rate-limiter bucket (200 req/min/IP) and
// surfaced as auth-like error states. Mirrors the single DELETE /:documentId
// route's access check (CR-01 D-04, applies to admins), $transaction
// soft-delete + chunk hard-delete, and fire-and-forget collector cleanup.
// Returns { deleted, failed } — partial success is normal (inaccessible or
// missing docs appear in failed[]).
router.post("/bulk-delete", requirePermission("document:delete"), async (req: Request, res: Response) => {
  try {
    const parsed = bulkDeleteDocumentsSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "invalid_body", "Invalid request body", parsed.error.flatten());
      return;
    }
    const { documentIds } = parsed.data;

    // Fetch all candidate docs in ONE query. Soft-delete-aware: already-deleted
    // docs are excluded (so a repeat bulk-delete reports them as "not found").
    // CR-01: include workspace+project for the D-04 access check below.
    // visibleSet: per-doc tri-checks widened via isCreatorInScope below (Phase 215 D-02/D-05 — grep-gate site)
    const docs = await prisma.document.findMany({
      where: withSoftDelete({ id: { in: documentIds }, deletedAt: null }),
      select: { id: true, workspaceId: true, workspace: { include: { project: true } } },
    });
    const docMap = new Map(docs.map((d) => [d.id, d]));

    const failed: Array<{ id: string; error: string }> = [];
    const toDelete: typeof docs = [];

    // Per-document access check — CR-01 D-04 applies to ALL users including
    // admins (same gate as the single DELETE /:documentId route). Without this,
    // any document:delete holder could soft-delete documents in workspaces they
    // have no access to.
    // Phase 215 (VIS-06, D-02): the scope resolves ONCE before the loop
    // (Pitfall-4: never per row) and each per-id owner arm widens to
    // creator ∈ visibleSet — the agency deletes its sub-users' documents
    // (SC-3); the admin null-fallback keeps the literal comparison (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    for (const id of documentIds) {
      const doc = docMap.get(id);
      if (!doc) {
        failed.push({ id, error: "Document not found" });
        continue;
      }
      const isProjectOwner = isCreatorInScope(scope, req.userId!, doc.workspace?.project?.createdBy);
      const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
        where: { userId: req.userId!, workspaceId: doc.workspaceId },
      });
      const hasProjectAccess = await prisma.projectAccess.findFirst({
        where: { userId: req.userId!, projectId: doc.workspace?.projectId },
      });
      if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
        // Phase 215 (D-05): the per-id failure entry stops confirming
        // existence — a foreign id is indistinguishable from a missing one
        // (the 200-with-failed[] contract itself is unchanged).
        failed.push({ id, error: "Document not found" });
        continue;
      }
      toDelete.push(doc);
    }

    // D-07: hard-delete document_chunks in the same transaction as the
    // soft-delete. Prisma's onDelete: Cascade does NOT fire on soft-delete
    // (only on hard delete), so we must explicitly deleteMany the chunk rows
    // here — otherwise they become orphans that still surface in FTS.
    if (toDelete.length > 0) {
      const txOps: Prisma.PrismaPromise<unknown>[] = [];
      for (const doc of toDelete) {
        txOps.push(
          prisma.document.update({
            where: { id: doc.id },
            data: { deletedAt: new Date() },
          }),
        );
        txOps.push(
          prisma.documentChunk.deleteMany({
            where: { documentId: doc.id },
          }),
        );
      }
      await prisma.$transaction(txOps);

      for (const doc of toDelete) {
        await logEvent("document", doc.id, "delete", req.userId!);
      }

      // Fire-and-forget collector vector cleanup per deleted doc. The
      // soft-delete above hides the document from FTS, but the vector half of
      // hybridSearch calls the collector directly (no deletedAt awareness).
      // Fire-and-forget so the response is not blocked; on 2xx mark
      // vectorCleanupAt so the retry job (runVectorCleanupCycle) knows the
      // purge succeeded. On non-2xx, leave vectorCleanupAt null so the retry
      // job picks it up on the next cycle.
      const env = getEnv();
      for (const doc of toDelete) {
        // Pass workspaceName so the collector's buildCollectionName() resolves
        // the SAME collection used at ingest time (ws_<sanitizedName>_<shortId>).
        const purgeUrl = `${env.COLLECTOR_URL}/api/ingest/${encodeURIComponent(doc.id)}?workspaceId=${encodeURIComponent(doc.workspaceId)}&workspaceName=${encodeURIComponent(doc.workspace?.name ?? "")}`;
        // WR-03: 30s AbortController so a hung collector can't leak the socket.
        const purgeController = new AbortController();
        const purgeTimeoutId = setTimeout(() => purgeController.abort(), 30_000);
        void fetch(purgeUrl, {
          method: "DELETE",
          headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
          signal: purgeController.signal,
        })
          .then(async (resp) => {
            clearTimeout(purgeTimeoutId);
            if (resp.ok) {
              await prisma.document.update({
                where: { id: doc.id },
                data: { vectorCleanupAt: new Date() },
              });
            } else {
              logger.warn("[documents] bulk vector cleanup non-2xx", {
                documentId: doc.id,
                status: resp.status,
              });
            }
          })
          .catch((e: unknown) => {
            clearTimeout(purgeTimeoutId);
            const msg = e instanceof Error ? e.message : String(e);
            logger.warn("[documents] bulk vector cleanup failed", { documentId: doc.id, error: msg });
          });
      }
    }

    const deleted = toDelete.map((d) => d.id);
    res.json({ deleted, failed });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/documents/:documentId/cancel — cooperative per-document
// cancellation while ingestion is running (quick 260918-p3h, T-P3H-02).
//
// Access posture mirrors the DELETE route above (CR-01 D-04): findFirst
// deletedAt:null + the workspace-access OR filter applied to ALL users
// including admins. Permission: document:write (NOT document:delete — the
// cancel is a write-shaped lifecycle action available to editors, matching
// the PEND-01 rationale for the draft DELETE route).
//
// Cooperative: the endpoint flips the row to "cancelled"(+cancelledAt); the
// collector observes it on its next status poll between work units and
// terminates. The race guards (PUT callback + forwardToCollector) keep the
// row cancelled when a completing ingest races the flip (T-P3H-04).
router.post("/:documentId/cancel", requirePermission("document:write"), async (req: Request, res: Response) => {
  try {
    // visibleSet: tri-check widened via isCreatorInScope (Phase 215 D-02/D-05 — grep-gate site)
    const document = await prisma.document.findFirst({
      where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
      select: { id: true, status: true, workspaceId: true, workspace: { include: { project: true } } },
    });
    if (!document) {
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // CR-01 D-04: workspace access check applies to ALL users including
    // admins — same gate as the DELETE route above (IDOR posture T-P3H-02).
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // (SC-3 rollup); the admin null-fallback keeps the literal comparison (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: { userId: req.userId!, workspaceId: document.workspaceId },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: document.workspace?.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // Phase 215 (D-05): 404 non-enumerating, same shape as the route's own
      // missing-document arm.
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // Only in-flight rows are cancellable — completed/failed/cancelled rows
    // get a 409 so a stale UI cannot flip a settled row.
    if (document.status !== "pending" && document.status !== "processing") {
      sendError(res, 409, "document_not_processing", "Document is not processing");
      return;
    }

    await prisma.document.update({
      where: { id: document.id },
      data: {
        status: "cancelled",
        cancelledAt: new Date(),
        statusMessage: "Cancelled by user",
      },
    });

    // T-P3H-06: who cancelled? — same logEvent discipline as DELETE.
    await logEvent("document", document.id, "document.cancelled", req.userId!);

    logger.info("[documents] Document cancelled by user", {
      documentId: document.id,
      userId: req.userId,
    });
    res.json({ id: document.id, status: "cancelled" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// DELETE /api/documents/:documentId — soft-delete a document
router.delete("/:documentId", requirePermission("document:delete"), async (req: Request, res: Response) => {
  try {
    // Fetch the document first so we know its workspaceId for the best-effort
    // vector cleanup below (the collector DELETE needs it to target the right
    // LanceDB table). Soft-delete-aware: a doc already soft-deleted is 404.
    // CR-01: include workspace+project for the D-04 access check below.
    // visibleSet: tri-check widened via isCreatorInScope (Phase 215 D-02/D-05 — grep-gate site)
    const document = await prisma.document.findFirst({
      where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
      select: { id: true, workspaceId: true, workspace: { include: { project: true } } },
    });
    if (!document) {
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // CR-01 (D-04 regression): workspace access check applies to ALL users
    // including admins — same gate as GET /:id and POST /upload. Without this,
    // any `document:delete` holder (admin included) could soft-delete documents
    // in workspaces they have no access to, contradicting the D-04 policy the
    // phase enforces for read and upload.
    // Phase 215 (VIS-06, D-02): the owner arm widens to creator ∈ visibleSet
    // (SC-3 rollup); the admin null-fallback keeps the literal comparison (D-06).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
    const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
      where: { userId: req.userId!, workspaceId: document.workspaceId },
    });
    const hasProjectAccess = await prisma.projectAccess.findFirst({
      where: { userId: req.userId!, projectId: document.workspace?.projectId },
    });
    if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
      // Phase 215 (D-05): 404 non-enumerating, same shape as the route's own
      // missing-document arm.
      sendError(res, 404, "document_not_found", "Document not found");
      return;
    }

    // D-07: hard-delete document_chunks in the same transaction as the
    // soft-delete. Prisma's onDelete: Cascade does NOT fire on soft-delete
    // (it only fires on hard delete), so we must explicitly deleteMany the
    // chunk rows here — otherwise they become orphans that still surface in
    // FTS (Pitfall 5). vectorCleanupAt stays null (pending collector purge).
    await prisma.$transaction([
      prisma.document.update({
        where: { id: document.id },
        data: { deletedAt: new Date() },
      }),
      prisma.documentChunk.deleteMany({
        where: { documentId: document.id },
      }),
    ]);

    await logEvent("document", document.id, "delete", req.userId!);

    // WR-01 + D-08: best-effort vector cleanup. The soft-delete above hides
    // the document from FTS (ftsService filters `d."deletedAt" IS NULL`), but
    // the vector half of hybridSearch calls the collector directly, which has
    // no knowledge of `deletedAt`. Fire-and-forget a collector DELETE so the
    // chunks are purged from LanceDB/Qdrant too — must NOT block the DELETE
    // response. On 2xx, mark vectorCleanupAt so the retry job
    // (runVectorCleanupCycle) knows the purge succeeded. On non-2xx, leave
    // vectorCleanupAt null so the retry job picks it up on the next cycle.
    const env = getEnv();
    // Pass workspaceName so the collector's buildCollectionName() resolves the
    // SAME collection used at ingest time (ws_<sanitizedName>_<shortId>). Without
    // it, the collector falls back to ws_<fullUuid> — a collection that was never
    // written to — and the purge 404s on Qdrant, leaving vectors orphaned.
    const purgeUrl = `${env.COLLECTOR_URL}/api/ingest/${encodeURIComponent(document.id)}?workspaceId=${encodeURIComponent(document.workspaceId)}&workspaceName=${encodeURIComponent(document.workspace?.name ?? "")}`;
    // WR-03: 30s AbortController so a hung collector (TCP accept, no response)
    // can't leak the socket indefinitely. The fire-and-forget chain clears the
    // timeout inside `.then`/`.catch` so the timer never outlives the request.
    const purgeController = new AbortController();
    const purgeTimeoutId = setTimeout(() => purgeController.abort(), 30_000);
    void fetch(purgeUrl, {
      method: "DELETE",
      headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
      signal: purgeController.signal,
    })
      .then(async (resp) => {
        clearTimeout(purgeTimeoutId);
        if (resp.ok) {
          await prisma.document.update({
            where: { id: document.id },
            data: { vectorCleanupAt: new Date() },
          });
        } else {
          logger.warn("[documents] vector cleanup non-2xx", {
            documentId: document.id,
            status: resp.status,
          });
        }
      })
      .catch((e: unknown) => {
        clearTimeout(purgeTimeoutId);
        const msg = e instanceof Error ? e.message : String(e);
        logger.warn("[documents] vector cleanup failed", { documentId: document.id, error: msg });
      });

    res.json({ message: "Document deleted" });
  } catch (err: unknown) {
  sendInternalServerError(res, err);
  }
});

/**
 * OCR routing decision tree (D-03/D-04/D-07/D-08).
 *
 * Replaces the legacy `"eng"` sentinel at documents.ts:333 with a
 * config-driven decision tree. The server reads two SystemConfig keys
 * (OCR_ENABLED, OCR_PRECHECK_CHARS) and, combined with the pdf-parse
 * pre-check text length and the configured vision model, determines the
 * `ocrMode` signal forwarded to the collector. The collector-side OCR
 * fallback was removed in Phase 66.1 (ING-07); OCR is now unified on the
 * server-side vision path.
 *
 * Modes:
 *   - "skip"      — D-04 graceful degradation: text-only, ocrSkipped status
 *   - "text-only" — pdf-parse extracted enough text; skip vision OCR
 *   - "vision"    — server-side vision OCR path (existing ragOcrService)
 */
export interface OcrRoutingInput {
  ocrEnabled: string;
  precheckThreshold: number;
  ocrModel: string;
  pdfTextLength: number;
}

export interface OcrRoutingResult {
  ocrMode: "skip" | "text-only" | "vision";
  ocrSkipped?: string;
}

export function resolveOcrRouting(input: OcrRoutingInput): OcrRoutingResult {
  const { ocrEnabled, precheckThreshold, ocrModel, pdfTextLength } = input;

  // D-07: OCR_DISABLED — skip entirely
  if (ocrEnabled !== "true") {
    return { ocrMode: "skip", ocrSkipped: "OCR skipped: disabled by config" };
  }

  // D-08: pdf-parse pre-check — text PDFs skip vision OCR
  if (pdfTextLength > precheckThreshold) {
    return { ocrMode: "text-only" };
  }

  // Vision model available (any non-empty model is a vision model now that
  // the legacy sentinel has been removed — ING-07).
  const hasVisionModel = Boolean(ocrModel);
  if (hasVisionModel) {
    return { ocrMode: "vision" };
  }

  // D-04: graceful degradation — no vision model → text-only + ocrSkipped
  return { ocrMode: "skip", ocrSkipped: "OCR skipped: no vision model" };
}

/**
 * Extract text from a PDF using pdfjs-dist for the pre-check (D-08).
 * Returns the concatenated text of all pages (up to MAX_PRECHECK_PAGES).
 * This is a lightweight extraction — no rendering, no OCR. Used only to
 * decide whether vision OCR is needed.
 */
const MAX_PRECHECK_PAGES = 50;

async function extractPdfTextFirstPass(pdfPath: string): Promise<string> {
  const pdfBuffer = fs.readFileSync(pdfPath);
  const pdfDoc = await pdfjsLib
    .getDocument({
      data: new Uint8Array(pdfBuffer),
      disableAutoFetch: true,
      disableStream: true,
      standardFontDataUrl: getPdfStandardFontDataUrl(),
    })
    .promise;
  return runPdfPrecheck(pdfDoc);
}

/**
 * Phase 184 (SAAS-03, D-06): provider-key variant of the pre-check — reads
 * the pdf bytes via provider.get(storageKey) instead of fs.readFileSync.
 * pdfjs already consumes { data: Uint8Array } (the shape used above), so the
 * Buffer arrives unchanged; only the byte source branches (Pitfall 2 — the
 * multer tmp is gone after put).
 */
async function extractPdfTextFirstPassFromBuffer(pdfBuffer: Buffer): Promise<string> {
  const pdfDoc = await pdfjsLib
    .getDocument({
      data: new Uint8Array(pdfBuffer),
      disableAutoFetch: true,
      disableStream: true,
      standardFontDataUrl: getPdfStandardFontDataUrl(),
    })
    .promise;
  return runPdfPrecheck(pdfDoc);
}

async function runPdfPrecheck(pdfDoc: Awaited<ReturnType<typeof pdfjsLib.getDocument>["promise"]>): Promise<string> {
  const totalPages = Math.min(pdfDoc.numPages, MAX_PRECHECK_PAGES);
  const pageTexts: string[] = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    try {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ");
      pageTexts.push(pageText);
    } catch {
      // Skip pages that fail text extraction
    }
  }

  return pageTexts.join("\n").trim();
}

/**
 * Write extracted text to a temporary .txt file and return the path.
 * Used when vision OCR is skipped (text-only or D-04 degradation).
 */
function writeTempTextFile(text: string): string {
  const tmpPath = path.join(os.tmpdir(), `ocr-text-${Date.now()}.txt`);
  fs.writeFileSync(tmpPath, text, "utf-8");
  return tmpPath;
}

/**
 * Phase 184 (D-06): materialize a provider-read Buffer into an os.tmpdir()
 * file for consumers whose contract is an fs path (extractTextFromPdf /
 * ragOcrService — unchanged this phase). The caller owns the unlink.
 */
function writeSourceBufferToTemp(buffer: Buffer, originalName: string): string {
  const ext = path.extname(originalName) || ".bin";
  const tmpPath = path.join(os.tmpdir(), `storage-src-${Date.now()}-${crypto.randomUUID()}${ext}`);
  fs.writeFileSync(tmpPath, buffer);
  return tmpPath;
}

/**
 * Forward document to collector for async processing.
 * For PDFs with a vision OCR model configured, performs server-side OCR
 * first and sends the extracted text as a .txt file.
 * Updates status to "processing" on send, "failed" on error.
 *
 * INT-01 reuse: this function is also imported by
 * `packages/server/src/services/uploadDraftService.ts` (Phase 69) for the
 * unified-upload RAG leg (`dispatchRagLeg`). The signature, body, OCR
 * routing (text-only/vision/skip), multipart form-data construction,
 * `X-Collector-Secret` header, and status-update side effects MUST stay
 * byte-identical — the collector contract (IngestUploadBodySchema /
 * IngestStatusCallbackSchema in `packages/shared/src/schemas/ingest.schema.ts`)
 * depends on the exact multipart shape. Additive export only; do not edit
 * the body when extending the upload pipeline.
 *
 * 260829-fty: the trailing `options` parameter is the ONLY signature change.
 * Failure-time source-file cleanup is now caller-opt-out so the unified-upload
 * RAG leg can hand over a DRAFT-OWNED staged file
 * (storage/uploads/drafts/…) without the failure handler destroying it —
 * the WR-02 unlink was designed for the direct-upload multer tmp path.
 * Draft files are owned by uploadDraftReaperJob (A5 prefix guard) + the
 * DELETE route per the draft-file lifecycle invariant; only they may remove
 * them.
 */
export async function forwardToCollector(
  documentId: string,
  filePath: string,
  originalName: string,
  workspaceId: string,
  workspaceName: string,
  embeddingModel: string,
  docType: string,
  ocrModel: string,
  options?: {
    deleteSourceOnFailure?: boolean;
    /** Phase 184 (SAAS-03 D-06): row-carried provider key — reads branch to provider.get when present. */
    storageKey?: string | null;
    /** Row's org for provider resolution (row's-org rule — never client input). */
    organizationId?: string;
    /** Phase 211 (DOCS-01, D-09): the row's exact display name — appended as the
     * multipart `documentName` field so the collector's chunk metadata cites the
     * stored name verbatim. Defaults to the (sanitized) upload name for callers
     * that do not pass it — legacy byte-identical behavior. */
    documentName?: string;
    /** 261205-jg3 (D-06): the ORIGINAL upload MIME. Authoritative for image
     * detection — the extension-derived `docType` is NOT trusted. When it names
     * an image (or the name carries an image extension), the bytes are OCR'd to
     * a temp .txt and dispatched as docType "txt" with ocrMode "skip". */
    sourceMimeType?: string;
    /** Phase 37 (MONEY-07): opaque dispatch identity minted at the ingest gate
     * — appended as the multipart `dispatchId` field so the collector echoes
     * it on the terminal status callback. Absent → legacy byte-identical. */
    dispatchId?: string;
  },
) {
  // delete flag defaults to TRUE — the direct-upload caller (documents.ts
  // upload route, no options) keeps the exact WR-02 cleanup behavior; only
  // an explicit { deleteSourceOnFailure: false } opts out (draft call path).
  const deleteSourceOnFailure = options?.deleteSourceOnFailure !== false;
  // Phase 184 (D-06): when the row carries a storageKey, every source read
  // (pdf pre-check, vision OCR, FormData blob) branches to provider.get —
  // the multer tmp was unlinked after put, so reading the old path would
  // ENOENT on new-layout rows (Pitfall 2). When absent (legacy rows /
  // pre-backfill), the fs.readFileSync arms stay byte-identical.
  const sourceKey = options?.storageKey ?? null;
  const sourceOrgId = options?.organizationId;
  const env = getEnv();
  // Hoisted so the catch block can clean up a temp OCR text file (WR-02) even
  // when the failure occurs after the OCR routing chose a text-only / skip /
  // vision-success path that swapped `uploadFilePath` away from `filePath`.
  let uploadFilePath = filePath;

  try {
    // Update status to processing — GUARDED (quick 260918-p3h, T-P3H-04 arm
    // a): updateMany keyed on the still-"pending" status. When count === 0
    // the row is already cancelled (or deleted) — a cancel-before-dispatch
    // race — so log and RETURN without dispatching to the collector.
    const processingClaim = await prisma.document.updateMany({
      where: { id: documentId, status: "pending" },
      data: { status: "processing" },
    });
    if (processingClaim.count === 0) {
      logger.info(
        `[documents] Skipping collector dispatch: document ${documentId} is no longer pending (cancelled or deleted)`,
      );
      return;
    }

    let uploadOriginalName = originalName;
    let uploadDocType = docType;
    let ocrSkipped: string | undefined;
    let collectorOcrMode: string | undefined;
    // Phase 184 (D-06): the source bytes when a storageKey is present — read
    // ONCE via the provider and reused by the pdf pre-check, the vision OCR
    // materialization, and the FormData blob (memory profile unchanged — the
    // code already buffers whole files).
    let sourceBuffer: Buffer | null = null;
    if (sourceKey) {
      const provider = await getStorageProvider(sourceOrgId);
      sourceBuffer = await provider.get(sourceKey);
    }

    // 261205-jg3 (D-01/D-05/D-06): IMAGE branch — an uploaded image is never
    // embedded directly; it is OCR'd to a temp .txt that the collector ingests
    // as ordinary text. Shared by the direct chat upload and dispatchRagLeg.
    // The gate is defense-in-depth: both route seams refuse an OCR-disabled
    // image before dispatch, but a draft document row may already exist — this
    // assert turns it into a "failed" row with the actionable message instead
    // of an empty document.
    if (isOcrImage(options?.sourceMimeType, originalName)) {
      await assertImageOcrEnabled();
      // Provider-backed rows read the staged bytes once; legacy rows fall
      // back to the staged fs path (same D-06 split as the PDF block).
      const imageBuffer = sourceBuffer ?? fs.readFileSync(filePath);
      const imageOcrResult = await extractTextFromImage(imageBuffer, ocrModel);
      uploadFilePath = imageOcrResult.textFilePath;
      uploadOriginalName = OCR_IMAGE_EXT_RE.test(originalName)
        ? originalName.replace(OCR_IMAGE_EXT_RE, ".txt")
        : `${originalName}.txt`;
      uploadDocType = "txt";
      collectorOcrMode = "skip";
      // REQUIRED: the later `sourceBuffer ?? fs.readFileSync(uploadFilePath)`
      // would otherwise send the ORIGINAL IMAGE bytes under the .txt name and
      // docType "txt" — the collector would parse image binary as text.
      sourceBuffer = null;
      logger.info(
        `[documents] Image OCR complete for "${originalName}" — dispatching extracted text as .txt`,
      );
    }

    // OCR routing decision tree (D-03/D-04/D-07/D-08) — replaces "eng" sentinel
    if (docType === "pdf") {
      const ocrEnabled = (await getSetting("OCR_ENABLED")).value;
      const precheckThreshold = Number((await getSetting("OCR_PRECHECK_CHARS")).value || "200");

      // Pre-check: extract text via pdfjs-dist to determine if vision OCR is needed
      let pdfTextLength = 0;
      let pdfText = "";
      try {
        // D-06 branch: provider-read Buffer when the row is key-carrying;
        // legacy fs.readFileSync arm byte-identical when absent.
        if (sourceBuffer) {
          pdfText = await extractPdfTextFirstPassFromBuffer(sourceBuffer);
        } else {
          pdfText = await extractPdfTextFirstPass(filePath);
        }
        // NUL-byte sanitize (0x00) before the text is written to the temp
        // .txt file and forwarded to the collector (mirrors parser.ts).
        pdfText = stripNul(pdfText);
        pdfTextLength = pdfText.length;
      } catch (precheckErr: unknown) {
        const msg = precheckErr instanceof Error ? precheckErr.message : String(precheckErr);
        logger.warn(`[documents] PDF pre-check failed for ${originalName}, proceeding with OCR routing`, { error: msg });
      }

      const routing = resolveOcrRouting({
        ocrEnabled,
        precheckThreshold,
        ocrModel,
        pdfTextLength,
      });

      ocrSkipped = routing.ocrSkipped;

      switch (routing.ocrMode) {
        case "text-only": {
          // pdf-parse extracted enough text — skip vision OCR, ingest text-only
          uploadFilePath = writeTempTextFile(pdfText);
          uploadOriginalName = originalName.replace(/\.pdf$/i, ".txt");
          uploadDocType = "txt";
          collectorOcrMode = "skip"; // text already extracted, collector skips OCR
          logger.info(`[documents] PDF "${originalName}" has ${pdfTextLength} chars (>${precheckThreshold}), skipping vision OCR — text-only ingestion`);
          break;
        }
        case "vision": {
          // Vision OCR path (existing) — server-side ragOcrService
          try {
            logger.info(`[documents] Running vision OCR for ${originalName} with model ${ocrModel}`);
            // D-06 branch: when the source is a provider key, materialize the
            // provider-read Buffer into an os.tmpdir() file so
            // extractTextFromPdf keeps its fs-path contract unchanged
            // (ragOcrService untouched); the temp is unlinked in a finally.
            if (sourceBuffer) {
              const ocrInputPath = writeSourceBufferToTemp(sourceBuffer, originalName);
              try {
                const ocrResult = await extractTextFromPdf(ocrInputPath, ocrModel);
                uploadFilePath = ocrResult.textFilePath;
                uploadOriginalName = originalName.replace(/\.pdf$/i, ".txt");
                uploadDocType = "txt";
                collectorOcrMode = "skip"; // vision OCR done server-side, collector skips OCR
                logger.info(`[documents] Vision OCR complete: ${ocrResult.pageCount} pages, ${ocrResult.totalTokens} tokens`);
              } finally {
                try { fs.unlinkSync(ocrInputPath); } catch { /* best-effort */ }
              }
            } else {
              const ocrResult = await extractTextFromPdf(filePath, ocrModel);
              uploadFilePath = ocrResult.textFilePath;
              uploadOriginalName = originalName.replace(/\.pdf$/i, ".txt");
              uploadDocType = "txt";
              collectorOcrMode = "skip"; // vision OCR done server-side, collector skips OCR
              logger.info(`[documents] Vision OCR complete: ${ocrResult.pageCount} pages, ${ocrResult.totalTokens} tokens`);
            }
          } catch (ocrErr: unknown) {
            const message = ocrErr instanceof Error ? ocrErr.message : String(ocrErr);
            logger.error(`[documents] Vision OCR failed, falling back to PDF ingestion`, {
              originalName,
              error: message,
            });
            // D-04: salvage any precheck text (pdfText) the server already
            // extracted, so it is not silently lost. Surface the vision-OCR
            // failure via ocrSkipped so the user sees a statusMessage instead
            // of a silently-completed 0-chunk document (CR-01 fix).
            if (pdfTextLength > 0) {
              uploadFilePath = writeTempTextFile(pdfText);
              uploadOriginalName = originalName.replace(/\.pdf$/i, ".txt");
              uploadDocType = "txt";
            }
            ocrSkipped = `Vision OCR failed: ${message}`;
            collectorOcrMode = "skip";
          }
          break;
        }
        case "skip": {
          // D-04 graceful degradation — text-only with ocrSkipped status
          if (pdfTextLength > 0) {
            uploadFilePath = writeTempTextFile(pdfText);
            uploadOriginalName = originalName.replace(/\.pdf$/i, ".txt");
            uploadDocType = "txt";
          }
          collectorOcrMode = "skip";
          logger.warn(`[documents] PDF "${originalName}" OCR skipped: ${ocrSkipped ?? "no vision model"} — text-only ingestion (D-04)`);
          break;
        }
      }
    }

    // D-06 branch: provider-read Buffer → Blob when the row is key-carrying
    // (the collector multipart + X-Collector-Secret contract is untouched —
    // the bytes arrive the same way they always have); legacy
    // fs.readFileSync arm byte-identical when absent.
    const fileBuffer = sourceBuffer ?? fs.readFileSync(uploadFilePath);
    const blob = new Blob([fileBuffer as unknown as BlobPart]);
    const formData = new FormData();
    formData.append("file", blob, uploadOriginalName);
    // Phase 211 (DOCS-01, D-09): the row's display name rides the dispatch —
    // the collector stamps chunk metadata documentName from this field
    // (pass-through, no re-sanitization). Default = the sanitized upload name
    // for callers that do not pass it (legacy byte-identical).
    formData.append("documentName", options?.documentName ?? uploadOriginalName);
    formData.append("documentId", documentId);
    formData.append("workspaceId", workspaceId);
    formData.append("workspaceName", workspaceName);
    formData.append("embeddingModel", embeddingModel);
    formData.append("docType", uploadDocType);
    // Forward the ocrMode signal to the collector for routing (D-03/D-04)
    if (collectorOcrMode) {
      formData.append("ocrMode", collectorOcrMode);
    }
    if (ocrSkipped) {
      formData.append("ocrSkipped", ocrSkipped);
    }
    if (options?.dispatchId) {
      formData.append("dispatchId", options.dispatchId);
    }

    // quick 260918-gxs + 260918-p3h (D-1): the ingest wait cap is an
    // operator OPT-IN. UNSET = no cap (the dispatch runs unbounded — large
    // local CPU embeddings legitimately exceed any fixed limit; the cancel
    // endpoints are the relief valve). When the operator DOES configure the
    // key, the AbortController + the operator-actionable timeout message and
    // the k8n connection diagnostics keep working exactly as before.
    const ingestTimeoutMs = env.COLLECTOR_INGEST_TIMEOUT_MS;
    const capConfigured = typeof ingestTimeoutMs === "number" && ingestTimeoutMs > 0;
    const controller = new AbortController();
    const timeoutId = capConfigured ? setTimeout(() => controller.abort(), ingestTimeoutMs) : null;

    // globalThis.Response: the file-scope `Response` is Express's handler type
    let response: globalThis.Response;
    try {
      logger.info(
        `[documents] Dispatching to collector: id=${documentId} name="${originalName}" bytes=${fileBuffer.length} timeoutMs=${capConfigured ? ingestTimeoutMs : "unlimited"}`,
      );
      const dispatchInit = {
        method: "POST",
        body: formData,
        ...(capConfigured ? { signal: controller.signal } : {}),
        headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
        // quick 260918-j9m: bypass undici's global 300s headersTimeout — the
        // collector answers only after the full parse→chunk→embed pipeline,
        // which legitimately exceeds 5 min for large local-embedded PDFs.
        // D-1's "unbounded unless COLLECTOR_INGEST_TIMEOUT_MS" intent must
        // hold at the transport layer too; keepAlive still surfaces a dead
        // collector as ECONNRESET/UND_ERR_SOCKET.
        dispatcher: collectorDispatchAgent,
      } as unknown as Parameters<typeof fetch>[1];
      response = await fetch(`${env.COLLECTOR_URL}/api/ingest`, dispatchInit);
    } catch (fetchErr: unknown) {
      if (controller.signal.aborted) {
        const cappedTimeoutMs = ingestTimeoutMs as number;
        throw new Error(
          `Collector ingest timed out after ${Math.round(cappedTimeoutMs / 1000)}s — raise COLLECTOR_INGEST_TIMEOUT_MS or retry the document from its upload draft`,
          { cause: fetchErr },
        );
      }
      // quick 260918-k8n: undici surfaces connection-level failures as a
      // bare TypeError("fetch failed") — the real reason (ECONNREFUSED,
      // ENOTFOUND, …) rides the `cause` chain this log line used to drop.
      // Enrich the server log with the cause + a COLLECTOR_URL reachability
      // hint (mirrors the timeout-hint style above); the rethrow below stays
      // untouched so the outer catch persists the SAME raw message into
      // statusMessage as before (no URL/secret reaches the user).
      const causeDetail = describeFetchFailureCause(fetchErr);
      if (causeDetail) {
        logger.error(
          `[documents] Collector fetch failed before response (connection error: ${causeDetail}) — check the collector service is running and that COLLECTOR_URL (${env.COLLECTOR_URL}) is reachable from this container`,
        );
      }
      throw fetchErr;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }

    // Clean up temp OCR text file if we created one
    if (uploadFilePath !== filePath) {
      await cleanupOcrTextFile(uploadFilePath);
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: "Unknown error" }));
      throw new Error(
        `Collector error (${response.status}): ${errorData.error}${errorData.details ? ` — ${errorData.details}` : ""}`,
      );
    }

    const result = (await response.json()) as {
      chunkCount?: number;
      chunks?: { chunkIndex: number; chunkText: string; paragraph?: number; charStart?: number; charEnd?: number }[];
      status?: string;
    };

    // quick 260918-p3h (T-P3H-04 arm b): the collector returns
    // { status: "cancelled" } when the ingest was aborted mid-flight. Return
    // early — NO completed write, NO FTS chunk writes (the collector already
    // skipped the vector write; the row stays "cancelled").
    if (result.status === "cancelled") {
      logger.info(
        `[documents] Collector reports document ${documentId} was cancelled mid-ingest — skipping completion write`,
      );
      return;
    }

    const chunkCount = result.chunkCount ?? 0;

    // Save chunks to PostgreSQL for FTS (full-text search via tsvector)
    if (result.chunks && result.chunks.length > 0) {
      try {
        // Delete existing chunks for this document (in case of re-processing)
        await prisma.$executeRaw`DELETE FROM "document_chunks" WHERE "documentId" = ${documentId}`;

        // RAG-04 (D-07/D-08): batched `unnest` INSERT replacing the one-by-one
        // loop (N round-trips -> N/500). Five array params per batch, fixed
        // regardless of batch size, so PostgreSQL's 65535-param limit is
        // respected by construction. Wave 0 spike (helpers/unnestSpike.ts)
        // confirmed Prisma 7.8 binds a JS array as a single text[] param when
        // the placeholder is cast ::text[]. `metadata` is String @db.Text
        // (Landmine L1) — NO ::jsonb cast; the array holds JSON.stringify
        // strings verbatim, byte-equal to the prior one-by-one loop.
        // `createdAt = NOW()` evaluates once per statement (sub-ms difference
        // from the prior per-row NOW(), accepted per D-07).
        // Bug A alignment preserved: embeddingId === chunkId (`${documentId}-${chunkIndex}`).
        //
        // $queryRaw-site disposition (T-185-10 register, 185-05 CR-04): raw
        // SQL bypasses the tenantScope extension by construction. This write
        // path is reachable only AFTER the route's document org assertion /
        // scoped findFirst resolved the document (the chunk write targets
        // `${documentId}` proven same-org upstream; the DELETE above is
        // keyed by the same documentId). archiveSearch.ts's read site
        // carries the matching disposition.
        const FTS_BATCH_SIZE = 500;
        for (let i = 0; i < result.chunks.length; i += FTS_BATCH_SIZE) {
          const batch = result.chunks.slice(i, i + FTS_BATCH_SIZE);
          const ids = batch.map((c) => `${documentId}-${c.chunkIndex}`);
          const docIds = batch.map(() => documentId);
          const texts = batch.map((c) => stripNul(c.chunkText));
          const metas = batch.map((c) =>
            JSON.stringify({ paragraph: c.paragraph, charStart: c.charStart, charEnd: c.charEnd }),
          );
          const embIds = ids; // Bug A alignment preserved (embeddingId === chunkId)
          await prisma.$queryRaw`
            INSERT INTO "document_chunks" ("id", "documentId", "chunkText", "metadata", "embeddingId", "searchVector", "searchVectorMulti", "createdAt")
            SELECT t.id, t.documentId, t.chunkText, t.metadata, t.embeddingId,
                   to_tsvector('english', t.chunkText),
                   (SELECT ${Prisma.raw(MULTI_CONFIG_TSVECTOR)} FROM (SELECT t.chunkText::text AS t) AS t),
                   NOW()
            FROM unnest(
              ${ids}::text[],
              ${docIds}::text[],
              ${texts}::text[],
              ${metas}::text[],
              ${embIds}::text[]
            ) AS t(id, documentId, chunkText, metadata, embeddingId)
          `;
        }
        logger.info(`[documents] Saved ${result.chunks.length} chunks to PostgreSQL FTS for document ${documentId}`);
      } catch (ftsErr: unknown) {
  const message = ftsErr instanceof Error ? ftsErr.message : String(ftsErr);
        logger.error(`[documents] Failed to save chunks to PostgreSQL FTS for document ${documentId}: ${message}`);
        // Non-blocking: vector search still works even if FTS insert fails
      }
    }

    await prisma.document.update({
      where: { id: documentId },
      data: { status: "completed", chunkCount },
    });

    // Phase 192 (D-01): async post-ingest DLP scan — enqueue AFTER completion
    // so upload latency stays bounded; the scan consumes the extracted text +
    // collector chunks. The workspace toggle is read HERE (first gate; the
    // consumer re-reads it per job). Fire-and-forget with .catch — an enqueue
    // failure NEVER fails the ingest response (the document is complete
    // regardless). Toggle off (default) → no enqueue, no DLP surface.
    try {
      const ws = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { dlpDocumentScanEnabled: true },
      });
      if (ws?.dlpDocumentScanEnabled) {
        const { enqueueDlpScan } = await import("../services/dlpDocumentScanJob");
        const docRow = await prisma.document.findUnique({
          where: { id: documentId },
          select: { organizationId: true },
        });
        if (docRow) {
          void enqueueDlpScan(documentId, workspaceId, docRow.organizationId).catch(
            (enqueueErr: unknown) => {
              logger.error("[documents] DLP scan enqueue failed (non-blocking)", {
                documentId,
                error: enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr),
              });
            },
          );
        }
      }
    } catch (dlpHookErr: unknown) {
      // Non-blocking by construction: any toggle-read failure only costs the
      // scan for this document — the ingest response is already written.
      logger.error("[documents] DLP enqueue hook failed (non-blocking)", {
        documentId,
        error: dlpHookErr instanceof Error ? dlpHookErr.message : String(dlpHookErr),
      });
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[documents] Collector processing failed:", { error: message });

    // quick 260918-p3h (T-P3H-04 arm c, race guard): re-read the row BEFORE
    // the failed write — if a user cancellation flipped it while the dispatch
    // was in flight, preserve "cancelled" (no failed write, no statusMessage
    // overwrite). Everything else keeps the exact legacy semantics.
    try {
      const currentStatus = await prisma.document.findUnique({
        where: { id: documentId },
        select: { status: true },
      });
      if (currentStatus?.status === "cancelled") {
        logger.info(
          `[documents] Failure path suppressed: document ${documentId} already cancelled — preserving cancelled status`,
        );
        return;
      }
    } catch (readErr: unknown) {
      const readMessage = readErr instanceof Error ? readErr.message : String(readErr);
      logger.warn(`[documents] Could not re-read document status before failed write: ${readMessage}`);
    }

    // Update status to failed
    await prisma.document.update({
      where: { id: documentId },
      data: { status: "failed", statusMessage: message || "Collector processing failed" },
    }).catch(() => {}); // Don't crash if document was deleted in the meantime

    // Clean up temp file on failure (WR-02): clean BOTH the original multer
    // upload (`filePath`) AND any temp OCR text file we created
    // (`uploadFilePath`). Previously only `filePath` was cleaned here, so a
    // collector fetch failure after a text-only / skip / vision-success OCR
    // routing orphaned the temp text file in os.tmpdir() indefinitely.
    //
    // 260829-fty: the source-file unlink is now gated on deleteSourceOnFailure
    // (default true = direct-upload back-compat). When the caller opted out
    // (dispatchRagLeg — draft-owned staged file), the file is left in place:
    // draft files are owned by uploadDraftReaperJob (A5 prefix guard) + the
    // DELETE route, per the draft-file lifecycle invariant. The temp OCR
    // text-file cleanup below stays UNCONDITIONAL — that file is
    // server-created in os.tmpdir() and always safe to delete.
    //
    // Phase 184 (D-06, Pitfall 1): when the row carries a storageKey, the
    // failure cleanup deletes through the PROVIDER (provider.delete) — a
    // plain existsSync(filePath) would silently be false on S3-backed rows
    // (tmp unlinked post-put) and the object would leak in the tenant
    // bucket. Draft legs pass deleteSourceOnFailure: false and stay
    // untouched; legacy rows (null storageKey) keep the exact
    // existsSync+unlink shape.
    try {
      if (sourceKey && deleteSourceOnFailure) {
        await (await getStorageProvider(sourceOrgId)).delete(sourceKey);
      } else if (!sourceKey && deleteSourceOnFailure && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch { /* ignore */ }
    if (uploadFilePath && uploadFilePath !== filePath) {
      try { await cleanupOcrTextFile(uploadFilePath); } catch { /* ignore */ }
    }
  }
}

export default router;