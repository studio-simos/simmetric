// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { buildArchiveGraph } from "../services/archiveGraphService";
import prisma from "../utils/prisma";
// Phase 215 (VIS-06): the shared visibility-scope primitive — ONE resolution
// per request, zero per-route copies (Pitfall-4).
import { getVisibilityScope } from "../services/visibilityScopeService";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

// GET /:archiveId/graph — Return nodes and edges for D3.js force-directed graph
router.get("/:archiveId/graph", authMiddleware, tenantContextMiddleware, requirePermission("archive:read"), async (req: Request, res: Response) => {
  try {
    const archiveId = req.params.archiveId as string;

    // Validate archiveId as UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(archiveId)) {
      res.status(400).json({ error: "Invalid archive ID: must be a valid UUID" });
      return;
    }

    // Phase 215 (VIS-06, D-04b): scoped archive resolve — a foreign (or
    // missing/tombstoned) archiveId is 404 "Archive not found" (the surface's
    // canonical body per Pattern E — the file had no 404 shape before 215);
    // the archive:read gate stays. Admin (null) unfiltered.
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

    const graph = await buildArchiveGraph(archiveId);
    return res.json(graph);
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

export default router;
