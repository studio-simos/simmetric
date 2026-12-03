// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { RoleVisibilityEntry } from "./visibility-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * `null` means "the payload is not a section list" — an empty array would be
 * indistinguishable from a role that resolves to no sections at all, and the
 * dialog would happily offer to save nothing.
 */
export function normalizeRoleVisibility(raw: unknown): RoleVisibilityEntry[] | null {
  const record = asRecord(raw);
  if (!record) return null;
  const rows = record["sections"];
  if (!Array.isArray(rows)) return null;

  const sections: RoleVisibilityEntry[] = [];
  for (const row of rows) {
    const entry = asRecord(row);
    if (!entry) continue;
    const sectionKey = asString(entry["sectionKey"]);
    if (!sectionKey) continue;
    sections.push({
      sectionKey,
      visible: entry["visible"] !== false,
      source: entry["source"] === "override" ? "override" : "default",
      canModify: entry["canModify"] === true,
      parentTab: asString(entry["parentTab"]),
    });
  }
  return sections;
}
