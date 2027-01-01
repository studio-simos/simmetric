// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

// ===== Widget Locales (D-01) =====
// Mirrors frontend ALL_LANGUAGES (packages/frontend/src/i18n/index.ts:11-19).
// Order differs from D-01's listing (en/it/ru/de/fr/es/zh); parity is a SET
// equality, guarded by widgetLocalesParity.test.ts.
export const WIDGET_LOCALES = ["en", "de", "es", "fr", "it", "ru", "zh", "pt"] as const;
type WidgetLocale = (typeof WIDGET_LOCALES)[number];

const widgetLocaleSchema = z.enum(WIDGET_LOCALES);

// Zod 4.4.3: z.record(z.enum(...), v) requires ALL enum keys present (partial
// maps fail) — so locale-keyed maps are string-keyed records + superRefine
// whitelist (Pitfall 1).
//
// 20261014-wlx (lingue personalizzate): la whitelist dei BLOB passa da enum a
// plausibilità — oltre agli 8 built-in, le chiavi accettabili sono codici
// BCP-47-like (sottotag primario 2-3 lettere, eventuale -XX). Le CHAT REQUEST
// restano sull'enum ristretto (difesa prompt-injection T-131-15): le lingue
// custom portano solo testi di SURFACE redatti dall'admin (welcome/contatti/
// privacy/prenotazione) il cui chrome i18n ricade su fallbackLocale.
const WIDGET_LOCALE_KEY_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
export const isPlausibleWidgetLocale = (code: string): boolean => WIDGET_LOCALE_KEY_RE.test(code);

// Lingue personalizzate del WIDGET (l'admin le aggiunge nella tab
// Localizzazione — code plausible + label); additive sul Widget row.
const widgetCustomLocaleSchema = z
  .object({
    code: z.string().regex(WIDGET_LOCALE_KEY_RE).max(10),
    name: z.string().min(1).max(30),
  })
  .strict();
const widgetCustomLocalesSchema = z.array(widgetCustomLocaleSchema).max(10);
export type WidgetCustomLocale = z.infer<typeof widgetCustomLocaleSchema>;

const rejectImplausibleLocales = (val: Record<string, unknown>, ctx: z.RefinementCtx) => {
  for (const key of Object.keys(val)) {
    if (!WIDGET_LOCALE_KEY_RE.test(key)) {
      ctx.addIssue({ code: "custom", message: `Implausible locale key: ${key}`, path: [key] });
    }
  }
};

// ===== Per-widget localization / questions / credits blobs (D-02..D-05) =====

// Locale-keyed map of editable content strings. .strict() inner objects reject
// unknown inner keys (verified Zod 4.4.3). Plain text only — no HTML (XSS, D-02).
// 20261014-wlx: per-locale SURFACE texts vanno oltre il chrome della chat —
// branding (botName) + la lane lead/contatti/prenotazione/privacy (i campi
// che escono dalla scheda Impostazioni). Semantica URL/email identica a
// widgetContactOptions (isHttpUrl / shape email; controllo sul non-vuoto;
// stringa vuota = non impostato). contactBookingHtml NON è validato qui: la
// lane di scrittura server SANITIZZA l'HTML di ogni lingua (store clean —
// dottrina 212-05, cap 20000 in mirino su contactHtml).
const widgetLocalizedTextsSchema = z
  .record(z.string(), z.object({
    welcomeMessage: z.string().max(1000).optional(),
    fallbackMessage: z.string().max(1000).optional(),
    placeholder: z.string().max(200).optional(),
    piiConsent: z.string().max(500).optional(),
    leadPrompt: z.string().max(500).optional(),
    botName: z.string().max(100).optional(),
    privacyUrl: z.string().max(1000).optional(),
    contactFormUrl: z.string().max(1000).optional(),
    contactBookingUrl: z.string().max(1000).optional(),
    contactEmail: z.string().max(200).optional(),
    contactCustomUrl: z.string().max(1000).optional(),
    contactCustomLabel: z.string().max(200).optional(),
    contactWarning: z.string().max(500).optional(),
    contactBookingHtml: z.string().max(20000).optional(),
  }).strict())
  .superRefine(rejectImplausibleLocales)
  .superRefine((val, ctx) => {
    for (const [locale, fields] of Object.entries(val)) {
      if (fields == null || typeof fields !== "object") continue;
      const f = fields as Record<string, unknown>;
      for (const k of ["privacyUrl", "contactFormUrl", "contactBookingUrl", "contactCustomUrl"] as const) {
        if (typeof f[k] === "string" && f[k] !== "" && !isHttpUrl(f[k] as string)) {
          ctx.addIssue({ code: "custom", path: [locale, k], message: "Only http:// and https:// URLs are allowed" });
        }
      }
      if (typeof f["contactEmail"] === "string" && f["contactEmail"] !== "" &&
          !z.string().email().safeParse(f["contactEmail"]).success) {
        ctx.addIssue({ code: "custom", path: [locale, "contactEmail"], message: "Must be a valid email address" });
      }
    }
  });
export type WidgetLocalizedTexts = z.infer<typeof widgetLocalizedTextsSchema>;

// Locale-keyed arrays: max 10 questions, max 200 chars each (D-04).
// Tri-state: null = not configured, [] = admin disabled, [...] = shown.
const widgetSuggestedQuestionsSchema = z
  .record(z.string(), z.array(z.string().min(1).max(200)).max(10))
  .superRefine(rejectImplausibleLocales);
export type WidgetSuggestedQuestions = z.infer<typeof widgetSuggestedQuestionsSchema>;

// Shared http(s) URL predicate (WR-01 parity fix): case-insensitive +
// host-aware via WHATWG new URL() — the SAME semantics the client
// WidgetCreditsTab uses, so the admin form and the server write gate can
// never diverge (131-REVIEW.md WR-01). Bare schemes ("http://") throw in
// new URL() → rejected (closes the old startsWith regression that accepted
// them); "HTTPS://X.COM" normalizes to protocol https: → accepted;
// "http:example.com" parses with host example.com → accepted (matches the
// client's new URL() check). Exported for cross-package reuse — the frontend
// imports it from @simmetric-chat/shared instead of re-implementing.
export const isHttpUrl = (u: string): boolean => {
  try {
    const url = new URL(u);
    return (url.protocol === "http:" || url.protocol === "https:") && url.host !== "";
  } catch {
    return false;
  }
};

