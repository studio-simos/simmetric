// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import rateLimit, { type RateLimitRequestHandler, ipKeyGenerator } from "express-rate-limit";
import RedisStore from "rate-limit-redis";
import type { Request } from "express";
import { getEnv } from "../config/env";
import { getRedis, isRedisAvailable } from "../services/redisService";
import { resolveClientIp } from "../utils/clientIp";
import { resolveConfigForLimiter } from "../services/widgetConfigCache";

const isDev = getEnv().NODE_ENV !== "production";

// Per-widget "no limits" bypass constant (0 = unlimited tri-state). The
// stored convention is null = global default, 0 = unlimited, positive int =
// custom limit — but express-rate-limit v7+ treats a computed max of 0 as
// block-ALL requests, so the limiters translate a cached 0 into a max so
// large it is never reached in practice. Int32 max (2147483647) is safe for
// the Redis counter store and renders in standard rate-limit headers.
// Rationale: a huge max is the documented express-rate-limit bypass for "no
// limit" (the docs recommend skip or a large max) — reusing the existing
// async `max` keeps ONE Redis read per request instead of adding a second
// Redis-reading `skip` callback.
const WIDGET_UNLIMITED_MAX = 2147483647;

// Exported key generators for testability (express-rate-limit v8 doesn't expose keyGenerator on handler).
// SEC-02: key on the widgetId from the URL path so throttling is per-tenant
// (per-Widget). The widgetChatLimiter is mounted at `/api/chat` (index.ts:38)
// BEFORE the `:widgetId` route param is parsed by the chat router, so
// req.params.widgetId is NOT populated here — the tenant id is read from
// req.originalUrl instead. This is the value that is actually present on the
// INBOUND browser request: the Preact client (useWidgetChat.ts) sends only
// `Content-Type` + `X-Session-Token`; `X-Api-Key` is an OUTBOUND header the
// widget service adds when proxying to the main server (routes/chat.ts:120),
// never sent by the browser, so it must NOT be used as the inbound key (it
// would always miss → collapse to the IP fallback → no per-tenant isolation).
// Do NOT key on the authenticated user id — server apiKeyMiddleware sets a
// constant service-account-001 for all widget traffic, which would collapse
// every widget into a single bucket. Fall back to ipKeyGenerator(req.ip)
// (malformed URL with no parseable widgetId), then "unknown".
export function chatKeyGenerator(req: Request): string {
  const widgetId = extractWidgetId(req);
  if (widgetId) {
    return `widget:${widgetId}`;
  }
  return req.ip ? ipKeyGenerator(req.ip) : "unknown";
}

