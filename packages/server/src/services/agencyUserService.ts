// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 206 (AGENCY-01..04): web-agency sub-user service.
// D-01 UserSponsorship owns the hierarchy link; D-02 sub-users join the
// sponsor's org as OrganizationMember (memberships are the ONLY org link,
// Phase 182 D-01); D-03 the actor-is-subuser structural guard; D-11/D-12
// the fail-closed ceiling with the { error, quota: "users" } family;
// D-20 sub-user default role = "Utente Cloud" (assignedVia "agency").

import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import type { CreateSubUserInput, PermissionName } from "@simmetric-chat/shared";
import { isDelegatable, PERMISSION_NAMES, quotaBreach } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getEffectivePermissions } from "../utils/auth";
import { invalidateAuthCache } from "./authService";
import { checkUserSeatLimit } from "./licenseService";
import { AgencyError } from "./agencyError";

const SALT_ROUNDS = 12;

/** Typed service error — declared in `agencyError.ts` so importing it does
 * not pull this module (and its `authService` dependency) into `authService`
 * itself. Re-exported here to keep the existing import surface unchanged. */
export { AgencyError } from "./agencyError";

/**
 * Phase 206 (AGENCY-01/AGENCY-04): create a sub-user for the actor.
 * One transaction: User (+ mustChangePassword) + OrganizationMember in the
 * sponsor's org (D-02 — memberships are the only org link) + UserRole
 * ("Utente Cloud", assignedVia "agency", D-20) + UserSponsorship (D-01).
 * Ceiling pre-check inside the transaction scope (D-13; plan 04 hardens
 * the count+insert TOCTOU arm).
 */
