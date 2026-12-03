// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import {
  copyToArchiveRequestSchema,
  copyToArchiveBatchRequestSchema,
  archivePageParseCallbackSchema,
} from "@simmetric-chat/shared";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { getVisibilityScope, isCreatorInScope } from "../services/visibilityScopeService";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { isAdmin } from "../utils/auth";
import prisma from "../utils/prisma";
import { isLockCoordinationError } from "../services/distributedLock";
import {
  dispatchCopyDocToArchive,
  handleArchiveImportCallback,
  assertDocumentReadAccess,
} from "../services/archiveImportService";

const router = Router();

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Constant-time comparison of the X-Collector-Secret header against the
 * configured secret (T-DRD-02). Byte-identical discipline to the other two
 * collector-secret sites — routes/documents.ts secretEquals (WR-04) and the
 * collector's own requireCollectorSecret (ingest.ts): one pattern, three
 * sites. String `!==` short-circuits on the first differing byte, leaking
 * the secret length/prefix via timing.
 */
function secretEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * POST /:archiveId/copy-from-doc — KB-05 copy document to archive.
 *
 * Body is either `{ documentId }` (single) or `{ documentIds: [] }` (batch,
 * D-04b). Both paths enforce `archive:write` via requirePermission AND
 * `document:read` on each source document via assertDocumentReadAccess
 * (B1 IDOR fix, T-64-18) — server-side check, do not trust client claims.
 * Batch fails closed: if ANY documentId is inaccessible, the whole batch is
 * 403'd with no partial dispatch (prevents an attacker probing which docIds
 * in a batch are readable).
 */
