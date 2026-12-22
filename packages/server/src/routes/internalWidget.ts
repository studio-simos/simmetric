// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response, type NextFunction } from "express";
import crypto from "crypto";
import { z } from "zod";
import { apiKeyMiddleware } from "../middleware/auth";
import { requireFeature } from "../middleware/license";
import { widgetSessionCreateSchema, widgetSessionIncrementSchema, widgetSearchRequestSchema, widgetLeadSubmitSchema, widgetChatRequestSchema, widgetLinkArchiveBodySchema, WIDGET_LOCALES, normalizeChatMemoryMode, resolveChatMemoryValue } from "@simmetric-chat/shared";
import type { WidgetConfigResponseInput, WidgetCredits, WidgetSuggestedQuestions, WidgetLocalizedTexts, HybridSearchFilters } from "@simmetric-chat/shared";
import { widgetLeadLimiter } from "../middleware/rateLimit";
import { hybridSearchWithRerank } from "../services/hybridSearchService";
import { sanitizeFreeWidgetHtml, sanitizeApprovedWidgetHtml } from "../services/htmlSanitizeService";
import { decideOrigin, parseAllowedOrigins, type OriginPolicy } from "../services/widgetOriginMatch";
import { resolveWidgetCreditsVisible } from "../services/widgetCreditsService";

/** Quick 261020-x8b follow-up: the payload spread helper for the per-locale
 *  booking HTML serve-time sanitize. Returns { localizedTexts: copy } with
 *  every locale's contactBookingHtml re-sanitized through the FREE profile
 *  (a value that sanitizes to empty is dropped, mirroring the PUT's
 *  write-side loop). Absent/null blob → {} (no key — byte-identical shape). */
function sanitizeLocalizedBookingHtml(
  blob: unknown,
): { localizedTexts?: WidgetLocalizedTexts | null } {
  // null blob → null verbatim (the Phase 126 pin: "passes null blobs through
  // as null, not omitted").
  if (blob === null || blob === undefined) return { localizedTexts: null };
  if (typeof blob !== "object" || Array.isArray(blob)) return {}; // defensive: unexpected shape passes untouched by the spread omission
  const out: Record<string, Record<string, unknown>> = {};
  for (const [locale, fields] of Object.entries(blob as Record<string, unknown>)) {
    if (!fields || typeof fields !== "object") { out[locale] = fields as Record<string, unknown>; continue; }
    const copy: Record<string, unknown> = { ...(fields as Record<string, unknown>) };
    const booking = copy["contactBookingHtml"];
    if (typeof booking === "string" && booking) {
      const clean = sanitizeFreeWidgetHtml(booking);
      if (clean) copy["contactBookingHtml"] = clean;
      else delete copy["contactBookingHtml"];
    }
    out[locale] = copy;
  }
  return { localizedTexts: out };
}
import { linkArchive } from "../services/chatArchiveService";
import { resolveAccessContext, resolveRetrievalDocumentIds, canAccessChat, type AccessContext } from "../services/accessService";
import { resolveWidgetQuotaPrincipal } from "../services/quotaService";
import { isFeatureEnabled } from "../services/licenseService";
import prisma from "../utils/prisma";
import { runInTenant } from "../utils/tenantContext";
import { logger } from "../utils/logger";
import { handleChatStream } from "./chat";
import { resolveWidgetSystemPrompt } from "../services/widgetChatPrompt";

// Phase 252 (S-251-14): the body contract lives in the shared barrel
// (widgetLinkArchiveBodySchema) and inherits archiveId from linkArchiveSchema.

const router = Router();

// All internal widget endpoints require API key auth (D-12)
router.use(apiKeyMiddleware);

// 151-02 (G-151-1b, Task 7): the widget RUNTIME is an Enterprise feature —
// config, session, chat/stream, search, lead. The admin area is already gated
// (widgets.ts requireFeature), but a Community install kept serving the
// embeddable widget on client sites through this API-key-only surface. Gate
// the WHOLE internal router: 402 { error, feature: "widget_enabled", tier }
// on every route when the flag is off.
router.use(requireFeature("widget_enabled"));

// Phase 185 (SAAS-04a, D-08 / T-185-07; CR-01 gap-closure 185-05): widget-row
// org resolution — ROUTER-LEVEL tenant slot for the non-JWT widget principal.
//
// The org comes from the WIDGET ROW via its WidgetWorkspace whitelist →
// workspace.organizationId — NEVER from the widget-service account's
// membership (Pitfall 5: two independent identity dimensions; the service
// account's API key carries the DEFAULT org, so deriving org from
// req.user's membership would scope every widget chat to the default org).
// Client input NEVER supplies the org (T-185-09): the identity field only
// ever SELECTS the widget row; the org is read from the DB chain behind it.
//
// CR-01 (185-REVIEW): the widget CLIENT sends X-Widget-Id on exactly one
// call (POST /chat/stream) — the widget service itself carries the widget
// identity for every other endpoint in its body/path. The slot therefore
// resolves the widget row from the IDENTITY SOURCE EACH ENDPOINT NATURALLY
// CARRIES (identity-per-endpoint), keeping the widget package byte-identical:
//   1. X-Widget-Id header          → POST /chat/stream
//   2. req.body.widgetId           → POST /search, POST /session, POST /lead
//   3. path param (/:id/config)    → GET /:id/config
//   4. WidgetSession by token      → GET /session/:token,
//                                    PATCH /session/:token/increment,
//                                    PATCH /session/:token/chat/archive
// A request carrying NO resolvable identity for its endpoint passes through
// UNRESOLVED — the handler's own validation then produces the byte-identical
// 400/401 (those arms touch no tenant data). Once identity IS resolvable,
// unknown/inactive widget → 404 and empty whitelist → 404, fail-closed
// (D-02), with the byte-identical shapes.
//
// The resolved row is STASHED on req.tenantWidget and ALL handlers consume
// the stash instead of re-running the identical findFirst (WR-05: one
// resolution per request, one identity source per endpoint — the
// header-vs-body divergence concern is structurally closed).
//
// Error shapes are byte-identical to the per-route widget resolution the
// handlers already ran (400 missing header on /chat/stream / 404
// unknown-inactive widget / 404 empty whitelist). Widget response payloads
// stay byte-identical — the org NEVER appears in any widget response.

