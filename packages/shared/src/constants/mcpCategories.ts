// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 293 (MCP-04, D-15) — the canonical MCP marketplace category vocabulary
 * shared by the server seed and the frontend marketplace. One ordered list so
 * the catalog seed and the UI grouping cannot drift: `other` is always last
 * and is the UI fallback for any non-canonical or legacy category value.
 */
export const MCP_CATEGORY_IDS = [
  "productivity",
  "communication",
  "software-development",
  "design",
  "data-analytics",
  "marketing",
  "payments",
  "project-management",
  "storage-files",
  "observability",
  "database",
  "search",
  "documentation",
  "security",
  "ai-models",
  "other",
] as const;

export type McpCategoryId = (typeof MCP_CATEGORY_IDS)[number];

/**
 * Phase 293 (MCP-03, D-11) — honest availability states for a catalog entry:
 * a UI badge is localized from this closed enum and the stored note explains
 * a non-available state.
 */
export const MCP_AVAILABILITY_STATUSES = [
  "available",
  "partner_gated",
  "self_hosted",
  "unavailable",
] as const;

export type McpAvailabilityStatus = (typeof MCP_AVAILABILITY_STATUSES)[number];

/** Exact membership: a canonical id and nothing else (no trimming). */
export function isCanonicalMcpCategory(value: unknown): value is McpCategoryId {
  return typeof value === "string" && (MCP_CATEGORY_IDS as readonly string[]).includes(value);
}

/**
 * A canonical category id for any raw value: a canonical id passes through,
 * everything else (empty, absent, unknown, legacy free-form) maps to `other`.
 */
export function normalizeMcpCategory(raw: unknown): McpCategoryId {
  if (typeof raw !== "string") return "other";
  const trimmed = raw.trim();
  return isCanonicalMcpCategory(trimmed) ? trimmed : "other";
}
