// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04/IMG-03, D-09/D-21/D-22) — the image lists behind the
 * composer's result card and the `/images` gallery.
 *
 * One additive endpoint with two modes:
 *
 *   GET /:workspaceId/images?chatId=<uuid>
 *        requireWorkspaceRead + image_generation
 *        → listImagesForChat(workspaceId, chatId, userId) → 200
 *
 *   GET /:workspaceId/images?limit=&cursor=
 *        requireWorkspaceRead + image_generation
 *        → listWorkspaceImages(workspaceId, …) → 200 {items, nextCursor}
 *
 * The 263 routes (submit/status/file/cancel) stay byte-identical in
 * `routes/images.ts`. With `chatId` the read is scoped on the REQUESTING
 * ACTOR (`userId`) plus the workspace (D-22): the card of a shared chat never
 * leaks another user's request. Without `chatId` the gallery widens to the
 * whole workspace (D-09) but stays `status: "succeeded"` + `deletedAt: null`,
 * newest-first with an opaque `(createdAt, id)` keyset cursor.
 */

import { Router, type Request, type Response } from "express";
import {
  imageGalleryListResponseSchema,
  type ImageGalleryRow,
} from "@simmetric-chat/shared";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import {
  requirePermission,
  requireWorkspaceAccess,
  requireWorkspaceRead,
  requireWorkspaceWriteAccess,
} from "../middleware/rbac";
import { requireFeature } from "../middleware/license";
import { decodeCursor, sendError, sendInternalServerError } from "../utils/httpError";
import { logger } from "../utils/logger";
import { send } from "../services/jobQueue";
import { getStorageProvider } from "../services/storageProvider";
import {
  getImageForGalleryServing,
  listImagesForChat,
  listWorkspaceImages,
  softDeleteWorkspaceImage,
} from "../services/images/imageService";
import { resolveImageQuota } from "../services/images/imageQuotaService";
import { IMAGE_BYTE_PURGE_QUEUE } from "../services/images/imageBytePurgeJob";
import {
  resolveAccessContext,
  canAccessWorkspace,
  resolveChatWorkspaceRole,
} from "../services/accessService";

const router = Router();

/** Grid-friendly page size: six rows of four at the desktop breakpoint. */
const GALLERY_DEFAULT_LIMIT = 24;
/** Upper bound so one request cannot ask the DB for an unbounded page. */
const GALLERY_MAX_LIMIT = 100;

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

/** `null` marks an invalid `limit`; absent means the default page size. */
function parseGalleryLimit(raw: unknown): number | null {
  if (raw === undefined) return GALLERY_DEFAULT_LIMIT;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > GALLERY_MAX_LIMIT) {
    return null;
  }
  return value;
}

/**
 * GET /:workspaceId/images — the card's reload hydration (`chatId`) or the
 * workspace gallery (cursor mode).
 */
router.get(
  "/:workspaceId/images",
  requireWorkspaceRead(),
  requirePermission("image:generate"),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const workspaceId = req.params.workspaceId as string;
    const rawChatId = req.query.chatId;
    const chatId = typeof rawChatId === "string" ? rawChatId.trim() : "";

    try {
      // Phase 277 (RBAC-03, D-05): handler-level privacy gate (both the
      // chat-scoped card and the workspace gallery). Explicit/none an
      // ungranted admin gets the same non-enumerating 404 as an unknown
      // workspace; full keeps the legacy admin access.
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      if (!(await canAccessWorkspace(ctx, workspaceId))) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }

      // Chat mode: the card hydration read (D-07/D-22), actor-scoped.
      if (chatId !== "") {
        const [rows, quota] = await Promise.all([
          listImagesForChat(workspaceId, chatId, req.userId!),
          resolveImageQuota(workspaceId),
        ]);
        res.json(
          imageGalleryListResponseSchema.parse({
            items: rows.map(toGalleryRow),
            nextCursor: null,
            quota,
          }),
        );
        return;
      }

      // Workspace gallery mode (D-09): succeeded-only, keyset-paginated.
      const limit = parseGalleryLimit(req.query.limit);
      if (limit === null) {
        sendError(
          res,
          400,
          "invalid_query",
          `limit must be an integer between 1 and ${GALLERY_MAX_LIMIT}`,
        );
        return;
      }

      const rawCursor = req.query.cursor;
      let cursor: { timestamp: string; id: string } | undefined;
      if (rawCursor !== undefined) {
        if (typeof rawCursor !== "string" || rawCursor.trim() === "") {
          sendError(res, 400, "invalid_cursor", "Invalid cursor");
          return;
        }
        const decoded = decodeCursor(rawCursor.trim());
        if (!decoded) {
          sendError(res, 400, "invalid_cursor", "Invalid cursor");
          return;
        }
        cursor = decoded;
      }

      const [page, quota] = await Promise.all([
        listWorkspaceImages(workspaceId, {
          limit,
          ...(cursor ? { cursor } : {}),
        }),
        resolveImageQuota(workspaceId),
      ]);
      res.json(
        imageGalleryListResponseSchema.parse({
          items: page.items.map(toGalleryRow),
          nextCursor: page.nextCursor,
          quota,
        }),
      );
    } catch (err) {
      sendInternalServerError(res, err);
    }
  },
);