// Credits blob (D-05, WR-02). The http/https refine is MANDATORY: z.string().url()
// alone accepts javascript: in Zod 4.4.3 (Pitfall 2) — repo precedent at
// logoUrl/avatarUrl below. WR-02 widening (D-06): empty label/url are allowed
// ONLY when enabled === false (the persisted hide-blob contract — the admin
// toggle must be able to persist { enabled: false, label: "", url: "" }).
// The content constraints live in a chained superRefine (in-file precedent:
// widgetSuggestedQuestionsSchema :42-44) so the base object cannot reject
// conditionally-allowed values; .strict() is retained (unknown keys still
// rejected — the chained superRefine runs after the strict object parse).
export const widgetCreditsSchema = z
  .object({
    enabled: z.boolean(),
    label: z.string().max(200),
    url: z.string(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.enabled === false) {
      // Disabled blob: empty label/url allowed (WR-02 hide contract).
      // Defense-in-depth: a non-empty url must still be http(s) — the credits
      // footer can render it under a Community license (the anchor's
      // preventDefault + notifyCreditsOpen prefix check neutralize it).
      if (v.url !== "" && !isHttpUrl(v.url)) {
        ctx.addIssue({ code: "custom", path: ["url"], message: "Only http:// and https:// URLs are allowed" });
      }
      return;
    }
    // Enabled blob: replicate the ORIGINAL min(1)/url-refine semantics exactly
    // (the existing reject cases :270-297 keep passing).
    if (v.label === "") {
      ctx.addIssue({ code: "custom", path: ["label"], message: "Label is required" });
    }
    if (v.url === "") {
      ctx.addIssue({ code: "custom", path: ["url"], message: "URL is required" });
    } else if (!isHttpUrl(v.url)) {
      ctx.addIssue({ code: "custom", path: ["url"], message: "Only http:// and https:// URLs are allowed" });
    }
  });
export type WidgetCredits = z.infer<typeof widgetCreditsSchema>;

// 260917-mz6: contact options shown when the widget's daily response limit is
// reached. Every URL field refined through the MANDATORY isHttpUrl (credits
// blob precedent — z.string().url() alone accepts javascript:), the email via
// z.string().email(), customLabel capped at 200. Strict object (unknown keys
// rejected). At least ONE field must be non-empty via a chained superRefine —
// an empty blob is "not configured" (the admin form sends null for it).
export const widgetContactOptionsSchema = z
  .object({
    formUrl: z.string().optional(),
    bookingUrl: z.string().optional(),
    email: z.string().optional(),
    customUrl: z.string().optional(),
    customLabel: z.string().max(200).optional(),
    // Phase 212 (WIDGET-03, D-03): operator free-text warning rendered above
    // the contact entries in ContactOptionsCard — admin per-widget content,
    // deliberately NOT i18n'd (like the contact labels). Additive key on the
    // strict blob: old payloads without it still parse. Example copy:
    // "telefono non disponibile 22-7".
    warning: z.string().max(500).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    // URL fields: mandatory http/https refine (isHttpUrl — the SAME predicate
    // as the credits-blob refine; a javascript:/data: payload is rejected).
    // Empty string = "not set" (same hide-semantics as the credits blob).
    for (const field of ["formUrl", "bookingUrl", "customUrl"] as const) {
      const val = v[field];
      if (val !== undefined && val !== "" && !isHttpUrl(val)) {
        ctx.addIssue({ code: "custom", path: [field], message: "Only http:// and https:// URLs are allowed" });
      }
    }
    // Email shape enforced only when non-empty.
    if (v.email !== undefined && v.email !== "") {
      const emailCheck = z.string().email().safeParse(v.email);
      if (!emailCheck.success) {
        ctx.addIssue({ code: "custom", path: ["email"], message: "Must be a valid email address" });
      }
    }
    // At least one configured field — an all-empty/absent blob is "not
    // configured" (the admin form sends null for it instead).
    const hasAny =
      (v.formUrl !== undefined && v.formUrl !== "") ||
      (v.bookingUrl !== undefined && v.bookingUrl !== "") ||
      (v.email !== undefined && v.email !== "") ||
      (v.customUrl !== undefined && v.customUrl !== "") ||
      (v.customLabel !== undefined && v.customLabel !== "") ||
      // WIDGET-03 (D-03): a warning-only blob is a configured card (the
      // operator may publish just the warning above the entries). Additive:
      // old payloads without the key behave identically.
      (v.warning !== undefined && v.warning !== "");
    if (!hasAny) {
      ctx.addIssue({ code: "custom", message: "At least one contact option is required" });
    }
  });
export type WidgetContactOptions = z.infer<typeof widgetContactOptionsSchema>;

// ===== Fallback resolvers (D-06, D-07) =====
// Pure helpers, no side effects, no zod dependency at call time.
// Resolution chain: exact visitor locale → widget fallbackLocale → legacy
// scalars → English. Minimal structural input types (Open Question 3 pin) keep
// these decoupled from response-shape churn across Phases 126-127.

export interface WidgetTextsInput {
  localizedTexts?: WidgetLocalizedTexts | null;
  fallbackLocale?: string | null;
  welcomeMessage?: string | null;
  fallbackMessage?: string | null;
  // 20261014-wlx: i tier GLOBALI (i campi che escono dalla scheda
  // Impostazioni) che i valori per-locale prevaliscono — la scheda
  // Localizzazione è ora l'unico editor, i valori legacy restano la tier di
  // fallback per le lingue senza contenuti.
  botName?: string | null;
  privacyUrl?: string | null;
  contactHtml?: string | null;
  contactConfig?: WidgetContactOptions | null;
}

