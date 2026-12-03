// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 202 (PLGM-03) — per-plugin license service.
 *
 * The license matrix is the phase's compliance core (spec D4/D6):
 *
 * - `resolvePluginLicense(packageName)` — the closed-enum verdict the loader
 *   gate (managedLoader, 202-02) consults for platform-mode rows.
 *   MODE-AGNOSTIC BY CONTRACT: the service contains NO license-mode
 *   conditional — gating is the CALLER's job (loader for loads, routes for
 *   admin writes). The loader never calls this for none/self rows (P3).
 * - `savePluginLicense(id, jwt)` / `verifyPluginLicense(id, jwt)` — the
 *   202-03 route helpers. Save persists AES-256-GCM ciphertext via the
 *   REUSED encryptionService; verify is probe-only (never persists).
 * - `resolveInstanceLicenseFromDB()` — the enterprise DB→env fallback
 *   (Pitfall 1): an ADDITIVE async boot step between `initLicense()` and
 *   `loadEnterprisePlugin(app)`, never inside sync `initLicense()`. Applies
 *   its override ONLY from a verified enterprise-tier row through the full
 *   RS256 pipeline (T-202-26); a DB hiccup falls back to the env-derived
 *   cached license (fail-open to the SAFER state, never to elevated).
 *
 * Crypto reuse (never reimplemented):
 * - RS256 verify rides `licenseService.verifyLicenseKey` verbatim — the
 *   `algorithms: ["RS256"]` alg:none guard (licenseService.ts:130) is
 *   load-bearing and MUST stay.
 * - At-rest AES-256-GCM rides `encryptionService.encrypt/decrypt` (the same
 *   service enterprise SSO credentials use).
 *
 * Logging discipline (licenseService.ts:190-199 verbatim): the meta object
 * carries ONLY the closed-enum reason (verified|invalid|expired|missing|
 * plugin_mismatch) — never the key, the decrypted plaintext, the decoded
 * token, the payload, or any thrown error's message text (P4, T-202-25).
 */

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import {
  ENTERPRISE_FEATURE_DEFAULTS,
  type LicenseInfo,
  type LicensePayload,
} from "@simmetric-chat/shared";
import { decrypt, encrypt } from "./encryptionService";
import {
  verifyLicenseKey,
  setCachedLicense,
  LICENSE_PUBLIC_KEY,
} from "./licenseService";
import { getSetting } from "./systemConfigService";
import { getEnv } from "../config/env";
import type {
  InstanceLicenseRejectReason,
  InstanceLicenseSource,
  InstanceLicenseStatus,
} from "@simmetric-chat/shared";

/** Closed enum of per-plugin license reasons (D-03 observability doctrine). */
type PluginLicenseReason =
  | "verified"
  | "invalid"
  | "expired"
  | "missing"
  | "plugin_mismatch";

export interface PluginLicenseVerdict {
  ok: boolean;
  reason: PluginLicenseReason;
}

/**
 * Map a `verifyLicenseKey` result onto the per-plugin closed enum.
 * `missing` never occurs here (the caller already proved non-empty input),
 * and `malformed` / `bad-signature` / `schema-mismatch` all fold into
 * `invalid` — one reason for every "not a usable license" arm (P-8
 * closed-enum semantics; the free-text error echo stays banned).
 */
function mapVerifyReason(reason: string): PluginLicenseReason {
  if (reason === "expired") return "expired";
  return "invalid";
}

// ===== Phase 221 (INSTLIC) — the INSTANCE license slot (SystemConfig) =====
// Instance-slot CONTRACT types (reject-reason enum, source enum, status
// shape) live in @simmetric-chat/shared — re-exported above the service
// body (the LicenseInfo precedent: contracts never re-declared per-package).

/**
 * The verify verdict for the INSTANCE slot: the verified payload, or a
 * reject reason from the closed enum above. Never carries key/plaintext
 * material.
 */
export type InstanceLicenseVerifyResult =
  | { ok: true; payload: LicensePayload }
  | { ok: false; reason: InstanceLicenseRejectReason };

/**
 * Where the ACTIVE instance license comes from. Type contract in
 * @simmetric-chat/shared (Phase 221 INSTLIC — the LicenseInfo precedent:
 * contract types live in shared, never re-declared per-package).
 */
export type {   InstanceLicenseStatus } from "@simmetric-chat/shared";

/**
 * Instance-slot contract gates (D-policied verify — used by BOTH the paste
 * route (probe-first, nothing persists on a rejected key) and the slot
 * resolution. Never returns key/plaintext material.
 */
