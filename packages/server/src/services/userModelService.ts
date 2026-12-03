// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (CLOUD-02, D-01..D-04) — per-user cloud-model surface.
 *
 * `isModelEnabledForUser` is THE enablement gate consulted by:
 *  - the orchestrator (post-resolution, ledger principal — chat/widget/connector
 *    turns are uniform, D-03/D-04), and
 *  - `GET /api/providers/models/available` (server-side picker scoping).
 *
 * Semantics (D-01): `User.cloudModelMode` "all" (default) = every enabled
 * cloud model — byte-identical legacy behavior; "custom" = ONLY the
 * `UserModelAccess` allowlist rows. Local (`isLocal`) models are NEVER gated
 * (D-02). Custom mode with unresolvable coordinates (no providerId) fails
 * CLOSED — the user must pick from their enabled surface.
 */

import prisma from "../utils/prisma";

type CloudModelMode = "all" | "custom";

/** Per-user model-surface context: the mode plus the allowlist set (picker). */
export interface UserModelAccessContext {
  mode: CloudModelMode;
  /** "providerId:modelName" keys of the allowlist (empty for mode "all"). */
  allowed: Set<string>;
}

function accessKey(providerId: string, modelName: string): string {
  return `${providerId}:${modelName}`;
}

export function makeAccessKey(providerId: string, modelName: string): string {
  return accessKey(providerId, modelName);
}

/**
 * Resolve the user's model-surface context (ONE user read +, for custom
 * users, one allowlist read). Absent user → legacy "all" behavior.
 */
export async function getModelAccessContext(userId: string): Promise<UserModelAccessContext> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { cloudModelMode: true },
  });
  if (!user || (user.cloudModelMode ?? "all") !== "custom") {
    return { mode: "all", allowed: new Set() };
  }
  const rows = await prisma.userModelAccess.findMany({
    where: { userId },
    select: { providerId: true, modelName: true },
  });
  return { mode: "custom", allowed: new Set(rows.map((r) => accessKey(r.providerId, r.modelName))) };
}

/**
 * THE enablement gate (D-01/D-02). Local models are always allowed; mode
 * "all" (including absent users) is legacy byte-identical; mode "custom"
 * requires an allowlist row for the resolved coordinates.
 */
export async function isModelEnabledForUser(
  userId: string,
  providerId: string | undefined,
  modelName: string | undefined,
  isLocal: boolean | undefined,
): Promise<boolean> {
  if (isLocal) return true; // D-02: local models never gated
  const { mode, allowed } = await getModelAccessContext(userId);
  if (mode === "all") return true;
  if (!providerId || !modelName) return false; // fail-closed on unresolvable coordinates
  return allowed.has(accessKey(providerId, modelName));
}