export async function createSubUser(
  actorId: string,
  input: CreateSubUserInput,
  organizationId: string | null,
) {
  // D-03 (structural guard): an actor that appears as a subUserId can never
  // sponsor — nested delegation stays impossible even with hand-granted rows.
  const sponsorRow = await prisma.userSponsorship.findFirst({
    where: { subUserId: actorId },
  });
  if (sponsorRow) {
    throw new AgencyError(403, { error: "Sub-users cannot create sub-users" });
  }

  if (!organizationId) {
    // Fail-closed tenancy: no resolvable membership → nothing to scope to.
    throw new AgencyError(404, { error: "Organization not found" });
  }

  const actor = (await prisma.user.findUnique({
    where: { id: actorId },
    include: {
      roles: {
        include: { role: { include: { permissions: { select: { permissionName: true } } } } },
      },
      permissionOverrides: { select: { permissionName: true } },
    },
  })) as {
    id: string;
    maxSponsoredUsers: number | null;
    cloudModelMode: string | null;
    costQuotaLimitCents: number | null;
    costQuotaUnlimited: boolean | null;
  } | null;
  if (!actor) {
    throw new AgencyError(404, { error: "User not found" });
  }
  // D-12: admin-side creation bypasses the ceiling (admin is terminal —
  // isAdmin = admin:settings per utils/auth.ts:69).
  const isAdminActor = getEffectivePermissions(actor).includes("admin:settings");

  // D-11/D-12: ceiling value read here; the COUNT re-check runs INSIDE the
  // transaction below (Pitfall 9 — the pre-tx count is advisory). Admins
  // bypass (D-12): the in-tx check skips when isAdminActor.
  const ceiling = actor.maxSponsoredUsers ?? 0;

  const plainPassword = input.password ?? randomBytes(12).toString("base64url");
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(plainPassword, salt);

  const cloudRole = await prisma.role.findFirst({ where: { name: "Utente Cloud" } });
  if (!cloudRole) {
    // Fail-loud: the boot seeding (seedService.seedRoles) must have run.
    logger.error("[agencyUserService] Utente Cloud role missing — seeding did not run");
    throw new AgencyError(500, { error: "Utente Cloud role not seeded" });
  }

  const subUser = await prisma.$transaction(async (tx) => {
    // quick 261001-wgv: LICENSE seat limit (max_users) — instance-wide,
    // actor-INDEPENDENT: the D-12 admin bypass covers only the per-sponsor
    // ceiling below, not the license (the license caps the whole install).
    const seat = await checkUserSeatLimit(tx);
    if (!seat.allowed) {
      throw new AgencyError(402, seat.body);
    }

    // D-11/D-13 (Pitfall 9): ceiling re-check INSIDE the transaction — two
    // parallel creates cannot both pass count+insert (TOCTOU arm; the
    // tombstone partial-unique is the belt-and-braces backstop). Admins
    // bypass (D-12 — admin is terminal).
    if (!isAdminActor) {
      const inTxCount = await tx.userSponsorship.count({
        where: { sponsorId: actorId, deletedAt: null },
      });
      if (inTxCount >= ceiling) {
        throw new AgencyError(409, quotaBreach("users", "User ceiling reached"));
      }
    }

    // Duplicate guard mirrors authService.register (username/email unique,
    // cross-collisions included — an email-shaped username must not shadow
    // another account's email at login/reset).
    const existing = await tx.user.findFirst({
      where: {
        OR: [
          { username: input.username },
          { email: input.email },
          { username: input.email },
          { email: input.username },
        ],
      },
    });
    if (existing) {
      throw new AgencyError(409, { error: "Username or email already in use" });
    }

    const created = await tx.user.create({
      data: {
        username: input.username,
        email: input.email,
        passwordHash,
        salt,
        // D-06: the sub-user rotates the agency-set password on first login.
        mustChangePassword: true,
        // quick-7 follow-up (surface lattice D-09): a sub-user is BORN inside
        // its sponsor's surface — a custom-mode (bounded) sponsor's sub-users
        // start custom+empty (local-only view; the sponsor then grants rows
        // surface-checked ⊆ its own), never the default 'all' which would
        // bypass the sponsor's own limits from birth. Admin-side creation
        // (D-12 bypass) keeps the bare default.
        cloudModelMode: isAdminActor ? undefined : (actor.cloudModelMode ?? undefined),
        // quick 20261006-plan-at-birth (QT-1): the sponsor's PAID PLAN flows
        // down to its sub-users — a BOUNDED sponsor (limit present on its own
        // account, unlimited-flag false) births each sub with the SAME
        // costQuotaLimitCents (each user keeps an OWN balance; the lattice
        // invariant is "sub plan ≤ sponsor plan", never infinity delegation).
        // An UNLIMITED sponsor births the bare default: the resolve chain
        // governs at read time (preset QUOTA_COST_EUR_DEFAULT when set, else
        // unset until the admin assigns the plan) — pushing a plan value onto
        // unlimited-sponsor subs would fabricate a limit the sponsor itself
        // does not have. Admin-side creation (D-12) stays bare-default (the
        // admin assigns plans explicitly). NOTE: the cost-plan CHANGE stays
        // admin-only (ADMIN_ONLY_KEYS) — the sponsor inherits the plan DOWN,
        // it cannot re-price it.
        costQuotaLimitCents:
          !isAdminActor && !actor.costQuotaUnlimited && actor.costQuotaLimitCents != null
            ? actor.costQuotaLimitCents
            : undefined,
      },
    }).catch((err: unknown) => {
      // Phase 19 (HARDEN-04): `users_email_lower_key` on lower(email) makes the
      // database the case-insensitive guarantee; the duplicate guard above is
      // case-sensitive, so a case-variant duplicate reaches this insert and
      // raises Prisma P2002. Map it to the same typed 409 payload — the raw
      // Prisma text names the index and must never reach a client.
      if ((err as { code?: string } | null)?.code === "P2002") {
        throw new AgencyError(409, { error: "Username or email already in use" });
      }
      throw err;
    });

    // D-02: membership in the SPONSOR's active org — tenant context resolves
    // from memberships; without this row every sub-user request 404s closed.
    await tx.organizationMember.create({
      data: { organizationId, userId: created.id, roleInOrg: "member" },
    });

    await tx.userRole.create({
      data: { userId: created.id, roleId: cloudRole.id, assignedVia: "agency" },
    });

    // D-01: the ownership row — the ONLY hierarchy link.
    await tx.userSponsorship.create({
      data: { sponsorId: actorId, subUserId: created.id },
    });

    return created;
  });

  return {
    user: {
      id: subUser.id,
      username: subUser.username,
      email: subUser.email,
      mustChangePassword: subUser.mustChangePassword,
    },
    generatedPassword: input.password ? undefined : plainPassword,
  };
}

