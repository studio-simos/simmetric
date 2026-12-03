// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import { getEnv, ENV_PATH } from "../config/env";
import {
  verifyLicenseKey,
  getLicenseInfo,
  LICENSE_PUBLIC_KEY,
  rebuildLicenseFromEnv,
} from "../services/licenseService";
import {
  resolveInstanceLicenseFromDB,
  getInstanceLicenseStatus,
  verifyInstanceLicenseKey,
} from "../services/pluginLicenseService";
import { encrypt } from "../services/encryptionService";
import {
  upsertSystemConfigRow,
  invalidateGlobalConfigCache,
} from "../services/systemConfigService";
import { logEvent } from "../services/eventLogService";
import { markLicenseChanged } from "../services/licenseConvergence";
import { logger } from "../utils/logger";
import { sendInternalServerError } from "../utils/httpError";
import prisma from "../utils/prisma";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import { setInstanceLicenseSchema } from "@simmetric-chat/shared";

const router = Router();

// GET /api/license/info — returns current license state for frontend
router.get("/info", (_req: Request, res: Response) => {
  const info = getLicenseInfo();
  res.json(info);
});

/**
 * LIC-02 (D-01): local redaction helper — the mechanical guarantee behind the
 * canary-absence test. Stringifies the response body and replaces every
 * occurrence of the configured LICENSE_KEY with the literal "[REDACTED]" so a
 * secret substring can never leak into the JSON response. Route-local per
 * D-01 discretion (do NOT lift to a shared util).
 */
function redactSecret(body: unknown): unknown {
  const env = getEnv();
  const secrets: string[] = [];
  if (typeof env.LICENSE_KEY === "string" && env.LICENSE_KEY.length > 0) {
    secrets.push(env.LICENSE_KEY);
  }
  if (secrets.length === 0) return body;

  let serialized = JSON.stringify(body);
  for (const secret of secrets) {
    serialized = serialized.split(secret).join("[REDACTED]");
  }
  return JSON.parse(serialized);
}

// GET /api/license/diagnose — admin-only license diagnostics (LIC-02, D-01).
// Per-route middleware (NOT router.use — GET /info stays unauthenticated).
// OQ2 resolution: the verdict comes from a DIRECT call to the shared
// verifyLicenseKey (the same code path initLicense delegates to) — the closed
// reason source; getLicenseInfo() supplies the cached tier. jwt.decode is
// display-only for structural booleans — the decoded payload is NEVER
// serialized into the response.
router.get("/diagnose", authMiddleware, tenantContextMiddleware, requireAdmin, (_req: Request, res: Response) => {
  const env = getEnv();
  const verdict = verifyLicenseKey(env.LICENSE_KEY, LICENSE_PUBLIC_KEY);
  const info = getLicenseInfo();

  // Pitfall 8: jwt.decode(null/undefined/garbage) returns null, never throws —
  // but guard on the env type anyway. Derive ONLY structural booleans.
  let isJwt = false;
  let hasExp = false;
  if (typeof env.LICENSE_KEY === "string") {
    const decoded = jwt.decode(env.LICENSE_KEY);
    isJwt = decoded !== null && typeof decoded === "object" && !Array.isArray(decoded);
    hasExp = isJwt && "exp" in (decoded as object);
  }

  const body = {
    tier: info.tier,
    licensee: info.licensee,
    expiresAt: info.expiresAt,
    reason: verdict.ok ? "ok" : verdict.reason,
    env: {
      licenseKeyPresent: Boolean(env.LICENSE_KEY),
      licensePublicKeyPresent: true, // embedded by default; always available
      envPath: ENV_PATH,
    },
    cachedTier: info.tier,
    jwt: { isJwt, hasExp },
  };

  res.json(redactSecret(body));
});

// ===== Phase 221 (INSTLIC) — the instance-license paste slot (no .env) =====
//
// The slot lives in SystemConfig under the key "INSTANCE_LICENSE" and stores
// ONLY AES-256-GCM ciphertext (SMTP_PASS discipline — the write seam
// encrypts; reads never decrypt outside the license resolution chain).
// Sole write path: the routes below — bulk updateSettings() rejects the key
// (systemConfigService, INSTLIC-05) and getAllSettings() never lists the row
// (INSTLIC-06). Admin-gated per route (NOT router.use — GET /info and /diagnose
// keep their own stacking; the diagnose route precedes with the same shape).

