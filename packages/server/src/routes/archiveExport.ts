// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import {
  exportArchiveAsZip,
  exportArchiveAsPdf,
} from "../services/archiveExportService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { isAdmin } from "../utils/auth";
// Phase 215 (VIS-06): the shared visibility-scope primitive + the D-02
// creator-comparison helper — ONE resolution per request (Pitfall-4).
import { getVisibilityScope, isCreatorInScope } from "../services/visibilityScopeService";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

/**
 * GET /api/archives/:archiveId/export?format=zip|pdf
 *
 * Export an archive as a zip bundle (Obsidian-compatible markdown)
 * or a PDF bundle with clickable wikilink anchors.
 *
 * Ownership: same-user or admin only.
 */
router.get(
  "/:archiveId/export",
  authMiddleware,
  // Phase 185 (D-09): tenant slot — auth → tenant → permission.
  tenantContextMiddleware,
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = req.params.archiveId as string;
      const format = req.query.format as string;

      if (!format || !["zip", "pdf"].includes(format)) {
        return res
          .status(400)
          .json({ error: "Invalid format. Use 'zip' or 'pdf'." });
      }

      // Ownership check — WR-02: include `deletedAt: null` so a soft-deleted
      // archive can't be exported by its creator (or an admin), consistent with
      // the soft-delete contract used by the other archive routes.
      // Phase 215 (VIS-06, D-04b/D-05): the resolve is SCOPED — a non-admin's
      // where gains the creator-in-set arm, so a foreign archiveId is
      // indistinguishable from a missing one; the denial arm below flips
      // 403 "Insufficient permissions" → this file's own 404 "Archive not
      // found" shape (non-enumerating). The admin arm stays (D-06).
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
      });
      if (!archive) {
        return res.status(404).json({ error: "Archive not found" });
      }

      const isOwner = isCreatorInScope(scope, req.userId!, archive.createdBy);
      const admin = isAdmin(req.user);

      if (!isOwner && !admin) {
        // Phase 215 (D-05): flipped 403 "Insufficient permissions" → the
        // file's own 404 not-found shape (existence no longer enumerates).
        return res.status(404).json({ error: "Archive not found" });
      }

      if (format === "zip") {
        await exportArchiveAsZip(archiveId, res);
      } else {
        await exportArchiveAsPdf(archiveId, res);
      }
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        logger.error("[archiveExport] Export error", {
          error: message,
          archiveId: req.params.archiveId,
        });
        return sendInternalServerError(res, err);
      }
    }
  },
);

export default router;
