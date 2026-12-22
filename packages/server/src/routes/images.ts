// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-05, D-01/D-02/D-05/D-12) — the image HTTP surface.
 *
 * Four endpoints, all mounted under /api/workspaces and all behind the
 * `image_generation` licence gate (D-12 literal — the research Q7 read-path
 * exemption is deliberately NOT adopted, recorded as resolved against it):
 *
 *   POST /:workspaceId/image-requests
 *        requireWorkspaceAccess + image:generate + image_generation
 *        → chat ownership check → imageService.createImageRequest → 202
 *   GET  /:workspaceId/image-requests/:requestId
 *        requireWorkspaceRead + image_generation → scoped rows → 200/404
 *   GET  /:workspaceId/images/:imageId/file
 *        requireWorkspaceRead + image_generation → StorageProvider stream
 *   POST /:workspaceId/image-requests/:requestId/cancel
 *        requireWorkspaceAccess + image:generate + image_generation
 *        → cancelImageRequest → 200/404
 *
 * Reads and cancels are scoped on the authenticated ACTOR (userId AND
 * workspaceId) by the service helpers, and a foreign or missing id answers
 * the same non-enumerating 404 — a request id is never an enumeration oracle
 * (T-263-12/T-263-15). Image bytes are streamed through the tenant-aware
 * StorageProvider, never a presigned URL (D-05), so localfs and S3 enforce
 * the same tenancy rule.
 */

import { Router, type Request, type Response } from "express";
import {
  imageCancelResponseSchema,
  imageRequestSchema,
  imageStatusResponseSchema,
} from "@simmetric-chat/shared";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import {
  requirePermission,
  requireWorkspaceAccess,
  requireWorkspaceRead,
} from "../middleware/rbac";
import { requireFeature } from "../middleware/license";
import prisma from "../utils/prisma";
import { sendError, sendInternalServerError } from "../utils/httpError";
import { logger } from "../utils/logger";
import { getStorageProvider } from "../services/storageProvider";
import { QuotaError } from "../services/quotaService";
import {
  cancelImageRequest,
  createImageRequest,
  getImageForServing,
  getImageRequest,
  type ImageActor,
} from "../services/images/imageService";
import { ImageEngineError } from "../services/images/types";
import { resolveAccessContext, canAccessChat, canAccessWorkspace } from "../services/accessService";

const router = Router();

// Phase 185 (D-09): auth → tenant → (per-route permission/licence) chain.
router.use(authMiddleware);
router.use(tenantContextMiddleware);

/** The authenticated principal the image service scopes every read on. */
function actorFor(req: Request): ImageActor {
  return {
    userId: req.userId!,
    workspaceId: req.params.workspaceId as string,
  };
}

function userRoleNames(req: Request): string[] {
  return (
    req.user?.roles?.map((ur: { role: { name: string } }) => ur.role.name) ?? []
  );
}

/**
 * POST /:workspaceId/image-requests — submit one image request.
 *
 * The chat ownership check runs BEFORE `createImageRequest`: the DLP inlet is
 * keyed on the chat id, so a foreign or synthetic id must never reach it
 * (W9). The tenant extension AND-merges organizationId on the workspace read.
 */
router.post(
  "/:workspaceId/image-requests",
  requirePermission("image:generate"),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const workspaceId = req.params.workspaceId as string;
    const parsed = imageRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, "invalid_body", "Invalid request body", parsed.error.flatten());
      return;
    }

    try {
      // Phase 274 (D-05/D-07): privacy-mode aware chat access. The hard-coded
      // workspace admin bypass no longer front-runs the check.
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      const chat = await prisma.chat.findFirst({
        where: { id: parsed.data.chatId, workspaceId, deletedAt: null },
        select: { id: true, workspaceId: true, createdBy: true, deletedAt: true },
      });
      if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
        sendError(res, 404, "chat_not_found", "Chat not found");
        return;
      }

      const result = await createImageRequest({
        workspaceId,
        userId: req.userId!,
        chatId: parsed.data.chatId,
        modelId: parsed.data.modelId,
        prompt: parsed.data.prompt,
        ...(parsed.data.negativePrompt !== undefined
          ? { negativePrompt: parsed.data.negativePrompt }
          : {}),
        count: parsed.data.count,
        ...(parsed.data.width !== undefined ? { width: parsed.data.width } : {}),
        ...(parsed.data.height !== undefined ? { height: parsed.data.height } : {}),
        ...(parsed.data.steps !== undefined ? { steps: parsed.data.steps } : {}),
        ...(parsed.data.cfgScale !== undefined ? { cfgScale: parsed.data.cfgScale } : {}),
        ...(parsed.data.seed !== undefined ? { seed: parsed.data.seed } : {}),
        userRoles: userRoleNames(req),
      });

      res.status(202).json({ requestId: result.requestId });
    } catch (err) {
      // Phase 207 family: a quota breach keeps its canonical 409 payload.
      if (err instanceof QuotaError) {
        res.status(err.status).json(err.payload);
        return;
      }
      if (err instanceof ImageEngineError) {
        // The service's typed request failures are client-correctable input.
        sendError(res, 400, err.code, err.message);
        return;
      }
      sendInternalServerError(res, err);
    }
  },
);

