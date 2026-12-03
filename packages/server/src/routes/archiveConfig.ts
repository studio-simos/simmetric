// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { getArchiveConfig, setArchiveConfig, deleteArchiveConfig } from "../services/archiveConfigService";
import { archiveConfigSchema } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
// Phase 215 (VIS-06): the shared visibility-scope primitive — ONE resolution
// per request, zero per-route copies (Pitfall-4).
import { getVisibilityScope } from "../services/visibilityScopeService";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

// Phase 187 gap closure (SC-1 first-save deadlock): schema-default empty config
// for row-less archives. archiveConfigSchema.parse({}) materializes
// rawSourcesImmutable via D-02's .default(true) → { rawSourcesImmutable: true }.
// The default lives at the HTTP seam ONLY — getArchiveConfig (service) keeps
// returning undefined for no row, so injection paths keep their no-config
// semantics (SC-2b baseline, D-04 precedence chain untouched).
const EMPTY_ARCHIVE_CONFIG = archiveConfigSchema.parse({});

router.get("/:archiveId/config", authMiddleware, tenantContextMiddleware, requirePermission("archive:read"), async (req, res) => {
  try {
    const archiveId = req.params.archiveId as string;
    // Phase 215 (VIS-06, D-04b): scoped archive resolve — a foreign (or
    // missing/tombstoned) archiveId is 404 "Archive not found" (the surface's
    // canonical body; pre-215 a row-less id returned the schema-default EMPTY
    // config 200 — that leak is closed). The archive:read gate stays.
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
    const config = await getArchiveConfig(archiveId);
    return res.json(config ?? EMPTY_ARCHIVE_CONFIG);
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

router.put("/:archiveId/config", authMiddleware, tenantContextMiddleware, requirePermission("archive:write"), async (req, res) => {
  try {
    const parsed = archiveConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid config", details: parsed.error.flatten().fieldErrors });
    }
    const archiveId = req.params.archiveId as string;
    // Phase 215 (VIS-06, D-04b): scoped archive resolve — foreign/missing
    // archiveId 404 "Archive not found" (non-enumerating) before any write;
    // the archive:write gate stays. Admin (null) unfiltered.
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
    await setArchiveConfig(archiveId, parsed.data);
    return res.json({ message: "Config updated successfully" });
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

router.delete("/:archiveId/config", authMiddleware, tenantContextMiddleware, requirePermission("archive:delete"), async (req, res) => {
  try {
    const archiveId = req.params.archiveId as string;
    // Phase 215 (VIS-06, D-04b): scoped archive resolve — foreign/missing
    // archiveId 404 "Archive not found" (non-enumerating) before any delete;
    // the archive:delete gate stays. Admin (null) unfiltered.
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
    await deleteArchiveConfig(archiveId);
    return res.json({ message: "Config deleted successfully" });
  } catch (err: unknown) {
    return sendInternalServerError(res, err);
  }
});

export default router;