/**
 * GET /api/license/instance — WHERE does the active instance license come
 * from? Metadata ONLY: source (slot | plugin | env | community), tier,
 * licensee, expiry, the slot's reject reason when a stored paste didn't
 * take, and whether an ENV LICENSE_KEY exists. The JWT and its ciphertext
 * NEVER reach a response.
 */
router.get("/instance", authMiddleware, tenantContextMiddleware, requireAdmin, async (_req: Request, res: Response) => {
  try {
    const status = await getInstanceLicenseStatus();
    res.json(redactSecret(status));
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

/**
 * PUT /api/license/instance — paste a vendor-issued ENTERPRISE license JWT
 * (unclaimed — instance contract; no .env edit, no restart for flag-based
 * features).
 *
 * Order is fixed (the savePluginLicense probe-first idiom):
 *   verify (RS256 + slot contract) → encrypt at the seam → persist →
 *   cache-invalidate → apply (the SAME resolver the boot step runs — the
 *   runtime state equals the next-boot state) → audit.
 *
 * A rejected key is NEVER stored (probe-first); the reject reason rides the
 * response's closed enum so the frontend can surface the exact failure.
 */
router.put("/instance", authMiddleware, tenantContextMiddleware, requireAdmin, async (req: Request, res: Response) => {
  const parsed = setInstanceLicenseSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  // 1. Probe: a rejected key never lands (savePluginLicense idiom).
  const verdict = verifyInstanceLicenseKey(parsed.data.licenseKey);
  if (!verdict.ok) {
    res.status(400).json({ error: "License key rejected", reason: verdict.reason });
    return;
  }

  try {
    // 2. Write seam — ONLY ciphertext persists (SMTP_PASS discipline). The
    //    plaintext JWT exists in exactly two places: the request body and
    //    the verify call.
    const ciphertext = encrypt(parsed.data.licenseKey);
    await upsertSystemConfigRow(prisma, {
      key: "INSTANCE_LICENSE",
      value: ciphertext,
    });
    // 3. Cache invalidation BEFORE the apply read (D-07: cross-instance
    //    visibility — the resolver's getSetting re-read must see the new row).
    await invalidateGlobalConfigCache("INSTANCE_LICENSE");
    // 4. Apply with boot parity: the same resolution the boot step runs
    //    (setCachedLicense — no overrides touch: the loader-injected map
    //    stays intact; boolean flags go live immediately, numeric limits
    //    ride the boot-injected overrides).
    await resolveInstanceLicenseFromDB();
    // 4b. Tell the other replicas (scaling step 6): they re-derive their own
    //     cache from storage on their next probe.
    await markLicenseChanged();
    // 5. Audit (D-16: log key NAMES + metadata, never values).
    await logEvent("user", req.userId!, "license.instance.update", req.userId!, {
      source: "paste",
      tier: "enterprise",
    });

    const info = getLicenseInfo();
    res.json({
      licenseStatus: "verified",
      tier: info.tier,
      licensee: info.licensee,
      expiresAt: info.expiresAt,
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

/**
 * DELETE /api/license/instance — clear the slot (revert to the next-boot
 * state computed from ENV/plugin rows/community).
 *
 * Runtime-vs-boot parity (INSTLIC-11): the rebuild is the env arm WITHOUT
 * the boot-scoped overrides clear (rebuildLicenseFromEnv — a full
 * initLicense() would WIPE the loader-injected Infinity overrides with no
 * re-injection until reboot), immediately followed by the SAME resolver the
 * boot step runs — clearing the paste re-applies any remaining verified
 * plugin-row elevation, byte-identical to the next reboot.
 */
router.delete("/instance", authMiddleware, tenantContextMiddleware, requireAdmin, async (req: Request, res: Response) => {
  try {
    await prisma.systemConfig.deleteMany({
      where: { key: "INSTANCE_LICENSE", organizationId: null },
    });
    await invalidateGlobalConfigCache("INSTANCE_LICENSE");

    rebuildLicenseFromEnv();
    await resolveInstanceLicenseFromDB();
    // Cleared here, cleared there: a peer that only re-resolved would keep the
    // removed license, because the resolver leaves an empty storage alone.
    await markLicenseChanged();

    await logEvent("user", req.userId!, "license.instance.clear", req.userId!, {});

    res.json({ licenseStatus: "cleared", tier: getLicenseInfo().tier });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