export function verifyInstanceLicenseKey(key: string): InstanceLicenseVerifyResult {
  // REUSED RS256 pipeline — the alg:none guard rides along, never bypassed.
  const result = verifyLicenseKey(key, LICENSE_PUBLIC_KEY);
  if (!result.ok) {
    // P-8 fold: expired stays expired; every other crypto arm folds into
    // "invalid" (mapVerifyReason semantics — the plugin-row arm's enum).
    return {
      ok: false,
      reason: result.reason === "expired" ? "expired" : "invalid",
    };
  }
  if (result.payload.plugin) {
    return { ok: false, reason: "plugin_bound" };
  }
  if (result.payload.tier !== "enterprise") {
    return { ok: false, reason: "community_tier" };
  }
  return { ok: true, payload: result.payload };
}

/**
 * Resolve the per-plugin license verdict for a package.
 *
 * Caller contract (P3 — enforced at the loader, 202-02): this is consulted
 * ONLY for platform-mode rows. The service itself is mode-agnostic.
 *
 * Every skip is logged with the reason enum (T-202-28: observable, never
 * silent) — never with key or payload material.
 */
export async function resolvePluginLicense(
  packageName: string,
): Promise<PluginLicenseVerdict> {
  const row = await prisma.pluginInstall.findFirst({
    where: { packageName },
  });

  if (!row || !row.licenseKeyEncrypted) {
    logger.info("[pluginLicense] resolve", { reason: "missing" });
    return { ok: false, reason: "missing" };
  }

  // Decrypt the at-rest blob. Corrupt ciphertext fails CLOSED → "invalid"
  // (the connectors.ts parseConfig idiom — never a 500, never fail-open).
  let plain: string;
  try {
    plain = decrypt(row.licenseKeyEncrypted);
  } catch {
    logger.warn("[pluginLicense] resolve", { reason: "invalid" });
    return { ok: false, reason: "invalid" };
  }

  // REUSED RS256 pipeline — the alg:none guard rides along, never bypassed.
  const result = verifyLicenseKey(plain, LICENSE_PUBLIC_KEY);
  if (!result.ok) {
    const reason = mapVerifyReason(result.reason);
    logger.warn("[pluginLicense] resolve", { reason });
    return { ok: false, reason };
  }

  // Package binding: the JWT's plugin claim must match the installing row.
  // An instance JWT (no plugin claim) does NOT satisfy a per-plugin gate.
  if (result.payload.plugin !== packageName) {
    logger.warn("[pluginLicense] resolve", { reason: "plugin_mismatch" });
    return { ok: false, reason: "plugin_mismatch" };
  }

  logger.info("[pluginLicense] resolve", { reason: "verified" });
  return { ok: true, reason: "verified" };
}

/**
 * Verify a pasted license JWT against a plugin row WITHOUT persisting
 * (probe-only — the 202-03 verify route contract).
 */
export async function verifyPluginLicense(
  id: string,
  jwt: string,
): Promise<PluginLicenseVerdict> {
  const row = await prisma.pluginInstall.findUnique({ where: { id } });
  if (!row) {
    logger.warn("[pluginLicense] verify", { reason: "missing" });
    return { ok: false, reason: "missing" };
  }

  const result = verifyLicenseKey(jwt, LICENSE_PUBLIC_KEY);
  if (!result.ok) {
    const reason = mapVerifyReason(result.reason);
    logger.warn("[pluginLicense] verify", { reason });
    return { ok: false, reason };
  }

  if (result.payload.plugin !== row.packageName) {
    logger.warn("[pluginLicense] verify", { reason: "plugin_mismatch" });
    return { ok: false, reason: "plugin_mismatch" };
  }

  logger.info("[pluginLicense] verify", { reason: "verified" });
  return { ok: true, reason: "verified" };
}

/**
 * Verify then persist a pasted license JWT as AES-256-GCM ciphertext
 * (the 202-03 license paste route contract). Probe-first: an invalid JWT is
 * never written. Persists `licenseKeyEncrypted` (ciphertext), `licenseStatus`
 * "verified" and `licenseCheckedAt` — mode-agnostic (gating is the loader's
 * job, P3/D6).
 */
