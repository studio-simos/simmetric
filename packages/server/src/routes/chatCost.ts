// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 203 (MCC-02, 203-02 Task 1/3) — workspace cost endpoints.
 *
 * GET /:workspaceId/chats/:chatId/cost — per-chat per-currency totals +
 * per-message breakdown. Phase 274 (D-04, D-05, D-07): gated by the shared
 * canAccessChat predicate (non-enumerating 404).
 * GET /:workspaceId/cost/today — today's per-currency totals (Phase 274 WR-04:
 * privacy-mode-aware canAccessWorkspace gate).
 *
 * Both reads delegate to `tokenUsageAggregationService`. Raw `$queryRaw`
 * bypasses the scopedPrisma tenant extension, so the service writes the
 * `organizationId` filter (and the workspace/chat scoping) explicitly. The
 * per-actor visibility arm is NOT emitted: workspace membership is the gate
 * here, not a user scope.
 *
 * `billedCost` semantics (quick 261015-gou): every priced row may also carry
 * the CLIENT-BILLED amount (the value stamped by the plugin through the
 * billing-stamp slot, absent when no stamper is registered). A row without a
 * stamp (pre-feature/N-A/unstamped) rides null-verbatim in the breakdown; the
 * TOTALS add billedByCurrency over the stamped values falling back to the
 * original amount (the client's expense view is total-by-default,
 * billed-when-marked-up).
 */

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import prisma from "../utils/prisma";
import {
  resolveAccessContext,
  canAccessChat,
  canAccessWorkspace,
} from "../services/accessService";
import {
  getChatCost,
  getWorkspaceCostSince,
} from "../services/tokenUsageAggregationService";
import { logger } from "../utils/logger";

const router = Router();
router.use(authMiddleware, tenantContextMiddleware);

// GET /:workspaceId/chats/:chatId/cost — per-chat cost + per-message breakdown.
router.get(
  "/:workspaceId/chats/:chatId/cost",
  async (req: Request, res: Response) => {
    try {
      const workspaceId = String(req.params.workspaceId);
      const chatId = String(req.params.chatId);
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      const chat = await prisma.chat.findFirst({
        where: { id: chatId, workspaceId, deletedAt: null },
        // Widened select: canAccessChat reads createdBy and deletedAt.
        select: { id: true, workspaceId: true, createdBy: true, deletedAt: true },
      });
      if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
        res.status(404).json({ error: "Chat not found" });
        return;
      }
      const { totalByCurrency, billedByCurrency, breakdown } = await getChatCost({
        organizationId: req.organizationId!,
        workspaceId,
        chatId,
        visibleUserIds: null,
      });
      res.json({ totalByCurrency, billedByCurrency, breakdown });
    } catch (err: unknown) {
      logger.error("[chatCost] Error computing chat cost", {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// GET /:workspaceId/cost/today — per-currency totals for today.
// Phase 274 (WR-04): privacy-mode-aware workspace access replaces the binary
// requireWorkspaceAccess middleware (which bypassed ADMIN_PRIVACY_MODE).
router.get(
  "/:workspaceId/cost/today",
  async (req: Request, res: Response) => {
    try {
      const workspaceId = String(req.params.workspaceId);
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      if (!(await canAccessWorkspace(ctx, workspaceId))) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      // quick 261015-gou: billed totals beside the originals (client expense
      // view — stamped rows bill at billedCost, unstamped at their original).
      const { totalByCurrency, billedByCurrency } = await getWorkspaceCostSince({
        organizationId: req.organizationId!,
        workspaceId,
        since: startOfDay,
        visibleUserIds: null,
      });
      res.json({ totalByCurrency, billedByCurrency });
    } catch (err: unknown) {
      logger.error("[chatCost] Error computing today cost", {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

export default router;
