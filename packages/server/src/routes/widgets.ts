// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { authMiddleware } from "../middleware/auth";
import { csvFormulaSafeStringFormatter } from "../utils/csvSafety";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin, requirePermission } from "../middleware/rbac";
import { isAdmin } from "../utils/auth";
import { requireFeature, requireFeatureLimit } from "../middleware/license";
import { isFeatureEnabled, getLicenseInfo } from "../services/licenseService";
import { createWidgetSchema, updateWidgetSchema, widgetAnalyticsQuerySchema, widgetWorkspaceArchiveFilterSchema, widgetUsersSetSchema, widgetQuotaSetSchema, widgetOwnerUserSearchSchema, DEFAULT_ORG_ID } from "@simmetric-chat/shared";
import { Parser } from "@json2csv/plainjs";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import {
  getWidgetAnalyticsDaily,
  getWidgetTopicDistribution,
  getWidgetAnalyticsSummary,
} from "../services/widgetAnalyticsService";
// Phase 232 (COST-02): the per-widget spend aggregate behind /widgets/cost.
import { getWidgetCost } from "../services/widgetCostService";
import {
  getWorkspaceArchive,
  getFlatArchive,
  getArchiveStats,
} from "../services/widgetWorkspaceArchiveService";
import { fireWidgetCacheBust } from "../services/widgetCacheBustService";
// CONCERNS perf finding: the widget CORS middleware caches the union of
// allowedOrigins — every widget write must drop that cache synchronously.
import { invalidateWidgetOriginCache } from "../services/widgetOriginAllowlistService";
// Phase 212 (WIDGET-01, D-01): per-widget lead-access resolver — the single
// chokepoint gating the three lead routes + the credits WRITE branch.
// Quick 261005-scn (WOWN-01): the widget-LATTICE access resolvers (settings:
// creator/granted/admin; owner-lifecycle: creator/admin) + the per-owner
// ceiling service (D-03) ride the same doctrine.
import {
  assertWidgetLeadAccess,
  assertWidgetSettingsAccess,
  assertWidgetOwnerAccess,
} from "../services/widgetAccessService";
import {
  getWidgetQuotaFor,
  assertWidgetCreateQuota,
  listWidgetQuotaRows,
  setWidgetQuota,
} from "../services/widgetQuotaService";
import { logEvent } from "../services/eventLogService";
// Phase 214 (VIS-05, D-06): the shared visibility primitive — widget
// analytics scope by widget OWNERSHIP (createdBy ∈ visibleSet).
import { getVisibilityScope } from "../services/visibilityScopeService";
import { sanitizeFreeWidgetHtml } from "../services/htmlSanitizeService";

const router = Router();
router.use(authMiddleware, tenantContextMiddleware);
//
// Community freeze invariant (widget license fix): on Community tier (or after
// an Enterprise license expiry — SC-1 reactive revocation degrades tier at
// request time) this router is STRICTLY read-only: every non-GET route is
// license-gated (requireFeature("widget_enabled") → 402) while every GET
// stays open so the read-only list of existing widgets keeps rendering. The
// serving surface (/api/internal/widget) has its own router-wide gate.
//

