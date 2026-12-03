// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { RoleView } from "./role-view";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Unknown entries are kept, never filtered: a permission introduced by a newer
 * server must survive a save from this UI, or editing a role here would quietly
 * revoke access someone granted elsewhere.
 */
function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

export function normalizeRole(raw: unknown): RoleView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const name = asString(record["name"]);
  if (!id || !name) return null;
  return {
    id,
    name,
    description: asString(record["description"]),
    isDefault: record["isDefault"] === true,
    permissions: asStringList(record["permissions"]),
    menuSections: asStringList(record["menuSections"]),
  };
}

export function normalizeRoles(raw: unknown): RoleView[] {
  if (!Array.isArray(raw)) return [];
  const roles: RoleView[] = [];
  for (const row of raw) {
    const role = normalizeRole(row);
    if (role) roles.push(role);
  }
  return roles;
}