export interface WidgetSuggestedQuestionsInput {
  suggestedQuestions?: WidgetSuggestedQuestions | null;
  fallbackLocale?: string | null;
}

export interface ResolvedWidgetTexts {
  // `| undefined` is explicit: `resolveWidgetTexts` intentionally assigns
  // `undefined` for an absent tier value, which `exactOptionalPropertyTypes`
  // does not allow on a plain `?: string` target. Readers see the same type.
  welcomeMessage?: string | undefined;
  fallbackMessage?: string | undefined;
  placeholder?: string | undefined;
  piiConsent?: string | undefined;
  leadPrompt?: string | undefined;
  // 20261014-wlx: branding + lane lead/contatti/prenotazione/privacy.
  botName?: string | undefined;
  privacyUrl?: string | undefined;
  contactFormUrl?: string | undefined;
  contactBookingUrl?: string | undefined;
  contactEmail?: string | undefined;
  contactCustomUrl?: string | undefined;
  contactCustomLabel?: string | undefined;
  contactWarning?: string | undefined;
  contactBookingHtml?: string | undefined;
}

// Per-key merge across tiers; exact locale wins. Tier order en (lowest) →
// fallbackLocale → exact locale (highest) per D-07. Legacy scalars are the
// default-language tier (D-06), consulted for welcome/fallback after the blob.
export function resolveWidgetTexts(config: WidgetTextsInput, locale: string): ResolvedWidgetTexts {
  const texts = config.localizedTexts ?? {};
  const fallback = config.fallbackLocale ?? "en";
  const merged = { ...texts["en"], ...texts[fallback], ...texts[locale] };
  const contact = config.contactConfig ?? {};
  // 20261014-wlx: primo valore non-null/non-vuoto della catena (blank =
  // non impostato — la semantica delle contact options).
  const pickText = (...values: Array<string | null | undefined>): string | undefined =>
    values.map((v) => (v == null || v === "" ? undefined : v)).find((v) => v !== undefined);
  return {
    welcomeMessage: merged.welcomeMessage ?? config.welcomeMessage ?? undefined,
    fallbackMessage: merged.fallbackMessage ?? config.fallbackMessage ?? undefined,
    placeholder: merged.placeholder,
    piiConsent: merged.piiConsent,
    leadPrompt: merged.leadPrompt,
    // branding + lane contatti/prenotazione: la lingua selezionata (merged)
    // vince; i valori GLOBALI legacy dalla scheda Impostazioni (scalari +
    // blob contactConfig) restano la tier di fallback.
    botName: pickText(merged.botName, config.botName),
    privacyUrl: pickText(merged.privacyUrl, config.privacyUrl),
    contactFormUrl: pickText(merged.contactFormUrl, contact.formUrl),
    contactBookingUrl: pickText(merged.contactBookingUrl, contact.bookingUrl),
    contactEmail: pickText(merged.contactEmail, contact.email),
    contactCustomUrl: pickText(merged.contactCustomUrl, contact.customUrl),
    contactCustomLabel: pickText(merged.contactCustomLabel, contact.customLabel),
    contactWarning: pickText(merged.contactWarning, contact.warning),
    contactBookingHtml: pickText(merged.contactBookingHtml, config.contactHtml),
  };
}

// Tri-state (D-04): null/absent blob → null (not configured → client
// defaults); [] in the exact locale → [] (admin disabled — short-circuit, must
// NOT resurrect a populated fallback list); [...] → shown. Per-index fallback
// (D-07): a partially translated list must not collapse to the default list.
export function resolveSuggestedQuestions(
  config: WidgetSuggestedQuestionsInput,
  locale: string,
): string[] | null {
  if (config.suggestedQuestions == null) return null;
  const fallback = config.fallbackLocale ?? "en";
  const exact = config.suggestedQuestions[locale];
  if (Array.isArray(exact) && exact.length === 0) return [];
  const tiers = [
    exact,
    config.suggestedQuestions[fallback],
    config.suggestedQuestions["en"],
  ].filter((l): l is string[] => Array.isArray(l));
  if (tiers.length === 0) return [];
  const maxLen = Math.max(...tiers.map((t) => t.length));
  const merged: string[] = [];
  for (let i = 0; i < maxLen; i += 1) {
    const element = tiers.find((t) => t[i] !== undefined)?.[i];
    if (element !== undefined) merged.push(element);
  }
  return merged;
}

// ===== Widget Schemas =====

// Visitor chat message -- stricter than main server (4000 vs 50000 chars) per D-11
// 131-07 (G-131-19): locale is a first-class field of the chat request — the
// visitor locale travels widget client → proxy → server orchestrator so the
// rag-degraded chrome message and the agent's no-results sentence follow the
// chat language. Additive-optional: old clients that never send it keep
// parsing (omitted → undefined). The WIDGET_LOCALES enum whitelist is the
// prompt-injection defense (T-131-15) — no free-form string ever reaches the
// system prompt.
export const widgetChatRequestSchema = z.object({
  message: z.string().min(1, "Message is required").max(4000, "Message too long for widget chat"),
  chatId: z.string().uuid().nullable().optional(),
  locale: z.enum(WIDGET_LOCALES).optional(),
});
type WidgetChatRequest = z.infer<typeof widgetChatRequestSchema>;

// Session creation request per D-08/D-09
export const widgetSessionCreateSchema = z.object({
  widgetId: z.string().min(1, "Widget ID is required"),
});
type WidgetSessionCreate = z.infer<typeof widgetSessionCreateSchema>;

// ===== Quick 261116-prz: configurable chat-memory window =====
// The single vocabulary for how long the embedded widget RESTORES a visitor's
// conversation on the host page. The reset is strictly CLIENT-side: the server
// keeps its chat rows (audit/analytics) and never deletes them (D-03).
//   never   = no automatic expiry (the pre-feature durable-localStorage behavior)
//   hours   = a window of chatMemoryValue hours from the LAST persisted message
//   days    = a window of chatMemoryValue days from the LAST persisted message
//   session = tab/browser close (the parent page's sessionStorage)
export const CHAT_MEMORY_MODES = ["never", "hours", "days", "session"] as const;
export type ChatMemoryMode = (typeof CHAT_MEMORY_MODES)[number];
export const CHAT_MEMORY_HOURS_MAX = 720;
export const CHAT_MEMORY_DAYS_MAX = 365;

