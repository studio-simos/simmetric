// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Request, Response, NextFunction } from "express";
import { isFeatureEnabled, getLicenseInfo, getFeatureLimit } from "../services/licenseService";
import type { FeatureFlag } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

/**
 * Phase 186 (SAAS-05, D-06) — the QuotaEnforcer single-slot registry.
 *
 * Module-level `null` by default (community builds — no SaaS plugin), set
 * by the SaaS plugin at boot via `ctx.registerQuotaEnforcer(fn)` which
 * forwards here (pluginLoaderCore.ts buildSaaSPluginContext — the ONE real
 * forward among the 5 v2 hooks, alias-imported as `addQuotaEnforcer` in the
 * core to avoid the Pitfall-3 recursive self-call).
 *
 * Same IoC shape as `setAuditLogDelegate` (eventLogService.ts:18-29) and
 * `setLimitOverride` (licenseService.ts): the consumer (`requireFeatureLimit`
 * below) reads the module-level var at request time. The `null` reset
 * supports Parte II reactive revocation (clearLimitOverrides-style).
 */
type QuotaEnforcerFn = (input: {
  organizationId: string;
  flag: string;
  current: number;
}) => Promise<{ allowed: boolean; current?: number; limit?: number }> | { allowed: boolean; current?: number; limit?: number };

let quotaEnforcer: QuotaEnforcerFn | null = null;

/** D-06 (186): register/clear the quota enforcer (single slot; null resets). */
export function setQuotaEnforcer(fn: QuotaEnforcerFn | null): void {
  quotaEnforcer = fn;
}

/**
 * Phase 208 v0.2 (POL-01 — the SaaS plugin's requireStorageQuota consult):
 * the read accessor for the SAME single-slot registry (read-only — the
 * register/clear contract above is unchanged). Exported beside the setter
 * so the storage gate consults the registered enforcer WITHOUT a second
 * registry (the ONE-source rule). Returns null on plugin-absent builds —
 * the gate's graceful pass-through arm.
 */
export function getQuotaEnforcer(): QuotaEnforcerFn | null {
  return quotaEnforcer;
}

/** Middleware that blocks the request if the feature flag is disabled */
export function requireFeature(flag: FeatureFlag) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (!isFeatureEnabled(flag)) {
      res.status(402).json({
        error: "This feature requires an Enterprise license",
        feature: flag,
        tier: getLicenseInfo().tier,
      });
      return;
    }
    next();
  };
}