/** Scoped list: ONLY the actor's own sub-users (AGENCY-01, Pitfall 7). */
export async function listSubUsers(actorId: string) {
  const rows = await prisma.userSponsorship.findMany({
    where: { sponsorId: actorId, deletedAt: null },
    include: {
      subUser: {
        select: {
          id: true,
          username: true,
          email: true,
          disabledAt: true,
          mustChangePassword: true,
          createdAt: true,
          // Phase 206 (owner UAT): current delegated grants ride the list so
          // the permissions picker can PRE-SELECT them on reopen (the write
          // is full-replace — losing the current set on reopen would wipe
          // grants on the next save).
          permissionOverrides: { select: { permissionName: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => ({
    id: row.subUser.id,
    username: row.subUser.username,
    email: row.subUser.email,
    disabledAt: row.subUser.disabledAt,
    mustChangePassword: row.subUser.mustChangePassword,
    createdAt: row.subUser.createdAt,
    permissions: row.subUser.permissionOverrides.map((o) => o.permissionName),
  }));
}

/**
 * Scoped fetch with 404-hide (D-04/SC-1): a sub-user not owned by the actor
 * resolves to null — the route answers 404, never 403 (existence leak).
 */
export async function getSubUser(actorId: string, subUserId: string) {
  const row = await prisma.userSponsorship.findFirst({
    where: { subUserId, sponsorId: actorId, deletedAt: null },
    include: {
      subUser: {
        select: {
          id: true,
          username: true,
          email: true,
          disabledAt: true,
          mustChangePassword: true,
          createdAt: true,
        },
      },
    },
  });
  return row ? row.subUser : null;
}

/**
 * Phase 206 (AGENCY-03, D-08): the delegation lattice validator.
 * Primary rule: every grant must be ∈ (sponsor's effective permissions ∖
 * DELEGATION_DENYLIST) — subtract-then-test (Pitfall 4: possession alone is
 * not enough; agency:users:manage is non-delegable even when possessed).
 * Fails with 403 naming ONLY the first denied grant (no enumeration oracle).
 */
/** @latentByDesign — invoked by replaceSubUserPermissions (and future bulk flows). */
export async function validateGrantSet(
  actorId: string,
  grants: string[],
): Promise<PermissionName[]> {
  const actor = (await prisma.user.findUnique({
    where: { id: actorId },
    include: {
      roles: {
        include: { role: { include: { permissions: { select: { permissionName: true } } } } },
      },
      permissionOverrides: { select: { permissionName: true } },
    },
  })) as { permissionOverrides?: { permissionName: string }[] } | null;
  if (!actor) throw new AgencyError(404, { error: "User not found" });

  const effective = getEffectivePermissions(actor);
  const delegatable = new Set(effective.filter((p) => isDelegatable(p)));
  const unknown = grants.filter((g) => !PERMISSION_NAMES.includes(g as PermissionName));
  if (unknown.length > 0) {
    throw new AgencyError(400, { error: "Unknown permission in grant set" });
  }
  const invalid = grants.filter((g) => !delegatable.has(g as PermissionName));
  if (invalid.length > 0) {
    throw new AgencyError(403, {
      error: `Grant not permitted: ${invalid[0]}`,
      denied: invalid.length,
    });
  }
  return grants as PermissionName[];
}

/**
 * Phase 206 (D-10): the permission picker's server source — the agency's
 * effective permissions minus the terminal denylist. The client never
 * computes the lattice.
 */
export async function listDelegatablePermissions(actorId: string): Promise<string[]> {
  const actor = (await prisma.user.findUnique({
    where: { id: actorId },
    include: {
      roles: {
        include: { role: { include: { permissions: { select: { permissionName: true } } } } },
      },
      permissionOverrides: { select: { permissionName: true } },
    },
  })) as { permissionOverrides?: { permissionName: string }[] } | null;
  if (!actor) throw new AgencyError(404, { error: "User not found" });
  const effective = getEffectivePermissions(actor);
  return effective.filter((perm) => isDelegatable(perm));
}

/**
 * Phase 206 (AGENCY-03, D-09): full-replace semantics — the sub-user's
 * permission-override set EXACTLY matches the validated grant list (insert
 * new grants, delete removed grants). Composition: role defaults ∪ grants
 * (utils/auth getEffectivePermissions unions overrides).
 */
export async function replaceSubUserPermissions(
  actorId: string,
  subUserId: string,
  grants: string[],
): Promise<number> {
  const ownership = await prisma.userSponsorship.findFirst({
    where: { subUserId, sponsorId: actorId, deletedAt: null },
  });
  if (!ownership) throw new AgencyError(404, { error: "User not found" });

  const validated = await validateGrantSet(actorId, grants);

  await prisma.$transaction(async (tx) => {
    const existing = await tx.userPermissionOverride.findMany({
      where: { userId: subUserId },
      select: { permissionName: true },
    });
    const existingSet = new Set(existing.map((row) => row.permissionName));
    const nextSet = new Set<string>(validated);
    const toDelete = [...existingSet].filter((perm) => !nextSet.has(perm));
    const toAdd = validated.filter((perm) => !existingSet.has(perm));
    if (toDelete.length > 0) {
      await tx.userPermissionOverride.deleteMany({
        where: { userId: subUserId, permissionName: { in: toDelete } },
      });
    }
    for (const perm of toAdd) {
      await tx.userPermissionOverride.create({
        data: { userId: subUserId, permissionName: perm, grantedBy: actorId },
      });
    }
  });

  await invalidateAuthCache(subUserId).catch(() => {});
  return validated.length;
}

/**
 * Phase 206 (AGENCY-02, D-05): disable/enable lifecycle. disabledAt gates
 * login + the auth chain (fail-closed); the sponsorship row SURVIVES a
 * disable (ceiling counts it until a future delete).
 */
export async function setSubUserDisabled(
  actorId: string,
  subUserId: string,
  disabled: boolean,
) {
  const ownership = await prisma.userSponsorship.findFirst({
    where: { subUserId, sponsorId: actorId, deletedAt: null },
  });
  if (!ownership) throw new AgencyError(404, { error: "User not found" });
  const user = await prisma.user.update({
    where: { id: subUserId },
    data: { disabledAt: disabled ? new Date() : null },
  });
  await invalidateAuthCache(subUserId).catch(() => {});
  return { id: user.id, disabledAt: user.disabledAt };
}

/**
 * quick 261116-pe7: SOFT removal of a sub-user from the actor's team.
 * One transaction does exactly two writes: it tombstones the sponsorship
 * (`deletedAt`, keyed on the fetched row's PK) and disables the account
 * (`disabledAt`). The tombstone is what frees the `maxSponsoredUsers` seat —
 * `getSponsorCeiling` and `listSubUsers` both read `deletedAt: null`; the
 * `disabledAt` write is the existing fail-closed login/middleware gate.
 *
 * NO data is deleted: not the account, not its artifacts, not its personal
 * workspace. The username and email therefore stay taken, so re-inviting the
 * same person answers 409 from `createSubUser`'s duplicate guard until an
 * administrator runs the hard delete in `routes/users.ts` — which remains the
 * ONLY destructive path. Side effect: the tombstone drops the user out of the
 * sponsor's `getVisibilityScope` set, so sponsor-scoped lists no longer show
 * that person's past or future events (an admin still sees everything).
 */
export async function removeSubUser(actorId: string, subUserId: string) {
  const ownership = await prisma.userSponsorship.findFirst({
    where: { subUserId, sponsorId: actorId, deletedAt: null },
  });
  if (!ownership) throw new AgencyError(404, { error: "User not found" });

  const removedAt = new Date();
  await prisma.$transaction(async (tx) => {
    // `ownership.id` (not subUserId) targets exactly the row the scoped
    // lookup resolved, so a filter surprise cannot reach another sponsor's row.
    await tx.userSponsorship.update({
      where: { id: ownership.id },
      data: { deletedAt: removedAt },
    });
    await tx.user.update({
      where: { id: subUserId },
      data: { disabledAt: removedAt },
    });
  });

  await invalidateAuthCache(subUserId).catch(() => {});
  return { id: subUserId, removed: true as const };
}

/**
 * Phase 206 (AGENCY-02, D-06): agency password reset — temp password +
 * mustChangePassword; returned EXACTLY ONCE, never logged.
 */
export async function resetSubUserPassword(actorId: string, subUserId: string) {
  const ownership = await prisma.userSponsorship.findFirst({
    where: { subUserId, sponsorId: actorId, deletedAt: null },
  });
  if (!ownership) throw new AgencyError(404, { error: "User not found" });

  const plainPassword = randomBytes(12).toString("base64url");
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(plainPassword, salt);
  await prisma.user.update({
    where: { id: subUserId },
    // Credential epoch stamped with the hash — the sub-user's pre-reset
    // sessions die immediately (cache invalidation below makes it visible).
    data: { passwordHash, salt, mustChangePassword: true, tokensValidAfter: new Date() },
  });
  await invalidateAuthCache(subUserId).catch(() => {});
  return { tempPassword: plainPassword };
}

export async function getSponsorCeiling(actorId: string) {
  const actor = await prisma.user.findUnique({
    where: { id: actorId },
    select: { maxSponsoredUsers: true },
  });
  const active = await prisma.userSponsorship.count({
    where: { sponsorId: actorId, deletedAt: null },
  });
  const max = actor?.maxSponsoredUsers ?? 0;
  return { maxSponsoredUsers: max, active, remaining: Math.max(0, max - active) };
}