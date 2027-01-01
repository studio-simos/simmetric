// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 207 (CLOUD-06, D-09): quota reset + usage read routes.
// Chain order auth → tenant → permission (roles.ts:21-28 idiom). Gated on
// requirePermission("agency:users:manage") — admins auto-gain it via the
// PERMISSION_NAMES spread; agencies hold it via the 206 delegation lattice.
// Per D-09: reset = admin (any target) OR sponsor-of-target; a sponsor
// touching an unrelated user resolves to 404, never 403 (206 D-04 idiom).
// Storage is NEVER resettable (D-12) — the schema admits only kind "cost".
// Config editing (quota columns/presets) is admin-only and lives on the
// users/system-config routes (Plan 04 wires the UI; D-09).
// 2026-10-23 agency-self-read fix: the GET /:userId READ arm admits
// target === actor (Phase 220 Users-page scope lists SELF + sub-users,
// so an agency clicking its own row previously hit the D-04 404 fail-closed
// instead of its own balance — the self arm /me exists but that page uses
// the :id arm). READ arm only: the /:userId/reset arm keeps admin/sponsor
// semantics (a non-admin may NEVER reset its own quota — economics gate).
// Self is also the D-04 spirit: reading your own quota is no existence leak.

import { Router, Request, Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission, requireAdmin } from "../middleware/rbac";
import { isAdmin } from "../utils/auth";
import { manualResetSchema, updateQuotaInputSchema } from "@simmetric-chat/shared";
// Phase 207 -> 216 (COST-01/02, D-09): the TOKEN gate is retired (decisione
// owner); the quota contract is the €-cost engine (chain auth -> tenant ->
// permission, 207 idiom). Storage arms untouched (207 D-12/D-13/D-14).
import {
  QuotaError,
  windowStart,
  getStorageUsage,
  resolveStorageQuota,
  resolveTokenQuota,
} from "../services/quotaService";
import {
  resolveCostQuota,
  getCostUsageCents,
  buildCostBalance,
  buildTokensBalance,
  getCostTierCatalog,
  resetCostQuota,
} from "../services/costQuotaService";
import { getVisibilityScope } from "../services/visibilityScopeService";
import { assertSectionModify } from "../services/visibilityService"; // Phase 219 (SETP-02) section-modify gate — the team arm of the sponsor quota
// The typed 501 arms are
// licence-aware. `hasCostEnforcementProvider()` is NOT the predicate — at this
// SHA it returns `true` under a commercial licence with no provider, so the
// arm would never fire; the posture read is the correct signal.
import {
  isCostEnforcementExpected,
  getCostEnforcementPosture,
} from "../services/costEnforcementSeam";
import { logEvent } from "../services/eventLogService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

const router = Router();

router.use(authMiddleware);
router.use(tenantContextMiddleware);

const RESET_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The typed 501 gate for the two
 * POLICY WRITES. Licence-correct for all four postures:
 *   - Community (no commercial licence): documented no-op, never a 501;
 *   - any provider object present: the seam resolves the write normally;
 *   - commercial + no provider: 501 `plugin_required` BEFORE any body/target
 *     validation (authorization is never bypassed — this runs inside the
 *     handler's `try`, after `requirePermission`).
 *
 * `GET /tiers` deliberately has NO arm: the delegated catalog degrades to `{}`
 * and the route answers `200 { tiers: [] }`, keeping a read-only dashboard
 * usable without a provider.
 */
function costEnforcementRequired(res: Response): boolean {
  if (!isCostEnforcementExpected()) return false;
  if (getCostEnforcementPosture().providerPresent) return false;
  res.status(501).json({
    error: "Cost enforcement is provided by the plugin",
    code: "plugin_required",
  });
  return true;
}

/**
 * D-09 gate helper: admin resets ANY target; a non-admin acts ONLY on users
 * they sponsor (UserSponsorship AND-merge scoped to the actor — 206 D-04);
 * a scope miss resolves to 404 fail-closed. Returns null when the target is
 * out of scope (route maps to 404).
 */
async function resolveManageableTarget(actorId: string, actorIsAdmin: boolean, targetId: string) {
  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, disabledAt: true, resetAnchorDate: true },
  });
  if (!target) return null;
  if (actorIsAdmin) return target;
  const sponsorship = await prisma.userSponsorship.findFirst({
    where: { sponsorId: actorId, subUserId: targetId, deletedAt: null },
  });
  return sponsorship ? target : null;
}

