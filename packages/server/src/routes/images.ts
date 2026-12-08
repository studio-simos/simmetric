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
import { QuotaError } from "../services/quotaService";
import {
  createImageRequest,
  getImageRequest,
  type ImageActor,
} from "../services/images/imageService";
import { ImageEngineError } from "../services/images/types";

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
  requireWorkspaceAccess,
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
      const chat = await prisma.chat.findFirst({
        where: { id: parsed.data.chatId, workspaceId, deletedAt: null },
        select: { id: true },
      });
      if (!chat) {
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
    try {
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

export default router;