/** Degrade any unknown mode to "days". A corrupt row or a replayed block can
 *  tighten the window this way, but never widen it to "forever" implicitly —
 *  `never` stays an explicit operator choice (T-261116-PRZ-03). */
export function normalizeChatMemoryMode(value: unknown): ChatMemoryMode {
  return typeof value === "string" && (CHAT_MEMORY_MODES as readonly string[]).includes(value)
    ? (value as ChatMemoryMode)
    : "days";
}

/** The usable count for a mode: null for never/session; a positive integer for
 *  hours/days, falling back to 1 when the value is absent, non-integer or below
 *  1. Deliberately does NOT clamp above the max — the write schema rejects
 *  out-of-bounds values; the read path only needs a usable positive integer. */
export function resolveChatMemoryValue(mode: ChatMemoryMode, value: unknown): number | null {
  if (mode === "never" || mode === "session") return null;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : 1;
}

/** The shared create/update invariant (one function, one contract). Both fields
 *  absent is valid (create keeps the DB default, update leaves the column
 *  unchanged); the rest of the rules are the pair's coherence. Every issue
 *  carries `path: ["chatMemoryValue"]` so the routes surface it in
 *  `details.fieldErrors` and the admin form can blame the value. */
function refineChatMemoryPair(
  value: {
    chatMemoryMode?: ChatMemoryMode | undefined;
    chatMemoryValue?: number | null | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const { chatMemoryMode: mode, chatMemoryValue: count } = value;
  const hasCount = count !== undefined && count !== null;

  // A count with no mode cannot be interpreted — reject it.
  if (hasCount && mode === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["chatMemoryValue"],
      message: "chatMemoryValue requires chatMemoryMode",
    });
    return;
  }
  if (mode === "never" || mode === "session") {
    // These two modes carry no count: allow absent/null, reject any number.
    if (hasCount) {
      ctx.addIssue({
        code: "custom",
        path: ["chatMemoryValue"],
        message: "chatMemoryValue must be null for never and session",
      });
    }
    return;
  }
  if (mode === "hours" || mode === "days") {
    const max = mode === "hours" ? CHAT_MEMORY_HOURS_MAX : CHAT_MEMORY_DAYS_MAX;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > max) {
      ctx.addIssue({
        code: "custom",
        path: ["chatMemoryValue"],
        message: `chatMemoryValue must be an integer between 1 and ${max}`,
      });
    }
  }
}

// Widget creation/update (admin) per D-14
/**
 * Audit fix — write-side validation for `allowedOrigins` (JSON-encoded string
 * array of origins, or null/empty for "unrestricted"). Previously any string
 * up to 2000 chars was accepted: a malformed blob then failed closed on every
 * session (the runtime parser classifies it as `malformed`) and a bad row
 * silently deadened the embed. Each entry must normalize to a plain http(s)
 * origin; `[]` and blank stay accepted as the legacy "unrestricted" spelling.
 */
const WIDGET_PLAIN_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;
const WIDGET_PLAIN_IPV6_ORIGIN = /^https?:\/\/\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;
function isStorableOrigin(entry: unknown): boolean {
  if (typeof entry !== "string") return false;
  const trimmed = entry.trim();
  if (trimmed === "" || trimmed === "null") return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return WIDGET_PLAIN_ORIGIN.test(url.origin) || WIDGET_PLAIN_IPV6_ORIGIN.test(url.origin);
}
const widgetAllowedOriginsSchema = z
  .string()
  .max(2000)
  .refine((value) => {
    const trimmed = value.trim();
    if (trimmed === "") return true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return false;
    }
    if (!Array.isArray(parsed)) return false;
    return parsed.every(isStorableOrigin);
  }, "allowedOrigins must be a JSON array of valid http(s) origins")
  .nullable()
  .optional();