// Phase 214 (D-06): the visible-widget id set — ONE query on Widget
// (in TENANT_READ_MODELS: the org AND-merge stays the layer below). null
// scope (admin/terminal) → null (no widget constraint, arg-shape
// byte-identical). NO caching (Pitfall-9 revocation contract).
async function resolveVisibleWidgetIds(req: Request): Promise<string[] | null> {
  const scope = await getVisibilityScope(req.userId!, req.user);
  if (scope.visibleUserIds === null) return null;
  const rows = await prisma.widget.findMany({
    where: { createdBy: { in: scope.visibleUserIds } },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

// Tri-state Json write translation (D-04, D-08): the shared schemas accept
// `.nullable()` on the localization blobs, but Prisma 7's InputJsonValue
// disallows top-level null for Json fields — plain null is a compile-time
// error (verified landmine, RESEARCH.md Pitfall 3). null → Prisma.DbNull
// (SQL NULL = "not configured"), object/array → InputJsonValue (jsonb),
// undefined → undefined (field omitted — leave unchanged on update).
function toJsonWriteValue(
  v: unknown,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (v === null) return Prisma.DbNull;
  if (v === undefined) return undefined;
  return v as Prisma.InputJsonValue;
}

// ===== Widget Analytics Endpoints (ADM-03) =====
// Must be registered before /:id parameterized routes to avoid "analytics" being matched as an :id
// Phase 214 (VIS-05, D-06/D-08/D-09): the three analytics routes gate with
// analytics:read and scope per widget OWNERSHIP (createdBy ∈ visibleSet) —
// NOT the 212 workspace-link ACL (two access models, kept separate). The
// CRUD surface below no longer carries a router-wide requireAdmin (quick
// 261005-scn, WOWN-01): GET/PUT resolve per-widget SETTINGS access
// (assertWidgetSettingsAccess) and DELETE resolves per-widget OWNER access
// (assertWidgetOwnerAccess), each failing closed with 404 so a foreign widget
// never resolves. requireAdmin stays on the admin-only archive/analytics
// views further below.

/**
 * @openapi
 * /widgets/analytics/daily:
 *   get:
 *     tags: [Widgets]
 *     summary: Get daily widget analytics (analytics:read holders, scoped by widget ownership)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: days
 *         in: query
 *         schema: { type: number, enum: [7, 30, 90], default: 30 }
 *       - name: widgetId
 *         in: query
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Daily conversation analytics }
 *       400: { description: Invalid query parameters }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 */
// GET /api/widgets/analytics/daily -- daily conversation counts per ADM-03
router.get("/analytics/daily", requirePermission("analytics:read"), async (req: Request, res: Response) => {
  try {
    const parsed = widgetAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query parameters", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { days, widgetId } = parsed.data;
    const visibleWidgetIds = await resolveVisibleWidgetIds(req);
    // Phase 214 (D-07/213 D-07): a foreign widgetId neither filters silently
    // nor enumerates — explicit EMPTY payload, the widgetEvent query is
    // skipped entirely.
    if (visibleWidgetIds !== null && widgetId && !visibleWidgetIds.includes(widgetId)) {
      res.json([]);
      return;
    }
    const daily = await getWidgetAnalyticsDaily(widgetId ?? null, days, visibleWidgetIds);
    res.json(daily);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error fetching daily analytics", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/analytics/topics:
 *   get:
 *     tags: [Widgets]
 *     summary: Get widget topic distribution (analytics:read holders, scoped by widget ownership)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: days
 *         in: query
 *         schema: { type: number, enum: [7, 30, 90], default: 30 }
 *       - name: widgetId
 *         in: query
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Topic distribution }
 *       400: { description: Invalid query parameters }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 */
// GET /api/widgets/analytics/topics -- topic distribution per ADM-03
router.get("/analytics/topics", requirePermission("analytics:read"), async (req: Request, res: Response) => {
  try {
    const parsed = widgetAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query parameters", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { days, widgetId } = parsed.data;
    const visibleWidgetIds = await resolveVisibleWidgetIds(req);
    // Phase 214 (D-07/213 D-07): foreign widgetId → explicit empty, never an
    // enumerating error.
    if (visibleWidgetIds !== null && widgetId && !visibleWidgetIds.includes(widgetId)) {
      res.json([]);
      return;
    }
    const topics = await getWidgetTopicDistribution(widgetId ?? null, days, visibleWidgetIds);
    res.json(topics);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error fetching topic distribution", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/analytics/summary:
 *   get:
 *     tags: [Widgets]
 *     summary: Get widget analytics summary (analytics:read holders, scoped by widget ownership)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: days
 *         in: query
 *         schema: { type: number, enum: [7, 30, 90], default: 30 }
 *       - name: widgetId
 *         in: query
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Analytics summary }
 *       400: { description: Invalid query parameters }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 */
// GET /api/widgets/analytics/summary -- aggregate metrics per ADM-03
router.get("/analytics/summary", requirePermission("analytics:read"), async (req: Request, res: Response) => {
  try {
    const parsed = widgetAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query parameters", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { days, widgetId } = parsed.data;
    const visibleWidgetIds = await resolveVisibleWidgetIds(req);
    // Phase 214 (D-07/213 D-07): foreign widgetId → zeroed payload (the
    // summary's empty shape), never an enumerating error.
    if (visibleWidgetIds !== null && widgetId && !visibleWidgetIds.includes(widgetId)) {
      res.json({ totalConversations: 0, unansweredRate: 0, qualityRate: 0 });
      return;
    }
    const summary = await getWidgetAnalyticsSummary(widgetId ?? null, days, visibleWidgetIds);
    res.json(summary);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error fetching analytics summary", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/analytics/widgets:
 *   get:
 *     tags: [Widgets]
 *     summary: List the widgets visible to the caller for the analytics picker (analytics:read holders, scoped by widget ownership)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Array of { id, name } — admin = whole org (tenantScope underneath), others = widgets created by self + sponsored sub-users
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id: { type: string, format: uuid }
 *                   name: { type: string }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 */
// GET /api/widgets/analytics/widgets — the Phase 214 (D-08) server-derived
// picker feed (the /api/event-logs/visible-users idiom): the client never
// computes scope. Admin = whole org; non-admin = widgets created by self +
// sub-users. Read-only {id,name} — the CRUD list route (GET /) stays
// requireAdmin byte-identically (D-09 freeze).
router.get("/analytics/widgets", requirePermission("analytics:read"), async (req: Request, res: Response) => {
  try {
    const scope = await getVisibilityScope(req.userId!, req.user);
    // Phase 214 (D-06): widget ownership IS the analytics user dimension —
    // non-admin narrows to widgets created by self + sub-users; admin runs
    // unfiltered (the Widget org AND-merge of the tenantScope stays
    // underneath).
    const rows = await prisma.widget.findMany({
      ...(scope.visibleUserIds !== null
        ? { where: { createdBy: { in: scope.visibleUserIds } } }
        : {}),
      select: { id: true, name: true },
      orderBy: { name: "asc" as const },
    });
    res.json(rows.map((r) => ({ id: r.id, name: r.name })));
  } catch (err: unknown) {
    logger.error("[widgets] Error listing visible widgets", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/cost:
 *   get:
 *     tags: [Widgets]
 *     summary: Per-widget spend aggregate (analytics:read holders, scoped by widget ownership) — Phase 232 (COST-02/D-04)
 *     description: |
 *       The WidgetDetailPage "Spese" tab's feed: the widget's sessions' chats' ledger rows summed PER CURRENCY
 *       (original = the list price, billed = the client-billed stamped amount — billed ?? original doctrine).
 *       Per-chat breakdown beside the totals; Decimal-summed, rounded once. Empty-chat widgets return the
 *       zero summary (no rows, no invented costs).
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: widgetId
 *         in: query
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - name: days
 *         in: query
 *         schema: { type: number, enum: [7, 30, 90], default: 30 }
 *     responses:
 *       200:
 *         description: The per-widget spend summary
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 days: { type: number }
 *                 sessions: { type: number }
 *                 chats: { type: number }
 *                 totalsByCurrency:
 *                   type: object
 *                   additionalProperties:
 *                     type: object
 *                     properties:
 *                       original: { type: number }
 *                       billed: { type: number }
 *       400: { description: Invalid query parameters }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 */
// GET /api/widgets/cost — Phase 232 (COST-02, D-04): the analytics family's idiom
// VERBATIM (requirePermission analytics:read + resolveVisibleWidgetIds + the
// foreign-widgetId empty-payload guard — never an enumerating oracle).
router.get("/cost", requirePermission("analytics:read"), async (req: Request, res: Response) => {
  try {
    const parsed = widgetAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query parameters", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { days, widgetId } = parsed.data;
    if (!widgetId) {
      res.status(400).json({ error: "widgetId is required for the cost aggregate" });
      return;
    }
    const visibleWidgetIds = await resolveVisibleWidgetIds(req);
    if (visibleWidgetIds !== null && !visibleWidgetIds.includes(widgetId)) {
      // The Phase 214 zero-payload guard: a foreign widget is not enumerable.
      res.json({ days, sessions: 0, chats: 0, totalsByCurrency: {}, byChat: [] });
      return;
    }
    const summary = await getWidgetCost(widgetId, days);
    res.json(summary);
  } catch (err: unknown) {
    logger.error("[widgets] Error fetching widget cost", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ===== Widget Workspace Archive Endpoints (WGTA-01) =====
// Must be registered before /:id parameterized routes to avoid "workspace-archive" being matched as an :id.
// Read-only projection (D-03): no writes, no cache reads, no license gate —
// requireAdmin on the router chain above is the whole gate (D-03/SC-2).

/**
 * @openapi
 * /widgets/workspace-archive:
 *   get:
 *     tags: [Widgets]
 *     summary: Get the workspace archive grouped by project (admin only)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: projectId
 *         in: query
 *         schema: { type: string, format: uuid }
 *       - name: workspaceId
 *         in: query
 *         schema: { type: string, format: uuid }
 *       - name: widgetId
 *         in: query
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Archive groups (project → widgets → workspaces) }
 *       400: { description: Invalid query parameters }
 *       401: { description: Authentication required }
 *       403: { description: Admin access required }
 */
// GET /api/widgets/workspace-archive -- grouped by project (WGTA-01, D-01)
router.get("/workspace-archive", requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = widgetWorkspaceArchiveFilterSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query parameters", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const groups = await getWorkspaceArchive(parsed.data);
    res.json(groups);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error fetching workspace archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/workspace-archive/flat:
 *   get:
 *     tags: [Widgets]
 *     summary: Get the flat workspace archive (one row per widgetId × workspaceId, admin only)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: projectId
 *         in: query
 *         schema: { type: string, format: uuid }
 *       - name: workspaceId
 *         in: query
 *         schema: { type: string, format: uuid }
 *       - name: widgetId
 *         in: query
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Flat archive rows }
 *       400: { description: Invalid query parameters }
 *       401: { description: Authentication required }
 *       403: { description: Admin access required }
 */
// GET /api/widgets/workspace-archive/flat -- one row per widgetId × workspaceId (spec §5.1)
router.get("/workspace-archive/flat", requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = widgetWorkspaceArchiveFilterSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid query parameters", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const rows = await getFlatArchive(parsed.data);
    res.json(rows);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error fetching flat workspace archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/workspace-archive/stats:
 *   get:
 *     tags: [Widgets]
 *     summary: Get archive stats (totals + effective orphans, admin only)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: totalWidgets, totalWorkspacesLinked, totalProjects, orphans }
 *       401: { description: Authentication required }
 *       403: { description: Admin access required }
 */
// GET /api/widgets/workspace-archive/stats -- totals + effective orphans (D-02)
router.get("/workspace-archive/stats", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const stats = await getArchiveStats();
    res.json(stats);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error fetching workspace archive stats", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ===== Widget CRUD Endpoints =====

/**
 * @openapi
 * /widgets:
 *   get:
 *     tags: [Widgets]
 *     summary: List all widgets (admin only)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Array of widgets }
 *       401: { description: Authentication required }
 *       403: { description: Admin access required }
 */
// GET /api/widgets -- list all widgets (admin only)
// GET /api/widgets — list widgets (WOWN-01, D-01 permission-aware read):
// admins see the whole install (byte-identical response shape); every OTHER
// authenticated user sees ONLY their widgets-as-creator ("proprietario") OR
// their widgets-as-granted-user ("utente", via widget_users). Server-derived
// where — the client never computes scope (Phase 212/214 doctrine). Soft-deleted
// rows excluded in both arms.
router.get("/", async (_req: Request, res: Response) => {
  try {
    const isAdminActor = isAdmin(_req.user);
    const widgets = await prisma.widget.findMany({
      where: isAdminActor
        ? { deletedAt: null }
        : {
            deletedAt: null,
            OR: [{ createdBy: _req.userId! }, { users: { some: { userId: _req.userId! } } }],
          },
      include: {
        workspaces: { select: { workspaceId: true } },
        _count: { select: { sessions: true, leads: true } },
        creator: { select: { id: true, username: true } },
      },
    });

    res.json(widgets);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error listing widgets", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets:
 *   post:
 *     tags: [Widgets]
 *     summary: Create a widget (admin, or a widget:manage holder within their assigned ceiling)
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: "Support Widget" }
 *               welcomeMessage: { type: string }
 *               fallbackMessage: { type: string }
 *               position: { type: string, enum: ["bottom-right", "bottom-left"] }
 *               primaryColor: { type: string, example: "#4c6ef5" }
 *               botName: { type: string, example: "AI Assistant" }
 *               logoUrl: { type: string }
 *               avatarUrl: { type: string }
 *     responses:
 *       201: { description: Widget created }
 *       400: { description: Validation error }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions (no widget:manage) }
 *       409:
 *         description: 'Per-owner widget ceiling reached ({ error, quota: "widgets" })'
 *       402: { description: Feature not available or install limit reached }
 */
// ─── Quick 261005-scn (WOWN-01, D-03) — admin quota section (the widget
// area's per-user ceiling surface). Registered BEFORE /:id so "quotas" is
// never captured as an id (agency.ts /me idiom).

/**
 * @openapi
 * /widgets/quotas:
 *   get:
 *     tags: [Widgets]
 *     summary: Per-user widget-ownership quota rows (admin only)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: q
 *         in: query
 *         required: false
 *         schema: { type: string }
 *       - name: page
 *         in: query
 *         required: false
 *         schema: { type: integer, default: 1 }
 *       - name: limit
 *         in: query
 *         required: false
 *         schema: { type: integer, default: 20 }
 *     responses:
 *       200:
 *         description: 'Paged rows { rows, total, page, limit }'
 *       403: { description: Admin access required }
 */
router.get("/quotas", requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = widgetOwnerUserSearchSchema.safeParse(req.query);
    const q = parsed.success ? parsed.data.q : undefined;
    const page = Number.parseInt(String(req.query.page ?? ""), 10) || undefined;
    const limit = Number.parseInt(String(req.query.limit ?? ""), 10) || undefined;
    const result = await listWidgetQuotaRows({ q, page, limit });
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error listing quota rows", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/quotas:
 *   put:
 *     tags: [Widgets]
 *     summary: Set (or clear) one user's widget ceiling (admin only)
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId, limit]
 *             properties:
 *               userId: { type: string, format: uuid }
 *               limit: { type: integer, nullable: true, description: "int ≥0 assigns; null clears (fail-closed unassigned)" }
 *     responses:
 *       200: { description: Ceiling applies (fresh remaining state returned) }
 *       400: { description: Unknown user or invalid body }
 *       402: { description: License gate (Community freeze — widget_enabled off) }
 *       403: { description: Admin access required }
 */
router.put("/quotas", requireAdmin, requireFeature("widget_enabled"), async (req: Request, res: Response) => {
  try {
    const parsed = widgetQuotaSetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const result = await setWidgetQuota(parsed.data.userId, parsed.data.limit, req.userId!);
    if (!result.ok) {
      res.status(400).json({ error: "User not found" });
      return;
    }
    // Return the FRESH quota state (ceiling + owned + remaining) — the UI row
    // updates without a second fetch.
    const state = await getWidgetQuotaFor(parsed.data.userId);
    const user = await prisma.user.findUnique({
      where: { id: parsed.data.userId },
      select: { id: true, username: true, firstName: true, lastName: true, avatar: true, widgetQuotaLimit: true },
    });
    res.json({
      row: user
        ? {
            id: user.id,
            username: user.username,
            firstName: user.firstName,
            lastName: user.lastName,
            avatar: user.avatar,
            ceiling: user.widgetQuotaLimit,
            owned: state.owned,
          }
        : null,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error setting widget quota", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/widgets/owner-user-search — the widget OWNER's grant-directory
// probe (WOWN-01, D-02). The /api/users list is server-scoped self-only for
// non-admins (Phase 213 D-10), so owners cannot otherwise enumerate grant
// targets. widget:manage-gated (same permission as the lifecycle writes);
// identity-pick fields only — NO email; cap 20 rows.
router.get("/owner-user-search", requirePermission("widget:manage"), async (req: Request, res: Response) => {
  try {
    const parsed = widgetOwnerUserSearchSchema.safeParse(req.query);
    const q = parsed.success ? parsed.data.q?.trim() : undefined;
    const users = await prisma.user.findMany({
      where: q
        ? {
            OR: [
              { username: { contains: q } },
              { firstName: { contains: q } },
              { lastName: { contains: q } },
            ],
          }
        : {},
      select: {
        id: true,
        username: true,
        firstName: true,
        lastName: true,
        avatar: true,
      },
      orderBy: { username: "asc" },
      take: 20,
    });
    res.json(users);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error searching grant targets", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/widgets — create widget (WOWN-01, D-02): admin (terminal) OR a
// widget:manage holder within their admin-assigned per-owner ceiling. The
// permission ALONE grants nothing (ceiling NULL → fail-closed 0); the license
// gates (widget_enabled + max_widgets install limit) ride UNCHANGED for both
// arms. Breach → 409 { error, quota: "widgets" } (agency family shape).
router.post("/", requirePermission("widget:manage"), requireFeature("widget_enabled"), requireFeatureLimit("max_widgets", "widget"), async (req: Request, res: Response) => {
  try {
    if (!isAdmin(req.user)) {
      // Fresh quota read (never the auth cache — Pitfall 9).
      const verdict = await assertWidgetCreateQuota(req.userId!);
      if (!verdict.ok) {
        res.status(409).json(verdict.body);
        return;
      }
    }

    const parsed = createWidgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    // Credits are an ADMIN-ONLY field on CREATE too (quick 261006-scn):
    // createWidgetSchema carries the nullable credits blob, and without this
    // arm a widget:manage holder could seed credits straight past the PUT
    // gate. The legit owner UI sends credits: NULL (unconfigured — the credits
    // tab never renders for them), so the gate blocks only a REAL blob
    // (credits != null → the caller tries to write an admin-only field).
    // Fail loud 403 — never a silent strip.
    if (!isAdmin(req.user) && parsed.data.credits != null) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }

    // Quick 261020-gf5: the cost-attribution override is a BILLING decision —
    // ADMIN-ONLY on create too (the credits-gate idiom verbatim: fail loud,
    // never a silent strip). When set, the target must be a LIVE member of
    // the widget's org (resolve-or-400 — a ledger row with a foreign/idle
    // principal would mis-attribute the spend).
    if (!isAdmin(req.user) && parsed.data.costAttributionUserId != null) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    if (parsed.data.costAttributionUserId != null) {
      const member = await prisma.organizationMember.findFirst({
        where: { userId: parsed.data.costAttributionUserId, organizationId: req.organizationId!, deletedAt: null },
        select: { userId: true },
      });
      if (!member) {
        res.status(400).json({ error: "costAttributionUserId must be a live member of this organization" });
        return;
      }
    }

    // Quick 261020-x8b follow-up: the BOOKING lane on CREATE — same
    // sanitize-at-write doctrine as the PUT (store-clean; the JSON block
    // already escapes `<`, but the STORED row must never carry unsanitized
    // bytes). (a) the free-HTML column, (b) the per-locale bookingHtml in the
    // localization blob (emptied-out entry dropped, mirroring the PUT loop).
    let contactHtmlWrite: string | null | undefined;
    if (parsed.data.contactHtml !== undefined) {
      contactHtmlWrite = parsed.data.contactHtml === null ? null : sanitizeFreeWidgetHtml(parsed.data.contactHtml);
    }
    if (parsed.data.snippetId !== undefined && parsed.data.snippetId !== null) {
      const snippet = await prisma.htmlSnippet.findFirst({
        where: { id: parsed.data.snippetId, organizationId: req.organizationId! },
      });
      if (!snippet) {
        res.status(400).json({ error: "Unknown snippetId for this organization" });
        return;
      }
    }
    if (parsed.data.localizedTexts) {
      for (const fields of Object.values(parsed.data.localizedTexts)) {
        if (fields?.contactBookingHtml) {
          fields.contactBookingHtml = sanitizeFreeWidgetHtml(fields.contactBookingHtml);
          if (!fields.contactBookingHtml) delete fields.contactBookingHtml;
        }
      }
    }

    const widget = await prisma.widget.create({
      data: {
        ...parsed.data,
        localizedTexts: toJsonWriteValue(parsed.data.localizedTexts),
        suggestedQuestions: toJsonWriteValue(parsed.data.suggestedQuestions),
        credits: toJsonWriteValue(parsed.data.credits),
        // 20261014-wlx: customLocales — same Json? DbNull translation.
        customLocales: toJsonWriteValue(parsed.data.customLocales),
        // 260917-mz6: contactConfig is a Json? column — null needs the same
        // DbNull translation as the other tri-state blobs.
        contactConfig: toJsonWriteValue(parsed.data.contactConfig),
        // Quick 261020-x8b follow-up: the booking lane on CREATE — the
        // sanitized write overrides the raw spread (the PUT idiom verbatim:
        // store clean; snippetId is the plain nullable column).
        contactHtml: contactHtmlWrite,
        snippetId: parsed.data.snippetId,
        createdBy: req.userId!,
        // CR-03 (185-05, D-04): explicit org stamp — the WidgetWorkspace
        // createMany at the whitelist route derives from widget.organizationId
        // and now picks up the stamped org naturally.
        organizationId: req.organizationId!,
      },
      include: {
        workspaces: { select: { workspaceId: true } },
        _count: { select: { sessions: true } },
      },
    });

    // The new widget may carry allowedOrigins — refresh the widget CORS union.
    invalidateWidgetOriginCache();

    res.status(201).json(widget);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error creating widget", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/{id}:
 *   get:
 *     tags: [Widgets]
 *     summary: Get a single widget (owner | granted user | admin — WOWN-01)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Widget details }
 *       404: { description: Widget not found }
 */
// GET /api/widgets/:id — single widget (WOWN-01, D-01 settings-access arm:
// creator | widget_users grant | admin; foreign/missing id → non-enumerating
// 404 per the assertWidgetLeadAccess doctrine).
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const access = await assertWidgetSettingsAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }
    const id = req.params.id as string;
    const widget = await prisma.widget.findFirst({
      where: { id, deletedAt: null },
      include: {
        workspaces: { select: { workspaceId: true } },
        _count: { select: { sessions: true } },
        creator: { select: { id: true, username: true } },
      },
    });

    if (!widget) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }

    res.json(widget);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error getting widget", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/{id}:
 *   put:
 *     tags: [Widgets]
 *     summary: Update a widget (owner | granted user | admin — WOWN-01)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               welcomeMessage: { type: string }
 *               fallbackMessage: { type: string }
 *               position: { type: string }
 *               isActive: { type: boolean }
 *               primaryColor: { type: string }
 *               botName: { type: string }
 *               logoUrl: { type: string }
 *               avatarUrl: { type: string }
 *     responses:
 *       200: { description: Widget updated }
 *       400: { description: Validation error }
 *       402: { description: License gate (Community freeze — widget_enabled off) }
 *       404: { description: Widget not found }
 */
// PUT /api/widgets/:id — update widget (WOWN-01 settings-access arm: creator |
// widget_users grant | admin — "owner AND users may view AND modify the
// settings"; the credits/lead sub-gate inside is UNCHANGED defense-in-depth).
// Route-level license gate (Community freeze): on Community tier the whole
// widget write-surface is frozen — the UI shows ONLY the read-only list, so
// every non-GET on this router 402s. The inline credits gate below stays for
// licenses where widget_enabled=true but widget_credits_editing=false (JWT
// payload overrides — the two flags are independent).
router.put("/:id", requireFeature("widget_enabled"), async (req: Request, res: Response) => {
  try {
    // WOWN-01 settings-access gate BEFORE any body work (fail-closed,
    // non-enumerating: a foreign/missing widget id → 404).
    const access = await assertWidgetSettingsAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }
    const parsed = updateWidgetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const widgetId = req.params.id as string;
    const widget = access.widget;

    // Quick 260826-hx5 (T-hx5-01): gate credits WRITES behind the
    // `widget_credits_editing` flag. The gate fires ONLY when the body's
    // `credits` field differs from the stored value — a no-op credits write
    // (or absent credits) must keep working. Route-level context: the
    // Community freeze now gates the WHOLE PUT via requireFeature above (the
    // read-only-list fix), so this inline gate fires only on licenses where
    // widget_enabled=true but widget_credits_editing=false (JWT payload
    // overrides make the two flags independent). JSON.stringify on
    // both sides compares the Prisma JsonValue cleanly (null-vs-object and
    // object-vs-null both count as "differs"). Inline (not requireFeature
    // middleware) so the gate scopes to the credits field only.
    if (parsed.data.credits !== undefined) {
      const incoming = JSON.stringify(parsed.data.credits);
      const stored = JSON.stringify(widget.credits);
      if (incoming !== stored) {
        // Credits editing is ADMIN-ONLY (quick 261006-scn). Since WOWN-01
        // opened the PUT to non-admin settings-grants (creator | widget_users),
        // the old Phase-212 lead-access arm would let a workspace-latticed
        // owner/guarantee write credits — a field the owner UI never even
        // renders (WidgetForm hides the credits tab for non-admins). The gate
        // is admin AND license (never either alone): 403 fails loud before
        // the 402 license arm — never a silent strip, never a lead-grant
        // bypass (assertWidgetLeadAccess stays scoped to the lead routes).
        if (!isAdmin(req.user)) {
          res.status(403).json({ error: "Access denied to this widget" });
          return;
        }
        if (!isFeatureEnabled("widget_credits_editing")) {
          res.status(402).json({
            error: "This feature requires an Enterprise license",
            feature: "widget_credits_editing",
            tier: getLicenseInfo().tier,
          });
          return;
        }
      }
    }

    // Quick 261020-gf5: the cost-attribution override — SENSITIVE gate (
    // billing decision): only a non-null-to-DIFFERENT-value CHANGE is
    // inspected (an admin's no-op re-write passes; undefined = unchanged).
    // Non-admin change → the honest 403 (credits-gate idiom: never a silent
    // strip — a granted user cannot redirect the spend). Admin change → the
    // target must exist + be a LIVE member of THIS widget's org (the
    // resolve-or-400 doctrine — the LEDGER attributes by this user; the
    // runtime resolution re-validates availability but the WRITE still
    // fail-closes). org = the WIDGET's row org (the ACTED-ON object's org
    // rule — never the caller's org).
    if (parsed.data.costAttributionUserId !== undefined) {
      const incoming = parsed.data.costAttributionUserId;
      const stored = (widget as { costAttributionUserId?: string | null }).costAttributionUserId ?? null;
      if (incoming !== stored) {
        if (!isAdmin(req.user)) {
          res.status(403).json({ error: "Access denied to this widget" });
          return;
        }
        if (incoming != null) {
          const member = await prisma.organizationMember.findFirst({
            where: { userId: incoming, organizationId: widget.organizationId ?? DEFAULT_ORG_ID, deletedAt: null },
            select: { userId: true },
          });
          if (!member) {
            res.status(400).json({ error: "costAttributionUserId must be a live member of this organization" });
            return;
          }
        }
      }
    }

    // Phase 212 (WIDGET-05, D-05): the free-HTML lane stores CLEAN — the
    // incoming bytes pass through the FREE profile before persist. The
    // config payload strips AGAIN at serve (defense-in-depth; the payload
    // never carries unsanitized bytes).
    let contactHtmlWrite: string | null | undefined;
    if (parsed.data.contactHtml !== undefined) {
      contactHtmlWrite =
        parsed.data.contactHtml === null ? null : sanitizeFreeWidgetHtml(parsed.data.contactHtml);
    }
    // Phase 212 (WIDGET-06, D-06): dangling references cannot be CREATED —
    // the snippet must exist in the CALLER's org, else 400. (The config
    // payload still resolves missing/dangling references gracefully to
    // null — only creation is gated, never the serve path.)
    if (parsed.data.snippetId !== undefined && parsed.data.snippetId !== null) {
      const snippet = await prisma.htmlSnippet.findFirst({
        where: { id: parsed.data.snippetId, organizationId: req.organizationId! },
      });
      if (!snippet) {
        res.status(400).json({ error: "Unknown snippetId for this organization" });
        return;
      }
    }

    // 20261014-wlx: il BOOKING HTML per-locale si salva PULITO — la stessa
    // lane FREE-profile dello scalare contactHtml (defense-in-depth: il
    // payload di config ristripa al serve). Sanifica IN PLACE per lingua; un
    // valore sanito-a-vuoto → chiave scartata (una chiave vuota tornerebbe
    // come no-op nel blob).
    if (parsed.data.localizedTexts) {
      for (const fields of Object.values(parsed.data.localizedTexts)) {
        if (fields?.contactBookingHtml) {
          fields.contactBookingHtml = sanitizeFreeWidgetHtml(fields.contactBookingHtml);
          if (!fields.contactBookingHtml) delete fields.contactBookingHtml;
        }
      }
    }

    const updated = await prisma.widget.update({
      where: { id: widgetId },
      data: {
        ...parsed.data,
        localizedTexts: toJsonWriteValue(parsed.data.localizedTexts),
        suggestedQuestions: toJsonWriteValue(parsed.data.suggestedQuestions),
        credits: toJsonWriteValue(parsed.data.credits),
        // 20261014-wlx: customLocales is a Json? column — same DbNull
        // translation as the blob neighbors.
        customLocales: toJsonWriteValue(parsed.data.customLocales),
        // 260917-mz6: contactConfig is a Json? column — null needs the same
        // DbNull translation as the other tri-state blobs.
        contactConfig: toJsonWriteValue(parsed.data.contactConfig),
        // Phase 212 (WIDGET-05/06, D-05/D-06): the HTML booking lane. The
        // spread above carries the RAW parsed values — these keys override:
        // contactHtml persists SANITIZED through the FREE profile (store
        // clean); snippetId is a plain nullable column (no toJsonWriteValue,
        // mirrors archiveId/privacyUrl). Both validated/gated above.
        contactHtml: contactHtmlWrite,
        snippetId: parsed.data.snippetId,
      },
      include: {
        workspaces: { select: { workspaceId: true } },
        _count: { select: { sessions: true } },
      },
    });

    // allowedOrigins may have changed — drop the widget CORS union cache.
    invalidateWidgetOriginCache();

    // WID-04: fire-and-forget push cache-bust to the widget service. Never
    // block the PUT response — the helper catches its own rejections and the
    // 5-min TTL on the widget side is the safety net.
    try {
      fireWidgetCacheBust(widgetId);
    } catch {
      /* never block — defensive only, helper catches internally */
    }

    res.json(updated);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error updating widget", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/{id}:
 *   delete:
 *     tags: [Widgets]
 *     summary: Soft-delete a widget (creator | admin — WOWN-01; granted users edit settings, never lifecycle)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Widget deleted }
 *       402: { description: License gate (Community freeze — widget_enabled off) }
 *       404: { description: Widget not found }
 */
// DELETE /api/widgets/:id — soft-delete widget (WOWN-01, D-01 lifecycle arm:
// creator | admin ONLY — granted users modify settings, never lifecycle). The
// non-enumerating 404 covers missing/foreign ids; a granted user deleting
// someone else's widget gets the honest 403 (they KNOW the widget).
// Community freeze: deletion is a write on the frozen surface → 402 (the
// widgets persist as a read-only historical list until the license is
// renewed; deletion resumes with Enterprise).
router.delete("/:id", requireFeature("widget_enabled"), async (req: Request, res: Response) => {
  try {
    const access = await assertWidgetOwnerAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      if (access.reason === "not_found") {
        res.status(404).json({ error: "Widget not found" });
      } else {
        res.status(403).json({ error: "Access denied to this widget" });
      }
      return;
    }

    await prisma.widget.update({
      where: { id: access.widget.id },
      data: { deletedAt: new Date() },
    });

    // The widget is no longer active — refresh the widget CORS union.
    invalidateWidgetOriginCache();
    // Audit fix: push the cache-bust to the widget service — its cached
    // config/limits for the deleted widget must not linger for the TTL.
    try {
      fireWidgetCacheBust(access.widget.id);
    } catch {
      /* never block — defensive only, helper catches internally */
    }

    res.json({ message: "Widget deleted successfully" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error deleting widget", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/{id}/workspaces:
 *   put:
 *     tags: [Widgets]
 *     summary: Set workspace whitelist for a widget (owner | granted user | admin — WOWN-01)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [workspaceIds]
 *             properties:
 *               workspaceIds: { type: array, items: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Workspace whitelist updated }
 *       402: { description: License gate (Community freeze — widget_enabled off) }
 *       404: { description: Widget not found }
 */
// PUT /api/widgets/:id/workspaces — set workspace whitelist (WOWN-01,
// D-01 settings-access arm: the bindings are part of the widget's settings —
// owner | granted user | admin; the org stamp derives from the widget as before).
// Community freeze: bindings are a write on the frozen surface → 402.
router.put("/:id/workspaces", requireFeature("widget_enabled"), async (req: Request, res: Response) => {
  try {
    // WOWN-01 settings-access gate BEFORE any body work (fail-closed).
    const access = await assertWidgetSettingsAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }
    const { workspaceIds } = req.body;
    if (!Array.isArray(workspaceIds) || !workspaceIds.every((id: string) => typeof id === "string")) {
      res.status(400).json({ error: "Invalid request body", details: { workspaceIds: ["Must be an array of UUID strings"] } });
      return;
    }

    const widgetId = req.params.id as string;
    const widget = access.widget;
    // Dedupe (duplicate ids tripped the composite PK → 500) and verify every
    // workspace belongs to the WIDGET's organization (the widget runtime
    // resolves its tenant from workspaceIds[0] — an unvalidated foreign id
    // would run widget chats against another org's knowledge base).
    const uniqueWorkspaceIds = [...new Set(workspaceIds as string[])];
    const widgetOrgId = widget.organizationId ?? DEFAULT_ORG_ID;
    if (uniqueWorkspaceIds.length > 0) {
      const validWorkspaces = await prisma.workspace.findMany({
        where: {
          id: { in: uniqueWorkspaceIds },
          organizationId: widgetOrgId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (validWorkspaces.length !== uniqueWorkspaceIds.length) {
        res.status(400).json({
          error: "Invalid request body",
          details: { workspaceIds: ["One or more workspaces do not exist in this organization"] },
        });
        return;
      }
    }
    await prisma.$transaction([
      prisma.widgetWorkspace.deleteMany({ where: { widgetId } }),
      ...(uniqueWorkspaceIds.length > 0
        ? [
            prisma.widgetWorkspace.createMany({
              // Phase 182: WidgetWorkspace carries a non-null organizationId with a
              // Prisma-level default, but createMany does NOT apply schema defaults
              // client-side — supply the default org explicitly (request-resolved
              // org arrives with TenantContext, Phase 185).
              data: uniqueWorkspaceIds.map((workspaceId: string) => ({ widgetId, workspaceId, organizationId: widgetOrgId })),
            }),
          ]
        : []),
    ]);

    // Audit fix: the whitelist is part of the widget config the widget
    // service caches — drop the union cache AND push the cache-bust so the
    // new workspace list is served immediately (not after the 5-min TTL).
    invalidateWidgetOriginCache();
    try {
      fireWidgetCacheBust(widgetId);
    } catch {
      /* never block — defensive only, helper catches internally */
    }

    res.json({ message: "Workspace whitelist updated" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error updating workspace whitelist", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/{id}/workspaces:
 *   get:
 *     tags: [Widgets]
 *     summary: List linked workspaces for a widget (owner | granted user | admin — WOWN-01)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Array of linked workspaces }
 *       404: { description: Widget not found }
 */
// GET /api/widgets/:id/workspaces — linked workspaces (WOWN-01 settings-
// access arm: creator | widget_users grant | admin; non-enumerating 404).
router.get("/:id/workspaces", async (req: Request, res: Response) => {
  try {
    const access = await assertWidgetSettingsAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }
    const widgetId = req.params.id as string;

    const workspaces = await prisma.widgetWorkspace.findMany({
      where: { widgetId },
      include: { workspace: { select: { id: true, name: true } } },
    });

    res.json(workspaces);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error listing workspaces", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Quick 261005-scn (WOWN-01, D-02) — per-widget user grants ───────────
// GET: readable by the settings-access class (the widget's utenti tab shows
// the grant set to owners AND granted users). PUT: OWNER-or-admin ONLY —
// selecting the widget's users is the proprietario's prerogative. Replace
// semantics (mirror PUT /:id/workspaces): deleteMany + createMany with
// grantedBy provenance; unknown ids → 400; the creator's own id is silently
// dropped (an owner is not their widget's "utente" — self-grants are noise);
// empty set clears all grants.

/**
 * @openapi
 * /widgets/{id}/users:
 *   get:
 *     tags: [Widgets]
 *     summary: List a widget's granted users (owner | granted user | admin)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Array of WidgetUserGrant rows }
 *       404: { description: Widget not found (non-enumerating) }
 */
router.get("/:id/users", async (req: Request, res: Response) => {
  try {
    const access = await assertWidgetSettingsAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }
    const widgetId = req.params.id as string;

    const grants = await prisma.widgetUser.findMany({
      where: { widgetId },
      include: {
        user: { select: { id: true, username: true, firstName: true, lastName: true, avatar: true } },
      },
      orderBy: { grantedAt: "asc" },
    });

    res.json(
      grants.map((g) => ({
        userId: g.user.id,
        username: g.user.username,
        firstName: g.user.firstName,
        lastName: g.user.lastName,
        avatar: g.user.avatar,
        grantedBy: g.grantedBy,
        grantedAt: g.grantedAt.toISOString(),
      })),
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error listing widget users", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /widgets/{id}/users:
 *   put:
 *     tags: [Widgets]
 *     summary: Set the widget's user grants (creator | admin — replace set)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: id
 *         in: path
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userIds]
 *             properties:
 *               userIds: { type: array, items: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Grants replaced (fresh WidgetUserGrant rows returned) }
 *       400: { description: Unknown userId or invalid body }
 *       402: { description: License gate (Community freeze — widget_enabled off) }
 *       403: { description: Not the widget owner (granted users may view, not manage) }
 *       404: { description: Widget not found (non-enumerating) }
 */
// PUT /api/widgets/:id/users — set per-user grants (WOWN-01 lifecycle arm:
// creator | admin). Community freeze: grants are a write on the frozen
// surface → 402.
router.put("/:id/users", requireFeature("widget_enabled"), async (req: Request, res: Response) => {
  try {
    const access = await assertWidgetOwnerAccess(req.params.id as string, req.userId!, req.user);
    if (!access.ok) {
      if (access.reason === "not_found") {
        res.status(404).json({ error: "Widget not found" });
      } else {
        res.status(403).json({ error: "Access denied to this widget" });
      }
      return;
    }

    const parsed = widgetUsersSetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const widgetId = req.params.id as string;
    // Dedupe + drop the creator (owner ≠ widget user); unknown ids → 400
    // (mirror the org resolve-or-400 doctrine — a dangling grant must never
    // persist).
    const creatorId = access.widget.createdBy;
    const uniqueIds = [...new Set(parsed.data.userIds)].filter((id) => id !== creatorId);
    if (uniqueIds.length > 0) {
      const found = await prisma.user.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true },
      });
      const foundIds = new Set(found.map((u) => u.id));
      const unknown = uniqueIds.filter((id) => !foundIds.has(id));
      if (unknown.length > 0) {
        res.status(400).json({ error: "Unknown user in userIds", details: { userIds: unknown } });
        return;
      }
    }

    await prisma.$transaction([
      prisma.widgetUser.deleteMany({ where: { widgetId } }),
      ...(uniqueIds.length > 0
        ? [
            prisma.widgetUser.createMany({
              data: uniqueIds.map((userId) => ({
                widgetId,
                userId,
                grantedBy: req.userId!,
                organizationId: access.widget.organizationId ?? DEFAULT_ORG_ID,
              })),
            }),
          ]
        : []),
    ]);

    // Fresh grant set back (the UI list re-renders without a second fetch).
    const grants = await prisma.widgetUser.findMany({
      where: { widgetId },
      include: {
        user: { select: { id: true, username: true, firstName: true, lastName: true, avatar: true } },
      },
      orderBy: { grantedAt: "asc" },
    });
    logEvent("widget", widgetId, "widget.users.updated", req.userId!, {
      grantedCount: grants.length,
    }).catch(() => {});

    res.json(
      grants.map((g) => ({
        userId: g.user.id,
        username: g.user.username,
        firstName: g.user.firstName,
        lastName: g.user.lastName,
        avatar: g.user.avatar,
        grantedBy: g.grantedBy,
        grantedAt: g.grantedAt.toISOString(),
      })),
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error setting widget users", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/widgets/:id/leads -- list leads for a widget (admin only, ADM-04 per D-11)
router.get("/:id/leads", async (req: Request, res: Response) => {
  try {
    const widgetId = req.params.id as string;
    // Phase 212 (WIDGET-01): lead privacy — the resolver replaces the bare
    // admin gate this route inherited pre-212 (assertWidgetLeadAccess: org
    // admin OR owner/editor on a linked workspace OR the linked project's
    // owner). The 404 stays non-enumerating and byte-identical to the old body.
    const access = await assertWidgetLeadAccess(widgetId, req.userId!, req.user);
    if (!access.ok) {
      if (access.reason === "not_found") {
        res.status(404).json({ error: "Widget not found" });
      } else {
        res.status(403).json({ error: "Access denied to this widget" });
      }
      return;
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const [leads, total] = await Promise.all([
      prisma.widgetLead.findMany({
        where: { widgetId },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        select: {
          id: true,
          name: true,
          email: true,
          createdAt: true,
          sessionId: true,
          // 260917-qoh: the archived privacy-consent decision — surfaced in
          // the admin leads tab (the CSV export switches on it separately).
          privacyConsented: true,
        },
      }),
      prisma.widgetLead.count({ where: { widgetId } }),
    ]);

    res.json({ leads, total, page, limit });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error listing leads", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/widgets/:id/leads/export -- CSV export with date filter, column selection (ADM-04 per D-12/D-16)
// Phase 140: commodity flag `lead_export` removed — always-ON.
router.get("/:id/leads/export", async (req: Request, res: Response) => {
  try {
    const widgetId = req.params.id as string;
    // Phase 212 (WIDGET-01): the export rides the SAME resolver gate as the
    // list (SC-1 "visibili ED esportabili") — no export-only leak.
    const access = await assertWidgetLeadAccess(widgetId, req.userId!, req.user);
    if (!access.ok) {
      if (access.reason === "not_found") {
        res.status(404).json({ error: "Widget not found" });
      } else {
        res.status(403).json({ error: "Access denied to this widget" });
      }
      return;
    }

    // Parse query params
    const from = req.query.from ? new Date(req.query.from as string) : undefined;
    const to = req.query.to ? new Date(req.query.to as string) : undefined;
    const columnsParam = (req.query.columns as string) || "name,email,transcript,date";

    // Build date filter
    const where: Record<string, unknown> = { widgetId };
    const createdAt: Record<string, unknown> = {};
    if (from) createdAt.gte = from;
    if (to) createdAt.lte = to;
    if (Object.keys(createdAt).length > 0) where.createdAt = createdAt;

    const leads = await prisma.widgetLead.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 10000, // Max 10k rows per D-12
    });

    // Column selection
    const selectedColumns = columnsParam.split(",").map(c => c.trim());
    const fields = selectedColumns.map(col => {
      switch (col) {
        case "name":
          return { label: "Name", value: (row: Record<string, unknown>) => (row.name as string) || "" };
        case "email":
          return { label: "Email", value: "email" };
        case "transcript":
          return {
            label: "Transcript",
            value: (row: Record<string, unknown>) => {
              const transcript = row.transcript;
              if (typeof transcript === "string") return transcript.slice(0, 500);
              if (Array.isArray(transcript)) return JSON.stringify(transcript).slice(0, 500);
              return "";
            },
          };
        case "date":
          return { label: "Date", value: (row: Record<string, unknown>) => (row.createdAt as Date).toISOString() };
        // 260917-qoh: archived privacy consent — "yes"/"no" from the row
        // value (mirrors the transcript case's function-value shape).
        case "privacyConsent":
          return { label: "Privacy Consent", value: (row: Record<string, unknown>) => (row.privacyConsented ? "yes" : "no") };
        default:
          return { label: col, value: col };
      }
    });

    // Quick 260928 (T-212-09): the formula-injection chokepoint — every
    // string cell (including function-accessor values: name/transcript) is
    // neutralized when it STARTS with a spreadsheet-dangerous character
    // (= + - @ tab CR). Server-generated cells never do, so the escape is
    // zero-impact on legitimate data. json2csv's own quoting (commas,
    // quotes, newlines) is unchanged.
    const parser = new Parser({ fields, formatters: { string: csvFormulaSafeStringFormatter } });
    const csv = parser.parse(leads as unknown as Record<string, unknown>[]);

    const filename = `leads-${widgetId}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error exporting leads", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/widgets/:id/leads/:leadId -- view single lead with transcript (ADM-04 per D-11)
router.get("/:id/leads/:leadId", async (req: Request, res: Response) => {
  try {
    const widgetId = req.params.id as string;
    const leadId = req.params.leadId as string;

    // Phase 212 (WIDGET-01): the detail route gains the resolver gate it
    // lacked (pre-212 it relied on the router-level admin chain alone).
    const access = await assertWidgetLeadAccess(widgetId, req.userId!, req.user);
    if (!access.ok) {
      if (access.reason === "not_found") {
        res.status(404).json({ error: "Widget not found" });
      } else {
        res.status(403).json({ error: "Access denied to this widget" });
      }
      return;
    }
    const lead = await prisma.widgetLead.findFirst({
      where: { id: leadId, widgetId },
    });

    if (!lead) {
      res.status(404).json({ error: "Lead not found" });
      return;
    }

    res.json(lead);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[widgets] Error getting lead", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;