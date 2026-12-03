// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { getPrivacyLedger } from "../services/privacyLedgerService";
import { logger } from "../utils/logger";

// Phase 221 (PRIVLOG-03/D-10/D-11): the privacy ledger admin read route —
// its OWN community endpoint (NOT the enterprise event-logs surface), gated
// by the 46th permission `privacy:ledger:read`. Fail-closed 403: a
// non-privileged caller can never distinguish "empty ledger" from "exists"
// (no enumeration oracle) — the router-level permission check answers, not
// a per-user where-clause.

const router = Router();

router.use(authMiddleware, tenantContextMiddleware, requirePermission("privacy:ledger:read"));

// GET /api/privacy-ledger — admin-filterable read (whiteliste filtri: kind /
// pipeline / userId / chatId / from / to + paginazione offset).
router.get("/", async (req: Request, res: Response) => {
  try {
    const kind = typeof req.query.kind === "string" ? req.query.kind : undefined;
    const pipeline = typeof req.query.pipeline === "string" ? req.query.pipeline : undefined;
    const userId = typeof req.query.userId === "string" ? req.query.userId : undefined;
    const chatId = typeof req.query.chatId === "string" ? req.query.chatId : undefined;
    const fromParam = typeof req.query.from === "string" ? req.query.from : undefined;
    const toParam = typeof req.query.to === "string" ? req.query.to : undefined;
    const limitParam = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
    const offsetParam = typeof req.query.offset === "string" ? Number(req.query.offset) : undefined;

    const from = fromParam ? new Date(fromParam) : undefined;
    const to = toParam ? new Date(toParam) : undefined;
    if (fromParam && Number.isNaN(from?.getTime())) {
      res.status(400).json({ error: "Invalid 'from' date" });
      return;
    }
    if (toParam && Number.isNaN(to?.getTime())) {
      res.status(400).json({ error: "Invalid 'to' date" });
      return;
    }

    const result = await getPrivacyLedger({
      kind,
      pipeline,
      userId,
      chatId,
      from,
      to,
      limit: limitParam,
      offset: offsetParam,
    });
    res.json(result);
  } catch (err: unknown) {
    logger.error("[privacy-ledger] read failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/privacy-ledger/summary — light aggregate for the panel header
// (counts by kind; whitelisted window).
router.get("/summary", async (_req: Request, res: Response) => {
  try {
    const prisma = (await import("../utils/prisma")).default;
    const [online, local] = await Promise.all([
      prisma.privacyLedger.count({ where: { kind: "online" } }),
      prisma.privacyLedger.count({ where: { kind: "local" } }),
    ]);
    res.json({ online, local });
  } catch (err: unknown) {
    logger.error("[privacy-ledger] summary failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;