// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import {
  resolveAccessContext,
  canAccessChat,
  canAccessWorkspace,
} from "../services/accessService";

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

/**
 * @openapi
 * /workspaces/{workspaceId}/chats/{chatId}/tokens:
 *   get:
 *     tags: [Chat]
 *     summary: Aggregate token usage for a single conversation
 *     description: |
 *       Sums per-message token usage (stored in ChatMessage.metadata.tokenUsage)
 *       for the given chat. Returns totals plus a per-message breakdown.
 *       Scoped to the authenticated user's accessible workspaces.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: workspaceId
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: path
 *         name: chatId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Token usage aggregation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalInput: { type: integer }
 *                 totalOutput: { type: integer }
 *                 total: { type: integer }
 *                 perMessage:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: string }
 *                       role: { type: string }
 *                       input: { type: integer }
 *                       output: { type: integer }
 *                       total: { type: integer }
 *       404: { description: Chat not found }
 */
// GET /api/workspaces/:workspaceId/chats/:chatId/tokens — per-conversation token aggregation.
// Phase 232 (COST-01): the source is the LEDGER (WorkspaceTokenUsage by chatId — 261015-p1d)
// — 1 usage row per 1 run = 1 assistant message; the response shape is INVARIANT (the
// frontend's perMessage/id/role contract preserved: role 'assistant' — message rows have
// no tokens by construction). NO metadata fallback (203 honesty: a message without a
// ledger row is absence, never invented); the per-chat totals can read LESS than the
// full history for unattributed rows (documented in REQUIREMENTS COST-01).
// Phase 274 (D-04, D-05, D-07): per-chat access goes through the shared
// canAccessChat predicate (non-enumerating 404); the workspace-wide
// /tokens/today route below uses the privacy-mode-aware canAccessWorkspace
// check (WR-04: explicit/none admins without a grant are denied).
router.get("/:workspaceId/chats/:chatId/tokens", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  const chatId = req.params.chatId as string;

  try {
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const chat = await prisma.chat.findFirst({
      where: { id: chatId, workspaceId, deletedAt: null },
      // Widened select: canAccessChat reads createdBy and deletedAt; never a
      // narrow `select: { id: true }` (would make both guards see undefined).
      select: { id: true, workspaceId: true, createdBy: true, deletedAt: true },
    });
    if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    const rows = await prisma.workspaceTokenUsage.findMany({
      where: { workspaceId, chatId },
      select: { id: true, promptTokens: true, completionTokens: true, totalTokens: true },
      orderBy: { createdAt: "asc" },
    });

    let totalInput = 0;
    let totalOutput = 0;
    const perMessage: Array<{ id: string; role: string; input: number; output: number; total: number }> = [];

    for (const row of rows) {
      const input = row.promptTokens || 0;
      const output = row.completionTokens || 0;
      const total = row.totalTokens || input + output;
      totalInput += input;
      totalOutput += output;
      if (input > 0 || output > 0) {
        perMessage.push({ id: row.id, role: "assistant", input, output, total });
      }
    }

    res.json({
      totalInput,
      totalOutput,
      total: totalInput + totalOutput,
      perMessage,
    });
  } catch (err: unknown) {
    logger.error("[chatTokens] Error aggregating chat tokens", { error: (err instanceof Error ? err.message : String(err)) });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /workspaces/{workspaceId}/tokens/today:
 *   get:
 *     tags: [Chat]
 *     summary: Aggregate token usage for the current day (session)
 *     description: |
 *       Phase 232 (COST-01, D-03): TUTTO il consumo del workspace creato da
 *       inizio giorno (server local time) — chat + widget + connector + OCR/
 *       ingest (ogni riga del workspace è il consumo: l'addebitato odierno).
 *       Il filtro per-user è RIMOSSO (l'owner decision 2026-10-15: 'Oggi' =
 *       il consumo del workspace). Used by the per-session token counter.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: workspaceId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Today's token usage aggregation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalInput: { type: integer }
 *                 totalOutput: { type: integer }
 *                 total: { type: integer }
 *                 since: { type: string, format: date-time }
 */
// GET /api/workspaces/:workspaceId/tokens/today — the workspace's consumption since start-of-day.
// Phase 232 (COST-01, D-03): the workspace's ENTIRE day consumption (chat+widget+
// connector+OCR/ingest — every ledger row counts) — the req.userId filter REMOVED
// (the per-session counter now reads the workspace's day, owner-confirmed D-03).
// Phase 274 (WR-04): privacy-mode-aware workspace access replaces the binary
// requireWorkspaceAccess middleware (which bypassed ADMIN_PRIVACY_MODE).
router.get("/:workspaceId/tokens/today", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;

  try {
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    if (!(await canAccessWorkspace(ctx, workspaceId))) {
      res.status(404).json({ error: "Workspace not found" });
      return;
    }

    // Start of today in server local time, expressed as a Date for Prisma.
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const rows = await prisma.workspaceTokenUsage.aggregate({
      _sum: { promptTokens: true, completionTokens: true, totalTokens: true },
      where: { workspaceId, createdAt: { gte: startOfDay } },
    });

    const totalInput = rows._sum.promptTokens ?? 0;
    const totalOutput = rows._sum.completionTokens ?? 0;
    const total = rows._sum.totalTokens ?? (totalInput + totalOutput);

    res.json({
      totalInput,
      totalOutput,
      total,
      since: startOfDay.toISOString(),
    });
  } catch (err: unknown) {
    logger.error("[chatTokens] Error aggregating today's tokens", { error: (err instanceof Error ? err.message : String(err)) });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;