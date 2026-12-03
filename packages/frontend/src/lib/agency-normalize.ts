// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { AgencyCeiling, AgencySubUser, CreatedSubUser } from "./agency-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/**
 * A date `Date.parse` cannot read is reported as absent: a row printing
 * "Invalid Date" next to someone's name is worse than a row printing nothing.
 */
function asTimestamp(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  return Number.isNaN(Date.parse(text)) ? null : text;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

/**
 * Accepts both the `{ users: [...] }` envelope the route sends and a bare
 * array, so a future shape change degrades to "reads something" rather than
 * "reads nothing". A row without `id` or `username` cannot be acted on and is
 * dropped; every other field degrades in place.
 */
export function normalizeAgencySubUsers(raw: unknown): AgencySubUser[] {
  const list = Array.isArray(raw) ? raw : (asRecord(raw)?.["users"] ?? null);
  if (!Array.isArray(list)) return [];
  const rows: AgencySubUser[] = [];
  for (const item of list) {
    const record = asRecord(item);
    if (!record) continue;
    const id = asString(record["id"]);
    const username = asString(record["username"]);
    if (!id || !username) continue;
    rows.push({
      id,
      username,
      email: asString(record["email"]) ?? "",
      disabledAt: asTimestamp(record["disabledAt"]),
      mustChangePassword: record["mustChangePassword"] === true,
      createdAt: asTimestamp(record["createdAt"]),
      permissions: asStringList(record["permissions"]),
    });
  }
  return rows;
}

/** `null` when the body is unreadable — the caller shows no badge rather than "0 / 0". */
export function normalizeAgencyCeiling(raw: unknown): AgencyCeiling | null {
  const record = asRecord(raw);
  if (!record) return null;
  return {
    maxSponsoredUsers: asCount(record["maxSponsoredUsers"]),
    active: asCount(record["active"]),
    remaining: asCount(record["remaining"]),
  };
}

/**
 * The delegatable set is the server's answer, never a client constant: it is
 * the sponsor's effective permissions minus the non-delegable denylist.
 */
export function normalizeDelegatablePermissions(raw: unknown): string[] {
  return asStringList(asRecord(raw)?.["permissions"]);
}

export function normalizeCreatedSubUser(raw: unknown): CreatedSubUser | null {
  const record = asRecord(raw);
  if (!record) return null;
  const user = asRecord(record["user"]);
  if (!user) return null;
  const id = asString(user["id"]);
  const username = asString(user["username"]);
  if (!id || !username) return null;
  return {
    id,
    username,
    email: asString(user["email"]) ?? "",
    mustChangePassword: user["mustChangePassword"] === true,
    generatedPassword: asString(record["generatedPassword"]),
  };
}

/** The reset answer. The value is a secret: never logged, never cached. */
export function normalizeTempPassword(raw: unknown): string | null {
  return asString(asRecord(raw)?.["tempPassword"]);
}
