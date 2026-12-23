// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-04, D-16/D-18) — global 2FA admin policy service.
 *
 * Reads the single global `MFA_POLICY` SystemConfig row (JSON
 * `{ requirement: "optional" | "instance" | "roles", roleIds: string[] }`)
 * through the generic DB > ENV > default tier and resolves it fail-safe to
 * `optional`. A missing, empty, malformed, unknown or unreadable value never
 * throws and never locks users out; the empty unconfigured sentinel warns at
 * most once per process to avoid login log spam, and non-empty invalid values
 * warn with the key name only (never the stored value).
 */

import { mfaPolicySchema, type MfaPolicy } from "@simmetric-chat/shared";
import { getSetting } from "./systemConfigService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

/** @public — global MFA_POLICY key pinned by mfaPolicy/settings tests. */
export const MFA_POLICY_KEY = "MFA_POLICY" as const;

/** @public — default optional policy pinned by mfaPolicy tests. */
export const DEFAULT_MFA_POLICY: MfaPolicy = {
  requirement: "optional",
  roleIds: [],
};

/** Module-level warn-once guard for the empty unconfigured sentinel. */
let warnedUnconfigured = false;

function defaultPolicy(): MfaPolicy {
  return { requirement: "optional", roleIds: [] };
}

/**
 * Resolve a raw `MFA_POLICY` config value fail-safe. Never throws:
 * - undefined / null / empty / whitespace → optional, warn once per process;
 * - malformed JSON or schema failure (unknown requirement, non-uuid roleIds,
 *   unknown keys) → optional, warn with the key name only;
 * - valid JSON → the normalized policy (roleIds sorted and deduped by the
 *   shared schema transform).
 */
/** @public — fail-safe raw parser pinned by mfaPolicy tests. */
export function resolveMfaPolicyFromValue(raw: string | undefined | null): MfaPolicy {
  if (raw === undefined || raw === null || raw.trim() === "") {
    if (!warnedUnconfigured) {
      warnedUnconfigured = true;
      logger.warn("[config] MFA_POLICY is unconfigured — defaulting to optional");
    }
    return defaultPolicy();
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    logger.warn("[config] MFA_POLICY is malformed — defaulting to optional", {
      key: MFA_POLICY_KEY,
    });
    return defaultPolicy();
  }

  const parsed = mfaPolicySchema.safeParse(parsedJson);
  if (!parsed.success) {
    logger.warn("[config] MFA_POLICY is invalid — defaulting to optional", {
      key: MFA_POLICY_KEY,
    });
    return defaultPolicy();
  }
  return parsed.data;
}

/**
 * Read the global `MFA_POLICY` row (no organizationId — D-16 global-only) and
 * resolve it fail-safe. A thrown read error warns and resolves to optional; it
 * never propagates.
 */
/** @public — policy resolver pinned by mfaPolicy tests. */
export async function resolveMfaPolicy(): Promise<MfaPolicy> {
  try {
    const entry = await getSetting(MFA_POLICY_KEY);
    return resolveMfaPolicyFromValue(entry.value);
  } catch (err: unknown) {
    logger.warn("[config] MFA_POLICY unreadable — defaulting to optional", {
      error: err instanceof Error ? err.message : String(err),
    });
    return defaultPolicy();
  }
}

/**
 * D-18 membership predicate: `optional` matches nobody, `instance` matches
 * everyone, `roles` matches only an exact roleId equality against the user's
 * UserRole rows. An empty `roleIds` selection matches nobody and skips the
 * query entirely (equivalent to optional, no lockout).
 */
/** @public — membership predicate pinned by mfaPolicy/mfaRoutes tests. */
export async function isUserInPolicy(policy: MfaPolicy, userId: string): Promise<boolean> {
  if (policy.requirement === "optional") return false;
  if (policy.requirement === "instance") return true;
  if (policy.roleIds.length === 0) return false;

  const roles = await prisma.userRole.findMany({
    where: { userId },
    select: { roleId: true },
  });
  const allowed = new Set(policy.roleIds);
  return roles.some((role) => allowed.has(role.roleId));
}

/**
 * D-16/D-18: the ONE policy gate shared by login and registration. An already
 * enrolled user keeps the 279-02 TOTP challenge path regardless of policy; an
 * unenrolled user is required to enroll when the resolved policy covers them,
 * else the default (optional-equivalent) path is allowed unchanged.
 */
export type MfaGateDecision =
  | { kind: "challenge" }
  | { kind: "enroll" }
  | { kind: "allow" };

export async function evaluateMfaGate(
  userId: string,
  isEnrolled: boolean,
): Promise<MfaGateDecision> {
  if (isEnrolled) return { kind: "challenge" };
  const policy = await resolveMfaPolicy();
  try {
    if (await isUserInPolicy(policy, userId)) {
      return { kind: "enroll" };
    }
  } catch (err: unknown) {
    // Fail-safe to optional (D-16): a role-membership read failure must never
    // lock a user out; warn with the key name only (never the stored value).
    logger.warn("[config] MFA_POLICY role membership unreadable — defaulting to optional", {
      key: MFA_POLICY_KEY,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return { kind: "allow" };
}
