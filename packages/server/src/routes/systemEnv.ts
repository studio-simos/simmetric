// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01/CFG-02, D-05/D-06/D-07/D-08) — admin router mounted under
 * /api/system.
 *
 * Auth is applied PER ROUTE (never `router.use`): mounting this router under
 * /api/system must not shadow the public setup/health routes
 * (`/api/system/is-initialized`, `/api/system/initialize`) declared by
 * routes/system.ts.
 *
 * Deployment detection and editor availability are recomputed on every
 * request (the server is the authority). GET returns the masked classification
 * table only in host-native; PUT validates through the shared allowlist and
 * delegates the atomic write, auditing sorted key NAMES only after success.
 * No env value, length, prefix or suffix ever leaves the server.
 */

import { Router, type Request, type Response } from "express";

import {
  envUpdateBodySchema,
  validateEnvUpdateMap,
  type SystemEnvEntry,
} from "@simmetric-chat/shared";

import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import {
  EnvEditorError,
  readMaskedEnvForRoot,
  resolveRootEnvFile,
  writeEnvUpdatesForRoot,
} from "../services/envEditorService";
import {
  createNodeFsProbe,
  detectDeployment,
} from "../services/deploymentDetectionService";
import { logEvent } from "../services/eventLogService";
import { gracefulShutdown } from "../services/shutdownSequence";
import { sendError, sendInternalServerError } from "../utils/httpError";
import { logger } from "../utils/logger";
import { BOOT_ID, PROCESS_STARTED_AT } from "../utils/processIdentity";

const router = Router();

// Phase 282 (CR-01): module-level single-flight latch for POST /restart. A
// second concurrent request (double-click, retry racing teardown) gets 409
// and neither writes a duplicate audit event nor starts a second teardown.
// Reset only when the request failed BEFORE the 202 was sent (audit failure);
// once accepted the process is tearing down and the latch stays closed.
let restartInFlight = false;

/** Test-only reset for the module-level single-flight latch. */
export function __resetRestartInFlightForTest(): void {
  restartInFlight = false;
}

function sendEditorUnavailable(res: Response, reason?: string): void {
  sendError(
    res,
    403,
    "env_editor_unavailable",
    "The environment editor is unavailable in this deployment",
    reason === undefined ? undefined : { reason },
  );
}

function handleEnvEditorError(res: Response, error: EnvEditorError): void {
  switch (error.code) {
    case "env_duplicate_key":
      sendError(
        res,
        400,
        "env_duplicate_key",
        "Duplicate active environment keys cannot be updated",
        { keys: error.keys },
      );
      return;
    case "env_key_not_editable":
      sendError(
        res,
        400,
        "env_key_not_editable",
        "Only editable environment keys may be updated",
        { keys: error.keys },
      );
      return;
    case "env_value_invalid":
      sendError(
        res,
        400,
        "env_value_invalid",
        "One or more environment values are invalid",
        { keys: error.keys },
      );
      return;
    case "env_editor_unavailable":
      sendError(
        res,
        403,
        "env_editor_unavailable",
        "The environment editor is unavailable in this deployment",
        error.keys.length > 0 ? { keys: error.keys } : undefined,
      );
      return;
    case "env_write_failed":
    default:
      logger.error("[systemEnv] environment update failed", {
        code: error.code,
        keys: error.keys,
      });
      sendInternalServerError(res, error);
  }
}

// GET /api/system/env — masked configuration table (D-05). Entries cover every
// classified key in host-native; outside host-native (or on a symlink) they
// stay [] and the root .env is never read or created. A missing or unreadable
// .env yields entries [].
router.get(
  "/env",
  authMiddleware,
  tenantContextMiddleware,
  requireAdmin,
  async (_req: Request, res: Response) => {
    try {
      const state = detectDeployment({
        env: process.env,
        fromDir: __dirname,
        fs: createNodeFsProbe(),
      });

      let entries: SystemEnvEntry[] = [];
      if (state.mode === "host-native" && state.editor.reason !== "env_symlink") {
        try {
          const root = resolveRootEnvFile(__dirname);
          if (root !== null) {
            try {
              entries = await readMaskedEnvForRoot(root.rootDir);
            } catch {
              entries = [];
            }
          }
        } catch {
          entries = [];
        }
      }

      res.json({
        deployment: { mode: state.mode, supervision: state.supervision },
        editor: state.editor,
        entries,
      });
    } catch (err: unknown) {
      sendInternalServerError(res, err);
    }
  },
);

