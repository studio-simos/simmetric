// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (S-251-12 review hardening) — widget id shape.
 *
 * Widget rows use `id String @id @default(uuid())`. The id is interpolated
 * into the internal server URL (`/api/internal/widget/:id/config`) and used as
 * a cache key, so a value containing `..`, `/`, `%`, `?` or `#` must never
 * reach either. One predicate, used by the CORS resolver and the API client.
 */
const WIDGET_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isWidgetId(value: unknown): value is string {
  return typeof value === "string" && WIDGET_ID_RE.test(value);
}
