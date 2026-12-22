// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { AdminUser, UserRoleRef } from "./user-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeRoleRef(raw: unknown): UserRoleRef | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const name = asString(record["name"]);
  if (!id || !name) return null;
  return { id, name, isDefault: record["isDefault"] === true };
}

/**
 * `createdAt` arrives as an ISO string. Anything `Date.parse` cannot read is
 * reported as absent: a row that prints "Invalid Date" next to someone's name
 * is worse than a row that prints nothing.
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
 * Sponsorship ceiling: only a finite integer >= 0 survives. Null, absent,
 * negative, fractional, non-numeric or non-finite stored values collapse to
 * null — the client never invents a number (the fail-closed 0 lives on the
 * server).
 */
function asCeiling(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

export function normalizeAdminUser(raw: unknown): AdminUser | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const username = asString(record["username"]);
  if (!id || !username) return null;

  const roleRows = Array.isArray(record["roles"]) ? record["roles"] : [];
  const roles: UserRoleRef[] = [];
  for (const row of roleRows) {
    const role = normalizeRoleRef(row);
    if (role) roles.push(role);
  }

  return {
    id,
    username,
    email: asString(record["email"]) ?? "",
    createdAt: asTimestamp(record["createdAt"]),
    roles,
    permissions: asStringList(record["permissions"]),
    maxSponsoredUsers: asCeiling(record["maxSponsoredUsers"]),
  };
}

export function normalizeAdminUsers(raw: unknown): AdminUser[] {
  if (!Array.isArray(raw)) return [];
  const users: AdminUser[] = [];
  for (const row of raw) {
    const user = normalizeAdminUser(row);
    if (user) users.push(user);
  }
  return users;
}