router.post(
  "/:archiveId/copy-from-doc",
  authMiddleware,
  // Phase 185 (D-09): tenant slot — auth → tenant → permission.
  tenantContextMiddleware,
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = req.params.archiveId as string;
      if (!UUID_RE.test(archiveId)) {
        res.status(400).json({ error: "Invalid archive ID: must be a valid UUID" });
        return;
      }

      // Phase 215 (VIS-06, D-04b): the start route's archive arm — the route
      // had NO archive resolve before 215 (the archiveId was UUID-validated
      // then used directly). A foreign (or missing/tombstoned) archiveId is
      // 404 "Archive not found" (non-enumerating) BEFORE any per-document
      // access check runs. The scope is resolved ONCE here and reused for
      // the per-document assertDocumentReadAccess threading below
      // (Pitfall-4 — one resolution per request).
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const scope = await getVisibilityScope(req.userId!, req.user);
      const archive = await prisma.archive.findFirst({
        where: {
          id: archiveId,
          deletedAt: null,
          ...(scope.visibleUserIds !== null
            ? { createdBy: { in: scope.visibleUserIds } }
            : {}),
        },
        select: { id: true },
      });
      if (!archive) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      // Detect single vs batch by the presence of `documentIds` array.
      const isBatch = Array.isArray(req.body?.documentIds);
      let documentIds: string[];
      if (isBatch) {
        const parsed = copyToArchiveBatchRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: "Invalid request body",
            details: parsed.error.flatten().fieldErrors,
          });
          return;
        }
        documentIds = parsed.data.documentIds;
      } else {
        const parsed = copyToArchiveRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: "Invalid request body",
            details: parsed.error.flatten().fieldErrors,
          });
          return;
        }
        documentIds = [parsed.data.documentId];
      }

      // B1 IDOR fix (D-04, T-64-18): verify document:read on EVERY source
      // document BEFORE any dispatch. Fail-closed — if ANY documentId is
      // inaccessible, the whole request is denied with no partial dispatch. This
      // mirrors the Phase 61 DOC-01 pattern (documents.ts:380-393) and
      // applies to ALL users including admins.
      // Phase 215 (D-01/D-02 threading): the visibleSet is resolved ONCE
      // above the per-document loop (Pitfall-4 — never resolve inside a
      // loop) and threaded as assertDocumentReadAccess's third argument.
      // Phase 215 (D-05): the catch mapping below now flips the access-denied
      // arms to 404 non-enumerating with the file's own not-found body shape
      // ("Document not found: <id>") — foreign/missing indistinguishable;
      // the pre-215 403 mapped the denial for admins and non-admins alike
      // (the check applies to ALL users — role-blind, mcpPins posture).
      for (const docId of documentIds) {
        try {
          await assertDocumentReadAccess(docId, req.userId!, scope.visibleUserIds);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.startsWith("Document not found")) {
            res.status(404).json({ error: message });
            return;
          }
          // Phase 215 (D-05): access-denied re-anchors to the missing-document
          // 404 shape — never a 403 that confirms the foreign doc exists.
          res
            .status(404)
            .json({ error: "Document not found: " + docId });
          return;
        }
      }

      // All access checks passed — dispatch each job.
      const jobs: { jobId: string; documentId: string }[] = [];
      for (const docId of documentIds) {
        const { jobId } = await dispatchCopyDocToArchive({
          archiveId,
          documentId: docId,
          userId: req.userId!,
        });
        jobs.push({ jobId, documentId: docId });
      }

      res.status(202).json(
        isBatch
          ? { jobs, status: "PROCESSING" }
          : { jobId: jobs[0]!.jobId, status: "PROCESSING" },
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[archiveImport] copy-from-doc error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

/**
 * GET /import/:jobId — async job status endpoint (T-duu-01).
 *
 * Returns the current state of an ArchiveImportJob so the frontend can poll
 * until the page actually exists (the dispatch/callback pipeline is async:
 * POST copy-from-doc / upload returns 202 immediately, and the ArchivePage is
 * only created when the collector calls back PUT /import/:jobId/callback).
 *
 * Ownership: `job.createdBy === req.userId` OR `isAdmin(req.user)` (mirrors
 * the archiveExport.ts ownership pattern). 403 otherwise — prevents a user
 * from enumerating other users' import jobs and learning their titles/errors
 * (T-duu-01 information-disclosure threat). Read-only: archive:read is
 * sufficient; the endpoint never returns page content, only job metadata.
 *
 * Response (200): `{ id, archiveId, status, result, error }` — all five
 * fields always present (null when absent) so the frontend can destructure
 * unconditionally.
 */
router.get(
  "/import/:jobId",
  authMiddleware,
  // Phase 185 (D-09): tenant slot — auth → tenant → permission.
  tenantContextMiddleware,
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    try {
      const jobId = req.params.jobId as string;
      if (!UUID_RE.test(jobId)) {
        res.status(400).json({ error: "Invalid job ID: must be a valid UUID" });
        return;
      }

      const job = await prisma.archiveImportJob.findUnique({
        where: { id: jobId },
      });
      // T-185-10 org assertion (Pitfall-2 grep-gate, option b): cross-org
      // import job hides as 404 — fail-closed.
      if (!job || job.organizationId !== req.organizationId) {
        res.status(404).json({ error: "Import job not found" });
        return;
      }

      // Phase 215 (VIS-06, D-01/D-05): the owner arm widens to the visibleSet
      // lattice (the agency reads its sub-users' job status, SC-3); the admin
      // arm stays (D-06) and the binary denial flips 403 "Insufficient
      // permissions" → the file's own not-found shape ("Import job not
      // found" — the arm above's body), so a foreign job id is
      // indistinguishable from a missing one (non-enumerating).
      const statusScope = await getVisibilityScope(req.userId!, req.user);
      const isOwner = isCreatorInScope(statusScope, req.userId!, job.createdBy);
      const admin = isAdmin(req.user);
      if (!isOwner && !admin) {
        res.status(404).json({ error: "Import job not found" });
        return;
      }

      res.status(200).json({
        id: job.id,
        archiveId: job.archiveId,
        status: job.status,
        result: job.result ?? null,
        error: job.error ?? null,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[archiveImport] status error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

/**
 * PUT /import/:jobId/callback — collector parse-result callback.
 *
 * Authenticated via X-Collector-Secret (T-64-21). The collector is the only
 * legitimate caller; any other client reaching this endpoint must be rejected
 * with 401. The body is validated by archivePageParseCallbackSchema. On
 * "completed" the service creates an ArchivePage via createPage; on "failed"
 * the job is flipped to FAILED. The route never trusts the callback's claim
 * of which archiveId the job belongs to — it looks up the ArchiveImportJob by
 * jobId and uses the stored archiveId (defense against a collector that
 * might be coerced into writing to a different archive).
 */
router.put(
  "/import/:jobId/callback",
  async (req: Request, res: Response) => {
    try {
      // T-64-21: collector-secret auth. The callback now uses the same
      // constant-time discipline as routes/documents.ts secretEquals (WR-04)
      // and the collector's requireCollectorSecret (ingest.ts) — one
      // timing-safe pattern across all three collector-secret sites.
      const env = getEnv();
      const presented = String(req.headers["x-collector-secret"] ?? "");
      if (!secretEquals(presented, env.COLLECTOR_SECRET)) {
        res.status(401).json({ error: "Invalid collector secret" });
        return;
      }

      // Phase 185 (D-05/D-08, T-185-08 — BYPASS SURFACE, citeable in the
      // org-b suite): the collector has NO principal and this route never
      // passes a tenant slot. The sentinel is set ONLY after the secret
      // compare passes (never on open routes); absent-store +
      // extension-skip semantics (185-01 spike probe 9) keep the
      // callback-driven archiveImportJob writes unscoped. Contract
      // byte-identical: no new status codes, no new response fields.
      req.tenantBypass = true;

      const jobId = req.params.jobId as string;
      if (!UUID_RE.test(jobId)) {
        res.status(400).json({ error: "Invalid job ID: must be a valid UUID" });
        return;
      }

      const parsed = archivePageParseCallbackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid callback body",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      await handleArchiveImportCallback(jobId, parsed.data);
      res.json({ ok: true });
    } catch (err: unknown) {
      // Phase 249 (LOCK-03): the callback's page write takes the per-page lock,
      // so a proven contention or an unusable lock service must reach the
      // centralized 409/503 + Retry-After map rather than this route's 500.
      if (isLockCoordinationError(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[archiveImport] callback error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

export default router;