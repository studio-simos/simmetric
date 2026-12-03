// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { indexAllWikiPages } from "../services/wikiEmbeddingService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { isAdmin } from "../utils/auth";
// Phase 215 (VIS-06): the shared visibility-scope primitive + the D-02
// creator-comparison helper — ONE resolution per request (Pitfall-4).
import { getVisibilityScope, isCreatorInScope } from "../services/visibilityScopeService";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

router.post("/:archiveId/index", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req, res) => {
  try {
    const archiveId = req.params.archiveId as string;

    // Ownership check
    // D-09 (KB-02 audit): findFirst + deletedAt:null (WR-02 pattern from archiveExport.ts).
    // findUnique cannot filter by deletedAt on PK — a soft-deleted archiveId must return 404,
    // never the tombstoned data. Prevents PHI leak on Medical-template archives (AI-SPEC failure mode 4).
    //
    // Phase 215 (VIS-06, D-04b/D-05/D-06): the resolve is SCOPED — the
    // non-admin where gains the creator-in-set arm, so a foreign archiveId
    // is indistinguishable from a missing one (404 non-enumerating). The
    // legacy inline admin check ("Admin", capital A) was a live CASE-MISMATCH
    // vs the real role name "admin" (lowercase — DEFAULT_ADMIN_ROLE
    // permissions.ts:191, seed.ts:850): the admin arm NEVER fired and admins
    // were denied 403 "Insufficient permissions" on foreign archives. It is
    // replaced by the standard idiom — getVisibilityScope's isAdmin
    // short-circuit (null scope = admin terminal, the archiveAccess.ts
    // D-06a bypass semantics) plus the explicit isAdmin arm below — which
    // RESTORES the intended org-wide admin access (403 → 200 "Indexing
    // started"). A deliberate behavior fix, not byte-invariance (PATTERNS.md's
    // "keep behavior identical" idiom note is superseded on this point).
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
    if (!archive) return res.status(404).json({ error: "Archive not found" });
    if (!isCreatorInScope(scope, req.userId!, archive.createdBy) && !isAdmin(req.user)) {
      // Phase 215 (D-05): flipped 403 "Insufficient permissions" → the file's
      // own 404 not-found shape (unreachable for non-admins today — the
      // scoped where already narrowed — kept as the belt-and-braces guard).
      return res.status(404).json({ error: "Archive not found" });
    }

    // Trigger indexing in background (do not await full completion to avoid timeout)
    // quick QT-2: the acting user rides as the metering principal — each page's
    // cloud-embed cost is reserved on their hold-and-settle budget and the
    // loop HALTS on breach (the ingest stops past the paid plan).
    indexAllWikiPages(archiveId, req.userId).catch((err: unknown) => {
      logger.error(`[archiveIndex] Background indexing failed for ${archiveId}`, { error: (err instanceof Error ? err.message : String(err)) });
    });

    return res.json({ message: "Indexing started", archiveId });
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

export default router;