/** The widget row shape the handlers consume from the req.tenantWidget stash. */
interface WidgetWithWhitelist {
  id: string;
  isActive: boolean;
  leadCaptureEnabled: boolean;
  archiveId: string | null;
  responseProviderId: string | null;
  responseModel: string | null;
  // 260917-mz6: grounding prompt + contact options + lead timing columns.
  systemPrompt: string | null;
  contactConfig: unknown;
  leadCaptureTiming: "start" | "end" | "timeout" | null;
  leadCaptureTimeoutSeconds: number | null;
  // 260917-qoh: per-widget privacy URL for the lead-card consent link.
  privacyUrl: string | null;
  // Quick 261020-gf5: the per-widget cost-attribution override — threaded to
  // the chat stream's principal resolution (never client-influenced).
  costAttributionUserId: string | null;
  // Phase 212 (WIDGET-05/06, D-05/D-06): the HTML booking lane columns.
  contactHtml: string | null;
  snippetId: string | null;
  // Quick 261020-v7b (BOOKING-TIMING): the booking-frame display mode.
  bookingShowMode: "inline" | "end" | "question" | null;
  // 182 org point (snippet resolution is org-scoped by the WIDGET's org).
  organizationId: string;
  workspaces: Array<{ workspaceId: string }>;
  // 2026-10-25: the columns the config handler passes through to res.json were
  // falling back to the index signature's `unknown` — the payload could drift
  // from the shared wire contract with nothing to notice. Declared here so the
  // `WidgetConfigResponse` annotation on the payload actually checks something.
  name: string;
  welcomeMessage: string | null;
  fallbackMessage: string | null;
  position: "bottom-right" | "bottom-left";
  primaryColor: string | null;
  botName: string | null;
  logoUrl: string | null;
  avatarUrl: string | null;
  autoOpenDelay: number | null;
  autoOpenUrlPatterns: string | null;
  exitIntentEnabled: boolean | null;
  exitIntentCooldownMs: number | null;
  leadCapturePrompt: string | null;
  rateLimitPerMinute: number | null;
  sessionLimitPerDay: number | null;
  // Quick 261116-prz: the client-side chat-memory window columns.
  chatMemoryMode: string | null;
  chatMemoryValue: number | null;
  fallbackLocale: string | null;
  suggestedQuestions: WidgetSuggestedQuestions | null;
  credits: WidgetCredits | null;
  localizedTexts: WidgetLocalizedTexts | null;
  // Quick 261117-fqz: the JSON-encoded per-widget origin allowlist.
  // `null` / blank / `"[]"` mean unrestricted; a malformed blob denies on the
  // session path (see decideOrigin in services/widgetOriginMatch.ts). Declared
  // here because the index signature would otherwise type the read as `unknown`.
  allowedOrigins: string | null;
  // The remaining columns pass through verbatim (branding/triggers) — the
  // index signature keeps the stash structurally compatible with the full
  // Prisma row + test mocks.
  [key: string]: unknown;
}

/**
 * Phase 252 (S-251-12): the client-facing allowlist, derived through the one
 * server parser. `unconfigured` stays `null` (unrestricted, byte-parity with
 * the legacy embed); `malformed` becomes `[]` so the widget's frame-ancestors
 * fails CLOSED instead of widening to `*`; configured origins pass through.
 */
function allowedOriginsForClient(blob: unknown): string[] | null {
  const parsed = parseAllowedOrigins(blob);
  if (parsed.kind === "configured") return [...parsed.origins];
  if (parsed.kind === "malformed") return [];
  return null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Widget row resolved ONCE by widgetTenantContext (185-05 CR-01/WR-05) — handlers consume the stash, never re-query. */
      tenantWidget?: WidgetWithWhitelist;
    }
  }
}

/**
 * Identity source per endpoint (CR-01): returns the field that SELECTS the
 * widget row for this request's route, its origin policy, or null when the
 * endpoint's natural identity is absent (handler-owned 400/401 arms stay
 * byte-identical). Mirrors the router's registration order (/:id/config before
 * /session/:token).
 *
 * Quick 261117-fqz: the fixed path operands are compared case-insensitively,
 * mirroring Express's default case-insensitive routing. Without this a
 * non-canonical casing (`POST /SESSION`) would reach a route handler while
 * this resolver returned null — i.e. outside the tenant context and therefore
 * outside the origin check. Only the comparison operands are lowercased; the
 * widget id and the session token keep their original casing.
 */
function resolveWidgetIdentity(
  req: Request,
): {
  identity: { widgetId: string } | { sessionToken: string };
  originPolicy: OriginPolicy;
} | null {
  const method = req.method.toUpperCase();
  const p = req.path.toLowerCase();
  const segs = req.path.split("/").filter(Boolean);

  // (1) POST /chat/stream — the one endpoint whose identity rides the header.
  if (method === "POST" && p === "/chat/stream") {
    const widgetId = req.headers["x-widget-id"] as string | undefined;
    // Session policy: the stream persists chat rows and runs the agent.
    return widgetId ? { identity: { widgetId }, originPolicy: "session" } : null;
  }
  // (2) POST /search | /session | /lead — body.widgetId (express.json has
  // run before routing, so the parsed body is readable here).
  if (
    method === "POST" &&
    (p === "/search" || p === "/session" || p === "/lead")
  ) {
    const widgetId = (req.body as Record<string, unknown> | undefined)?.widgetId;
    return typeof widgetId === "string" && widgetId.length > 0
      ? { identity: { widgetId }, originPolicy: "session" }
      : null;
  }
  // (3) GET /:id/config — path-param identity (registration order: this
  // pattern matches before /session/:token, so it is checked first). This is
  // the iframe DOCUMENT render path: it creates no session and serves no
  // tenant data, so it keeps the permissive "render" policy.
  if (method === "GET" && segs.length === 2 && segs[1]!.toLowerCase() === "config") {
    return { identity: { widgetId: segs[0]! }, originPolicy: "render" };
  }
  // (4) Session-token routes — the WidgetSession row (by token) carries the
  // widgetId. GET /session/:token (2 segs) + both PATCH arms (3-4 segs).
  if (method === "GET" && segs.length === 2 && segs[0]!.toLowerCase() === "session") {
    return { identity: { sessionToken: segs[1]! }, originPolicy: "session" };
  }
  if (method === "PATCH" && segs.length >= 2 && segs[0]!.toLowerCase() === "session") {
    return { identity: { sessionToken: segs[1]! }, originPolicy: "session" };
  }
  // No matching route on this router → no resolvable identity; the request
  // falls through to whatever mounts after this router.
  return null;
}

