// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

/**
 * Phase 213 (VIS-01/02, D-07/D-08) — event-log query contract.
 *
 * P11 whitelist doctrine: the sort keys below are a SERVER-SIDE whitelist
 * mapped to real EventLog columns (schema-enterprise.prisma:133-141) —
 * never interpolate unvalidated input into a Prisma orderBy. The route
 * validates the raw query with `eventLogQuerySchema.safeParse` BEFORE any
 * key reaches the orderBy map; an unknown sortField is rejected 400 at the
 * schema boundary.
 */

// Consumed by the PRIVATE enterprise sibling repo (scoped event-log route);
// the community server validates the query inline. Tagged per the knip.json
// policy so the dead-code gate does not flag the shared surface — knip cannot
// see the `link:` sibling, which is absent on CI.
/**
 * @enterpriseConsumed
 * Sortable EventLog columns — every entry is a real column, nothing more.
 */
export const EVENT_LOG_SORT_KEYS = [
  "createdAt",
  "entityType",
  "action",
  "entityId",
  "userId",
] as const;

/** @enterpriseConsumed */
export type EventLogSortKey = (typeof EVENT_LOG_SORT_KEYS)[number];

/** @enterpriseConsumed */
export const EVENT_LOG_SORT_DIRECTIONS = ["asc", "desc"] as const;

/** @enterpriseConsumed */
export type EventLogSortDir = (typeof EVENT_LOG_SORT_DIRECTIONS)[number];

/**
 * Query contract for the scoped/sorted/filterable GET /api/event-logs route.
 * The "generato da" filter rides `userId` (uuid-validated — a foreign id is
 * rejected by the SERVICE against the visibleSet with an empty arm, never a
 * 400/403 enumeration oracle, D-07); sortField/sortDir are enum-whitelisted
 * (P11); limit/offset keep the existing offset pagination semantics.
 */
/** @enterpriseConsumed */
export const eventLogQuerySchema = z.object({
  entityType: z.string().min(1).optional(),
  entityId: z.string().min(1).optional(),
  userId: z.string().uuid().optional(),
  sortField: z.enum(EVENT_LOG_SORT_KEYS).optional(),
  sortDir: z.enum(EVENT_LOG_SORT_DIRECTIONS).optional(),
  limit: z.coerce.number().int().min(1).max(10000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

/** @enterpriseConsumed */
export type EventLogQuery = z.infer<typeof eventLogQuerySchema>;