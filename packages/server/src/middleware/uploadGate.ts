// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 70 — D-02/D-03: single point of truth for the non-admin upload
 * toggle on the Documenti sportelli (`POST /api/uploads` and
 * `POST /api/documents/upload`).
 *
 * Semantics (D-03 OR-inclusive, fail-closed parse):
 *   admin?                              → allowed (bypasses the TOGGLE only)
 *   ALLOW_NON_ADMIN_UPLOAD === "true"   → globalAllowed = true
 *   workspace.allowMemberUploads        → per-workspace toggle
 *   allowed = globalAllowed || workspace.allowMemberUploads
 *
 * The helper does NOT write the HTTP response. The caller owns the WR-01
 * orphan-cleanup ordering: on `false`, the caller MUST call
 * `unlinkUploadIfPresent(req)` BEFORE `res.status(403).json(...)` (multer
 * has already written the file to DRAFTS_DIR/UPLOADS_DIR before the
 * handler ran).
 *
 * `getSetting("ALLOW_NON_ADMIN_UPLOAD")` reads the SystemConfig row fresh
 * on every call (no in-memory cache in `systemConfigService.getSetting`),
 * so the admin toggle flip via `PUT /api/system/settings` takes effect on
 * the very next request with no server restart (SC-4).
 *
 * Admin bypasses the TOGGLE only — workspace access is checked upstream by
 * the route's `assertWorkspaceAccess` (uploads.ts local helper / inline
 * documents.ts:288-302), which does NOT bypass admin (D-07 semantic
 * variation). This helper does NOT re-check workspace access.
 */
import type { Request } from "express";
import { Response, NextFunction } from "express";
import { getSetting } from "../services/systemConfigService";
import { isAdmin } from "../utils/auth";

/**
 * Returns `true` when the caller may proceed with the upload stage, `false`
 * when the caller must reject with 403. Does NOT write the response.
 *
 * IN-02 (Phase 70 review follow-up): the previous unused Response parameter
 * was removed — the caller owns the WR-01 cleanup ordering and the 403
 * write. Removing it enforces the contract at the type level (compilers
 * reject callers that pass `res`), rather than relying on the JSDoc alone.
 *
 * @param req Express request (used only to derive the default `admin` flag)
 * @param workspace workspace row with at least `allowMemberUploads`
 * @param admin explicit admin flag; defaults to `isAdmin(req.user)`
 */
export async function assertNonAdminUploadAllowed(
  req: Request,
  workspace: { allowMemberUploads: boolean },
  admin: boolean = isAdmin(req.user),
): Promise<boolean> {
  if (admin) return true;
  // D-03 fail-closed: any value other than the literal "true" denies.
  // "false", "", undefined, "yes", "1", "TRUE" → false (deny).
  const setting = await getSetting("ALLOW_NON_ADMIN_UPLOAD");
  const globalAllowed = setting.value === "true";
  return globalAllowed || workspace.allowMemberUploads;
}

// ============================================================
// Phase 208 v0.2 (POL-01 — the SaaS plugin's storage blocking consult):
// `requireStorageQuota` — the ONE additive consult gate at the upload
// chokepoint (routes/documents.ts POST /upload). Semantics (185/186
// consult-arm byte-parity — the core's frozen 402 body keys substitute
// the verdict's current/limit as-is):
//   org unresolvable (req.organizationId absent) → 404 fail-closed
//     (T-185-14/D-07 idiom verbatim: org ambiguity never fails-open)
//   NO enforcer registered (community-only build) → next() — ZERO
//     behavior change without the SaaS plugin (the snapshot table is
//     empty on community builds regardless)
//   transient snapshot-read failure → next() + warn (the byte-parity of
//     the core count-catch idiom — WR-03 posture; the NEXT rollup corrects)
//   snapshot row absent → current = 0 (under-limit by definition — pass)
//   verdict denied → 402 ({ error, feature: "storageGb", limit, current,
//     tier }) — the frozen keys, verdict values substituted
// BLOCK IS NON-DESTRUCTIVE (the plugin's own prohibition): the gate ONLY
// consults — the plugin's storage verdict owns the policy (the opt-in
// flag lives plugin-side, read fresh per verdict; flipping it needs no
// re-deploy of this file). The plugin's enforcer NEVER throws (a throw =
// the 500 arm — the catch below logs + 500s exactly like the core
// consult arm, an unreachable-in-practice plugin-fault reserve).
// ============================================================
import prisma from "../utils/prisma";
import { getQuotaEnforcer } from "./license";
import { getLicenseInfo } from "../services/licenseService";
import { logger } from "../utils/logger";

/**
 * Phase 208 v0.2 (POL-01): consult the SaaS plugin's QuotaEnforcer for the
 * storage dimension BEFORE the multer write is metered into tomorrow's
 * snapshot. Express middleware: passes through (next()) unless the verdict
 * denies (402) or the org is unresolvable (404 fail-closed).
 */
export async function requireStorageQuota(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  // (a) The org identity from the tenant-slot chain — fail-closed on
  // absence (the D-07 idiom byte-carried).
  const organizationId = req.organizationId;
  if (!organizationId) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  // (b) The LATEST storage snapshot (the plugin's daily truth source —
  // O(1); a community-only table reads as 0 = pass). Transient read
  // failures fail OPEN (the count-catch byte-parity with WR-03 posture).
  let current = 0;
  try {
    const snapshot = await prisma.usageSnapshot.findUnique({
      where: {
        organizationId_dimension: { organizationId, dimension: "storage" },
      },
      select: { value: true },
    });
    // BigInt → Number: GB-scale byte counts stay far below 2^53 — lossless
    // (the exact-string idiom is the LEDGER's law; the 402 body is the
    // count-shaped frozen object).
    current = snapshot ? Number(snapshot.value) : 0;
  } catch (err: unknown) {
    logger.warn("[storageQuota] snapshot read failed — allowing upload", {
      error: err instanceof Error ? err.message : String(err),
      organizationId,
    });
    next();
    return;
  }
  // (c) The consult: the plugin's resolver-fed verdict decides (flag
  // "storageGb", current = the snapshot bytes). NO enforcer → pass.
  const enforcer = getQuotaEnforcer();
  if (!enforcer) {
    next();
    return;
  }
  try {
    const verdict = await enforcer({ organizationId, flag: "storageGb", current });
    if (!verdict.allowed) {
      const limit = verdict.limit ?? current;
      res.status(402).json({
        error: `Storage limit reached. Your plan allows up to ${limit} bytes.`,
        feature: "storageGb",
        limit,
        current: verdict.current ?? current,
        tier: getLicenseInfo().tier,
      });
      return;
    }
  } catch (enforcerErr: unknown) {
    // Unreachable in practice (the plugin enforcer never throws — QUOTA-06);
    // the reserve arm byte-mirrors the consult-arm posture (WR-03).
    logger.error("[storageQuota] quota enforcer failed", {
      error: enforcerErr instanceof Error ? enforcerErr.message : String(enforcerErr),
      organizationId,
    });
    res.status(500).json({ error: "Quota check failed" });
    return;
  }
  next();
}