// PUT /api/system/env — strict validated partial write (D-06). Body is
// `{ updates: Record<string, string> }` with at least one entry; only the
// editable allowlist is accepted. Success audits sorted key names only.
router.put(
  "/env",
  authMiddleware,
  tenantContextMiddleware,
  requireAdmin,
  async (req: Request, res: Response) => {
    try {
      const state = detectDeployment({
        env: process.env,
        fromDir: __dirname,
        fs: createNodeFsProbe(),
      });
      if (!state.editor.writable) {
        sendEditorUnavailable(res, state.editor.reason);
        return;
      }

      const parsed = envUpdateBodySchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, "invalid_body", "Invalid environment update body");
        return;
      }

      const { nonEditableKeys, invalidValueKeys } = validateEnvUpdateMap(
        parsed.data.updates,
      );
      if (nonEditableKeys.length > 0) {
        sendError(
          res,
          400,
          "env_key_not_editable",
          "Only editable environment keys may be updated",
          { keys: nonEditableKeys },
        );
        return;
      }
      if (invalidValueKeys.length > 0) {
        sendError(
          res,
          400,
          "env_value_invalid",
          "One or more environment values are invalid",
          { keys: invalidValueKeys },
        );
        return;
      }

      const root = resolveRootEnvFile(__dirname);
      if (root === null) {
        sendError(
          res,
          403,
          "env_editor_unavailable",
          "The environment editor is unavailable in this deployment",
        );
        return;
      }

      let result: { updated: string[]; backupCreated: boolean };
      try {
        result = await writeEnvUpdatesForRoot(root.rootDir, parsed.data.updates);
      } catch (err: unknown) {
        if (err instanceof EnvEditorError) {
          handleEnvEditorError(res, err);
          return;
        }
        logger.error("[systemEnv] environment update failed", { code: "unknown" });
        sendInternalServerError(res, err);
        return;
      }

      const sortedKeys = Object.keys(parsed.data.updates).sort();
      await logEvent(
        "system_config",
        "env",
        "config.env_updated",
        req.userId ?? null,
        { keys: sortedKeys },
      );
      res.json({
        updated: result.updated,
        backupCreated: result.backupCreated,
        restartRequired: true,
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
    // Single-flight guard (Phase 282 CR-01): a concurrent second POST must not
    // write another audit event or run a second teardown sequence.
    if (restartInFlight) {
      sendError(res, 409, "restart_in_progress", "A restart is already in progress");
      return;
    }
    restartInFlight = true;
    let accepted = false;
    try {
      const requestedAt = Date.now();
      await logEvent("system_config", "restart", "config.restart_requested", req.userId ?? null);
      // Phase 282 (CR-01/WR-01): the 202 carries the old process's identity
      // (`bootId`/`startedAt`) plus the server-side `requestedAt` timestamp so
      // the UI can accept only a process that started AFTER the request —
      // without a pre-POST read and without trusting browser clock skew.
      res.status(202).json({
        restarting: true,
        bootId: BOOT_ID,
        startedAt: PROCESS_STARTED_AT,
        requestedAt,
      });
      accepted = true;
      void gracefulShutdown("restart").catch((err: unknown) => {
        logger.error("[restart] shutdown failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        process.exit(1);
      });
    } catch (err: unknown) {
      if (!accepted) restartInFlight = false;
      sendInternalServerError(res, err);
    }
  },
);

export default router;