/**
 * GET /:workspaceId/images/:imageId/content — workspace-scoped image bytes.
 *
 * D-21: any member of the workspace may stream any succeeded row. The bytes
 * ride the tenant-aware StorageProvider's `getReadStream` (D-19) — never a
 * presigned URL or a query-token tier. A foreign workspace, a soft-deleted
 * row, a non-succeeded row and a missing id all answer the SAME
 * `404 image.not_found` (non-enumerating, T-264-01/T-264-02).
 */
router.get(
  "/:workspaceId/images/:imageId/content",
  requireWorkspaceRead(),
  requirePermission("image:generate"),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const workspaceId = req.params.workspaceId as string;
    const imageId = req.params.imageId as string;
    try {
      // Phase 277 (RBAC-03, D-05): handler-level privacy gate before the
      // image row or storage provider is touched.
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      if (!(await canAccessWorkspace(ctx, workspaceId))) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }

      const row = await getImageForGalleryServing(imageId, workspaceId);
      if (!row || !row.storageKey || !row.mimeType) {
        sendError(res, 404, "image.not_found", "Image not found");
        return;
      }

      const provider = await getStorageProvider(row.organizationId);
      const stream = await provider.getReadStream(row.storageKey);

      res.setHeader("Content-Type", row.mimeType);
      res.setHeader("Cache-Control", "private");
      if (row.sizeBytes !== null) {
        res.setHeader("Content-Length", String(row.sizeBytes));
      }

      stream.on("error", (streamErr: unknown) => {
        if (!res.headersSent) {
          sendInternalServerError(res, streamErr);
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (err) {
      logger.warn("[image-gallery] content streaming failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      sendInternalServerError(res, err);
    }
  },
);

/**
 * DELETE /:workspaceId/images/:imageId — soft-delete + asynchronous purge.
 *
 * D-10/D-23: the row is tombstoned synchronously (quota excludes it at once)
 * and the byte removal is ENQUEUED — the request path never unlinks. The
 * first delete matches one row; a second delete, a foreign id and a missing id
 * all match zero rows and answer the same non-enumerating `404`. A queue send
 * failure is logged without failing the delete: the row is already gone and
 * the sweep/retention path is the backstop.
 */
router.delete(
  "/:workspaceId/images/:imageId",
  requireWorkspaceAccess,
  requireWorkspaceWriteAccess({ minRole: "editor" }),
  requirePermission("image:generate"),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const workspaceId = req.params.workspaceId as string;
    const imageId = req.params.imageId as string;
    try {
      // Phase 277 (RBAC-03, D-05): handler-level privacy gate (the
      // requireWorkspaceAccess / requireWorkspaceWriteAccess admin bypass is
      // never the sole gate on a content surface). explicit/none an admin
      // without an editor+ grant — including a viewer break-glass grant —
      // gets the same non-enumerating 404 as an unknown workspace; full keeps
      // the legacy admin access.
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      if (!(await canAccessWorkspace(ctx, workspaceId, { minRole: "editor" }))) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }

      // D-21 ownership: a member deletes only their own image; an admin
      // (privacy-mode-aware resolution — a viewer break-glass grant is not an
      // admin for this purpose) or the workspace owner may delete any row.
      const effectiveRole = await resolveChatWorkspaceRole(ctx, workspaceId);
      const canDeleteAny = effectiveRole === "owner" || effectiveRole === "admin";
      const deleted = await softDeleteWorkspaceImage(imageId, workspaceId, {
        ...(canDeleteAny ? {} : { userId: req.userId! }),
      });
      if (!deleted) {
        sendError(res, 404, "image.not_found", "Image not found");
        return;
      }

      try {
        await send(IMAGE_BYTE_PURGE_QUEUE, { imageId });
      } catch (err) {
        logger.warn(
          "[image-gallery] byte purge enqueue failed — row stays deleted",
          {
            imageId,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }

      res.status(204).end();
    } catch (err) {
      sendInternalServerError(res, err);
    }
  },
);

export default router;
