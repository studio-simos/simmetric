// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission, requireAdmin } from "../middleware/rbac";
import { listTemplates, getTemplate, createTemplate, applyTemplate } from "../services/archiveSchemaTemplatesService";
import { archiveSchemaTemplateSchema } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
// Phase 215 (VIS-06): the shared visibility-scope primitive — ONE resolution
// per request, zero per-route copies (Pitfall-4).
import { getVisibilityScope } from "../services/visibilityScopeService";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

router.get("/", authMiddleware, tenantContextMiddleware, requirePermission("archive:read"), async (req, res) => {
  try {
    const templates = await listTemplates(req.query.archiveId as string | undefined);
    return res.json(templates);
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

router.get("/:id", authMiddleware, tenantContextMiddleware, requirePermission("archive:read"), async (req, res) => {
  try {
    const templateId = req.params.id as string;
    const template = await getTemplate(templateId);
    if (!template) return res.status(404).json({ error: "Template not found" });
    return res.json(template);
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

router.post("/", authMiddleware, tenantContextMiddleware, requireAdmin, async (req, res) => {
  try {
    const parsed = archiveSchemaTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid template", details: parsed.error.flatten().fieldErrors });
    }
    const template = await createTemplate({ ...parsed.data, archiveId: req.body.archiveId });
    return res.status(201).json(template);
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

router.post("/:id/apply", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req, res) => {
  try {
    const { archiveId } = req.body;
    if (!archiveId || typeof archiveId !== "string") {
      return res.status(400).json({ error: "archiveId is required" });
    }
    // Phase 215 (VIS-06, D-04b "templates"): the apply route was the LAST
    // D-04b route without ANY ownership check — the body archiveId was used
    // directly. Scoped archive resolve: a foreign (or missing/tombstoned)
    // archiveId is 404 "Archive not found" (the surface's canonical body —
    // the file's own "Template not found" idiom names the TEMPLATE, not the
    // archive) BEFORE any template apply runs. The archive:write gate and
    // the CATALOG GET routes stay untouched (a global/org catalog, not
    // archive-scoped). Admin (null) unfiltered.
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
      return res.status(404).json({ error: "Archive not found" });
    }
    const templateId = req.params.id as string;
    const template = await applyTemplate(archiveId, templateId);
    return res.json({ message: "Template applied successfully", template });
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

export default router;
