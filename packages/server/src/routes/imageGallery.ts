// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04, D-07/D-22) — the chat-scoped image list behind the
 * composer's result card.
 *
 * One additive endpoint:
 *
 *   GET /:workspaceId/images?chatId=<uuid>
 *        requireWorkspaceRead + image_generation
 *        → listImagesForChat(workspaceId, chatId, userId) → 200
 *
 * The 263 routes (submit/status/file/cancel) stay byte-identical in
 * `routes/images.ts`; this router only adds the read the card needs to
 * survive a reload. The row scope is the REQUESTING ACTOR (`userId`) plus the
 * workspace (D-22): the gallery (plan 02) widens to the whole workspace, but
 * the card of a shared chat never leaks another user's request. `chatId` is
 * required — the list has no workspace-wide shape here.
 */

import { Router, type Request, type Response } from "express";
import {
  imageGalleryListResponseSchema,
  type ImageGalleryRow,
} from "@simmetric-chat/shared";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireWorkspaceRead } from "../middleware/rbac";
import { requireFeature } from "../middleware/license";
import { sendError, sendInternalServerError } from "../utils/httpError";
import { listImagesForChat } from "../services/images/imageService";

const router = Router();

// Phase 185 (D-09): auth → tenant → (per-route read gate + licence).
router.use(authMiddleware);
router.use(tenantContextMiddleware);

function toGalleryRow(row: {
  id: string;
  requestId: string;
  chatId: string | null;
  engine: string;
  prompt: string;
  status: string;
  progress: number;
  errorCode: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  costCents: number;
  currency: string | null;
  createdAt: Date | string;
}): ImageGalleryRow {
  return {
    imageId: row.id,
    requestId: row.requestId,
    chatId: row.chatId,
    engine: row.engine as ImageGalleryRow["engine"],
    prompt: row.prompt,
    status: row.status as ImageGalleryRow["status"],
    progress: row.progress,
    errorCode: row.errorCode as ImageGalleryRow["errorCode"],
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    costCents: row.costCents,
    currency: row.currency,
    createdAt:
      typeof row.createdAt === "string"
        ? row.createdAt
        : row.createdAt.toISOString(),
  };
}

/**
 * GET /:workspaceId/images?chatId= — the card's reload hydration.
 *
 * A missing `chatId` is a 400 `invalid_query`: the endpoint has no
 * workspace-wide list (that surface is plan 02's paginated gallery), so an
 * absent filter is a caller error rather than an unbounded read.
 */
router.get(
  "/:workspaceId/images",
  requireWorkspaceRead(),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const workspaceId = req.params.workspaceId as string;
    const rawChatId = req.query.chatId;
    const chatId = typeof rawChatId === "string" ? rawChatId.trim() : "";
    if (chatId === "") {
      sendError(
        res,
        400,
        "invalid_query",
        "A chatId query value is required",
      );
      return;
    }

    try {
      const rows = await listImagesForChat(workspaceId, chatId, req.userId!);
      res.json(
        imageGalleryListResponseSchema.parse({
          items: rows.map(toGalleryRow),
          nextCursor: null,
        }),
      );
    } catch (err) {
      sendInternalServerError(res, err);
    }
  },
);

export default router;