export async function savePluginLicense(
  id: string,
  jwt: string,
): Promise<PluginLicenseVerdict> {
  const verdict = await verifyPluginLicense(id, jwt);
  if (!verdict.ok) {
    return verdict;
  }

  const ciphertext = encrypt(jwt);
  await prisma.pluginInstall.update({
    where: { id },
    data: {
      licenseKeyEncrypted: ciphertext,
      licenseStatus: "verified",
      licenseCheckedAt: new Date(),
    },
  });

  return { ok: true, reason: "verified" };
}

/**
 * Enterprise DB→env instance-license fallback (spec D4 / Pitfall 1).
 *
 * Boot step, called BETWEEN `initLicense()` and `loadEnterprisePlugin(app)`
 * (wired by 202-02). When the DB carries a verified enterprise license for a
 * plugin install (self-mode enterprise deployments), it overrides the
 * env-derived cached license via the additive `setCachedLicense` setter.
 * Without one, the cached license is untouched.
 *
 * Accepts ONLY verified enterprise-tier rows through the full RS256 + schema
 * pipeline (T-202-26 — no tier elevation via a planted row). Wrapped in
 * try/catch so a DB hiccup never kills boot (fail-open to the SAFER state:
 * the env fallback, never elevated).
 */
export async function resolveInstanceLicenseFromDB(): Promise<void> {
  try {
    // Phase 221 (INSTLIC-09) — SOURCE PRIORITY: the INSTANCE_LICENSE slot
    // (the dedicated no-.env paste) outranks the plugin-row fallback. The
    // slot arm is additive to this function's contract: when the slot is
    // missing/unusable, the row arm below runs EXACTLY as before (boot and
    // runtime resolve behave byte-identical to the pre-221 resolver).
    const slot = await resolveInstanceSlotLicense();
    if (slot.ok) {
      setCachedLicense(enterpriseInfoFromPayload(slot.payload));
      logger.info("[pluginLicense] instance license overridden from DB slot", {
        reason: "verified",
      });
      return;
    }

    const row = await prisma.pluginInstall.findFirst({
      where: { licenseStatus: "verified" },
    });

    if (!row || !row.licenseKeyEncrypted) {
      return; // cached license untouched
    }

    let plain: string;
    try {
      plain = decrypt(row.licenseKeyEncrypted);
    } catch {
      logger.warn("[pluginLicense] instance fallback", { reason: "invalid" });
      return;
    }

    const result = verifyLicenseKey(plain, LICENSE_PUBLIC_KEY);
    if (!result.ok) {
      const reason = mapVerifyReason(result.reason);
      logger.warn("[pluginLicense] instance fallback", { reason });
      return;
    }

    // T-202-26: a community-tier row does NOT elevate the instance.
    if (result.payload.tier !== "enterprise") {
      logger.warn("[pluginLicense] instance fallback", { reason: "invalid" });
      return;
    }

    const payload = result.payload;
    const tierFeatures: Record<string, boolean | number> = {
      ...ENTERPRISE_FEATURE_DEFAULTS,
    };
    if (payload.features) {
      for (const [key, value] of Object.entries(payload.features)) {
        if (key in tierFeatures) {
          tierFeatures[key] = value;
        }
      }
    }

    const info: LicenseInfo = {
      tier: payload.tier,
      licensee: payload.sub,
      expiresAt: result.expiresAt,
      features: tierFeatures,
      valid: true,
    };

    setCachedLicense(info);
    logger.info("[pluginLicense] instance license overridden from DB", {
      reason: "verified",
    });
  } catch {
    // DB hiccup → env fallback survives; log the reason enum only.
    logger.warn("[pluginLicense] instance fallback skipped", {
      reason: "invalid",
    });
  }
}

// ===== Phase 221 (INSTLIC) — slot helpers + status =====

/**
 * Verified enterprise payload → LicenseInfo (slot + status shared builder).
 * The features override loop mirrors the plugin-row arm byte-for-byte; a
 * v1.0 JWT flag key that left FEATURE_FLAGS is silently dropped (the
 * `key in tierFeatures` guard — EPA-10 additive invariant).
 */
function enterpriseInfoFromPayload(payload: LicensePayload): LicenseInfo {
  const tierFeatures: Record<string, boolean | number> = {
    ...ENTERPRISE_FEATURE_DEFAULTS,
  };
  if (payload.features) {
    for (const [key, value] of Object.entries(payload.features)) {
      if (key in tierFeatures) {
        tierFeatures[key] = value;
      }
    }
  }
  return {
    tier: "enterprise",
    licensee: payload.sub,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    features: tierFeatures,
    valid: true,
  };
}

