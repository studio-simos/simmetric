// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import {
  resolveAccessContext,
  resolveChatWorkspaceRole,
  chatAccessWhere,
} from "../services/accessService";
import { searchChatMessages } from "../services/chatSearchService";
import prisma from "../utils/prisma";
import { chatSearchQuerySchema } from "@simmetric-chat/shared";
import { sendError, sendInternalServerError } from "../utils/httpError";

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant, matching chatList.ts.
router.use(tenantContextMiddleware);

/** Default page cap when `limit` is omitted (D-05; schema caps at 50). */
const DEFAULT_SEARCH_LIMIT = 20;

// GET /api/workspaces/:workspaceId/chats/search — full-text chat search
router.get("/:workspaceId/chats/search", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;

  try {
    // Phase 274 (D-04, D-05, D-07): per-request shared access resolution and
    // the non-enumerating workspace 404, byte-identical to chatList.ts.
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const role = await resolveChatWorkspaceRole(ctx, workspaceId);
    const accessWhere = await chatAccessWhere(ctx, workspaceId);
    if (role === null) {
      const visibleCount = await prisma.chat.count({ where: accessWhere });
      if (visibleCount === 0) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }
    }

    const parsed = chatSearchQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(
        res,
        400,
        "invalid_query",
        "Invalid query parameters",
        parsed.error.flatten().fieldErrors,
      );
      return;
    }

    const limit = parsed.data.limit ?? DEFAULT_SEARCH_LIMIT;
    const results = await searchChatMessages({
      workspaceId,
      organizationId: req.organizationId!,
      role,
      ctx,
      query: parsed.data.q,
      limit,
    });

    res.json({ results });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