export const createWidgetSchema = z.object({
  name: z.string().min(1).max(200),
  welcomeMessage: z.string().max(1000).optional(),
  fallbackMessage: z.string().max(1000).optional(),
  position: z.enum(["bottom-right", "bottom-left"]).default("bottom-right"),
  // Branding fields (CUST-01) -- Enterprise-only writes, Community uses defaults
  primaryColor: z.string().regex(/^#[0-9a-f]{6}$/i, "Must be a valid hex color").optional(),
  botName: z.string().max(100).optional(),
  logoUrl: z.preprocess(
    (val) => val === "" ? null : val,
    z.string().url("Must be a valid URL").refine(
      (url) => url.startsWith("http://") || url.startsWith("https://"),
      { message: "Only http:// and https:// URLs are allowed" }
    ).nullable().optional()
  ),
  avatarUrl: z.preprocess(
    (val) => val === "" ? null : val,
    z.string().url("Must be a valid URL").refine(
      (url) => url.startsWith("http://") || url.startsWith("https://"),
      { message: "Only http:// and https:// URLs are allowed" }
    ).nullable().optional()
  ),
  // NOTE: autoOpenUrlPatterns is stored as JSON-encoded string of string[] in DB. Use z.string() here.
  autoOpenDelay: z.number().int().min(1).max(300).nullable().optional(),
  autoOpenUrlPatterns: z.string().max(2000).nullable().optional(),
  exitIntentEnabled: z.boolean().optional(),
  exitIntentCooldownMs: z.number().int().min(60000).max(86400000).optional(),
  leadCaptureEnabled: z.boolean().optional(),
  leadCapturePrompt: z.string().max(500).nullable().optional(),
  // Per-widget rate-limit override (SCALE-04, D-05). Tri-state convention:
  // null = global default (backward compat), 0 = unlimited ("no limits"),
  // positive int = custom limit. express-rate-limit v7+ treats a computed
  // max of 0 as block-ALL requests, so the schema accepts 0 but the WIDGET
  // limiter (packages/widget/src/middleware/rateLimit.ts) is what translates
  // 0 → the unlimited bypass (WIDGET_UNLIMITED_MAX) — never ship max=0.
  rateLimitPerMinute: z.number().int().min(0).nullable().optional(),
  // Per-widget daily MESSAGE limit (151-02, G-151-1b). Tri-state convention:
  // null = global default (5 messages/day prod, 50/day dev — backward compat),
  // 0 = unlimited ("no limits"), positive int = custom limit. Same schema/limiter
  // split as rateLimitPerMinute: the schema accepts 0, the widget limiter
  // translates 0 → WIDGET_UNLIMITED_MAX (express-rate-limit v7+ max=0 blocks all).
  // Semantics = messages sent per visitor per day (views never count — enforced
  // on the send path).
  sessionLimitPerDay: z.number().int().min(0).nullable().optional(),
  // Quick 261116-prz: the chat-memory window pair. Both absent is valid (the
  // DB default applies on create); the shared superRefine at the bottom
  // enforces the pair's coherence.
  chatMemoryMode: z.enum(CHAT_MEMORY_MODES).optional(),
  chatMemoryValue: z.number().int().nullable().optional(),
  // CORS allowed origins (JSON-encoded string of string[] for DB storage)
  allowedOrigins: widgetAllowedOriginsSchema,
  // Per-widget localization (D-02..D-05). .nullable() is the write contract
  // for tri-state: null → Prisma.DbNull translation happens at the server route
  // (Plan 03). fallbackLocale defaults to "en" on create.
  localizedTexts: widgetLocalizedTextsSchema.nullable().optional(),
  suggestedQuestions: widgetSuggestedQuestionsSchema.nullable().optional(),
  credits: widgetCreditsSchema.nullable().optional(),
  // 20261014-wlx: lingue personalizzate — codici plausibili + label.
  customLocales: widgetCustomLocalesSchema.nullable().optional(),
  fallbackLocale: z.string().regex(WIDGET_LOCALE_KEY_RE).default("en"),
  // 260809-uxk T3: bound knowledge archive (D-08 wiki_query). Nullable write
  // contract — null clears the binding (SQL NULL via the route's spread; plain
  // String column, no toJsonWriteValue needed). Mirrors rateLimitPerMinute.
  archiveId: z.string().uuid("Invalid archive ID").nullable().optional(),
  // 260831-hgy: per-widget response model pin — the provider+model that
  // serves this widget's chat responses. Nullable write contract (mirrors
  // archiveId): null → SQL NULL clears the pin, undefined = leave unchanged
  // on update. responseProviderId is a Provider UUID; responseModel is the
  // model NAME on that provider (mirrors Chat.model, not ProviderModel.id).
  responseProviderId: z.string().uuid("Invalid provider ID").nullable().optional(),
  responseModel: z.string().min(1).max(200).nullable().optional(),
  // 260917-mz6: per-widget grounding prompt + contact options + lead timing.
  // Write contract (mirrors archiveId/responseModelPin): null clears (SQL
  // NULL via the routes' spread), undefined = unchanged on update.
  // systemPrompt is server-side ONLY — the runtime response schema
  // (widgetConfigResponseSchema) deliberately omits it (prompt-injection
  // surface T-Q02: it must never reach the client bundle).
  systemPrompt: z.string().max(16000).nullable().optional(),
  contactConfig: widgetContactOptionsSchema.nullable().optional(),
  leadCaptureTiming: z.enum(["start", "end", "timeout"]).optional(),
  leadCaptureTimeoutSeconds: z.number().int().min(5).max(86400).nullable().optional(),
  // 260917-qoh: per-widget privacy policy page URL, shown as a link beside
  // the lead-capture consent checkbox. The MANDATORY isHttpUrl refine is the
  // credits/contact-options precedent (plain z.string().url() accepts
  // javascript: in Zod 4.4.3) — the URL is rendered host-side via the
  // creditsOpen bridge, so scheme safety is mandatory. Nullable write
  // contract (mirrors archiveId): null clears (SQL NULL via the routes'
  // spread), undefined = unchanged on update.
  privacyUrl: z.string().refine(isHttpUrl, { message: "Only http:// and https:// URLs are allowed" }).nullable().optional(),
  // Quick 261020-gf5: per-widget COST-ATTRIBUTION override — the ledger userId
  // (+ quota principal) of VISITOR runs. Nullable write contract mirroring
  // archiveId: null = the DEFAULT resolution arm (first org admin by joinedAt
  // / community project creator), undefined = unchanged on update. Write-gated
  // ADMIN-ONLY at the routes (billing decision — the 261006-scn credits-gate
  // idiom); validated member-of-the-widget-org at write (resolve-or-400).
  costAttributionUserId: z.string().uuid("Invalid user ID").nullable().optional(),
  // Quick 261020-x8b follow-up: the BOOKING lane accepts on CREATE too — the
  // form's Localizzazione tab (per-locale contactBookingHtml) renders in
  // create mode, so the schema + the route must match the PUT contract or the
  // field dies as a silent Zod strip (found live: a create-paste left the
  // column NULL). contactHtml = the operator lane (sanitized FREE at the
  // route); snippetId = the D-06 admin-curated reference (org-validated at
  // the route, dangling degrades to null at serve).
  contactHtml: z.string().max(20000).nullable().optional(),
  snippetId: z.string().uuid("Invalid snippet ID").nullable().optional(),
  // Quick 261020-v7b (BOOKING-TIMING): when the booking HTML frame shows —
  // inline (default; absent/null) | end (after the conversation) | question
  // (after a suggested-question click). Absent → "inline" (byte-parity).
  bookingShowMode: z.enum(["inline", "end", "question"]).optional(),
}).superRefine(refineChatMemoryPair);
type CreateWidgetInput = z.infer<typeof createWidgetSchema>;

// Widget update schema -- all fields optional (CUST-01)
export const updateWidgetSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  welcomeMessage: z.string().max(1000).optional(),
  fallbackMessage: z.string().max(1000).optional(),
  position: z.enum(["bottom-right", "bottom-left"]).optional(),
  isActive: z.boolean().optional(),
  primaryColor: z.string().regex(/^#[0-9a-f]{6}$/i, "Must be a valid hex color").optional(),
  botName: z.string().max(100).optional(),
  logoUrl: z.preprocess(
    (val) => val === "" ? null : val,
    z.string().url("Must be a valid URL").refine(
      (url) => url.startsWith("http://") || url.startsWith("https://"),
      { message: "Only http:// and https:// URLs are allowed" }
    ).nullable().optional()
  ),
  avatarUrl: z.preprocess(
    (val) => val === "" ? null : val,
    z.string().url("Must be a valid URL").refine(
      (url) => url.startsWith("http://") || url.startsWith("https://"),
      { message: "Only http:// and https:// URLs are allowed" }
    ).nullable().optional()
  ),
  // Trigger and lead capture fields
  autoOpenDelay: z.number().int().min(1).max(300).nullable().optional(),
  autoOpenUrlPatterns: z.string().max(2000).nullable().optional(),
  exitIntentEnabled: z.boolean().optional(),
  exitIntentCooldownMs: z.number().int().min(60000).max(86400000).optional(),
  leadCaptureEnabled: z.boolean().optional(),
  leadCapturePrompt: z.string().max(500).nullable().optional(),
  // Per-widget rate-limit override (SCALE-04, D-05). Tri-state convention:
  // null = global default (backward compat), 0 = unlimited ("no limits"),
  // positive int = custom limit. Same schema/limiter split as in
  // createWidgetSchema — the schema accepts 0, the widget limiter translates
  // 0 → WIDGET_UNLIMITED_MAX (express-rate-limit v7+ max=0 blocks all).
  rateLimitPerMinute: z.number().int().min(0).nullable().optional(),
  // Per-widget daily MESSAGE limit (151-02, G-151-1b). Tri-state convention:
  // null = global default, 0 = unlimited ("no limits"), positive int = custom
  // limit (mirrors rateLimitPerMinute above).
  sessionLimitPerDay: z.number().int().min(0).nullable().optional(),
  // Quick 261116-prz: same pair contract as createWidgetSchema — an absent pair
  // leaves both columns unchanged; when present, the shared superRefine
  // enforces coherence.
  chatMemoryMode: z.enum(CHAT_MEMORY_MODES).optional(),
  chatMemoryValue: z.number().int().nullable().optional(),
  // CORS allowed origins (JSON-encoded string of string[] for DB storage)
  allowedOrigins: widgetAllowedOriginsSchema,
  // Per-widget localization (D-02..D-05). .nullable() write contract for
  // tri-state. fallbackLocale is plain optional here — a .default() would
  // inject "en" into parsed.data on every update and overwrite the stored
  // value via the route's data spread (partial-update semantics preserved).
  localizedTexts: widgetLocalizedTextsSchema.nullable().optional(),
  suggestedQuestions: widgetSuggestedQuestionsSchema.nullable().optional(),
  credits: widgetCreditsSchema.nullable().optional(),
  // 20261014-wlx: lingue personalizzate — REPLACE-set (null = lascia il
  // valore; array = sostituisce; null dentro il payload → SQL NULL via
  // toJsonWriteValue come i vicini blob).
  customLocales: widgetCustomLocalesSchema.nullable().optional(),
  fallbackLocale: z.string().regex(WIDGET_LOCALE_KEY_RE).optional(),
  // 260809-uxk T3: bound knowledge archive — nullable write contract so the
  // admin form can clear a binding (null → SQL NULL).
  archiveId: z.string().uuid("Invalid archive ID").nullable().optional(),
  // 260831-hgy: per-widget response model pin — nullable write contract so
  // the admin form can clear the selection (null → SQL NULL). Plain String
  // columns, no toJsonWriteValue needed (mirrors archiveId).
  responseProviderId: z.string().uuid("Invalid provider ID").nullable().optional(),
  responseModel: z.string().min(1).max(200).nullable().optional(),
  // 260917-mz6: same write contract as createWidgetSchema — null clears
  // (SQL NULL), undefined = unchanged (partial-update semantics).
  systemPrompt: z.string().max(16000).nullable().optional(),
  contactConfig: widgetContactOptionsSchema.nullable().optional(),
  leadCaptureTiming: z.enum(["start", "end", "timeout"]).optional(),
  leadCaptureTimeoutSeconds: z.number().int().min(5).max(86400).nullable().optional(),
  // 260917-qoh: same write contract as createWidgetSchema — null clears
  // (SQL NULL), undefined = unchanged (partial-update semantics). Mandatory
  // isHttpUrl refine (javascript:/data: rejected — the creditsOpen bridge
  // renders it host-side).
  privacyUrl: z.string().refine(isHttpUrl, { message: "Only http:// and https:// URLs are allowed" }).nullable().optional(),
  // Phase 212 (WIDGET-05/06, D-05/D-06): the HTML booking lane — same
  // tri-state write contract (null clears via SQL NULL, undefined = leave
  // unchanged). contactHtml is the operator's free HTML — the route SANITIZES
  // through the FREE profile before persist (store clean); snippetId is the
  // D-06 reference, validated to exist in the CALLER's org at write (the
  // 20000-char cap: booking embeds are KBs, not MBs).
  contactHtml: z.string().max(20000).nullable().optional(),
  snippetId: z.string().uuid("Invalid snippet ID").nullable().optional(),
  // Quick 261020-gf5: same nullable write contract as the create twin above.
  costAttributionUserId: z.string().uuid("Invalid user ID").nullable().optional(),
  // Quick 261020-v7b (BOOKING-TIMING): null clears to the default "inline".
  bookingShowMode: z.enum(["inline", "end", "question"]).nullable().optional(),
}).superRefine(refineChatMemoryPair);
type UpdateWidgetInput = z.infer<typeof updateWidgetSchema>;

