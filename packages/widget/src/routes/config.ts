// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response, type Router as RouterType } from "express";
import crypto from "crypto";
import { widgetConfigResponseSchema } from "@simmetric-chat/shared";
import {
  bustWidgetConfig,
  loadWidgetConfigCached,
  peekCachedConfig,
  peekMemoryConfig,
} from "../services/widgetConfigCache";
import { getEnv } from "../config/env";
import { forwardedVisitorOrigin } from "../utils/visitorOrigin";
import { logger } from "../utils/logger";

const router: RouterType = Router();

/**
 * Phase 264 (D-15/D-16) — every config response passes through the wire-key
 * filter, so a key the contract does not declare (a stray `features` container
 * or an image flag) is dropped instead of forwarded to the iframe. The payload
 * is otherwise untouched: the internal server API remains the authority for
 * its shape, and this pass is the structural guarantee the widget cannot
 * inherit a licence feature from the workspace.
 */
const WIRE_KEYS = new Set(Object.keys(widgetConfigResponseSchema.shape));

export function toWireConfig(config: unknown): unknown {
  if (typeof config !== "object" || config === null || Array.isArray(config)) return config;
  return Object.fromEntries(Object.entries(config).filter(([key]) => WIRE_KEYS.has(key)));
}

/**
 * Constant-time comparison of the presented X-Api-Key against the expected
 * WIDGET_API_KEY (G-3, T-DRD-03). Byte-identical discipline to the server's
 * secretEquals (routes/documents.ts) and the collector's requireCollectorSecret
 * (ingest.ts): Buffer.from both sides, length mismatch → false (the guard is
 * load-bearing — crypto.timingSafeEqual throws on unequal lengths), then
 * crypto.timingSafeEqual. String `!==` short-circuits on the first differing
 * byte, leaking key length/prefix via timing.
 */
function secretEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

router.get("/:widgetId", async (req: Request<{ widgetId: string }>, res: Response) => {
  const widgetId = req.params.widgetId;

  // 20261014-wrl: the cache layers moved to services/widgetConfigCache.ts —
  // the SAME module the rate limiters consume, so both paths always share the
  // exact same widget:config:{widgetId} payload. Layer 1: Redis (shared
  // across widget-service instances); Layer 2: node-local memory.
  const peeked = await peekCachedConfig(widgetId);
  if (peeked) {
    res.json(toWireConfig(peeked));
    return;
  }

  const memCached = peekMemoryConfig(widgetId);
  if (memCached) {
    res.json(toWireConfig(memCached));
    return;
  }

  // Layer 3 — internal server API. loadWidgetConfigCached already repopulates
  // both layers on success (Redis setex with the pinned 5-minute TTL).
  try {
    const config = await loadWidgetConfigCached(widgetId, forwardedVisitorOrigin(req));
    res.json(toWireConfig(config));
  } catch (err: any) {
    if (err.response?.status === 404) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }
    // 151-02 (Task 7): upstream 402 = widget disabled by license (Community).
    // The iframe loader treats a failed config as "unavailable" — surface it
    // gracefully (503) instead of a generic 500.
    if (err.response?.status === 402) {
      res.status(503).json({ error: "Widget disabled" });
      return;
    }
    logger.error("[widget/config] Failed to get widget config", { error: err.message });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/:widgetId/cache-bust", async (req: Request<{ widgetId: string }>, res: Response) => {
  const widgetId = req.params.widgetId;
  // G-3 (T-DRD-03): timing-safe + fail-closed. The `!expected` arm is
  // defense-in-depth fail-closed — the Zod env schema makes an unset
  // WIDGET_API_KEY unreachable in practice (min(1) validation exits at boot).
  const expected = getEnv().WIDGET_API_KEY;
  const presented = String(req.headers["x-api-key"] ?? "");
  if (!expected || !secretEquals(presented, expected)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  // 20261014-wrl: the shared bust ALSO clears the widget's 24h rate-limit
  // counters (rl:widget:{widgetId}:*) and the failed-refresh negative marker
  // — a loosened limit must not leave already-throttled visitors pinned to
  // the stale budget (al-volo semantics). The WID-04 response shape
  // { busted, widgetId } is UNCHANGED (server-side caller + tests pin it);
  // the removed-counter count is logged for observability.
  const countersRemoved = await bustWidgetConfig(widgetId);
  logger.info("[widget/config] cache-bust", { widgetId, countersRemoved });
  res.json({ busted: true, widgetId });
});

export default router;