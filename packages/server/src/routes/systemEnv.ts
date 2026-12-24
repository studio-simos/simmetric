// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01/CFG-02, D-05/D-07/D-08) — admin router mounted under
 * /api/system.
 *
 * Auth is applied PER ROUTE (never `router.use`): mounting this router under
 * /api/system must not shadow the public setup/health routes
 * (`/api/system/is-initialized`, `/api/system/initialize`) declared by
 * routes/system.ts.
 */

import { Router, type Request, type Response } from "express";

import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import { createNodeFsProbe, detectDeployment } from "../services/deploymentDetectionService";
import { logEvent } from "../services/eventLogService";
import { gracefulShutdown } from "../services/shutdownSequence";
import { sendInternalServerError } from "../utils/httpError";
import { logger } from "../utils/logger";

const router = Router();

// GET /api/system/env — masked configuration shell (D-05). This plan's slice
// returns entries: [] and plan 282-03 replaces it with the masked table. No
// env value, length or path ever leaves the server.
router.get(
  "/env",
  authMiddleware,
  tenantContextMiddleware,
  requireAdmin,
  (_req: Request, res: Response) => {
    try {
      const state = detectDeployment({
        env: process.env,
        fromDir: __dirname,
        fs: createNodeFsProbe(),
      });
      res.json({
        deployment: { mode: state.mode, supervision: state.supervision },
        editor: state.editor,
        entries: [],
      });
    } catch (err: unknown) {
      sendInternalServerError(res, err);
    }
  },
);

// POST /api/system/restart — 202 FIRST, teardown SECOND (D-07). Audit is
// awaited before the 202 so the audit writer is not torn down first. The
// server stays the authority on every deployment (the UI disables desktop):
// this handler never consults deployment mode.
router.post(
  "/restart",
  authMiddleware,
  tenantContextMiddleware,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      await logEvent("system_config", "restart", "config.restart_requested", req.userId ?? null);
      res.status(202).json({ restarting: true });
      void gracefulShutdown("restart").catch((err: unknown) => {
        logger.error("[restart] shutdown failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        process.exit(1);
      });
    } catch (err: unknown) {
      sendInternalServerError(res, err);
    }
  },
);

export default router;
