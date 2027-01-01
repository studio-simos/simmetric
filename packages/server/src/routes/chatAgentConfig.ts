// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
// Phase 189 (D-13, Plan 04 gate swap): requireWorkspaceWriteAccess is the SOLE
// enforcement gate on the agent-config PUT (the binary gate retired at the
// flip — flag persisted "true"); the GET stays binary on requireWorkspaceAccess
// (D-11 read half).
import { requireWorkspaceAccess, requireWorkspaceWriteAccess } from "../middleware/rbac";
import prisma from "../utils/prisma";
import { scopeToOrg } from "../utils/tenantContext";
import { sendInternalServerError } from "../utils/httpError";
import { resolveAccessContext, canAccessWorkspace } from "../services/accessService";

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// GET /api/workspaces/:workspaceId/agent-config — get workspace agent config
router.get("/:workspaceId/agent-config", requireWorkspaceAccess, async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;

  try {
    // Phase 277 (RBAC-03, D-05): handler-level privacy gate — the
    // requireWorkspaceAccess admin bypass must not be the sole content gate.
    // explicit/none an ungranted admin gets the same non-enumerating 404 as
    // an unknown workspace; full keeps legacy global access.
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    if (!(await canAccessWorkspace(ctx, workspaceId))) {
      res.status(404).json({ error: "Workspace not found" });
      return;
    }

    // T-185-10 (Pitfall-2 grep-gate): PK-keyed lookup restructured to a
    // scoped findFirst — cross-org config resolves null (fail-closed 404)
    // instead of leaking the row. The org filter is defense-in-depth.
    const config = await prisma.workspaceAgentConfig.findFirst(
      { where: scopeToOrg(req.organizationId!, { workspaceId }) },
    );

    if (!config) {
      res.status(404).json({ error: "Workspace not found" });
      return;
    }

    res.json({
      ...config,
      enabledSkills: JSON.parse(config.enabledSkills),
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// PUT /api/workspaces/:workspaceId/agent-config — update workspace agent config
router.put("/:workspaceId/agent-config", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  // NOTE: `maxIterations` is still accepted here for backward compatibility
  // (the DB column remains) but is IGNORED by the orchestrator since the
  // ReAct loop is now `while (true)` with budget watchdogs. See
  // docs/agent-watchdogs.md and services/agentBudgetService.ts.
  const { systemPrompt, enabledSkills, model, temperature, maxIterations, providerId, planMode } = req.body;

  try {
    // Phase 277 (RBAC-03, D-05): handler-level privacy gate — the
    // requireWorkspaceWriteAccess admin bypass must not be the sole content
    // gate. explicit/none an ungranted admin (or a viewer break-glass grant)
    // gets the same non-enumerating 404 as an unknown workspace; full keeps
    // legacy global access.
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    if (!(await canAccessWorkspace(ctx, workspaceId, { minRole: "editor" }))) {
      res.status(404).json({ error: "Workspace not found" });
      return;
    }

    // T-185-10 (Pitfall-2 grep-gate): the upsert's PK-keyed where cannot
    // carry the org filter — the workspace binding is proven by
    // requireWorkspaceWriteAccess upstream (the workspaceId param IS the
    // access-checked row; the graded gate resolves the role per request), so
    // the create/update arms write inside the caller's already-verified
    // workspace. Documented disposition: access-verified parent, no
    // post-fetch assert needed.
    const config = await prisma.workspaceAgentConfig.upsert({
      where: { workspaceId },
      create: {
        workspaceId,
        organizationId: req.organizationId!,
        systemPrompt,
        enabledSkills: enabledSkills ? JSON.stringify(enabledSkills) : undefined,
        model,
        temperature,
        maxIterations,
        ...(providerId !== undefined && { providerId }),
        ...(planMode !== undefined && { planMode: Boolean(planMode) }),
      },
      update: {
        ...(systemPrompt !== undefined && { systemPrompt }),
        ...(enabledSkills !== undefined && { enabledSkills: JSON.stringify(enabledSkills) }),
        ...(model !== undefined && { model }),
        ...(temperature !== undefined && { temperature }),
        ...(maxIterations !== undefined && { maxIterations }),
        ...(providerId !== undefined && { providerId }),
        ...(planMode !== undefined && { planMode: Boolean(planMode) }),
      },
    });

    res.json({
      ...config,
      enabledSkills: JSON.parse(config.enabledSkills),
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
