// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 203 (MCC-02, 203-02 Task 1/3) — workspace cost endpoints.
 *
 * GET /:workspaceId/chats/:chatId/cost — per-chat per-currency totals +
 * per-message breakdown, member-gated (requireWorkspaceAccess — the
 * chatTokens.ts:153 idiom).
 * GET /:workspaceId/cost/today — today's per-currency totals.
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
import { requireWorkspaceAccess } from "../middleware/rbac";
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
  requireWorkspaceAccess,
  async (req: Request, res: Response) => {
    try {
      const workspaceId = String(req.params.workspaceId);
      const chatId = String(req.params.chatId);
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
router.get(
  "/:workspaceId/cost/today",
  requireWorkspaceAccess,
  async (req: Request, res: Response) => {
    try {
      const workspaceId = String(req.params.workspaceId);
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