// ─── Quick 261005-scn (WOWN-01) — widget ownership: grants + ceilings ───────

// PUT /api/widgets/:id/users — the per-widget USER grant replace-set (WOWN
// D-01: the owner/admin selects the widget's "utenti"). REPLACE semantics
// mirror PUT /:id/workspaces: the payload is the FULL grant set, the write
// is deleteMany+createMany (owner-or-admin only server-side). The creator's
// own id is silently dropped server-side (an owner is not their widget's
// "user" — a self-grant row is noise). Cap 100 = the grant surface, not a
// storage limit.
export const widgetUsersSetSchema = z.object({
  userIds: z.array(z.string().uuid("Invalid user ID")).max(100, "At most 100 users per widget"),
});
type WidgetUsersSetInput = z.infer<typeof widgetUsersSetSchema>;

// PUT /api/widgets/quotas — the admin per-owner ceiling write (D-03). REQUIRED
// nullable limit: an int ≥ 0 assigns; explicit null CLEARS (back to the
// unassigned fail-closed state — never an absent-field ambiguity).
export const widgetQuotaSetSchema = z.object({
  userId: z.string().uuid("Invalid user ID"),
  limit: z.number().int("Ceiling must be an integer").min(0, "Ceiling cannot be negative").max(1_000_000).nullable(),
});
type WidgetQuotaSetInput = z.infer<typeof widgetQuotaSetSchema>;

