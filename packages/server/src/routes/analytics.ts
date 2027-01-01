// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { logger } from "../utils/logger";
import prisma from "../utils/prisma";
import { getVisibilityScope } from "../services/visibilityScopeService";
import {
  getDailyCostAggregation,
  getDailyTokenUsage,
} from "../services/tokenUsageAggregationService";
import { getSpendAggregation } from "../services/spendAggregationService";
import { sendInternalServerError } from "../utils/httpError";

// Phase 185 (T-185-10, Pitfall-2 grep-gate): the findUnique site(s) in this
// file target User — a GLOBAL identity model per Phase-182 D-01 (identity-
// pure, no org column). Not in TENANT_READ_MODELS — exempt from the
// org-assertion gate by design.
// Phase 214 (VIS-04, D-01): the router is permission-gated (analytics:read)
// and visibleSet-scoped — EVERY read aggregate below carries the explicit
// per-user filter arm (each aggregate site is marked for the
// analyticsScopeGrepGate); the org-level tenantScope AND-merge stays the
// layer BELOW (scopedPrisma), never a substitute for the per-user arm.
//
// Debug 2026-11-18 (analytics-sql-aggregation): /tokens and /cost delegate
// their daily aggregation to services/tokenUsageAggregationService, which
// runs parameterized GROUP BY SQL. Raw SQL is invisible to scopedPrisma, so
// the service writes the organizationId filter AND the conditional visibleSet
// arm explicitly on every query; the aggregation is pinned by that service's
// unit tests instead of the grep-gate inventory below.

const router = Router();

// Phase 214 (VIS-04, D-01): analytics:read replaces the admin-only
// monolith gate — the per-role scoping rides the SAME endpoints (213 D-10
// idiom); admin short-circuits inside requirePermission (rbac.ts:33-59).
router.use(authMiddleware, tenantContextMiddleware, requirePermission("analytics:read"));

// Phase 214 (D-04): per-request visibleSet — null = admin/terminal (query
// unfiltered, arg-shape byte-identical); array = [self, ...subUserIds]
// feeding `userId: { in: ... }` (delegate queries) or `userId = ANY(text[])`
// (the raw-SQL aggregation service). NO caching (Pitfall-9 revocation
// contract). Resolved ONCE per request, shared by the handler's queries.
async function resolveVisibleUserIds(req: Request): Promise<string[] | null> {
  const scope = await getVisibilityScope(req.userId!, req.user);
  return scope.visibleUserIds;
}

