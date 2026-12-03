// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Where a limit comes from. `unlimited` and `unset` both mean "no limit":
 * the server distinguishes them, the person reading the panel cannot, so the
 * UI does not pretend to.
 */
export const QUOTA_SOURCES = ["override", "tier", "preset", "unlimited", "unset"] as const;
export type QuotaSource = (typeof QUOTA_SOURCES)[number];

/**
 * The spend block. `limitCents` is `null` when there is no ceiling, which is
 * not the same as a ceiling of zero — a zero budget would be a different,
 * deliberate state.
 */
export interface QuotaCost {
  limitCents: number | null;
  /**
   * The € ceiling the server resolved and sent. Never recomputed from
   * `limitCents`: a currency the server did not print is a number the person
   * reading the panel was never promised.
   */
  limitEur: number | null;
  usedCents: number;
  nextResetAt: string | null;
  source: QuotaSource;
  /** The named plan, only when the server keyed the cost resolution to one. */
  tier: string | null;
}

/**
 * The token block. `limit` is `null` when the server resolved no ceiling
 * (whether because the wall is unset or exempt) — an absent limit stays
 * absent, never zero.
 */
interface QuotaTokens {
  limit: number | null;
  used: number;
  source: QuotaSource;
}

/**
 * The storage block, in DECIMAL gigabytes: the server divides bytes by
 * 1_000_000_000, so the panel must not print binary units next to a limit
 * expressed in GB.
 */
export interface QuotaStorage {
  limitGb: number | null;
  usedBytes: number;
  source: QuotaSource;
}

/**
 * One user's quota as `GET /quota/:userId` and the admin `PUT` return it.
 *
 * `tokens` is nullable only when the payload carried no block at all: a
 * missing block is "nothing to say", which is not the same as a zeroed one.
 * `resetAnchorDate` is the recurring 30-day anchor the server stores, sent so
 * the dialog can preselect it instead of clearing it on the next save.
 */
export interface QuotaUsage {
  userId: string;
  cost: QuotaCost;
  storage: QuotaStorage | null;
  tokens: QuotaTokens | null;
  resetAnchorDate: string | null;
}
