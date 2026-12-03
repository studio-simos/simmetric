// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Quick 261005-scn (WOWN-01, D-03): per-owner widget ceiling enforcement.
 *
 * Semantics mirror agencyUserService's maxSponsoredUsers lattice (Agency-02):
 *   - User.widgetQuotaLimit (DB) is the ceiling; NULL resolves 0 — FAIL-CLOSED
 *     (a plain user creates nothing until an admin assigns the quota; zero
 *     behavior change for untouched installs is guaranteed by the fail-closed
 *     arm being the default).
 *   - Admins bypass (terminal grant) — the route never consults this for
 *     admin actors.
 *   - The read is FRESH (never the authMiddleware user cache — Pitfall 9, the
 *     quota flips bind immediately). The create route re-checks
 *     count-inside-request; a cross-request race (parallel creates) resolves
 *     within one count drift — the widget ceiling is a soft quota (no TOCTOU
 *     transaction here; the agency hard-limit precedent documents when to
 *     escalate).
 *   - Breach shape mirrors the agency family: 409 { error, quota: "widgets" }.
 */

import type { QuotaBreachPayload } from "@simmetric-chat/shared";
import { quotaBreach } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { logEvent } from "../services/eventLogService";

export interface WidgetQuotaState {
  /** Resolved ceiling (widgetQuotaLimit ?? 0 — fail-closed). */
  ceiling: number;
  /** Owned widgets (deletedAt: null) — the counted surface. */
  owned: number;
  /** max(0, ceiling - owned). */
  remaining: number;
}

/** Fresh per-user quota state (never the auth cache — Pitfall 9). */
export async function getWidgetQuotaFor(userId: string): Promise<WidgetQuotaState> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { widgetQuotaLimit: true },
  });
  const ceiling = user?.widgetQuotaLimit ?? 0;
  const owned = await prisma.widget.count({
    where: { createdBy: userId, deletedAt: null },
  });
  return { ceiling, owned, remaining: Math.max(0, ceiling - owned) };
}

export type WidgetCreateQuotaVerdict =
  | { ok: true; state: WidgetQuotaState }
  | { ok: false; body: QuotaBreachPayload };

/** The create-arm gate: owned >= ceiling → 409-shaped body (route maps the status). */
export async function assertWidgetCreateQuota(userId: string): Promise<WidgetCreateQuotaVerdict> {
  const state = await getWidgetQuotaFor(userId);
  if (state.owned >= state.ceiling) {
    return {
      ok: false,
      body: quotaBreach("widgets", "Widget ceiling reached"),
    };
  }
  return { ok: true, state };
}

export interface WidgetQuotaRows {
  rows: Array<{
    id: string;
    username: string;
    firstName: string | null;
    lastName: string | null;
    avatar: string | null;
    ceiling: number | null;
    owned: number;
  }>;
  total: number;
  page: number;
  limit: number;
}

/** The admin quota-table feed: per-user identity + owned count + ceiling
 *  (NULL ceiling = unassigned → fail-closed 0 at the create arm). ?q filters
 *  the directory; paged (default 20). */
export async function listWidgetQuotaRows(opts: {
  q?: string;
  page?: number;
  limit?: number;
}): Promise<WidgetQuotaRows> {
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const q = opts.q?.trim();
  const where = q
    ? {
        OR: [
          { username: { contains: q } },
          { firstName: { contains: q } },
          { lastName: { contains: q } },
        ],
      }
    : {};

  const users = await prisma.user.findMany({
    where,
    select: {
      id: true,
      username: true,
      firstName: true,
      lastName: true,
      avatar: true,
      widgetQuotaLimit: true,
    },
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * limit,
    take: limit,
  });
  const [total, counts] = await Promise.all([
    prisma.user.count({ where }),
    prisma.widget.groupBy({
      by: ["createdBy"],
      where: {
        createdBy: { in: users.map((u) => u.id) },
        deletedAt: null,
      },
      _count: { _all: true },
    }),
  ]);

  const countByUser = new Map(counts.map((c) => [c.createdBy, c._count._all]));
  return {
    rows: users.map((u) => ({
      id: u.id,
      username: u.username,
      firstName: u.firstName,
      lastName: u.lastName,
      avatar: u.avatar,
      ceiling: u.widgetQuotaLimit,
      owned: countByUser.get(u.id) ?? 0,
    })),
    total,
    page,
    limit,
  };
}

export type WidgetQuotaSetResult =
  | { ok: true; userId: string; ceiling: number | null }
  | { ok: false; reason: "user_not_found" };

/** Admin ceiling write: int assigns, null clears (back to unassigned/
 *  fail-closed). Audit-logged via logEvent (agency visibility-write idiom). */
export async function setWidgetQuota(
  userId: string,
  limit: number | null,
  actorId: string,
): Promise<WidgetQuotaSetResult> {
  const user = await prisma.user.findFirst({
    where: { id: userId },
    select: { id: true },
  });
  if (!user) {
    return { ok: false, reason: "user_not_found" };
  }
  await prisma.user.update({
    where: { id: userId },
    data: { widgetQuotaLimit: limit },
  });
  logger.info("[widgetQuota] ceiling set", { userId, limit, actorId });
  // Audit (agency visibility-write idiom — enterprise-plugin delegate;
  // community no-ops).
  logEvent("user", userId, "user.widget_quota.updated", actorId, { limit }).catch(() => {});
  return { ok: true, userId, ceiling: limit };
}