/** Next recurring-reset boundary for the viewer display (null = none). */
function computeNextResetAt(resetAnchorDate: Date | null, now: Date): string | null {
  if (!resetAnchorDate) return null;
  const start = new Date(resetAnchorDate);
  const elapsed = now.getTime() - start.getTime();
  if (elapsed < 0) return null;
  const k = Math.floor(elapsed / RESET_PERIOD_MS);
  return new Date(start.getTime() + (k + 1) * RESET_PERIOD_MS).toISOString();
}

/**
 * @openapi
 * /api/quota/{userId}/reset:
 *   post:
 *     tags: [Quota]
 *     summary: Manual cost-quota reset (admin or sponsor-of-target; COST-05)
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [kind]
 *             properties:
 *               kind: { type: string, enum: [cost] }
 *     responses:
 *       200: anchor written; usage history untouched (D-02)
 *       400: storage or non-cost reset attempt (D-12) or malformed body
 *       404: target user not found OR out of sponsor scope (D-04 404 idiom)
 */
router.post("/:userId/reset", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    // The typed 501 precedes ANY body/target validation.
    if (costEnforcementRequired(res)) return;
    const parsedBody = manualResetSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      // D-12: storage (or any non-cost kind) is never manually resettable.
      res.status(400).json({
        error: "Only the cost quota is resettable — storage is a cap, not a rolling allowance",
        details: parsedBody.error.flatten().fieldErrors,
      });
      return;
    }
    const targetId = req.params.userId as string;
    if (!/^[0-9a-fA-F-]{36}$/.test(targetId)) {
      res.status(400).json({ error: "Invalid userId" });
      return;
    }
    const actorIsAdmin = isAdmin(req.user);
    const target = await resolveManageableTarget(req.userId!, actorIsAdmin, targetId);
    if (!target) {
      // Cross-sponsor / unknown target → 404 fail-closed (206 D-04/SC-1).
      res.status(404).json({ error: "User not found" });
      return;
    }
    // Phase 216 (D-10/COST-05): reset = anchor kind "cost" + balance rebuild
    // (the ledger truth is NEVER touched — 207 D-02 verbatim).
    const result = await resetCostQuota(targetId, "manual");
    await logEvent("quota", targetId, "quota.cost_reset", req.userId!, {
      triggeredBy: "manual",
      actorIsAdmin,
    });
    res.status(200).json({
      ok: true,
      kind: "cost",
      at: result.at.toISOString(),
      windowStart: (await windowStart(targetId, "cost")).toISOString(),
    });
  } catch (err: unknown) {
    if (err instanceof QuotaError) {
      res.status(err.status).json(err.payload);
      return;
    }
    logger.error("[quota] Reset failed:", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Quota reset failed" });
  }
});

/**
 * Shared read builder — GET and the admin PUT both return the same payload
 * (tokens + storage blocks).
 */