// GET /api/widgets/owner-user-search?q= — the widget OWNER's grant-directory
// probe (the /api/users list is server-scoped self-only for non-admins —
// Phase 213 D-10 — so owners need a dedicated directory surface). NO email
// field (the owners' need is identity-pick, not contact). ?q matches
// username/firstName/lastName (case-insensitive contains); cap 20 rows.
export const widgetOwnerUserSearchSchema = z.object({
  q: z.string().max(100).optional(),
});
type WidgetOwnerUserSearchInput = z.infer<typeof widgetOwnerUserSearchSchema>;

// Internal API: widget config response shape per D-13
export const widgetConfigResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  welcomeMessage: z.string().nullable().optional(),
  fallbackMessage: z.string().nullable().optional(),
  position: z.enum(["bottom-right", "bottom-left"]),
  isActive: z.boolean(),
  workspaceId: z.string().uuid(),
  // All linked workspace IDs (route emission, internalWidget.ts:159). Required —
  // the route 404s on empty whitelists, so the array is always present and non-empty.
  workspaceIds: z.array(z.string().uuid()),
  primaryColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional().default("#4c6ef5"),
  botName: z.string().optional().default("AI Assistant"),
  logoUrl: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
  // Phase 252 (S-251-12): the wire payload carries the per-widget origin
  // allowlist (internalWidget.ts emits it, the loader/CORS consume it). The
  // hand-written `WidgetConfigResponse` in types/index.ts already declared it;
  // this schema — the type the barrel resolves — omitted it (drift fixed here).
  allowedOrigins: z.array(z.string()).nullable().optional(),
  // Widened 3→7 (D-01): no literal 3-value enum remains in this file.
  locale: widgetLocaleSchema.default("en"),
  // NOTE: autoOpenUrlPatterns returned as raw JSON string; client must JSON.parse() into string[]
  autoOpenDelay: z.number().nullable().optional(),
  autoOpenUrlPatterns: z.string().nullable().optional(),
  // Nullable, not merely optional: the DB columns are nullable and the
  // route passes them through verbatim (the route is the source of truth).
  exitIntentEnabled: z.boolean().nullable().optional(),
  exitIntentCooldownMs: z.number().nullable().optional(),
  leadCaptureEnabled: z.boolean().optional(),
  leadCapturePrompt: z.string().nullable().optional(),
  // Per-widget rate-limit override (SCALE-04, D-05). null = global default.
  rateLimitPerMinute: z.number().int().nullable().optional(),
  // Per-widget daily MESSAGE limit (151-02, G-151-1b). null = global default.
  sessionLimitPerDay: z.number().int().nullable().optional(),
  // Quick 261116-prz: the chat-memory window pair the widget client restores
  // by. Additive-optional so old fixtures keep parsing; the internal config
  // route always emits the RESOLVED pair (days/1 for a stale row).
  chatMemoryMode: z.enum(CHAT_MEMORY_MODES).optional(),
  chatMemoryValue: z.number().int().nullable().optional(),
  // Localization blobs + fallbackLocale in the response contract now
  // (Open Question 2 pin); raw emission is Phase 126.
  localizedTexts: widgetLocalizedTextsSchema.nullable().optional(),
  suggestedQuestions: widgetSuggestedQuestionsSchema.nullable().optional(),
  credits: widgetCreditsSchema.nullable().optional(),
  fallbackLocale: z.string().regex(WIDGET_LOCALE_KEY_RE).default("en"),
  // 130-01 (D-03): license-derived white-label flag — additive, optional-with-
  // default so old fixtures keep parsing. The server derives it from
  // isFeatureEnabled("white_label"); it is NEVER client-supplied (the write
  // schemas gain no whiteLabel field — only the read response carries it).
  whiteLabel: z.boolean().optional().default(false),
  // 260809-uxk T3: bound knowledge archive id (null when unbound). Additive
  // optional so old fixtures keep parsing (mirrors whiteLabel).
  archiveId: z.string().uuid().nullable().optional(),
  // 260917-mz6: the three RUNTIME fields the widget client consumes at the
  // daily-limit / lead-timing decision points. Additive-optional so old
  // fixtures keep parsing. Deliberately NO systemPrompt here — the grounding
  // prompt is server-side only and must never reach the client bundle
  // (prompt-injection surface, T-Q02).
  contactConfig: widgetContactOptionsSchema.nullable().optional(),
  leadCaptureTiming: z.enum(["start", "end", "timeout"]).optional(),
  leadCaptureTimeoutSeconds: z.number().int().nullable().optional(),
  // 260917-qoh: the per-widget privacy URL the widget client consumes to
  // render the consent-checkbox link (additive-optional so old fixtures keep
  // parsing; null = not configured → the card renders the checkbox without
  // a link). Deliberately NO systemPrompt here — see T-Q02 above.
  privacyUrl: z.string().nullable().optional(),
  // Phase 212 (WIDGET-02, D-02): the server-derived credits-visibility flag —
  // additive-optional-with-default so old fixtures keep parsing (whiteLabel
  // precedent). Absent-field mapping defaults to true (pre-212 behavior).
  creditsVisible: z.boolean().optional().default(true),
  // Phase 212 (WIDGET-05, D-05): the resolved, sanitized HTML booking surface
  // the config payload carries to the loader block (null = not configured →
  // no frame). Additive-optional so old fixtures keep parsing.
  contactHtml: z.string().nullable().optional(),
  // Quick 261020-v7b (BOOKING-TIMING): the field the client renders the
  // booking frame by. Absent → "inline" (pre-v7b behavior).
  bookingShowMode: z.enum(["inline", "end", "question"]).nullable().optional(),
});
export type WidgetConfigResponse = z.infer<typeof widgetConfigResponseSchema>;
/** What a PRODUCER may hand over: the defaulted fields may be omitted (the
 * route does not emit `locale` — the loader resolves it from the request). */