// GET /api/system/analytics/tokens — daily token usage for a date range
router.get("/tokens", async (req: Request, res: Response) => {
  try {
    // Bound the range (same 365-day maximum as /cost): an unbounded `days`
    // lets one request scan the whole usage table.
    const days = Math.max(1, Math.min(parseInt(String(req.query.days ?? ""), 10) || 30, 365));

    const since = new Date();
    since.setDate(since.getDate() - days);

    const visibleUserIds = await resolveVisibleUserIds(req);
    // Aggregated in SQL (GROUP BY UTC day): one row per day instead of every
    // usage row. The service carries the explicit org filter + visibleSet arm.
    const daily = await getDailyTokenUsage({
      organizationId: req.organizationId!,
      since,
      visibleUserIds,
    });

    res.json(daily);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/system/analytics/models — token usage breakdown by model
router.get("/models", async (req: Request, res: Response) => {
  try {
    // Phase 155 / CSW-06 (D-07): bound the aggregation query with a time-range
    // where (default 30-day lookback, replicating the /tokens pattern at
    // line 11-19) plus a take:10000 safety cap. Unbounded findMany is the OOM
    // surface as workspaceTokenUsage grows with users.
    const days = Math.max(1, Math.min(parseInt(String(req.query.days ?? ""), 10) || 30, 365));
    const since = new Date();
    since.setDate(since.getDate() - days);

    const visibleUserIds = await resolveVisibleUserIds(req);
    // visibleSet: userId in scope (Phase 214 D-04 — grep-gate site)
    // Audit fix: deterministic ORDER BY (newest rows first) — the take cap
    // used to truncate an unordered result set; explicit org filter because
    // the admin tenant bypass skips the extension's org AND-merge.
    const usage = await prisma.workspaceTokenUsage.findMany({
      where: {
        organizationId: req.organizationId!,
        createdAt: { gte: since },
        ...(visibleUserIds !== null ? { userId: { in: visibleUserIds } } : {}),
      } as Record<string, unknown>,
      orderBy: { createdAt: "desc" },
      take: 10000,
    });
    if (usage.length === 10000) {
      logger.warn("[analytics] /models hit the 10k row cap — aggregation covers the newest rows only", {
        organizationId: req.organizationId,
        days,
      });
    }

    const modelMap = new Map<string, { model: string; modelDisplayName: string | null; totalTokens: number; promptTokens: number; completionTokens: number; count: number }>();
    for (const entry of usage) {
      const existing = modelMap.get(entry.model) || {
        model: entry.model,
        modelDisplayName: entry.modelDisplayName,
        totalTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        count: 0,
      };
      if (!existing.modelDisplayName && entry.modelDisplayName) {
        existing.modelDisplayName = entry.modelDisplayName;
      }
      existing.totalTokens += entry.totalTokens;
      existing.promptTokens += entry.promptTokens;
      existing.completionTokens += entry.completionTokens;
      existing.count += 1;
      modelMap.set(entry.model, existing);
    }

    res.json(Array.from(modelMap.values()).sort((a, b) => b.totalTokens - a.totalTokens));
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/system/analytics/top-users — most active users by token usage
router.get("/top-users", async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 10;

    // Phase 155 / CSW-06 (D-07): same time-range where + take cap as /models.
    // The existing slice(0, limit) below bounds the final enriched list; the
    // take:10000 bounds the source query so the in-memory Map aggregation can't
    // blow up on an unbounded table.
    const days = Math.max(1, Math.min(parseInt(String(req.query.days ?? ""), 10) || 30, 365));
    const since = new Date();
    since.setDate(since.getDate() - days);

    const visibleUserIds = await resolveVisibleUserIds(req);
    // visibleSet: userId in scope (Phase 214 D-04 — grep-gate site)
    // Audit fix: deterministic ORDER BY (newest rows first) + explicit org
    // filter (the admin tenant bypass skips the extension's org AND-merge).
    const usage = await prisma.workspaceTokenUsage.findMany({
      where: {
        organizationId: req.organizationId!,
        createdAt: { gte: since },
        ...(visibleUserIds !== null ? { userId: { in: visibleUserIds } } : {}),
      } as Record<string, unknown>,
      orderBy: { createdAt: "desc" },
      take: 10000,
    });
    if (usage.length === 10000) {
      logger.warn("[analytics] /top-users hit the 10k row cap — ranking covers the newest rows only", {
        organizationId: req.organizationId,
        days,
      });
    }

    const userMap = new Map<string, { userId: string; totalTokens: number; promptTokens: number; completionTokens: number; count: number }>();
    for (const entry of usage) {
      const existing = userMap.get(entry.userId) || {
        userId: entry.userId,
        totalTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        count: 0,
      };
      existing.totalTokens += entry.totalTokens;
      existing.promptTokens += entry.promptTokens;
      existing.completionTokens += entry.completionTokens;
      existing.count += 1;
      userMap.set(entry.userId, existing);
    }

    const topUsers = Array.from(userMap.values())
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .slice(0, limit);

    // Phase 214 (D-04): the enriched ids come from already-scoped usage rows
    // — the global-model user.findUnique can only ever see in-scope ids
    // (no leak surface; User is exempt from the tenant scope by design).
    // Enrich with user details
    const enriched = await Promise.all(
      topUsers.map(async (u) => {
        const user = await prisma.user.findUnique({ where: { id: u.userId } });
        return {
          ...u,
          username: user?.username || "unknown",
          email: user?.email || "unknown",
        };
      })
    );

    res.json(enriched);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/system/analytics/spend — unified spend view (Phase 269, D-03/D-09).
// Delegates the read-only single-statement aggregation to spendAggregationService
// (no delegate aggregate in this file — the grep-gate inventory stays at 3).
router.get("/spend", async (req: Request, res: Response) => {
  try {
    // T-269-06: days is an integer clamped to 1..365 (default 30).
    const days = Math.max(1, Math.min(parseInt(String(req.query.days ?? ""), 10) || 30, 365));
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);

    // D-03/D-09: visibleUserIds resolved ONCE per request — no caching, so a
    // revoked sponsorship takes effect on the next request.
    const visibleUserIds = await resolveVisibleUserIds(req);
    const payload = await getSpendAggregation({
      organizationId: req.organizationId!,
      since,
      visibleUserIds,
    });

    res.json({ days, ...payload });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
// GET /api/system/analytics/cost?days=N — per-currency daily cost aggregates
// (Phase 203, D8: per-currency grouped — NEVER summed cross-currency).
router.get("/cost", async (req: Request, res: Response) => {
  try {
    const days = Math.min(parseInt(String(req.query.days) || "30", 10) || 30, 365);
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);
    const visibleUserIds = await resolveVisibleUserIds(req);
    // Aggregated in SQL: one row per (UTC day, currency); the per-currency
    // totals reduce from the same snapshot. The service carries the explicit
    // org filter, the visibleSet arm, `totalCost IS NOT NULL` and the
    // `currency ?? "USD"` default.
    const { daily, totalByCurrency } = await getDailyCostAggregation({
      organizationId: req.organizationId!,
      since,
      visibleUserIds,
    });
    res.json({ days, daily, totalByCurrency });
  } catch (err: unknown) {
    logger.error("[analytics] Error computing cost", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/system/analytics/cost-by-model — per-model per-currency cost rows.
router.get("/cost-by-model", async (req: Request, res: Response) => {
  try {
    // Phase 214 (D-05): the naked groupBy previously crossed ONLY the
    // org-level tenantScope (raw aggregates do NOT ride any per-user
    // AND-merge — SC-3). It now carries an explicit where: a days time-bound
    // (default 30, cap 365 — the /cost mirror) + the visibleSet arm. The
    // response contract `{ byModel: rows }` is UNCHANGED for admins.
    const days = Math.min(parseInt(String(req.query.days) || "30", 10) || 30, 365);
    const since = new Date(Date.now() - days * 24 * 3600 * 1000);
    const visibleUserIds = await resolveVisibleUserIds(req);
    // visibleSet: userId in scope (Phase 214 D-04 — grep-gate site)
    const byModel = await prisma.workspaceTokenUsage.groupBy({
      by: ["model", "currency"],
      _sum: { promptCost: true, completionCost: true, totalCost: true },
      where: {
        createdAt: { gte: since },
        ...(visibleUserIds !== null ? { userId: { in: visibleUserIds } } : {}),
      },
    });
    const rows = byModel.map((m) => ({
      model: m.model,
      currency: m.currency,
      promptCost: m._sum.promptCost === null ? null : Number(m._sum.promptCost),
      completionCost: m._sum.completionCost === null ? null : Number(m._sum.completionCost),
      totalCost: m._sum.totalCost === null ? null : Number(m._sum.totalCost),
    }));
    res.json({ byModel: rows });
  } catch (err: unknown) {
    logger.error("[analytics] Error computing cost-by-model", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: "Internal server error" });
  }
});