async function buildQuotaRead(targetId: string, resetAnchorDate: Date | null) {
  // Phase 216 (D-09): the limit is € — the cost block is PRIMARY; the token
  // block renders inert (legacy shape kept until the 216-03 UI swap).
  // quick QT-3: the cost resolution's source may be "tier" — the read
  // surface carries the tier name for the UI preselect (separate user read:
  // the COST-03 resolution already keyed it).
  const costResolution = await resolveCostQuota(targetId);
  const quotaUser = await prisma.user.findUnique({ where: { id: targetId }, select: { costQuotaTier: true } });
  const costUsage = await getCostUsageCents(targetId);
  // (the DEAD nextResetAt const removed during the reopen-hydration fix — the
  // inline compute inside the cost block is the ONE used)
  const storageResolution = await resolveStorageQuota(targetId);
  const storageUsage = await getStorageUsage(targetId);
  // quick QT-4 (20261006-token-wall): the TOKEN-wall read block — the
  // resolution chain (unlimited flag > per-user override > preset) + the
  // reconciled balance (usage + pending holds in the window).
  const tokenBalance = await buildTokensBalance(targetId).catch(() => ({ limitTokens: null, spentTokens: 0, holdsTokens: 0 }));
  const tokenSource = (await resolveTokenQuota(targetId)).source;
  return {
    userId: targetId,
    // quick reopen-hydration fix: the stored anchor rode read-side params
    // only (nextResetAt derivation) — the dialog could never preselect it
    // and cleared it on every re-save (the full-body write). Expose it.
    resetAnchorDate: resetAnchorDate?.toISOString() ?? null,
    tokens: {
      limit: tokenBalance.limitTokens,
      used: tokenBalance.spentTokens,
      source: tokenSource,
    },
    cost: {
      limitCents: costResolution.limitCents,
      limitEur: costResolution.limitCents != null ? costResolution.limitCents / 100 : null,
      usedCents: costUsage.usedCents,
      source: costResolution.source,
      nextResetAt: costResolution.limitCents != null && resetAnchorDate ? computeNextResetAt(resetAnchorDate, new Date()) : null,
      tier: quotaUser?.costQuotaTier ?? null,
    },
    storage: {
      limitGb: storageResolution.limit,
      usedBytes: storageUsage.totalBytes,
      source: storageResolution.source,
    },
  };
}

/**
 * @openapi
 * /api/quota/{userId}:
 *   put:
 *     tags: [Quota]
 *     summary: Admin per-user quota column write (D-07/D-09 admin-only)
 *     responses:
 *       200: updated quota read
 *       400: malformed body (updateQuotaInputSchema)
 *       404: unknown target
 */
/**
 * @openapi
 * /api/quota/rollup:
 *   get:
 *     tags: [Quota]
 *     summary: Subtree/agency ROLLUP (COST-04) — scoped EXCLUSIVELY by the
 *       213 visibilityScopeService (admin null-scope -> whole org; simple
 *       user -> self-only). The scope set is the ONLY iteration source.
 *     responses:
 *       200: { users: [...], totalUsedCents }
 */