export type WidgetConfigResponseInput = z.input<typeof widgetConfigResponseSchema>;

// Internal API: session validation response per D-09/D-10
export const widgetSessionResponseSchema = z.object({
  id: z.string(),
  widgetId: z.string(),
  sessionToken: z.string(),
  ipAddress: z.string().nullable(),
  messageCount: z.number().int().min(0),
  conversationCount: z.number().int().min(0),
  lastResetAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  hourlyLimit: z.number().int().default(20),
  dailyLimit: z.number().int().default(5),
  hourlyRemaining: z.number().int().min(0),
  dailyRemaining: z.number().int().min(0),
});
type WidgetSessionResponse = z.infer<typeof widgetSessionResponseSchema>;

// Internal API: session counter increment per D-10
export const widgetSessionIncrementSchema = z.object({
  field: z.enum(["messageCount", "conversationCount"], {
    message: "Invalid field. Must be messageCount or conversationCount",
  }),
});
type WidgetSessionIncrement = z.infer<typeof widgetSessionIncrementSchema>;

// Internal API: widget search request (RAG-02, RAG-03)
// The client sends widgetId, NOT workspaceIds. The server resolves workspaceIds
// from the widget's WidgetWorkspace whitelist in the DB (IDOR prevention per T-03-04).
export const widgetSearchRequestSchema = z.object({
  query: z.string().min(1, "Search query is required").max(1000, "Search query too long"),
  widgetId: z.string().uuid("Invalid widget ID"),
  limit: z.number().int().min(1).max(50).default(10),
});
type WidgetSearchRequest = z.infer<typeof widgetSearchRequestSchema>;

// Display trigger configuration (CUST-03, per D-01/D-02/D-03/D-04/D-05)
const widgetTriggerConfigSchema = z.object({
  autoOpenDelay: z.number().int().min(1).max(300).nullable().optional(),
  // NOTE: autoOpenUrlPatterns is stored as a JSON-encoded string of string[] in the DB (Prisma String?).
  // The Zod schema validates the raw string form. Client consumers must JSON.parse() it into string[].
  // The WidgetConfig TypeScript interface exposes the parsed form: autoOpenUrlPatterns: string[] | null
  autoOpenUrlPatterns: z.string().max(2000).nullable().optional(),
  exitIntentEnabled: z.boolean().optional(),
  exitIntentCooldownMs: z.number().int().min(60000).max(86400000).optional(),
});
type WidgetTriggerConfig = z.infer<typeof widgetTriggerConfigSchema>;

// Lead capture configuration (ADM-04, per D-06/D-07/D-08)
const widgetLeadCaptureSchema = z.object({
  leadCaptureEnabled: z.boolean().optional(),
  leadCapturePrompt: z.string().max(500).nullable().optional(),
});
type WidgetLeadCapture = z.infer<typeof widgetLeadCaptureSchema>;

// Visitor lead submission (ADM-04, per D-08/D-10)
// 260917-qoh: privacyConsented is REQUIRED and must be EXACTLY true — the
// lead endpoint fails closed when the visitor did not consent to the privacy
// policy (T-Q02 repudiation gate; a request without the flag is a 400). The
// widget client and widget service deploy together, so the stricter contract
// is safe: the card only invokes submit after the checkbox gate, and the
// server schema enforces the literal (a tampered false/absent value cannot
// create a lead — T-Q04).
export const widgetLeadSubmitSchema = z.object({
  email: z.string().email("Valid email is required"),
  name: z.string().max(200).optional(),
  privacyConsented: z.literal(true),
  transcript: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    timestamp: z.string().optional(),
  })).min(1, "Transcript must include at least one message"),
});
type WidgetLeadSubmit = z.infer<typeof widgetLeadSubmitSchema>;

// Admin lead export query parameters (ADM-04, per D-12)
const widgetLeadExportQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  columns: z.string().optional(),
});
type WidgetLeadExportQuery = z.infer<typeof widgetLeadExportQuerySchema>;

// Widget analytics query parameters (ADM-03)
export const widgetAnalyticsQuerySchema = z.object({
  days: z.coerce.number().refine(v => [7, 30, 90].includes(v), { message: "days must be 7, 30, or 90" }).default(30),
  widgetId: z.string().uuid().optional(),
});
type WidgetAnalyticsQueryInput = z.infer<typeof widgetAnalyticsQuerySchema>;

// Widget workspace archive filter parameters (WGTA-01, D-01) — read-only
// archive projection over the WidgetWorkspace join. All keys optional
// (uuid-validated) so an empty query returns the full archive; safeParse in
// the handlers turns a malformed uuid into 400 { error, details }.
export const widgetWorkspaceArchiveFilterSchema = z.object({
  projectId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  widgetId: z.string().uuid().optional(),
});
export type WidgetWorkspaceArchiveFilterInput = z.infer<typeof widgetWorkspaceArchiveFilterSchema>;