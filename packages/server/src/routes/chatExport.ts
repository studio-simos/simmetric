// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { exportWorkspaceChats, exportSingleChat, sanitizeFilename } from "../services/chatExportService";
import { resolveAccessContext } from "../services/accessService";
import { sendError, sendInternalServerError } from "../utils/httpError";

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// GET /:workspaceId/chats/export — export all chats in workspace as JSON (per D-08/D-09/D-10)
// Phase 274 (D-04, D-05): no binary workspace middleware — the export service
// filters chats through chatAccessWhere using the per-request access context.
router.get("/:workspaceId/chats/export", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;

  try {
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const exportData = await exportWorkspaceChats(workspaceId, ctx);
    const workspaceName = exportData.workspace.name.replace(/[^a-zA-Z0-9]/g, "_");
    const date = new Date().toISOString().split("T")[0];
    const filename = `${workspaceName}_${date}.json`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/json");
    res.json(exportData);
  } catch (err: unknown) {
    if ((err instanceof Error ? err.message : String(err)) === "Workspace not found") {
      res.status(404).json({ error: "Workspace not found" });
      return;
    }
    sendInternalServerError(res, err);
  }
});

// GET /:workspaceId/chats/:chatId/export — download single chat as JSON (per D-09/D-10 schema)
// Phase 274 (D-04, D-05): exportSingleChat checks canAccessChat and throws the
// same "Chat not found" for absent and inaccessible chats (404 mapping below).
router.get("/:workspaceId/chats/:chatId/export", async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const exportData = await exportSingleChat(workspaceId, chatId, ctx);
    const chatTitle = exportData.chats[0]?.title || "chat";
    const filename = sanitizeFilename(chatTitle) + ".json";
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/json");
    res.json(exportData);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    // WR-02: absent workspace and absent/inaccessible chat both answer the
    // same non-enumerating 404 envelope (never 500).
    if (message === "Chat not found" || message === "Workspace not found") {
      sendError(res, 404, "chat_not_found", "Chat not found");
      return;
    }
    sendInternalServerError(res, err);
  }
});

export default router;