router.get("/rollup", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    // Quick 261020-vx9: the where-table's window rides ?since=<days> (7/30/90/365;
    // 30 = backward-compatible default; an invalid value falls to 30).
    const sinceDays = [7, 30, 90, 365].includes(Number(req.query.since)) ? Number(req.query.since) : 30;

    // 213 D-04/D-06 verbatim: the scope set bounds the loop (no org fallback
    // for non-admins — the set IS the scoping).
    const scope = await getVisibilityScope(req.userId!, req.user);
    const visibleUsers = await prisma.user.findMany({
      where: {
        ...(scope.visibleUserIds === null ? {} : { id: { in: scope.visibleUserIds } }),
        // Audit fix: admin null-scope means the WHOLE ORG, not every org's
        // users — User is a global identity table, so pin the live membership
        // to the caller's organization.
        organizationMemberships: {
          some: { organizationId: req.organizationId!, deletedAt: null },
        },
      },
      select: { id: true, username: true },
    });
    const now = new Date();
    const rows: Record<string, unknown>[] = [];
    let totalUsedCents = 0;
    for (const u of visibleUsers) {
      const resolution = await resolveCostQuota(u.id);
      const usage = await getCostUsageCents(u.id);
      // Quick 261020-vx9: the GUADAGNO columns — the same row set the wall
      // counts (the user's OWN wall window), valued client-billed:
      // charged = SUM(COALESCE(billed, original)), earnings = charged −
      // original (the rows without a stamp contribute zero earnings by
      // construction — gou D-3). The wall's usedCents stays original-based (D-4).
      const userWindow = await windowStart(u.id, "cost");
      const bills = await prisma.$queryRawUnsafe<Array<{ charged: string | null; original: string | null }>>(
        `SELECT SUM(COALESCE("billedCost", "totalCost")) AS charged, SUM("totalCost") AS original
           FROM workspace_token_usage
          WHERE "userId" = $1::text AND "organizationId" = $2::text AND "createdAt" >= $3`,
        u.id,
        req.organizationId ?? null,
        userWindow,
      );
      const chargedCents = Number(bills[0]?.charged ?? 0);
      const originalCents = Number(bills[0]?.original ?? 0);
      const earningsCents = Math.round((chargedCents - originalCents) * 1e6) / 1e6;
      const anchor = (await prisma.user.findUnique({ where: { id: u.id }, select: { resetAnchorDate: true } }))
        ?.resetAnchorDate ?? null;
      const row = {
        userId: u.id,
        username: u.username,
        usedCents: usage.usedCents,
        holdsCents: usage.holdsCents,
        limitCents: resolution.limitCents,
        limitEur: resolution.limitCents != null ? resolution.limitCents / 100 : null,
        source: resolution.source,
        nextResetAt:
          resolution.limitCents != null && anchor ? computeNextResetAt(anchor, now) : null,
        // Quick 261020-vx9: the charged/earnings columns (the wall's window).
        chargedCents: Math.round(chargedCents * 100),
        originalCents: Math.round(originalCents * 100),
        earningsCents: Math.round(earningsCents * 100),
      };
      rows.push(row);
      totalUsedCents += usage.usedCents;
    }

    // Quick 261020-z1f: the "where did they spend" breakdown — per user ×
    // workspace × currency. Quick 261020-vx9: the window rides ?since (7/30/90/
    // 365 — default 30). Charged amounts (COALESCE(billed, original) — the gou
    // D-3 rule) + the original sum (the EARNINGS = charged − original per
    // group). Raw SQL because the COALESCE is per-ROW (two groupBy sums would
    // miscount mixed groups); the org + the visibility user set are injected
    // as PARAMETERS (raw bypasses the tenant extension by design).
    let byWorkspace: Array<{ userId: string; username: string; workspaceId: string; workspaceName: string; currency: string; spent: number }> = [];
    if (visibleUsers.length > 0) {
      const sinceWindow = new Date(now.getTime() - sinceDays * 24 * 60 * 60 * 1000);
      const userIds = visibleUsers.map((u) => u.id);
      const placeholders = userIds.map((_, i) => `$${i + 3}::text`).join(",");
      const raw = await prisma.$queryRawUnsafe<Array<{ userId: string; workspaceId: string; currency: string | null; charged: string | null; original: string | null }>>(
        `SELECT "userId", "workspaceId", "currency", SUM(COALESCE("billedCost", "totalCost")) AS charged, SUM("totalCost") AS original
           FROM workspace_token_usage
          WHERE "createdAt" >= $1 AND "organizationId" = $2
            AND "userId" IN (${placeholders}) -- visibility-bound (the scope set above)
          GROUP BY "userId", "workspaceId", "currency"`,
        sinceWindow,
        req.organizationId ?? null,
        ...userIds,
      );
      const workspaceIds = [...new Set(raw.map((r) => r.workspaceId))];
      const wsNames = await prisma.workspace.findMany({
        where: { id: { in: workspaceIds }, deletedAt: null },
        select: { id: true, name: true },
      });
      const nameById = new Map(wsNames.map((w) => [w.id, w.name]));
      const usersById = new Map(visibleUsers.map((u) => [u.id, u.username]));
      byWorkspace = raw
        .filter((r) => Number(r.original) > 0 || Number(r.charged) > 0)
        .map((r) => ({
          userId: r.userId,
          username: usersById.get(r.userId) ?? `#${r.userId.slice(0, 8)}`,
          workspaceId: r.workspaceId,
          workspaceName: nameById.get(r.workspaceId) ?? `#${r.workspaceId.slice(0, 8)}`,
          currency: r.currency ?? "EUR",
          // Quick 261020-vx9: charged + original → EARNINGS per row (per-row
          // billed semantics stay per-row via the COALESCE; earnings =
          // charged − original per group).
          spent: Math.round(Number(r.charged ?? 0) * 1e6) / 1e6,
          original: Math.round(Number(r.original ?? 0) * 1e6) / 1e6,
          earnings: Math.round((Number(r.charged ?? 0) - Number(r.original ?? 0)) * 1e6) / 1e6,
        }))
        .sort((a, b) => b.spent - a.spent);
    }
    res.status(200).json({ users: rows, totalUsedCents, byWorkspace });
  } catch (err: unknown) {
    if (err instanceof QuotaError) {
      res.status(err.status).json(err.payload);
      return;
    }
    logger.error("[quota] Rollup failed", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Quota rollup failed" });
  }
});
/**
 * @openapi
 * /api/quota/me:
 *   get:
 *     tags: [Quota]
 *     summary: SELF consumption/limit read (COST-04 — no permission gate; the
 *       user always sees their own budget; the target is req.userId strictly).
 *     responses:
 *       200: { cost: {limitCents, limitEur, usedCents, source, nextResetAt}, storage }
 */