/** Middleware that enforces numeric license limits (e.g. max_workspaces, max_projects, max_widgets) */
export function requireFeatureLimit(
  flag: FeatureFlag,
  model: "workspace" | "project" | "widget" | "synthesisRun" | "synthesis_run" | "backupDestination" | "skill",
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const limit = getFeatureLimit(flag);
    // Infinity means no limit (Enterprise) — UNLESS a SaaS quota enforcer is
    // registered. The SaaS plugin raises every numeric plan flag to Infinity
    // at boot (applyOperatorOverrides), so with an enforcer present the
    // org-scoped count and the enforcer consult below MUST still run — that
    // is the per-tenant gate. With NO enforcer registered the behaviour is
    // byte-identical to before: next() returns before the org guard and
    // before any count query (`setQuotaEnforcer(null)` restores it).
    // This is an additive behavioural widening inside the middleware only:
    // the 402 body keys {error, feature, limit, current, tier} and the tier
    // string are unchanged, and there is no contract change (no shared edit,
    // no apiVersion bump).
    if (limit === Infinity && !quotaEnforcer) {
      next();
      return;
    }

    // Phase 185 (SAAS-04c, D-07): the org comes ONLY from req.organizationId
    // (tenantContext-resolved upstream in the chain — membership-derived,
    // never client input, T-185-14). Unresolvable org → 404 fail-closed
    // BEFORE the try block: org ambiguity must never fail-open (D-07) and
    // must never count globally (T-185-13 global-count leak). The
    // catch { next() } arm below stays ONLY for transient count-query
    // failures.
    const organizationId = req.organizationId;
    if (!organizationId) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    // Phase 186 (SAAS-05, D-06): `count` is hoisted OUT of the try so the
    // transient catch below covers ONLY the count query. The core 402 arm
    // and the enforcer consult run AFTER the try/catch — an enforcer throw
    // can never fall into the transient-catch fail-open `next()` arm.
    let count: number;
    try {
      switch (model) {
        case "workspace":
          // Phase 189 (D-04, WSIS-01 license half): personal workspaces
          // (project.isPersonal = true) NEVER consume shared-workspace quota
          // — the count-filter mechanism (research-recommended, smaller diff).
          // Name is never consulted (D-02 flag-based identity).
          count = await prisma.workspace.count({ where: { organizationId, deletedAt: null, project: { isPersonal: false } } });
          break;
        case "project":
          // 189-REVIEW WR-04: personal projects (isPersonal = true) are
          // exempt from the shared quota — the SAME semantics the workspace
          // arm above applies (D-04/D-21: onboarding provisioning never
          // consumes another user's headroom). Without the filter, other
          // users' personal projects 402'd a generic project create at the
          // shared limit.
          count = await prisma.project.count({ where: { organizationId, deletedAt: null, isPersonal: false } });
          break;
        case "synthesisRun":
        case "synthesis_run":
          // NO deletedAt filter — SynthesisRun has no deletedAt column
          // (schema.prisma — Pitfall 4); adding one would be an
          // out-of-scope schema change. Org filter is the only fix.
          count = await prisma.synthesisRun.count({ where: { organizationId } });
          break;
        case "backupDestination":
          count = await prisma.backupDestination.count({ where: { organizationId, deletedAt: null } });
          break;
        // Phase 190 (SKIL-05 D-17/D-18): org-scoped count-at-provision of
        // CUSTOM skills only (never builtin/MCP catalog rows); deletedAt
        // null per the soft-delete norm — tombstones free the slug AND the
        // quota headroom.
        case "skill":
          count = await prisma.agentSkill.count({ where: { organizationId, deletedAt: null, type: "custom" } });
          break;
        default:
          count = await prisma.widget.count({ where: { organizationId, deletedAt: null } });
          break;
      }
    } catch (err: unknown) {
      // If the count query fails, don't block the request (transient DB
      // errors only — org-unresolvable is handled fail-closed above).
      // WR-03 (185-05): the swallowed error is now logged with the flag —
      // a SUSTAINED count failure silently disabling every gate must leave a
      // server-side signal. ACCEPT-AS-DEBT (185-05 deferred dispositions):
      // a fail-closed arm after N consecutive failures (circuit breaker) is
      // deliberately deferred — the D-07 org guard above already covers the
      // ambiguity class; the breaker needs an operational failure-count
      // policy that belongs with Parte II observability.
      logger.warn("[license] count query failed — allowing request", {
        error: err instanceof Error ? err.message : String(err),
        flag,
      });
      next();
      return;
    }

    // Core 402 arm — FIRST and unskippable for a FINITE limit (Pitfall 4):
    // the enforcer is consulted only when the core count passes, so a plugin
    // enforcer can never widen a core deny (T-186-04). The SaaS plugin raises
    // every numeric plan flag to Infinity, so the core's own deny applies
    // only when the limit is finite (`limit !== Infinity`); with an Infinity
    // limit the enforcer verdict below is the deny. The 402 body keys
    // {error, feature, limit, current, tier} and the tier string are
    // unchanged by this condition — no contract change, no apiVersion bump.
    if (limit !== Infinity && count >= limit) {
      res.status(402).json({
        error: `${model} limit reached. Your plan allows up to ${limit} ${model}s.`,
        feature: flag,
        limit,
        current: count,
        tier: getLicenseInfo().tier,
      });
      return;
    }

    // Phase 186 (SAAS-05, D-06): core pass → the registered QuotaEnforcer
    // decides (its verdict supplies custom current/limit for the 402 body —
    // keys stay byte-identical to the frozen 185 D-06 shape). No enforcer →
    // byte-identical 185 behavior (SC-4). The arm sits AFTER the try/catch
    // so an enforcer throw can NEVER fall into the transient-catch fail-open
    // `next()` (Pitfall 5): it responds 500 and returns, with org/flag
    // context logged (WR-03 posture).
    if (quotaEnforcer) {
      try {
        const verdict = await quotaEnforcer({ organizationId, flag, current: count });
        if (!verdict.allowed) {
          res.status(402).json({
            error: `${model} limit reached. Your plan allows up to ${verdict.limit ?? limit} ${model}s.`,
            feature: flag,
            limit: verdict.limit ?? limit,
            current: verdict.current ?? count,
            tier: getLicenseInfo().tier,
          });
          return;
        }
      } catch (enforcerErr: unknown) {
        logger.error("[license] quota enforcer failed", {
          error: enforcerErr instanceof Error ? enforcerErr.message : String(enforcerErr),
          organizationId,
          flag,
        });
        res.status(500).json({ error: "Quota check failed" });
        return;
      }
    }
    next();
  };
}