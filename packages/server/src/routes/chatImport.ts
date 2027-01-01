// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type NextFunction, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
// Phase 189 (D-13, Plan 04 gate swap): requireWorkspaceWriteAccess is the SOLE
// enforcement gate on the import routes (the binary gate retired at the flip —
// flag persisted "true").
import { requireWorkspaceWriteAccess } from "../middleware/rbac";
import { chatImportPreviewSchema } from "@simmetric-chat/shared";
import {
  UNRECOGNIZED_FORMAT_ERROR,
  detectImportFormat,
  generateImportPreview,
  importChats,
} from "../services/chatImportService";
import { resolveAccessContext, resolveChatWorkspaceRole } from "../services/accessService";
import multer, { MulterError } from "multer";
import { sendInternalServerError } from "../utils/httpError";

const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const IMPORT_MAX_LABEL = "50MB";

// Multer config for chat import uploads (50 MB limit per D-12).
// In-memory storage keeps PII chat history in RAM (req.file.buffer) instead of
// writing it to disk, eliminating data-residue risk on crash/kill (SEC-03).
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMPORT_MAX_BYTES },
});

/**
 * EXP-03 upload boundary (mirrors routes/plugins.ts uploadSingle):
 * LIMIT_FILE_SIZE answers 413 with { error, limit }, any other multer error
 * answers 400. Returns true when it handled the error, false when next()
 * should run.
 */
export function handleImportUploadError(err: unknown, res: Response): boolean {
  if (!err) return false;
  if (err instanceof MulterError && err.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "File too large", limit: IMPORT_MAX_LABEL });
    return true;
  }
  res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  return true;
}

function importSingle(field: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    importUpload.single(field)(req, res, (err: unknown) => {
      if (handleImportUploadError(err, res)) return;
      next();
    });
  };
}

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// POST /:workspaceId/chats/import/preview — preview import before confirming (per D-14)
router.post("/:workspaceId/chats/import/preview", requireWorkspaceWriteAccess(), importSingle("file"), async (req: Request, res: Response) => {

  try {
    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    const fileContent = req.file!.buffer.toString("utf-8");
    let data: unknown;
    try {
      data = JSON.parse(fileContent);
    } catch {
      res.status(400).json({ error: "Invalid JSON file" });
      return;
    }

    const userRoles = req.user?.roles?.map((ur: { role: { name: string } }) => ur.role.name) ?? [];
    const preview = await generateImportPreview(data, { userRoles });
    if ("error" in preview) {
      res.status(400).json(preview);
      return;
    }
    res.json(preview);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /:workspaceId/chats/import/confirm — confirm and create imported chats (per D-13)
router.post("/:workspaceId/chats/import/confirm", requireWorkspaceWriteAccess(), importSingle("file"), async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  const userId = req.userId!;

  try {
    // Phase 274 (D-07): privacy-aware workspace write gate. The shared role
    // resolver honours ADMIN_PRIVACY_MODE (explicit/full) while preserving
    // the existing write-gate response shapes.
    const ctx = await resolveAccessContext({
      userId,
      user: req.user,
      organizationId: req.organizationId,
    });
    const role = await resolveChatWorkspaceRole(ctx, workspaceId);
    if (role === null) {
      res.status(404).json({ error: "Workspace not found" });
      return;
    }
    if (role === "viewer") {
      res.status(403).json({ error: "Access denied to this workspace" });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    // WR-04: never trust the client-supplied format. Validate the enum with
    // the shared schema and re-detect the file server-side; reject unknown or
    // mismatched values with 400 instead of passing them to importChats.
    const parsedFormat = chatImportPreviewSchema.shape.format.safeParse(req.body?.format);
    if (!parsedFormat.success || !parsedFormat.data) {
      res.status(400).json({ error: "Format is required. Use the preview endpoint to detect format." });
      return;
    }
    const format = parsedFormat.data;

    const fileContent = req.file!.buffer.toString("utf-8");
    let data: unknown;
    try {
      data = JSON.parse(fileContent);
    } catch {
      res.status(400).json({ error: "Invalid JSON file" });
      return;
    }

    const detectedFormat = detectImportFormat(data);
    if (!detectedFormat) {
      res.status(400).json({ error: UNRECOGNIZED_FORMAT_ERROR });
      return;
    }
    if (detectedFormat !== format) {
      res.status(400).json({
        error: `Format mismatch: uploaded file is detected as ${detectedFormat}, not ${format}. Use the preview endpoint to detect format.`,
      });
      return;
    }

    const userRoles = req.user?.roles?.map((ur: { role: { name: string } }) => ur.role.name) ?? [];
    const result = await importChats(workspaceId, userId, data, format, { userRoles, organizationId: req.organizationId });
    res.json(result);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