/**
 * @openapi
 * /api/quota/tiers:
 *   get:
 *     tags: [Quota]
 *     summary: the named-plan catalog (quick QT-3, admin-only — the quota
 *       dialog's tier selector consumes it; the tiers are authored in the
 *       system settings QUOTA_COST_TIERS).
 *     responses:
 *       200: { tiers: [{ name, limitEur }] }
 */
router.get("/tiers", requireAdmin, async (req: Request, res: Response) => {
  try {
    const catalog = await getCostTierCatalog();
    const tiers = Object.entries(catalog)
      .map(([name, cents]) => ({ name, limitEur: cents / 100 }))
      .sort((a, b) => a.limitEur - b.limitEur || a.name.localeCompare(b.name));
    res.status(200).json({ tiers });
  } catch (err: unknown) {
    logger.error("[quota] Tier read failed", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Quota read failed" });
  }
});

router.get("/me", async (req: Request, res: Response) => {
  try {
    // The target is the CALLER — any supplied id is ignored (self-scoped).
    const self = await prisma.user.findUnique({
      where: { id: req.userId! },
      select: { resetAnchorDate: true },
    });
    res.status(200).json(await buildQuotaRead(req.userId!, self?.resetAnchorDate ?? null));
  } catch (err: unknown) {
    logger.error("[quota] Self-read failed", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Quota read failed" });
  }
});
router.put(
  "/:userId",
  requirePermission("agency:users:manage"),
  async (req: Request, res: Response) => {
  try {
    // WR-04 / 266 advisory: the cost-enforcement 501 is KEY-SCOPED. The
    // cost/token/anchor writes are provider-owned and gate BEFORE ANY
    // body/target validation (commercial-with-no-provider posture). A
    // storage-only write is a commercial SPONSOR operation and must reach the
    // normal path — the cost 501 must never block it by accident.
    const bodyKeys = Object.keys((req.body ?? {}) as Record<string, unknown>);
    const ADMIN_ONLY_KEYS = [
      "tokenQuotaLimit",
      "tokenQuotaUnlimited",
      "costQuotaLimitCents",
      "costQuotaLimitEur",
      "costQuotaUnlimited",
      "resetAnchorDate",
      // quick QT-3 (20261006-quota-tiers): the named-plan assignment is an
      // ADMIN-only write like the raw cents (the plan catalog is the admin's
      // to author; a bounded sponsor's sub plan stays ≤ the sponsor's — the
      // sponsor inherits DOWN only, per the plan-at-birth idiom).
      "costQuotaTier",
    ];
    if (bodyKeys.some((key) => ADMIN_ONLY_KEYS.includes(key))) {
      // Pre-validation for every cost/token/anchor key — authorization is
      // never bypassed (this runs inside the handler's `try`, after
      // `requirePermission`).
      if (costEnforcementRequired(res)) return;
    }
    const targetId = req.params.userId as string;
    if (!/^[0-9a-fA-F-]{36}$/.test(targetId)) {
      res.status(400).json({ error: "Invalid userId" });
      return;
    }
    const admin = isAdmin(req.user);

    // ── users-badge storage gap-close (2026-10-06, GAP-2) — the SPONSOR arm ──
    // A non-admin agency:users:manage holder (plus the 219 team section-modify
    // gate, applied in-handler — the admin is the terminal bypass and the
    // middleware form would drag the visibility graph into every consumer of
    // the ADMIN arm) may set the STORAGE quota of its OWN sponsored sub-users,
    // bounded ≤ its own effective storage limit (the validateGrantSet subset
    // philosophy: no one exceeds their mentor). Cost/token/anchor writes stay
    // ADMIN-ONLY (key-presence gated: a body without the cost keys cannot
    // touch the cost columns — accidental clearing is impossible).

    const parsed = updateQuotaInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid quota config", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const target = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true, resetAnchorDate: true } });
    if (!target) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    let sponsorOnly = false;
    if (!admin) {
      // The admin-only quota fields never pass a sponsor hand (body-shape
      // check FIRST — before the section-gate resolver).
      const adminOnly = bodyKeys.filter((k) => ADMIN_ONLY_KEYS.includes(k));
      if (adminOnly.length > 0) {
        res.status(403).json({ error: "Admin-only quota fields", fields: adminOnly });
        return;
      }

      // Section-modify gate (Phase 219 SETP-02, the team section) — in-handler.
      let sectionAllowed = false;
      await assertSectionModify("team")(req, res, () => { sectionAllowed = true; });
      if (!sectionAllowed) return; // the middleware already answered 403

      // Ownership: the sponsor scope — a foreign/unrelated id is the
      // non-enumerating 404 (206 D-04 idiom).
      const ownership = await prisma.userSponsorship.findFirst({
        where: { subUserId: targetId, sponsorId: req.userId!, deletedAt: null },
      });
      if (!ownership) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      sponsorOnly = true;

      // Subset rule: the sub's storage cap never exceeds the SPONSOR's own
      // effective limit (preset included); 'unlimited' only when the sponsor
      // itself is unlimited (limit == null — unset/unlimited both resolve
      // null; a bounded sponsor can never delegate infinity).
      const sponsorRes = await resolveStorageQuota(req.userId!);
      if (sponsorRes.limit != null) {
        if (parsed.data.storageQuotaUnlimited === true) {
          res.status(403).json({ error: "Sub-user storage quota cannot exceed your own limit", limit: sponsorRes.limit });
          return;
        }
        // A clearing (null GB) would drop the sub to the INSTALL preset —
        // which may exceed the bounded sponsor's own limit: a bounded sponsor
        // must set an EXPLICIT cap (the preset-override removal is the
        // admin's lever).
        if (parsed.data.storageQuotaGb == null) {
          res.status(403).json({ error: "A bounded sponsor must set an explicit storage cap", limit: sponsorRes.limit });
          return;
        }
        if (Number(parsed.data.storageQuotaGb) > sponsorRes.limit) {
          res.status(403).json({ error: "Sub-user storage quota cannot exceed your own limit", limit: sponsorRes.limit });
          return;
        }
      }
    }

    // Presence-aware write arms (the admin dialog always sends the FULL body —
    // byte-identical; a storage-only payload never touches the cost columns).
    const data: Record<string, unknown> = {};
    if ("costQuotaTier" in (req.body ?? {})) {
      // quick QT-3 (20261006-quota-tiers): the NAMED PLAN assignment — the
      // tier must exist in the QUOTA_COST_TIERS catalog (400 unknown — the
      // catalog is admin-authored, so unknown = user error in the request);
      // null = clear it. MUTUALLY EXCLUSIVE with the raw-cents arm: assigning
      // the tier clears the stored cents (the two resolve arms can never
      // fight); the schema refine already split them in-body.
      const tier = parsed.data.costQuotaTier ?? null;
      if (tier != null) {
        const catalog = await getCostTierCatalog();
        if (!(tier in catalog)) {
          res.status(400).json({ error: "Unknown tier", tier });
          return;
        }
        data.costQuotaTier = tier;
        data.costQuotaLimitCents = null;
        data.costQuotaUnlimited = false;
      } else {
        data.costQuotaTier = null;
      }
    }
    if ("costQuotaLimitEur" in (req.body ?? {}) || "costQuotaLimitCents" in (req.body ?? {}) || "costQuotaUnlimited" in (req.body ?? {})) {
      // Phase 216 (COST-01/02, D-08/D-09): the € limit — the wire accepts the
      // € decimal (costQuotaLimitEur) OR integer cents; the conversion lives
      // HERE (the client never authors cents). QT-3: a raw assignment ALSO
      // clears the tier (the tier→custom switch is one body).
      const limitCents =
        parsed.data.costQuotaLimitCents != null
          ? parsed.data.costQuotaLimitCents
          : parsed.data.costQuotaLimitEur != null
            ? Math.round(parsed.data.costQuotaLimitEur * 100)
            : null;
      data.costQuotaLimitCents = limitCents;
      data.costQuotaUnlimited = parsed.data.costQuotaUnlimited ?? false;
      if (data.costQuotaLimitCents != null || data.costQuotaUnlimited === true) {
        data.costQuotaTier = null;
      }
    }
    if ("storageQuotaGb" in (req.body ?? {}) || "storageQuotaUnlimited" in (req.body ?? {})) {
      data.storageQuotaGb = parsed.data.storageQuotaGb ?? null;
      data.storageQuotaUnlimited = parsed.data.storageQuotaUnlimited ?? false;
    }
    if ("resetAnchorDate" in (req.body ?? {})) {
      data.resetAnchorDate = parsed.data.resetAnchorDate ? new Date(parsed.data.resetAnchorDate) : null;
    }
    // quick QT-4 (20261006-token-wall): the TOKEN-COUNT wall's per-user arms
    // (admin-only keys — already in ADMIN_ONLY_KEYS; the wall is otherwise
    // gated by the QUOTA_TOKEN_DEFAULT preset).
    if ("tokenQuotaLimit" in (req.body ?? {}) || "tokenQuotaUnlimited" in (req.body ?? {})) {
      data.tokenQuotaLimit = parsed.data.tokenQuotaLimit ?? null;
      data.tokenQuotaUnlimited = parsed.data.tokenQuotaUnlimited ?? false;
    }
    if (Object.keys(data).length === 0) {
      res.status(400).json({ error: "No quota fields present" });
      return;
    }
    await prisma.user.update({
      where: { id: targetId },
      data,
    });
    // Sync the meter row (limit refresh + derived-truth rebuild — admin
    // edits apply on the NEXT gate).
    await buildCostBalance(targetId).catch(() => undefined);
    // quick QT-4: the token-wall balance reconciles too (limit refresh from
    // the resolve chain — the token wall applies on the NEXT gate).
    await buildTokensBalance(targetId).catch(() => undefined);
    await logEvent("quota", targetId, "quota.config_updated", req.userId!, { actorIsAdmin: admin, sponsorArm: sponsorOnly });
    res.status(200).json(await buildQuotaRead(targetId, target.resetAnchorDate));
  } catch (err: unknown) {
    if (err instanceof QuotaError) {
      res.status(err.status).json(err.payload);
      return;
    }
    logger.error("[quota] Config write failed", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Quota config write failed" });
  }
});

/**
 * @openapi
 * /api/quota/{userId}:
 *   get:
 *     tags: [Quota]
 *     summary: Quota usage read — admin UI (Plan 207-04) + Phase 209 consume this
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: 'target in scope (admin, sponsor-of-target, or SELF) — { tokens, storage }'
 *       404: unknown target or out of sponsor scope
 */
router.get("/:userId", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    const targetId = req.params.userId as string;
    if (!/^[0-9a-fA-F-]{36}$/.test(targetId)) {
      res.status(400).json({ error: "Invalid userId" });
      return;
    }
    const actorIsAdmin = isAdmin(req.user);
    // 2026-10-23 agency-self-read fix: the Phase 220 Users-page scope is
    // "self + sub-users", so a non-admin agency selecting its OWN row hits
    // this arm with its own id. Admit self on the READ arm only (the reset
    // arm keeps D-09 semantics: sponsor-only, never self) — reading one's
    // own balance is no existence leak (D-04 spirit) and mirrors the /me arm.
    const target =
      targetId === req.userId
        ? await prisma.user.findUnique({
            where: { id: targetId },
            select: { id: true, disabledAt: true, resetAnchorDate: true },
          })
        : await resolveManageableTarget(req.userId!, actorIsAdmin, targetId);
    if (!target) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.status(200).json(await buildQuotaRead(targetId, target.resetAnchorDate));
  } catch (err: unknown) {
    if (err instanceof QuotaError) {
      res.status(err.status).json(err.payload);
      return;
    }
    logger.error("[quota] Usage read failed", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Quota read failed" });
  }
});

export default router;