/**
 * Phase 221 (INSTLIC-07) — read + verify the INSTANCE_LICENSE SystemConfig
 * slot. The stored value is CIPHERTEXT (SMTP_PASS discipline: the paste
 * route encrypts at the write seam; consumers decrypt per call). Every
 * unusable arm returns a closed-enum reason and is LOGGED at reason-enum
 * granularity (never key/plaintext/payload material) — the resolution chain
 * falls through on any non-ok verdict: a slot miss NEVER blocks the
 * plugin-row arm, the env-cached license survives untouched, nothing ever
 * elevates without full RS256 verification.
 */
async function resolveInstanceSlotLicense(): Promise<InstanceLicenseVerifyResult> {
  let cipher: string;
  try {
    const entry = await getSetting("INSTANCE_LICENSE");
    cipher = (entry.value || "").trim();
  } catch (err: unknown) {
    // A config-layer hiccup (Redis outage/DB) is a slot MISS, not an invalid
    // key — fail-open to the SAFER state (the env/plugin-row fallback),
    // never elevated and never a boot failure.
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("[pluginLicense] instance slot read failed", {
      reason: "missing",
      error: message,
    });
    return { ok: false, reason: "missing" };
  }
  if (!cipher) {
    logger.info("[pluginLicense] instance slot", { reason: "missing" });
    return { ok: false, reason: "missing" };
  }

  // Decrypt the at-rest blob — corrupt ciphertext fails CLOSED → "invalid"
  // (the resolvePluginLicense idiom: never a 500, never fail-open).
  let plain: string;
  try {
    plain = decrypt(cipher);
  } catch {
    logger.warn("[pluginLicense] instance slot", { reason: "invalid" });
    return { ok: false, reason: "invalid" };
  }

  return verifyInstanceLicenseKey(plain);
}

/**
 * Phase 221 (INSTLIC-10) — where does the ACTIVE instance license come
 * from? The status arm behind GET /api/license/instance (metadata only —
 * the JWT/ciphertext NEVER reaches a response). Source precedence mirrors
 * the resolver exactly: slot → verified plugin row → ENV → Community, so
 * the paste runtime arm and a boot resolve report the SAME source.
 */
export async function getInstanceLicenseStatus(): Promise<InstanceLicenseStatus> {
  const env = getEnv();
  const envLicenseKeyPresent = Boolean(env.LICENSE_KEY);

  const slot = await resolveInstanceSlotLicense();
  if (slot.ok) {
    return {
      source: "slot",
      tier: "enterprise",
      licensee: slot.payload.sub,
      expiresAt: new Date(slot.payload.exp * 1000).toISOString(),
      reason: "ok",
      envLicenseKeyPresent,
    };
  }
  const slotReason = slot.reason;

  // Plugin-row diagnostic re-check (the SAME gates the resolver's row arm
  // applies — verified ciphertext, RS256, package binding, T-202-26 tier).
  try {
    const row = await prisma.pluginInstall.findFirst({
      where: { licenseStatus: "verified" },
    });
    if (row && row.licenseKeyEncrypted) {
      let plain: string | null = null;
      try {
        plain = decrypt(row.licenseKeyEncrypted);
      } catch {
        logger.warn("[pluginLicense] status row", { reason: "invalid" });
      }
      if (plain) {
        const result = verifyLicenseKey(plain, LICENSE_PUBLIC_KEY);
        if (
          result.ok &&
          result.payload.tier === "enterprise" &&
          result.payload.plugin === row.packageName
        ) {
          return {
            source: "plugin",
            tier: "enterprise",
            licensee: result.payload.sub,
            expiresAt: new Date(result.payload.exp * 1000).toISOString(),
            reason: slotReason,
            envLicenseKeyPresent,
          };
        }
      }
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("[pluginLicense] status row failed", { reason: "invalid", error: message });
  }

  // ENV arm — mirror initLicense: the raw env key resolves ANY verified
  // JWT (plugin-bound or not — the env arm predates the claim contract).
  // The slot's reject reason stays surfaced (source labels what won).
  if (envLicenseKeyPresent) {
    const result = verifyLicenseKey(env.LICENSE_KEY);
    if (result.ok) {
      return {
        source: "env",
        tier: result.payload.tier,
        licensee: result.payload.sub,
        expiresAt: result.expiresAt,
        reason: slotReason,
        envLicenseKeyPresent: true,
      };
    }
  }

  return {
    source: "community",
    tier: "community",
    licensee: null,
    expiresAt: null,
    reason: slotReason,
    envLicenseKeyPresent,
  };
}