/**
 * GET /:workspaceId/image-requests/:requestId — poll one request's rows.
 *
 * The service scopes the findMany on BOTH the actor and the workspace, so a
 * foreign request id and a missing one return the same empty result; the 404
 * is therefore non-enumerating.
 */
router.get(
  "/:workspaceId/image-requests/:requestId",
  requireWorkspaceRead(),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const requestId = req.params.requestId as string;
    const workspaceId = req.params.workspaceId as string;
    try {
      // Phase 277 (RBAC-03, D-05): requireWorkspaceRead resolves admins
      // without skipAdminBypass, so the handler must re-decide through
      // accessService — explicit/none an ungranted admin gets the same
      // non-enumerating 404 as an unknown workspace; full keeps access.
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      if (!(await canAccessWorkspace(ctx, workspaceId))) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }

      const rows = await getImageRequest(requestId, actorFor(req));
      if (rows.length === 0) {
        sendError(res, 404, "image.request_not_found", "Image request not found");
        return;
      }

      const response = imageStatusResponseSchema.parse({
        requestId,
        images: rows.map((row) => ({
          imageId: row.id,
          status: row.status,
          progress: row.progress,
          errorCode: row.errorCode,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          width: row.width,
          height: row.height,
          costCents: row.costCents,
          currency: row.currency,
        })),
      });
      res.json(response);
    } catch (err) {
      sendInternalServerError(res, err);
    }
  },
);

/**
 * GET /:workspaceId/images/:imageId/file — authenticated image bytes.
 *
 * D-05: bytes ride the tenant-aware StorageProvider's `getReadStream`; a
 * presigned URL would bypass the tenancy check and would not exist for
 * localfs. Only a succeeded row that still owns a storage key is servable;
 * everything else is the same non-enumerating 404.
 */
router.get(
  "/:workspaceId/images/:imageId/file",
  requireWorkspaceRead(),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const imageId = req.params.imageId as string;
    const workspaceId = req.params.workspaceId as string;
    try {
      // Phase 277 (RBAC-03, D-05): handler-level privacy gate before any
      // image row or storage read (requireWorkspaceRead's admin resolution is
      // never the sole content gate).
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      if (!(await canAccessWorkspace(ctx, workspaceId))) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }

      const row = await getImageForServing(imageId, actorFor(req));
      if (
        !row ||
        row.status !== "succeeded" ||
        !row.storageKey ||
        !row.mimeType
      ) {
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

      // A stream error before headers can still use the canonical 500; once
      // headers are sent the only safe move is to destroy the response.
      stream.on("error", (streamErr: unknown) => {
        if (!res.headersSent) {
          sendInternalServerError(res, streamErr);
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (err) {
      logger.warn("[images] file streaming failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      sendInternalServerError(res, err);
    }
  },
);

/**
 * POST /:workspaceId/image-requests/:requestId/cancel — request cancel.
 *
 * D-02: the service writes `cancelRequestedAt` on every non-terminal row of
 * the request after a workspace-scoped read; the worker's bounded watcher
 * aborts the in-flight engine call and discards a late response without a
 * storage put or a charge. Idempotent for a terminal request.
 */
router.post(
  "/:workspaceId/image-requests/:requestId/cancel",
  requireWorkspaceAccess,
  requirePermission("image:generate"),
  requireFeature("image_generation"),
  async (req: Request, res: Response) => {
    const requestId = req.params.requestId as string;
    try {
      const rows = await cancelImageRequest(requestId, actorFor(req));
      if (rows === null) {
        sendError(res, 404, "image.request_not_found", "Image request not found");
        return;
      }

      // Build the wire response THROUGH the shared schema (not an ad-hoc
      // object), so the export has a real consumer and the contract stays
      // single-sourced.
      const response = imageCancelResponseSchema.parse({ requestId });
      res.json(response);
    } catch (err) {
      sendInternalServerError(res, err);
    }
  },
);

export default router;