// widgetChatLimiter is mounted at /api/chat (index.ts:38); the :widgetId
// segment sits immediately after the mount path, so parse it from the original
// URL. Tolerates query strings / trailing path (e.g. /api/chat/<id>/stream).
// Intentionally not exported — internal helper of this module's limiters
// (Phase 180 sweep: the export had no production consumers).
function extractWidgetId(req: Request): string | undefined {
  const match = req.originalUrl?.match(/^\/api\/chat\/([^/?#]+)/);
  return match ? match[1] : undefined;
}

// 20261014-wrl: shared per-widget max resolver for BOTH limiters below, built
// on the widgetConfigCache fetch chain (Redis → node-local memory → fresh
// upstream refresh on cache miss, negative-cached 30s on upstream failure).
// The upstream refresh closes the "cache miss → silent global default" hole:
// the widget:config:{widgetId} key is populated only by /api/config/:widgetId
// page loads and DELETED by every PUT-driven cache-bust, so after an admin
// changes the limits the limiters used to keep running the hardcoded defaults
// (5 msgs/day + 30 req/min prod) even when the DB stored 0 = unlimited. With
// this chain the FIRST request after a bust re-populates the cache from the
// live DB values, and the global defaults remain only a last resort for an
// unresolvable widget (no widgetId in URL / upstream down / Redis off).
async function resolveWidgetMax(
  req: Request,
  field: "rateLimitPerMinute" | "sessionLimitPerDay",
  devDefault: number,
  prodDefault: number,
): Promise<number> {
  const widgetId = extractWidgetId(req);
  if (widgetId) {
    const config = await resolveConfigForLimiter(widgetId);
    if (config) {
      const value = config[field];
      // 0 = unlimited ("no limits") → bypass via a never-reached max (never
      // return 0 — express-rate-limit v7+ blocks all on max=0).
      if (value === 0) return WIDGET_UNLIMITED_MAX;
      if (value != null && value > 0) return value;
      // null (global-default convention) / negative (defensive) → fall through
    }
  }
  return isDev ? devDefault : prodDefault;
}

// 20261014-ipfix: the proxy chain (Cloudflare → Traefik → nginx → widget) is
// deeper than `trust proxy`, 1 trusts — req.ip collapsed EVERY visitor into
// the ingress IP (observed: everyone keyed on 10.0.3.2, all per-IP limits
// degenerated to site-wide). resolveClientIp prefers CF-Connecting-IP (set by
// Cloudflare, not spoofable through CF) and falls back to req.ip.
export function sessionKeyGenerator(req: Request): string {
  const ip = resolveClientIp(req);
  return ip ? ipKeyGenerator(ip) : "unknown";
}

// 151-02 (G-151-1b): daily budget key — per-widget + per-IP composite. The
// daily message budget belongs to each VISITOR per widget (unlike
// widgetChatLimiter's per-widget-only burst cap). Exported for testability
// (express-rate-limit v8 doesn't expose keyGenerator on handler).
export function dailyKeyGenerator(req: Request): string {
  const widgetId = extractWidgetId(req);
  if (widgetId) {
    // 20261014-ipfix: prefer the REAL visitor IP (CF-Connecting-IP behind
    // Cloudflare) so the daily budget is per VISITOR even behind the ingress,
    // instead of one site-wide bucket.
    return `widget:${widgetId}:${resolveClientIp(req) ?? "unknown"}`;
  }
  return req.ip ? ipKeyGenerator(req.ip) : "unknown";
}

// Helper: create rate-limit-redis store when Redis is available
function createRedisStore() {
  const redis = getRedis();
  if (!redis) return undefined;
  return new RedisStore({
    prefix: "rl:",
    sendCommand: (...args: string[]) => (redis as any).call(...args),
  });
}

// SEC-02 D-06: per-tenant (per-Widget, keyed on widgetId from the URL path)
// 30 req/min prod / 200 req/min dev over a 60s window. The widgetChatLimiter is
// the sole chokepoint on /api/chat (mounted at packages/widget/src/index.ts:38).
// The server-side apiRateLimiter skips requests carrying X-Widget-Id so this
// limiter is authoritative.
//
// D-05, Open Q1, Pitfall 4 (20261014-wrl update): max resolves
// rateLimitPerMinute via the shared widget config cache module
// (services/widgetConfigCache.ts): Redis → node-local memory → FRESH upstream
// fetch on cache miss (with a 30s negative cache on upstream failure). The
// limiter runs BEFORE sessionMiddleware (index.ts:38), so req.widgetConfig is
// NOT populated. Tri-state (0 = unlimited): cached 0 → WIDGET_UNLIMITED_MAX
// (the limiter is effectively bypassed — express-rate-limit v7+ would block
// ALL requests on max=0), positive int → custom limit, null/absent/negative
// (defensive) → global default (30 prod / 200 dev). The global default is
// the LAST resort (unresolvable widget only), never a silent cache-miss
// default — see resolveWidgetMax.
export const widgetChatLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: (async (req: Request): Promise<number> => {
    return resolveWidgetMax(req, "rateLimitPerMinute", 200, 30);
  }) as any,  // D-01: express-rate-limit v8 supports async max at runtime; TS types lack Promise variant
  keyGenerator: chatKeyGenerator as any,
  store: createRedisStore(),
  message: { error: "Rate limit exceeded", retryAfter: "60" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-widget daily MESSAGE limit (151-02, G-151-1b). 24h window; per-widget +
// per-IP composite key (the daily budget is per VISITOR per widget, unlike
// widgetChatLimiter's per-widget-only burst cap). max resolves
// sessionLimitPerDay via resolveWidgetMax (the shared widgetConfigCache fetch
// chain — Redis → memory → fresh upstream refresh on cache miss with a 30s
// negative cache on upstream failure; 20261014-wrl). Tri-state identical to
// the chat limiter (0 = unlimited bypass, positive int = custom limit).
// Mounted on the chat router BEFORE widgetChatLimiter (index.ts) so the
// daily cap is checked first. The widgetId IS in the URL path
// (/api/chat/:widgetId/stream), so extractWidgetId(req) is used — no body
// parsing needed.
export const widgetDailyMessageLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 24 * 60 * 60 * 1000, // 24 hours
  max: (async (req: Request): Promise<number> => {
    return resolveWidgetMax(req, "sessionLimitPerDay", 50, 5);
  }) as any, // D-01: express-rate-limit v8 supports async max at runtime; TS types lack Promise variant
  keyGenerator: dailyKeyGenerator as any,
  store: createRedisStore(),
  message: { error: "Daily message limit reached", retryAfter: "86400" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-IP: high anti-spam cap on session creations (151-02, G-151-1b). Widget
// VIEWS must never count against the daily message budget — the session
// endpoint is POSTed on every widget load (useWidgetChat.ts mount), so the old
// 5/day cap burned the budget on views. 50/day per IP (500 dev) is still
// spam-protection but decoupled from the message limit (enforced by
// widgetDailyMessageLimiter on the send path).
export const widgetSessionLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 24 * 60 * 60 * 1000, // 24 hours
  max: isDev ? 500 : 50,
  keyGenerator: sessionKeyGenerator as any,
  message: { error: "Daily conversation limit reached", retryAfter: "86400" },
  standardHeaders: true,
  legacyHeaders: false,
});

// Lead submission: 3 per IP per hour (strict to prevent spam). 20261014-ipfix:
// EXPLICIT keyGenerator — the Express default keys on req.ip, which behind the
// multi-hop proxy chain collapsed to one shared IP (site-wide 3 leads/hour).
export function leadKeyGenerator(req: Request): string {
  const ip = resolveClientIp(req);
  return ip ? ipKeyGenerator(ip) : "unknown";
}

export const widgetLeadLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 30 : 3,
  keyGenerator: leadKeyGenerator as any,
  message: { error: "Too many lead submissions. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});