async function widgetTenantContext(req: Request, res: Response, next: NextFunction) {
  try {
    const resolved = resolveWidgetIdentity(req);
    if (!resolved) {
      if (req.method.toUpperCase() === "POST" && req.path.toLowerCase() === "/chat/stream") {
        // The header IS this endpoint's identity source — a missing one keeps
        // the byte-identical 400 shape (CR-01 contract).
        res.status(400).json({ error: "X-Widget-Id header is required" });
        return;
      }
      // No resolvable identity for this endpoint's natural source → pass
      // through unresolved; the handler's own validation fires the
      // byte-identical 400/401 (those arms touch no tenant data).
      next();
      return;
    }

    const { identity, originPolicy } = resolved;

    // Session-token arm: the WidgetSession row carries the widgetId (the
    // session is the principal's proof-of-widget). Missing session → the
    // handler's own 401 "Invalid or expired session" (byte-identical).
    let widgetId: string;
    if ("sessionToken" in identity) {
      // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
      // WidgetSession has NO organizationId column; the row only SELECTS the
      // widget (same class exemption as the handlers' own session reads).
      const session = await prisma.widgetSession.findUnique({
        where: { sessionToken: identity.sessionToken },
      });
      if (!session) {
        next();
        return;
      }
      widgetId = session.widgetId;
    } else {
      widgetId = identity.widgetId;
    }

    // Same findFirst shape the per-route sites ran (IDOR-safe: the
    // whitelist is the ONLY source of truth for the target workspace).
    // Quick 261020-x8b: on MISS, the id is retried as a WORKSPACE id — the
    // pre-CRUD embed page (SettingsEmbed) pasted data-widget-id="<workspaceId>"
    // snippets for years; a genuine workspace id resolves to the (oldest)
    // ACTIVE widget bound to it so the retro embeds keep config + chat.
    let widget = await prisma.widget.findFirst({
      where: { id: widgetId, deletedAt: null, isActive: true },
      include: { workspaces: { select: { workspaceId: true } } },
    });
    if (!widget) {
      // 261020-x8b: workspace-keyed embed fallback (see the comment above).
      // The ??[] armor keeps the resolution total: a mocked/absent table must
      // not turn the fallback into a TypeError-driven 404-catch (the honest
      // "Widget not found or inactive" arm owns the 404, not the catch).
      const bound = ((await prisma.widgetWorkspace.findMany({
        where: { workspaceId: widgetId },
        select: { widget: { select: { id: true, createdAt: true } } },
      })) ?? []) as Array<{ widget: { id: string; createdAt: Date } }>;
      const live = bound
        .map((b) => b.widget)
        .filter((w) => w)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      if (live.length > 1) {
        logger.warn(
          `[internalWidget] workspace-keyed embed resolved to multiple widgets — using the oldest (id ${live[0]!.id})`,
        );
      }
      if (live[0]) {
        widget = (await prisma.widget.findFirst({
          where: { id: live[0].id, deletedAt: null, isActive: true },
          include: { workspaces: { select: { workspaceId: true } } },
        })) as typeof widget;
      }
    }

    if (!widget) {
      res.status(404).json({ error: "Widget not found or inactive" });
      return;
    }

    // Quick 261117-fqz: THE single enforcement point for the per-widget
    // allowedOrigins allowlist, policy-aware by route family.
    //
    // The widget service derives the visitor origin from the browser-set
    // Referer on the iframe document GET and forwards it as X-Widget-Origin
    // on every internal call. The policy split is deliberate:
    //  - GET /:id/config is the iframe DOCUMENT render path ("render"): it
    //    creates no session and serves no tenant data, so an undecidable
    //    origin (suppressed referrer, opaque "null", admin preview) is
    //    admitted — failing closed there would break legitimate embedders.
    //  - every session-creating and tenant-data route ("session") DENIES an
    //    undecided origin when the widget is restricted, because a restricted
    //    widget must not mint a session from an unattributable request. A
    //    malformed allowlist blob also denies here (and only here) rather than
    //    silently widening access.
    //
    // This is not an authentication boundary against a script that talks to
    // the widget service directly: such a script can forge the Referer it
    // sends to the loader. That is why the control is scoped to embeds that
    // use the shipped loader, and why an HMAC-signed origin proof would add
    // nothing — the ticket would be minted by the same unauthenticated
    // loader GET the script can already call.
    //
    // The flat `{ error }` shape is this router's established contract (every
    // arm, including widgetCors) — deliberately NOT the canonical sendError
    // envelope; the widget service maps by HTTP status only.
    const forwardedOrigin = req.headers["x-widget-origin"];
    const decision = decideOrigin(widget.allowedOrigins, forwardedOrigin, originPolicy);
    if (!decision.allowed) {
      // Never log the allowlist (or the candidate): the widget id and the
      // reason are enough to diagnose a denied embed.
      logger.warn("[internalWidget] widget origin denied", {
        widgetId: widget.id,
        reason: decision.reason,
      });
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }

    const workspaceIds = widget.workspaces.map((w) => w.workspaceId);
    if (workspaceIds.length === 0) {
      res.status(404).json({ error: "Widget has no linked workspaces" });
      return;
    }

    // D-08 chain: Widget row → WidgetWorkspace whitelist → Workspace org.
    const workspace = await prisma.workspace.findFirst({
      where: { id: workspaceIds[0], deletedAt: null },
      select: { organizationId: true },
    });
    if (!workspace) {
      // Whitelisted workspace tombstoned — fail-closed cross-tenant shape.
      res.status(404).json({ error: "Widget has no linked workspaces" });
      return;
    }

    // WR-05: stash ONCE — every handler consumes req.tenantWidget instead of
    // re-running this identical findFirst (single resolution per request).
    req.tenantWidget = widget as WidgetWithWhitelist;
    req.organizationId = workspace.organizationId;
    // Open the ALS tenant run for the whole downstream chain (handlers
    // attach their first await inside the window — 185-01 semantics).
    runInTenant({ organizationId: workspace.organizationId, bypass: false }, () => next());
  } catch (err: unknown) {
    // WR-02 (widget arm): fail-closed stays (D-02/D-07 shape), but the
    // swallowed error is now logged — a DB outage must not present as a
    // silent flood of 404s with no server-side signal.
    logger.warn("[internalWidget] widget resolution failed — failing closed", {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(404).json({ error: "Widget not found or inactive" });
  }
}

// D-09 chain order for the widget principal: apiKeyAuth → feature → tenant.
router.use(widgetTenantContext);

// Body schema for POST /chat/stream (260809-tuw). Composed locally from the
// shared widgetChatRequestSchema (message, chatId, locale) + the two optional
// fields the widget proxy sends after its pre-search (widget/src/routes/chat.ts):
// ragContext (pre-computed RAG context) and disableRagSearch (rag-degraded
// path). REQUIRED: plain widgetChatRequestSchema would STRIP unknown keys
// (Zod default), breaking the rag-degraded path. No shared schema changes
// (mirrors the widgetLinkArchiveBody composition precedent above).
// 131-07 (G-131-19): locale is inherited from widgetChatRequestSchema — the
// composed body MUST declare it or Zod strips it before handleChatStream.
const widgetChatStreamBody = widgetChatRequestSchema.extend({
  ragContext: z.string().max(50000).optional(),
  disableRagSearch: z.boolean().optional(),
});

// POST /api/internal/widget/chat/stream — SSE chat stream for the widget
// proxy (260809-tuw). Behind the router-level apiKeyMiddleware above, so the
// widget service (X-Api-Key holder) is the caller and the widget-service
// account (req.userId set by the middleware) is the acting user — chat
// persistence, event logs, DLP logs and widget analytics keep working for
// anonymous visitor sessions.
//
// IDOR prevention (mirror of POST /search): the target workspace is ALWAYS
// resolved from the widget's DB WidgetWorkspace whitelist (whitelist[0], the
// primary workspace), never from client-supplied input — the body schema
// strips any workspaceId field the client might send. This is why the widget
// proxy cannot be pointed at the JWT /api/workspaces/:workspaceId/chat/stream
// route (path param would be client-influenceable) and why apiKeyMiddleware
// is NOT mounted as an additional auth option there.
router.post("/chat/stream", async (req: Request, res: Response) => {
  try {
    const parsed = widgetChatStreamBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    // 260831-hgy (T-hgy-01 tamper pin): strip any client-supplied model fields
    // BEFORE delegating — the shared core re-parses req.body with
    // chatRequestSchema, which ACCEPTS providerId/model for the JWT path, so
    // this delete is the seam that keeps the widget path's model assignment
    // DB-only (server-resolved via X-Widget-Id). The widget proxy never sends
    // these fields (it builds a fresh body from schema fields only), so this
    // is defense-in-depth against a compromised proxy or leaked API key —
    // pinned by widgetChatStream.test.ts (c).
    // Phase 191 (CR-01 review fix, T-hgy-01 parity): the same seam extends to
    // attachedArchiveIds and skillCall — chatRequestSchema ACCEPTS both for
    // the JWT path, so a raw body POSTed here with those fields would
    // otherwise survive the proxy hop (this route forwards req.body, not
    // parsed.data) and drive the widget's RAG union / skill invocation.
    // Stripping keeps the widget's archive scope DB-resolved ONLY (the
    // whitelist workspace + the DB-bound archiveId) — the second hop of the
    // D-08 invariant (the proxy's widgetChatRequestSchema strip is the first).
    // Pinned by widgetChatStream.test.ts (archive/skill tamper pins).
    const body = req.body as Record<string, unknown>;
    delete body.providerId;
    delete body.model;
    delete body.attachedArchiveIds;
    delete body.skillCall;
    // 261205-hp8 (T-261205-hp8-01 parity): the document attachment fields are
    // JWT-only. The widget UI has no document picker, and a raw body POSTed
    // here would otherwise let a leaked API key ground the visitor's answer in
    // workspace documents. Same second-hop defense-in-depth as the fields above.
    delete body.attachedDocumentId;
    delete body.attachedDocumentIds;

    // WR-05 (185-05): consume the widget row stashed by widgetTenantContext —
    // the header resolution ALREADY ran in the slot (this endpoint's identity
    // source is the header), so no second findFirst here.
    const widget = req.tenantWidget!;

    const workspaceIds = widget.workspaces.map(w => w.workspaceId);

    if (workspaceIds.length === 0) {
      res.status(404).json({ error: "Widget has no linked workspaces" });
      return;
    }

    // Primary workspace — matches the config route's primaryWorkspaceId
    // semantics and what the proxy's config.workspaceId holds. The
    // length === 0 check above guarantees this element exists.
    const targetWorkspaceId = workspaceIds[0]!;

    // The delegate reads req.userId (set by apiKeyMiddleware to the
    // widget-service account), req.body (already parsed above) and the
    // X-Widget-Id / X-Widget-Session-Id headers for widget analytics. The
    // handler catches stream errors itself (emits SSE error events); this
    // catch is defensive only. The archiveId comes from the DB row resolved
    // in the tenant slot, NEVER from the request body (IDOR-safe; the
    // composed body schema strips unknown keys).
    // 131-07 (G-131-19): the visitor locale is threaded as the 5th arg so
    // the orchestrator can localize the no-results sentence.
    // 260831-hgy: the per-widget response model pin is threaded as the 6th
    // arg — server-side DB-resolved from the same widget row, NEVER
    // client-supplied (same IDOR pattern as archiveId; the composed body
    // schema strips any body providerId/model the proxy might forward).
    // Unset columns are null → the core falls through to the existing
    // workspace/global resolution chain.
    // 260917-mz6: the grounding system prompt rides the same 6th arg object —
    // DB-resolved from the Widget row (admin-authored, max 4000 chars),
    // NEVER client-supplied (T-Q02; the composed body schema strips unknown
    // keys). 260917-qoh: a null/blank column resolves through
    // resolveWidgetSystemPrompt to the module-private grounding floor (NO
    // exported global default exists anymore), so unpinned unprompted
    // widgets stay grounded; the reply-language directive is composed
    // DOWNSTREAM in the orchestrator from the visitor locale.
    // 20261014-wtc: title per le chat del WIDGET —
    // "[nome-widget-data-messaggio(gg-mm-aaaa-hh:mm)]" (data/ora del MESSAGGIO
    // che crea la chat; per-le-chat-riusate il titolo resta quello del primo
    // messaggio). Fuso = quello del runtime (il contenitore rispetta TZ —
    // imposta TZ=Europe/Rome per l'ora italiana nei titoli).
    const now = new Date();
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const widgetChatTitle = `[${widget.name ?? "Widget"}-${pad2(now.getDate())}-${pad2(now.getMonth() + 1)}-${now.getFullYear()}-${pad2(now.getHours())}:${pad2(now.getMinutes())}]`;

    await handleChatStream(req, res, targetWorkspaceId, widget.archiveId ?? null, parsed.data.locale, {
      providerId: widget.responseProviderId ?? null,
      model: widget.responseModel ?? null,
      systemPrompt: resolveWidgetSystemPrompt(widget.systemPrompt),
      // quick 261116-q9e follow-up: distinguish an admin-authored prompt from
      // the module-private grounding floor, so the workspace
      // allowGeneralKnowledge flag cannot silently supersede explicit
      // per-widget grounding instructions.
      systemPromptIsCustom:
        typeof widget.systemPrompt === "string" && widget.systemPrompt.trim().length > 0,
    }, widgetChatTitle, // 261020-gf5: the attribution override rides the same DB-resolved row (never client body).
    widget.costAttributionUserId ?? null);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error in chat stream", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/internal/widget/search -- multi-workspace hybrid search (RAG-02, RAG-03)
// IDOR prevention: server resolves workspaceIds from the widget's DB whitelist (WidgetWorkspace),
// NOT from the client-provided list. Per RESEARCH.md T-03-04: "Server resolves workspaceIds
// from DB (widget's whitelist), NOT from client-provided list."
router.post("/search", async (req: Request, res: Response) => {
  try {
    const parsed = widgetSearchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { query, widgetId, limit } = parsed.data;

    // WR-05 (185-05): the slot stashed the row resolved from this endpoint's
    // identity source — req.body.widgetId IS the resolution source here
    // (identity-per-endpoint), so no header/body assertion is needed and no
    // second findFirst runs; the org ALWAYS derives from the acted-on row
    // itself (the CR-01 repair).
    const widget = req.tenantWidget!;

    // Server resolves workspaceIds from the widget's whitelist -- client cannot override
    const workspaceIds = widget.workspaces.map(w => w.workspaceId);

    // 131-07 (G-131-19): the bound archive participates in the pre-search. The
    // archive pseudo-workspace ("archive:<id>") joins the workspace whitelist —
    // server-side resolution from the DB row keeps the archive out of client
    // control (T-131-17, same IDOR pattern as the whitelist). The append
    // happens BEFORE the empty-workspaces early-return so an archive-only
    // widget (zero linked workspaces) still searches the archive.
    const searchScope = widget.archiveId
      ? [...workspaceIds, `archive:${widget.archiveId}`]
      : workspaceIds;

    if (searchScope.length === 0) {
      res.json({ results: [] });
      return;
    }

    // Phase 278 (D-11): document retrieval ACL for widget search. Archive
    // pseudo-workspaces (`archive:<id>`) have no Document rows and are
    // excluded from document ACL filtering. For each real workspace resolve
    // the owner principal (resolveWidgetQuotaPrincipal), build its
    // AccessContext and union the visible-document allowlist; resolution
    // failure degrades fail-closed to anonymous workspace-mode-only visibility
    // (never an unfiltered search).
    const realWorkspaceIds = searchScope.filter((id) => !id.startsWith("archive:"));
    let retrievalFilters: HybridSearchFilters | undefined;
    if (realWorkspaceIds.length > 0) {
      const allowedIds = new Set<string>();
      for (const workspaceId of realWorkspaceIds) {
        let principalId: string | undefined;
        let ctx: AccessContext | null = null;
        try {
          principalId = await resolveWidgetQuotaPrincipal(
            workspaceId,
            widget.costAttributionUserId ?? undefined,
          );
          ctx = await resolveAccessContext({
            userId: principalId,
            organizationId: widget.organizationId,
            // WR-01: anonymous public search never inherits an admin bypass.
            disableAdminBypass: true,
          });
        } catch {
          logger.warn("Retrieval ACL decision", {
            surface: "widget_search",
            actorId: principalId ?? "anonymous",
            workspaceId,
            allowedDocumentCount: 0,
            reason: "resolution_error",
          });
          ctx = null;
        }

        try {
          const ids = await resolveRetrievalDocumentIds(ctx, workspaceId, {
            workspaceBound: true,
            surface: "widget_search",
          });
          for (const id of ids) allowedIds.add(id);
        } catch {
          logger.warn("Retrieval ACL decision", {
            surface: "widget_search",
            actorId: principalId ?? "anonymous",
            workspaceId,
            allowedDocumentCount: 0,
            reason: "resolution_error",
          });
          // Fail-closed: contribute an empty allowlist for this workspace.
        }
      }
      retrievalFilters = { documentIds: Array.from(allowedIds) };
    }

    // Phase 93-02: live RAG path now goes through hybridSearchWithRerank,
    // which handles single-WS vs multi-WS branching internally and applies
    // the CrossEncoder rerank post-RRF when rag_reranker_enabled=true (SC1
    // default OFF → byte-identical RRF order; D-03 over-fetch + rerank + trim
    // when enabled; D-07 graceful fallback on collector failure).
    const results = await hybridSearchWithRerank(
      query,
      searchScope,
      limit,
      ...(retrievalFilters ? [retrievalFilters] : []),
    );

    res.json({ results });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Search failed", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/internal/widget/lead -- submit lead from widget visitor (ADM-04 per D-10/D-13)
// Rate-limited at 3 per IP per hour via widgetLeadLimiter
router.post("/lead", widgetLeadLimiter, async (req: Request, res: Response) => {
  try {
    const parsed = widgetLeadSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { email, name, transcript } = parsed.data;

    // 260917-qoh (T-Q02/T-Q04): privacyConsented is a z.literal(true) field
    // of the shared schema — parsed.data only reaches here when the visitor
    // consented (fail-closed 400 arm above). No additional check needed.
    // privacyConsentAt is stamped from the SERVER clock (never
    // client-supplied) so the archived consent is non-repudiable.

    // widgetId from request body -- must match an active widget
    const widgetId = req.body.widgetId;
    if (!widgetId || typeof widgetId !== "string") {
      res.status(400).json({ error: "Widget ID is required" });
      return;
    }

    // WR-05 (185-05): the slot stashed the row resolved from body.widgetId
    // (this endpoint's identity source) — consume the stash.
    const widget = req.tenantWidget!;

    // Check lead capture is enabled for this widget (ADM-04)
    if (!widget.leadCaptureEnabled) {
      res.status(403).json({ error: "Lead capture is not enabled for this widget" });
      return;
    }

    // sessionId must be a valid UUID referencing WidgetSession.id (FK constraint)
    // The widget service route resolves the session and passes the DB id, not the token
    const sessionId = req.body.sessionId || null;

    const lead = await prisma.widgetLead.create({
      data: {
        widgetId,
        sessionId,
        email,
        name: name || null,
        transcript,
        // 260917-qoh: the archived consent decision + server timestamp.
        privacyConsented: true,
        privacyConsentAt: new Date(),
      },
    });

    res.status(201).json({ id: lead.id, email: lead.email, createdAt: lead.createdAt });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error creating lead", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/internal/widget/:id/config
// Returns widget config for the widget service to use (D-13)
router.get("/:id/config", async (req: Request, res: Response) => {
  try {
    // WR-05 (185-05): the slot stashed the row resolved from the path param
    // (this endpoint's identity source) — consume the stash. The config
    // route has no separate isActive check below because the slot only
    // stashes ACTIVE widgets (unknown/inactive already 404ed there).
    const widget = req.tenantWidget!;

    const workspaceIds = widget.workspaces.map(w => w.workspaceId);

    if (workspaceIds.length === 0) {
      res.status(404).json({ error: "Widget has no linked workspaces" });
      return;
    }
    // Derived AFTER the guard: the schema declares workspaceId as a non-empty
    // string, so the emission must not carry a nullable it can never be.
    const primaryWorkspaceId = workspaceIds[0]!;

    // Phase 212 (WIDGET-05/06, D-05): the HTML booking lane — resolve then
    // strip. The snippet lane (admin-curated) wins when snippetId is set:
    // org-scoped lookup by WIDGET.organizationId (never the caller's);
    // a missing/deleted snippet degrades to null with status 200 (Pitfall 7
    // — graceful, no cross-org leak, no 500). Otherwise the stored free
    // HTML. The serve-time strip ALWAYS runs — the payload never carries
    // unsanitized bytes, even for legacy/foreign-written rows (belt-and-
    // braces on top of store-clean).
    let contactHtmlOut: string | null = null;
    if (widget.snippetId) {
      const snippet = await prisma.htmlSnippet.findFirst({
        where: { id: widget.snippetId, organizationId: widget.organizationId },
      });
      if (snippet) {
        contactHtmlOut = sanitizeApprovedWidgetHtml(String(snippet.html)) || null;
      }
    } else if (widget.contactHtml) {
      contactHtmlOut = sanitizeFreeWidgetHtml(String(widget.contactHtml)) || null;
    }

    // Quick 261116-prz (D-04): the chat-memory pair the widget client restores
    // by. The leadCaptureTiming default-arm precedent — a stale row or fixture
    // that predates the columns resolves to days/1 (a 24h window), and
    // never/session resolve to a null count.
    const chatMemoryMode = normalizeChatMemoryMode(widget.chatMemoryMode);
    const chatMemoryValue = resolveChatMemoryValue(chatMemoryMode, widget.chatMemoryValue);

    // Typed against the shared wire contract (2026-10-25): a field this route
    // stops emitting — or one the schema does not declare — is a compile
    // error, not a drift nobody notices until the loader drops it.
    const payload: WidgetConfigResponseInput = {
      id: widget.id,
      name: widget.name,
      welcomeMessage: widget.welcomeMessage,
      fallbackMessage: widget.fallbackMessage,
      position: widget.position,
      isActive: widget.isActive,
      workspaceId: primaryWorkspaceId,  // backward compat (first linked workspace)
      workspaceIds,                      // all linked workspace IDs
      // Branding (CUST-01/CUST-02): always provide defaults for Community tier
      primaryColor: widget.primaryColor || "#4c6ef5",
      botName: widget.botName || "AI Assistant",
      logoUrl: widget.logoUrl || null,
      avatarUrl: widget.avatarUrl || null,
      // Phase 252 (S-251-12): the per-widget allowlist the widget service uses
      // for frame-ancestors and its CORS predicate. `null` = unconfigured (the
      // embed stays unrestricted); `[]` = a malformed blob (deny, never widen);
      // a list = the normalized configured origins. Parsed by the ONE server
      // parser (parseAllowedOrigins), not re-parsed in the widget.
      allowedOrigins: allowedOriginsForClient(widget.allowedOrigins),
      // Display trigger fields (CUST-03)
      autoOpenDelay: widget.autoOpenDelay,
      autoOpenUrlPatterns: widget.autoOpenUrlPatterns,
      exitIntentEnabled: widget.exitIntentEnabled,
      exitIntentCooldownMs: widget.exitIntentCooldownMs,
      // Lead capture fields (ADM-04)
      leadCaptureEnabled: widget.leadCaptureEnabled,
      leadCapturePrompt: widget.leadCapturePrompt,
      // Per-widget rate-limit override (SCALE-04, D-05). null = global default.
      rateLimitPerMinute: widget.rateLimitPerMinute,
      // Per-widget daily MESSAGE limit (151-02, G-151-1b). null = global
      // default. Raw pass-through — the widget service's
      // widgetDailyMessageLimiter reads it from the Redis config cache.
      sessionLimitPerDay: widget.sessionLimitPerDay,
      // Quick 261116-prz: the resolved chat-memory window (client-side restore
      // window only — server chat rows are never deleted, D-03).
      chatMemoryMode,
      chatMemoryValue,
      // Localization blobs + fallbackLocale (D-01, Phase 126) — raw pass-through,
      // visitor-agnostic, NOT locale-resolved (no cache fragmentation).
      // Quick 261020-x8b follow-up: serve-time belt-and-braces on the
      // per-locale booking HTML (the PUT sanitizes at write, but a row written
      // by a future profile change or a legacy writer must not serve raw —
      // the "Both lanes are stripped AGAIN at config-payload serve time"
      // doctrine, htmlSanitizeService.ts). Sanitized COPY, never re-rendered.
      ...sanitizeLocalizedBookingHtml(widget.localizedTexts),
      suggestedQuestions: widget.suggestedQuestions,
      credits: widget.credits,
      // Phase 212 (WIDGET-02, D-02): server-derived credits-visibility flag —
      // the EXACT truth table of the pre-212 client heuristic (!whiteLabel ||
      // credits.enabled !== false) formalized server-side (130-01 D-03
      // doctrine: server decision, never client-computed). Community
      // (white_label false) ⇒ ALWAYS true — byte-identical to the pre-212
      // "credits always visible under Community" behavior.
      creditsVisible: resolveWidgetCreditsVisible({
        whiteLabel: isFeatureEnabled("white_label"),
        credits: widget.credits as { enabled?: unknown } | null,
      }),
      fallbackLocale: widget.fallbackLocale || "en",
      // 130-01 (D-03): server-derived, license-owned — never client-supplied.
      // Inline isFeatureEnabled on the read path (requireFeature middleware is
      // for admin write endpoints only). The route stays behind apiKeyMiddleware.
      whiteLabel: isFeatureEnabled("white_label"),
      // 260809-uxk T3: bound knowledge archive (null when unbound) — raw
      // pass-through, server-derived from the DB row (never client-supplied).
      archiveId: widget.archiveId ?? null,
      // 260917-mz6: contact options + lead timing — raw pass-through from
      // the Widget row, never client-derived (same IDOR philosophy as
      // archiveId; the WidgetWithWhitelist typed fields carry the extra
      // columns). leadCaptureTiming falls back to "end" when the column is
      // at its default (the pre-feature behavior).
      contactConfig: widget.contactConfig ?? null,
      leadCaptureTiming: widget.leadCaptureTiming || "end",
      leadCaptureTimeoutSeconds: widget.leadCaptureTimeoutSeconds ?? null,
      // 260917-qoh: the per-widget privacy URL for the lead-card consent
      // link — raw pass-through from the DB row, never client-derived (same
      // IDOR philosophy as contactConfig). null = not configured.
      privacyUrl: widget.privacyUrl ?? null,
      // Phase 212 (WIDGET-05/06, D-05): the resolved, sanitized HTML booking
      // surface (snippet-resolved or free) — see the lane resolution above.
      contactHtml: contactHtmlOut,
      // Quick 261020-v7b (BOOKING-TIMING): the client renders the frame by
      // this field (absent/null → "inline" client-side default — the
      // leadCaptureTiming passthrough precedent).
      bookingShowMode: widget.bookingShowMode ?? null,
    };
    res.json(payload);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error fetching config", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/internal/widget/session/:token
// Validates session token and returns session data (D-08, D-09)
router.get("/session/:token", async (req: Request, res: Response) => {
  try {
    const token = req.params.token as string;
    // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
    // WidgetSession has NO organizationId column (scopedPrisma.ts doc-comment:
    // excluded from TENANT_READ_MODELS); tenant safety rides the widget row
    // resolution (widgetTenantContext, D-08), not the session row.
    // WR-05 (185-05): the slot ALSO resolved this session by token to derive
    // the widget identity — this read stays the handler's own session load
    // (its 401/response contract), unchanged.
    const session = await prisma.widgetSession.findUnique({
      where: { sessionToken: token },
    });

    if (!session || session.expiresAt < new Date()) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }

    // widget-limits-latch: the session-status read mirrors the increment
    // handler's cap resolution (the widget's OWN limits; unlimited → the
    // remaining fields are OMITTED — the widget-service chat pre-check passes
    // on undefined and the client shows no remaining-budget hint).
    const { unlimited, messageCap } = await resolveWidgetSessionCaps(session.widgetId);
    const hourlyRemaining = unlimited ? undefined : Math.max(0, messageCap - session.messageCount);
    const dailyRemaining = unlimited ? undefined : Math.max(0, 5 - session.conversationCount);

    res.json({
      id: session.id,
      widgetId: session.widgetId,
      sessionToken: session.sessionToken,
      ipAddress: session.ipAddress,
      messageCount: session.messageCount,
      conversationCount: session.conversationCount,
      lastResetAt: session.lastResetAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      hourlyLimit: 20,
      dailyLimit: 5,
      hourlyRemaining,
      dailyRemaining,
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error validating session", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/internal/widget/session
// Creates a new anonymous session with 256-bit hex token (D-08)
router.post("/session", async (req: Request, res: Response) => {
  try {
    const parsed = widgetSessionCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { widgetId } = parsed.data;

    // Quick 261020-x8b: the SAME workspace→widget fallback arm the slot rides
    // (widgetTenantContext) — the pre-CRUD embed passes a workspace id; the
    // session (the chat's entry point) must resolve it too. Oldest ACTIVE
    // bound widget; zero → the honest 404.
    let resolvedWidgetId: string | null =
      (
        await prisma.widget.findFirst({
          where: { id: widgetId, deletedAt: null, isActive: true },
          select: { id: true },
        })
      )?.id ?? null;
    if (!resolvedWidgetId) {
      const bound = ((await prisma.widgetWorkspace.findMany({
        where: { workspaceId: widgetId },
        select: { widget: { select: { id: true, createdAt: true } } },
      })) ?? []) as Array<{ widget: { id: string; createdAt: Date } }>;
      const live = bound
        .map((b) => b.widget)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      if (live[0]) {
        const rebound = await prisma.widget.findFirst({
          where: { id: live[0].id, deletedAt: null, isActive: true },
          select: { id: true },
        });
        if (rebound) {
          resolvedWidgetId = rebound.id;
          logger.warn(
            `[internalWidget] session keyed by workspace id resolved to widget ${rebound.id} (legacy embed)`,
          );
        }
      }
    }

    if (!resolvedWidgetId) {
      res.status(404).json({ error: "Widget not found" });
      return;
    }

    const sessionToken = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h default per D-08

    const session = await prisma.widgetSession.create({
      data: {
        widgetId: resolvedWidgetId,
        sessionToken,
        ipAddress: (req.body as Record<string, unknown>).ipAddress as string || null,
        expiresAt,
      },
    });

    res.status(201).json({
      id: session.id,
      widgetId: session.widgetId,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt.toISOString(),
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error creating session", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/internal/widget/session/:token/increment
// Increments message_count or conversation_count (D-10)

/**
 * widget-limits-latch (2026-10-13): resolve the SESSION caps from the WIDGET'S
 * OWN configured limits. The 151-02 hardcoded caps (20 messages / session,
 * "hourly" — the widget-session counters have NO hourly reset, they are
 * LIFETIME per the session's 24h-TTL row) were the DEFAULTS for widgets
 * without configured limits. With widget limits configurable (151-02), the
 * operator's choice MUST govern its sessions or a "no limits" widget stays
 * hard-blocked for its session lifetime:
 *   - sessionLimitPerDay === 0 OR rateLimitPerMinute === 0 → UNLIMITED
 *     (the explicit opt-out — mirrors the Redis limiters' bypass);
 *   - sessionLimitPerDay > 0 → the configured daily MESSAGE budget is the
 *     per-session message cap (the session row's TTL is 24h — the same
 *     window; null-config widgets keep the 151-02 default 20).
 *
 * The conversation-cap check below is LEFT UNTOUCHED: conversationCount is
 * incremented by NO live caller (inert counter — its threshold is
 * unreachable in practice).
 */
const SESSION_MESSAGE_CAP_DEFAULT = 20;

async function resolveWidgetSessionCaps(
  widgetId: string,
): Promise<{ unlimited: boolean; messageCap: number }> {
  const widget = await prisma.widget.findUnique({
    where: { id: widgetId },
    select: { sessionLimitPerDay: true, rateLimitPerMinute: true },
  });
  const unlimited =
    widget?.sessionLimitPerDay === 0 || widget?.rateLimitPerMinute === 0;
  const messageCap =
    typeof widget?.sessionLimitPerDay === "number" && widget.sessionLimitPerDay > 0
      ? widget.sessionLimitPerDay
      : SESSION_MESSAGE_CAP_DEFAULT;
  return { unlimited, messageCap };
}

router.patch("/session/:token/increment", async (req: Request, res: Response) => {
  try {
    const token = req.params.token as string;
    const parsed = widgetSessionIncrementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { field } = parsed.data;

    // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
    // WidgetSession has NO organizationId column (scopedPrisma.ts doc-comment:
    // excluded from TENANT_READ_MODELS); tenant safety rides the widget row
    // resolution (widgetTenantContext, D-08), not the session row.
    // WR-05 (185-05): the slot ALSO resolved this session by token to derive
    // the widget identity — this read stays the handler's own session load
    // (its 401/429 contract), unchanged.
    const session = await prisma.widgetSession.findUnique({
      where: { sessionToken: token },
    });

    if (!session || session.expiresAt < new Date()) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }

    // Check rate limits before incrementing (D-10, SEC-02) —
    // widget-limits-latch: the caps now read the WIDGET'S OWN config (the
    // 151-02 hardcoded 20/5 were only the null-config defaults).
    const { unlimited, messageCap } = await resolveWidgetSessionCaps(session.widgetId);
    if (!unlimited && field === "messageCount" && session.messageCount >= messageCap) {
      res.set("Retry-After", "3600");
      res.status(429).json({ error: "Hourly message limit exceeded", retryAfter: "3600" });
      return;
    }
    // The conversation cap (151-02 default; inert counter — NO live caller
    // increments conversationCount, the threshold is unreachable today — kept
    // byte-identical for the default path, skipped only when unlimited).
    if (!unlimited && field === "conversationCount" && session.conversationCount >= 5) {
      res.set("Retry-After", "86400");
      res.status(429).json({ error: "Daily conversation limit exceeded", retryAfter: "86400" });
      return;
    }

    const updated = await prisma.widgetSession.update({
      where: { sessionToken: token },
      data: {
        [field]: { increment: 1 },
        lastMessageAt: new Date(),
      },
    });

    const hourlyRemaining = unlimited ? undefined : Math.max(0, messageCap - updated.messageCount);
    const dailyRemaining = unlimited ? undefined : Math.max(0, 5 - updated.conversationCount);

    res.json({
      id: updated.id,
      messageCount: updated.messageCount,
      conversationCount: updated.conversationCount,
      hourlyRemaining,
      dailyRemaining,
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error incrementing counter", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/internal/widget/session/:token/chat/archive (D-10 — widget API-key path)
// Links/unlinks a Chat to an Archive via the SHARED linkArchive service (same write
// path as the JWT route in 80-02). Body carries chatId because the session token
// occupies the path param.
//
// IDOR layers (ARCH-LINK-02, D-06):
//   1. Widget-side session-IDOR: chat must belong to the CURRENT widget session
//      (WidgetSession.id resolved from the token) AND a workspace whitelisted on
//      the widget (resolved from DB, NOT client-supplied) → 404 hide existence.
//   2. Cross-workspace archive IDOR: delegated to linkArchive service (80-02),
//      which scoping archive.findFirst to chat.workspaceId → 404 hide existence.
//
// Audit (D-12 widget): linkArchive emits logEvent with userId=null (anonymous
// widget session). The route passes null; the service owns the audit row.
router.patch("/session/:token/chat/archive", async (req: Request, res: Response) => {
  try {
    const parsed = widgetLinkArchiveBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { chatId, archiveId } = parsed.data;

    // Resolve session token (mirrors GET /session/:token + PATCH .../increment)
    const token = req.params.token as string;
    // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
    // WidgetSession has NO organizationId column (scopedPrisma.ts doc-comment:
    // excluded from TENANT_READ_MODELS); tenant safety rides the widget row
    // resolution (widgetTenantContext, D-08), not the session row.
    // WR-05 (185-05): the slot ALSO resolved this session by token to derive
    // the widget identity — this read stays the handler's own session load
    // (its 401 contract), unchanged.
    const session = await prisma.widgetSession.findUnique({
      where: { sessionToken: token },
    });
    if (!session || session.expiresAt < new Date()) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }

    // WR-05 (185-05): consume the widget row stashed by the tenant slot (it
    // resolved this endpoint's identity from session.widgetId → Widget row)
    // — no second findFirst. The whitelist scope below stays handler-owned.
    const widget = req.tenantWidget!;
    const workspaceIds = widget.workspaces.map(w => w.workspaceId);

    // Widget-side session-IDOR (D-06): chat must belong to THIS session and to
    // a whitelisted workspace. Hide existence with 404 — do NOT leak that the
    // chat lives elsewhere (or belongs to another visitor session).
    const chat = await prisma.chat.findFirst({
      where: { id: chatId, widgetSessionId: session.id, workspaceId: { in: workspaceIds } },
      select: { id: true, workspaceId: true, createdBy: true, deletedAt: true, widgetSessionId: true },
    });
    if (!chat || chat.widgetSessionId !== session.id) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }
    // Phase 274 (D-06): the widget delegate resolves its actor through the
    // service account and requires the shared chat access predicate. A chat
    // stamped with the widget service account passes; a legacy NULL-createdBy
    // chat fails closed (documented residual gap).
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    if (!(await canAccessChat(ctx, chat, chat.workspaceId))) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    // Delegate to the shared linkArchive service (D-10 — single write path).
    // userId=null: anonymous widget session; the service emits the audit row.
    const result = await linkArchive({
      chatId,
      archiveId,
      workspaceId: chat.workspaceId,
      userId: null,
    });

    if ("error" in result) {
      // Map the service discriminated union to HTTP. Both not-found cases hide
      // existence with 404 (ARCH-LINK-02). chat_not_found is defensive — the route
      // already verified the chat, but a race is possible.
      if (result.error === "chat_not_found") {
        res.status(404).json({ error: "Chat not found" });
        return;
      }
      // archive_not_found: cross-workspace archive IDOR caught by the service
      res.status(404).json({ error: "Archive not found" });
      return;
    }

    // D-11: full Chat entity, identical shape to the JWT route
    res.json(result.chat);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[internalWidget] Error linking archive", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;