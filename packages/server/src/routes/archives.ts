// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import {
  createArchiveSchema,
  updateArchiveSchema,
  createFromTemplateSchema,
} from "@simmetric-chat/shared";
import type { CreateArchiveInput } from "@simmetric-chat/shared";
import { createArchive, getArchive, getArchives, updateArchive, deleteArchive, createArchiveFromTemplate } from "../services/archiveService";
import { getVisibilityScope } from "../services/visibilityScopeService";
import { rebuildIndex } from "../services/archivePageService";
import { rebuildAllIndexFiles } from "../services/archiveIndexService";
import { logEvent } from "../services/eventLogService";
import { logger } from "../utils/logger";

const router = Router();

// Phase 252 (S-251-14): the template-create contract lives in the shared
// barrel (createFromTemplateSchema) — no local declaration here.

// GET / — List archives scoped per user.
// Phase 215 (VIS-06, D-04): non-admins list only their own + sub-users'
// archives; admin (visibleUserIds null) lists the org unfiltered
// (byte-invariant). The Phase-70 D-02 global-visibility decision is
// superseded. Reads stay WITHOUT a permission gate (auth+tenant only —
// D-04: the user scope is ADDED, the gate is NOT changed).
router.get("/", authMiddleware, tenantContextMiddleware, async (req: Request, res: Response) => {
  try {
    const scope = await getVisibilityScope(req.userId!, req.user);
    // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
    const archives = await getArchives(scope.visibleUserIds);
    res.json(archives);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[archives] Error listing archives", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST / — Create a new archive
router.post("/", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req: Request, res: Response) => {
  try {
    const result = createArchiveSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: result.error.flatten().fieldErrors,
      });
      return;
    }

    const validatedData: CreateArchiveInput = result.data;
    const archive = await createArchive(validatedData, req.userId!);

    res.status(201).json(archive);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const errCode = (err as { code?: string }).code;
    logger.error("[archives] Error creating archive", { error: message });

    // Check for slug collision (unlikely after resolveCollision, but defensive)
    if (errCode === "P2002") {
      const target = (err as { meta?: { target?: string[] } }).meta?.target;
      if (target?.includes("slug")) {
        res.status(409).json({ error: "An archive with this slug already exists" });
      } else {
        res.status(409).json({ error: "An archive with this name already exists" });
      }
      return;
    }

    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /:archiveId — Get single archive
router.get("/:archiveId", authMiddleware, tenantContextMiddleware, async (req: Request, res: Response) => {
  try {
    const archiveId = req.params.archiveId as string;

    // Validate archiveId as UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(archiveId)) {
      res.status(400).json({ error: "Invalid archive ID: must be a valid UUID" });
      return;
    }

    try {
      const scope = await getVisibilityScope(req.userId!, req.user);
      const archive = await getArchive(archiveId, scope.visibleUserIds);
      res.json(archive);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if (message?.includes("not found")) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }
      throw err;
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[archives] Error fetching archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /:archiveId — Update archive
router.put("/:archiveId", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req: Request, res: Response) => {
  try {
    const archiveId = req.params.archiveId as string;

    // Validate archiveId as UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(archiveId)) {
      res.status(400).json({ error: "Invalid archive ID: must be a valid UUID" });
      return;
    }

    const result = updateArchiveSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: result.error.flatten().fieldErrors,
      });
      return;
    }

    // Phase 215 (VIS-06, D-04/D-06): the scoped ownership resolve precedes
    // the permission gate's write (A3/Q3) — non-admin foreign id → 404
    // "Archive not found" (the catch mapping below, non-enumerating D-04b);
    // admin (null) resolves any org archive — byte-invariant.
    const scope = await getVisibilityScope(req.userId!, req.user);

    try {
      await getArchive(archiveId, scope.visibleUserIds);
      const updated = await updateArchive(archiveId, result.data);
      res.json(updated);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if ((err as { code?: string }).code === "P2002") {
        res.status(409).json({ error: "An archive with this name already exists" });
        return;
      }
      if (message?.includes("not found")) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }
      throw err;
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[archives] Error updating archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /:archiveId — Soft-delete archive
router.delete("/:archiveId", authMiddleware, tenantContextMiddleware, requirePermission("archive:delete"), async (req: Request, res: Response) => {
  try {
    const archiveId = req.params.archiveId as string;

    // Validate archiveId as UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(archiveId)) {
      res.status(400).json({ error: "Invalid archive ID: must be a valid UUID" });
      return;
    }

    // Phase 215 (VIS-06, D-04/D-06): the scoped ownership resolve precedes
    // the permission gate's write (A3/Q3) — non-admin foreign id → 404
    // "Archive not found" (the catch mapping below, non-enumerating D-04b);
    // admin (null) resolves any org archive — byte-invariant.
    const scope = await getVisibilityScope(req.userId!, req.user);

    try {
      await getArchive(archiveId, scope.visibleUserIds);
      const result = await deleteArchive(archiveId);
      res.json(result);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if (message?.includes("not found")) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }
      throw err;
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[archives] Error deleting archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /from-template — Create archive from template (ARCH-06)
router.post("/from-template", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req: Request, res: Response) => {
  try {
    const result = createFromTemplateSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: result.error.flatten().fieldErrors,
      });
      return;
    }

    const { templateName, name } = result.data;

    try {
      const archive = await createArchiveFromTemplate(templateName, name, req.userId!);
      res.status(201).json(archive);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if ((err as { code?: string }).code === "P2002") {
        res.status(409).json({ error: "An archive with this name already exists" });
        return;
      }
      if (message?.includes("Unknown template")) {
        res.status(400).json({ error: message });
        return;
      }
      throw err;
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[archives] Error creating archive from template", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:archiveId/reindex — Admin-only reindex
router.post("/:archiveId/reindex", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req: Request, res: Response) => {
  try {
    const archiveId = req.params.archiveId as string;

    // Validate archiveId as UUID
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(archiveId)) {
      res.status(400).json({ error: "Invalid archive ID: must be a valid UUID" });
      return;
    }

    // Verify archive exists (rebuildIndex also checks, but explicit guard
    // lets the catch block return 404 before any FS operations start).
    // Phase 215 (VIS-06, D-04/D-06): the resolve is SCOPED (A3/Q3) —
    // non-admin foreign id → 404 "Archive not found" before any FS
    // operations start; admin (null) byte-invariant.
    const scope = await getVisibilityScope(req.userId!, req.user);
    await getArchive(archiveId, scope.visibleUserIds);

    // Rebuild DB index from filesystem
    const reindexResult = await rebuildIndex(archiveId);

    // Regenerate _index.md files
    await rebuildAllIndexFiles(archiveId);

    logger.info("[archives] Reindex complete", {
      archiveId,
      reindexed: reindexResult.reindexed,
      errors: reindexResult.errors,
    });

    // Log event
    logEvent("archive", archiveId, "archive.reindexed", req.userId!, {
      reindexed: reindexResult.reindexed,
      errors: reindexResult.errors,
    }).catch((err) => {
      logger.error("[archives] Failed to log event", { error: err.message, archiveId });
    });

    res.json({
      message: "Reindex complete",
      ...reindexResult,
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    if (message?.includes("not found")) {
      res.status(404).json({ error: "Archive not found" });
      return;
    }
    logger.error("[archives] Error reindexing archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
