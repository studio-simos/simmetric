// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 213 (D-05/D-06) — THE shared visibility-scope primitive.
 *
 * Resolves the per-actor visibleSet used by every per-user scoped surface:
 *   - admin (terminal, AGENCY-03): `{ visibleUserIds: null }` — no per-user
 *     filter; the consumer's query runs unfiltered (whole org).
 *   - everyone else (user semplice AND Web Agency — the agency subtree is
 *     depth-1 by construction): `{ visibleUserIds: [self, ...subUserIds] }`
 *     from ONE `UserSponsorship` query.
 *
 * Depth-1 is structural, not enforced here (DELEG-01): `createSubUser`
 * refuses actors that appear as a `subUserId` (agencyUserService.ts:51-56 —
 * the D-03 structural guard), so a sponsor can never have sponsored
 * sponsors and no recursion is ever needed.
 *
 * Revocation contract (rbac.ts Pitfall-9 doctrine): the visibleSet is
 * resolved PER REQUEST — no caching of any kind. A sponsorship deleted
 * mid-session takes effect on the next request.
 *
 * Shape is `string[] | null`, NOT a Set — the array feeds Prisma `in:`
 * directly and is the 214/215 aggregate commitment (D-04).
 *
 * Disabled sub-users STAY in the set (206 D-05 pause semantics): the
 * sponsorship query has NO disabled filter, mirroring
 * `agencyUserService.listSubUsers` — their generated events/data remain
 * visible to the sponsor. System rows (userId = null) fall out of any
 * SQL `IN` naturally (D-03 fail-closed) — no special arm here.
 */

import prisma from "../utils/prisma";
import { isAdmin } from "../utils/auth";

export interface VisibilityScope {
  /**
   * `null` = terminal admin — the consumer runs its query unfiltered
   * (whole org; EventLog has no organizationId column, so "tutto l'org"
   * degenerates to "unfiltered" by construction). A non-null array lists
   * self + sponsored sub-user IDs (depth-1) and feeds `in:` directly.
   */
  visibleUserIds: string[] | null;
}

/**
 * Resolve the actor's visibility scope in ONE sponsorship query.
 * Admin short-circuits FIRST — no DB round-trip on the admin hot path.
 */
export async function getVisibilityScope(
  actorId: string,
  user: unknown,
): Promise<VisibilityScope> {
  // Arm 1 — admin is terminal (206 AGENCY-03): unfiltered consumer queries,
  // zero per-user narrowing. isAdmin(user) = admin:settings in the effective
  // set (utils/auth.ts:82-84) — the ONLY role-based arm.
  if (isAdmin(user)) {
    return { visibleUserIds: null };
  }

  // Arm 2 — self ∪ depth-1 sponsored sub-users. The exact listSubUsers
  // where-clause (agencyUserService.ts:162-196) projected to IDs:
  // deletedAt: null drops tombstoned sponsorships; NO disabled filter
  // (disabled = pause — their generated events/data stay visible, 206 D-05).
  const rows = await prisma.userSponsorship.findMany({
    where: { sponsorId: actorId, deletedAt: null },
    select: { subUserId: true },
  });

  return { visibleUserIds: [actorId, ...rows.map((r) => r.subUserId)] };
}

/**
 * Resolve an actor's visibility scope from the DB user row alone.
 *
 * Exists for service-account surfaces (widget proxy, connector chat) that act
 * on behalf of a configured owner principal but never carry that principal's
 * JWT `req.user` payload. Reuses getVisibilityScope (same lattice, no
 * re-derivation) and projects only the permissions the admin check needs.
 */
export async function loadVisibilityScope(
  actorId: string,
): Promise<VisibilityScope> {
  const user = await prisma.user.findUnique({
    where: { id: actorId },
    select: {
      roles: {
        select: {
          role: {
            select: {
              permissions: { select: { permissionName: true } },
            },
          },
        },
      },
      permissionOverrides: { select: { permissionName: true } },
    },
  });
  return getVisibilityScope(actorId, user);
}

// ---------------------------------------------------------------------------
// Phase 215 (VIS-06, D-01/D-02) — D-05 formula helpers, planner discretion
// A7/Q7: ONE primitive, zero per-route copies. Both are PURE functions over
// the existing VisibilityScope — no caching, no second query, no touch on
// getVisibilityScope itself. Every widened where-arm / resolver arm routes
// through THESE two helpers so the admin null-fallback stays byte-invariant
// (D-06) in a single place.
// ---------------------------------------------------------------------------

/**
 * The widened creator where-arm for a list query (D-01).
 *
 *   admin terminal (visibleUserIds === null) → the literal `selfId` string:
 *   the where-arm keeps today's arg shape byte-invariant (the P1/Pitfall-1
 *   antidote for admin-conditional lists — a literal never feeds `in:`).
 *   non-admin → `{ in: visibleUserIds }` (self ∪ depth-1 sub-users).
 *
 * NEVER feed a null visibleUserIds into an `in:` arm — route the admin
 * terminal through this helper's literal return (D-06/SC-4).
 */
export function creatorArm(
  scope: VisibilityScope,
  selfId: string,
): string | { in: string[] } {
  if (scope.visibleUserIds === null) {
    return selfId;
  }
  return { in: scope.visibleUserIds };
}

/**
 * The post-fetch creator comparison for resolvers/inline tri-checks (D-02).
 *
 *   admin terminal (visibleUserIds === null) → `creatorId === selfId`:
 *   today's literal comparison preserved byte-identically (INCLUDING the
 *   D-04 skipAdminBypass upload path where an admin resolving their
 *   underlying grant must still own-match).
 *   non-admin → creatorId defined/known AND ∈ visibleUserIds.
 */
export function isCreatorInScope(
  scope: VisibilityScope,
  selfId: string,
  creatorId: string | null | undefined,
): boolean {
  if (scope.visibleUserIds === null) {
    return creatorId === selfId;
  }
  return (
    creatorId !== undefined &&
    creatorId !== null &&
    scope.visibleUserIds.includes(creatorId)
  );
}
