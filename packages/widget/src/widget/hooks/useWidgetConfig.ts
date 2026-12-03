// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo } from "preact/hooks";
import { initWidgetI18n } from "../i18n";
import type { WidgetCredits, WidgetContactOptions, ChatMemoryMode } from "@simmetric-chat/shared";
import { parseWidgetBlock, resolveChatMemoryValue, toWidgetClientPosition } from "@simmetric-chat/shared";

export interface WidgetConfig {
  widgetId: string;
  /** Quick 261117-fqz: the server-derived embedder origin (from the browser-set
   *  Referer on the iframe document GET). Echoed only on API calls
   *  (X-Widget-Origin) — never rendered. Null = cannot decide. */
  embedOrigin: string | null;
  name: string;
  primaryColor: string;
  botName: string;
  logoUrl: string | null;
  avatarUrl: string | null;
  position: "left" | "right";
  locale: string;
  welcomeMessage: string;
  fallbackMessage: string;
  placeholder: string;
  piiConsent: string;
  suggestedQuestions: string[];
  // Display trigger fields (CUST-03)
  autoOpenDelay: number | null;
  autoOpenUrlPatterns: string | null;
  exitIntentEnabled: boolean;
  exitIntentCooldownMs: number;
  // Lead capture fields (ADM-04)
  leadCaptureEnabled: boolean;
  leadCapturePrompt: string | null;
  // G-128-2: true when the widget is embedded via LOADER_JS (&hostFab=1) — the
  // host page owns the FAB, so the iframe app must NOT render its own ChatFab.
  // The admin preview pane loads the iframe route directly (no param), so its
  // iframe keeps the FAB (hostFab false).
  hostFab: boolean;
  // 130-01 (D-03): license-derived white-label flag (server-emitted, never
  // client-supplied) + the admin-configured credits blob (raw pass-through).
  whiteLabel: boolean;
  credits: WidgetCredits | null;
  // Phase 212 (WIDGET-02, D-02): server-derived credits-visibility flag —
  // the pre-212 client heuristic (shouldShowCredits) moved server-side. The
  // widget renders the footer iff this is true; the blob stays as render
  // data (label/url). Absent-field mapping defaults to true (pre-212
  // behavior for stale blocks: community always showed credits).
  creditsVisible: boolean;
  // 260917-mz6: contact options shown at the daily limit + the lead-capture
  // timing moment. Raw pass-through mapping — the client owns defaulting.
  contactConfig: WidgetContactOptions | null;
  leadCaptureTiming: "start" | "end" | "timeout";
  leadCaptureTimeoutSeconds: number | null;
  // Quick 261116-prz: the client-side chat-memory window. The pair is always
  // coherent here (hours/days carry a positive count; never/session carry null).
  chatMemoryMode: ChatMemoryMode;
  chatMemoryValue: number | null;
  // 260917-qoh: per-widget privacy policy URL (renders as the link beside
  // the lead-capture consent checkbox; null = not configured → no link).
  privacyUrl: string | null;
  // Phase 212 (WIDGET-05, D-05): the sanitized HTML booking surface from the
  // config payload. Null = not configured → the frame renders nothing. The
  // widget NEVER re-sanitizes or mutates the bytes (the sandbox is isolation,
  // not sanitation).
  contactHtml: string | null;
  // Quick 261020-v7b (BOOKING-TIMING): when the booking frame shows —
  // "inline" (default; the frame at the bottom of the scroll pane), "end"
  // (after the conversation: ≥1 message and no stream in flight),
  // "question" (after the visitor clicks one of the suggested questions).
  bookingShowMode: "inline" | "end" | "question";
}

// 129-01: exported so the node tests can assert the tri-state mapping
// (null → DEFAULT_CONFIG.suggestedQuestions) against the actual defaults.
export const DEFAULT_CONFIG: WidgetConfig = {
  widgetId: "",
  // Quick 261117-fqz: pre-fetch/pre-block renders cannot know the embedder
  // origin; null means the API calls omit the header ("cannot decide").
  embedOrigin: null,
  name: "AI Assistant",
  primaryColor: "#4c6ef5",
  botName: "AI Assistant",
  logoUrl: null,
  avatarUrl: null,
  position: "right",
  locale: "en",
  welcomeMessage: "Hi! How can I help?",
  fallbackMessage: "I don't have an answer for that. Please contact us for more help.",
  placeholder: "Type a message...",
  piiConsent: "Before you begin: Your messages are processed by AI. Do not share personal information.",
  suggestedQuestions: [
    "What is this product?",
    "How does it work?",
    "What are the pricing plans?",
  ],
  autoOpenDelay: null,
  autoOpenUrlPatterns: null,
  exitIntentEnabled: false,
  exitIntentCooldownMs: 1800000,
  leadCaptureEnabled: false,
  leadCapturePrompt: null,
  hostFab: false,
  // 130-01 (D-03): no default label string here — the label is i18n'd at
  // render time (config.credits?.label || t("credits.poweredBy")), RESEARCH
  // Pitfall 4 (DEFAULT_CONFIG is locale-independent). whiteLabel false +
  // credits null = neutral, credits always visible under Community.
  whiteLabel: false,
  credits: null,
  // 212 (WIDGET-02): pre-fetch default renders the footer as pre-212 did
  // (community always-visible behavior).
  creditsVisible: true,
  // 260917-mz6: neutral defaults — no contact options configured, lead
  // timing "end" (pre-feature behavior), no timeout.
  contactConfig: null,
  leadCaptureTiming: "end",
  leadCaptureTimeoutSeconds: null,
  // Quick 261116-prz (D-04): pre-fetch default = the 24h window an unconfigured
  // widget resolves to.
  chatMemoryMode: "days",
  chatMemoryValue: 1,
  // 260917-qoh: no privacy URL configured by default (the consent checkbox
  // renders without a link).
  privacyUrl: null,
  // 212 (WIDGET-05): no HTML booking surface by default (no empty frame).
  contactHtml: null,
  bookingShowMode: "inline",
};

// Validate URL scheme before setting CSS custom properties (defense-in-depth)
const isValidUrl = (url: string | null): url is string =>
  !!url && (url.startsWith("http://") || url.startsWith("https://"));

// D-01: pure helper — the single read choke point over the JSON block. No DOM
// access, no CSS side effects (node-testable). Returns null for null/empty
// input or any JSON.parse failure; otherwise maps the block's flat
// client-shaped fields into WidgetConfig. No defaults are injected here
// (missing strings map to "", missing nullable fields to null) — DEFAULT_CONFIG
// is the hook's fallback, not the helper's.
// 129-01 carve-out: suggestedQuestions is the DOCUMENTED exception to "no
// defaults injected here" — null/absent maps to DEFAULT_CONFIG.suggestedQuestions
// (D-02: "blob stays null → client DEFAULT_CONFIG shows"; the loader keeps
// emitting null at loader.ts:521 — the client owns defaulting). [] maps to []
// (admin disabled — defaults never resurrect, Phase 125 OQ1 pin).
export function parseWidgetConfigBlock(textContent: string | null): WidgetConfig | null {
  if (!textContent) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(textContent);
  } catch {
    return null; // malformed/tampered block — caller falls back to DEFAULT_CONFIG
  }
  // 2026-10-25: the shape is owned by the shared block schema (one contract for
  // the loader that emits it and the client that reads it). Each field degrades
  // to its default instead of rejecting the block, so a block emitted by an
  // older loader keeps rendering on somebody else's site.
  const block = parseWidgetBlock(raw);
  if (!block) return null;

  // The two pass-through blobs stay mapped field-by-field: an absent blob means
  // "not configured" (null), never "disabled" — the optional-key shape below.
  const credits = typeof block.credits === "object" && block.credits !== null
    ? (block.credits as Record<string, unknown>)
    : null;
  const contact = typeof block.contactConfig === "object" && block.contactConfig !== null
    ? (block.contactConfig as Record<string, unknown>)
    : null;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);

  return {
    widgetId: block.widgetId,
    // Quick 261117-fqz: the shared schema types the field `string | null`
    // (absent → null), so no further coercion is needed here.
    embedOrigin: block.embedOrigin,
    name: block.name,
    primaryColor: block.primaryColor,
    botName: block.botName,
    logoUrl: block.logoUrl,
    avatarUrl: block.avatarUrl,
    // Pitfall 5: the API vocabulary ("bottom-right"/"bottom-left") becomes the
    // client's ("right"/"left") in ONE named place — toWidgetClientPosition.
    position: toWidgetClientPosition(block.position),
    locale: block.locale,
    welcomeMessage: block.welcomeMessage,
    fallbackMessage: block.fallbackMessage,
    placeholder: block.placeholder,
    piiConsent: block.piiConsent,
    // 129-01 tri-state (QST-01 SC1): array → filtered strings; null/absent →
    // the 3 client defaults ("not configured"); [] → [] (admin disabled —
    // defaults never resurrect, Phase 125 OQ1 pin).
    suggestedQuestions: Array.isArray(block.suggestedQuestions)
      ? block.suggestedQuestions.filter((q): q is string => typeof q === "string")
      : DEFAULT_CONFIG.suggestedQuestions,
    autoOpenDelay: block.autoOpenDelay,
    // Pitfall 7: autoOpen UrlPatterns stays the raw JSON-encoded string —
    // matchUrlPattern JSON.parses it itself.
    autoOpenUrlPatterns: block.autoOpenUrlPatterns,
    exitIntentEnabled: block.exitIntentEnabled,
    exitIntentCooldownMs: block.exitIntentCooldownMs,
    leadCaptureEnabled: block.leadCaptureEnabled,
    leadCapturePrompt: block.leadCapturePrompt,
    hostFab: block.hostFab,
    whiteLabel: block.whiteLabel,
    creditsVisible: block.creditsVisible,
    credits: credits
      ? { enabled: credits.enabled === true, label: str(credits.label) ?? "", url: str(credits.url) ?? "" }
      : null,
    // 260917-mz6: contact options — per-field typeof guards, unknown/absent
    // fields map to undefined (the optional-key shape).
    contactConfig: contact
      ? {
          ...(str(contact.formUrl) ? { formUrl: str(contact.formUrl)! } : {}),
          ...(str(contact.bookingUrl) ? { bookingUrl: str(contact.bookingUrl)! } : {}),
          ...(str(contact.email) ? { email: str(contact.email)! } : {}),
          ...(str(contact.customUrl) ? { customUrl: str(contact.customUrl)! } : {}),
          ...(str(contact.customLabel) ? { customLabel: str(contact.customLabel)! } : {}),
          ...(str(contact.warning) ? { warning: str(contact.warning)! } : {}),
        }
      : null,
    leadCaptureTiming: block.leadCaptureTiming,
    leadCaptureTimeoutSeconds: block.leadCaptureTimeoutSeconds,
    // Quick 261116-prz: the block schema has already normalized the mode
    // (unknown → days) and the count (non-integer → null); the shared resolver
    // makes the pair coherent — hours/days resolve a null count to 1, while
    // never/session force null.
    chatMemoryMode: block.chatMemoryMode,
    chatMemoryValue: resolveChatMemoryValue(block.chatMemoryMode, block.chatMemoryValue),
    privacyUrl: block.privacyUrl,
    // Phase 212 (WIDGET-05, D-05): byte-verbatim pass-through; empty → null.
    contactHtml: block.contactHtml ? block.contactHtml : null,
    bookingShowMode: block.bookingShowMode,
  };
}

// G-128-2: pure FAB-visibility decision — the iframe app renders its own
// ChatFab only when the host page does NOT own the FAB (hostFab false). Real
// embeds via LOADER_JS append &hostFab=1 → the host FAB is created host-side
// and the iframe FAB is hidden; the admin preview pane sends no param →
// hostFab false → the iframe keeps its FAB. Exported from useWidgetConfig.ts
// (NOT App.tsx) so it is node-testable without importing the Preact/DOM tree
// (jest.config.js is testEnvironment node, no jsdom, T-65-SC).
export function shouldRenderFab(hostFab: boolean): boolean {
  return !hostFab;
}

// 212 (WIDGET-02): creditsVisible is the single footer-visibility predicate
// (server-decided). shouldShowCredits — the pre-212 client recomputation —
// was REMOVED when the flag landed (D-02: the decision is server-side, the
// client renders).

// 188-03 (D-12): single-flag visibility predicate for the attribution links row.
// Mirrors the shouldShowCredits byte-idiom but with NO second input — there is
// no per-widget opt-out and no new Widget field (D-12: the Phase 130
// white_label precedent). Community (whiteLabel false) shows the two product
// attribution links; enterprise white-label removes them. The URLs themselves
// are hardcoded component constants (D-13: no config-block field, no new cache
// surface). Exported from the hook file (NOT the component) so jest node env
// can test it — same rationale as shouldShowCredits/shouldRenderFab.
export function shouldShowLinks(whiteLabel: boolean): boolean {
  return !whiteLabel;
}

// 260917-mz6: single visibility predicate for the limit-reached contact
// options card. True only when the daily session limit is reached AND at
// least one option is usable: any contactConfig field configured (the blob
// carries at least one non-empty field) OR lead capture available and not
// yet submitted (the "leave your email" arm). WIDGET-03 (D-03): a
// warning-only blob counts as configured — the schema's superRefine accepts
// it as a valid card, so the predicate must render it too (an operator
// publishing just the "telefono non disponibile 22-7" arm would otherwise
// be silently swallowed here — predicate/schema desync fix). Exported from
// the hook file (NOT the component) so jest node env can test it — same
// rationale as shouldRenderFab/shouldShowCredits.
export function shouldShowContactOptions(
  sessionLimitReached: boolean,
  contactConfig: WidgetContactOptions | null,
  leadCaptureEnabled: boolean,
  leadSubmitted: boolean,
): boolean {
  if (!sessionLimitReached) return false;
  const hasContactOption = !!contactConfig && (
    (contactConfig.formUrl !== undefined && contactConfig.formUrl !== "") ||
    (contactConfig.bookingUrl !== undefined && contactConfig.bookingUrl !== "") ||
    (contactConfig.email !== undefined && contactConfig.email !== "") ||
    (contactConfig.customUrl !== undefined && contactConfig.customUrl !== "") ||
    (contactConfig.customLabel !== undefined && contactConfig.customLabel !== "") ||
    (contactConfig.warning !== undefined && contactConfig.warning !== "")
  );
  const leadArm = leadCaptureEnabled && !leadSubmitted;
  return hasContactOption || leadArm;
}

export function useWidgetConfig(): WidgetConfig {
  return useMemo(() => {
    // D-01: the hook's only DOM input is the block's textContent — no attribute
    // reads anywhere.
    const el = document.getElementById("widget-config");
    if (!el) {
      // OQ2: no JSON block — init chrome i18n with the DEFAULT_CONFIG locale
      // (en) so chrome strings still render (RESEARCH A4: no hand-rolled
      // navigator.languages fallback needed). A throwing i18n init must never
      // blank the widget.
      try {
        initWidgetI18n(DEFAULT_CONFIG.locale);
      } catch {
        // i18n is chrome-only — a failed init degrades to raw keys, never a crash
      }
      return DEFAULT_CONFIG;
    }

    const config = parseWidgetConfigBlock(el.textContent);
    if (!config) {
      // malformed/tampered block — no partial config; same en fallback init
      try {
        initWidgetI18n(DEFAULT_CONFIG.locale);
      } catch {
        // i18n is chrome-only — a failed init degrades to raw keys, never a crash
      }
      return DEFAULT_CONFIG;
    }

    // Set CSS custom properties from branding config (Pitfall 4 — preserved
    // verbatim from the attribute-read era, now sourced from the block).
    const validPrimaryColor = /^#[0-9a-f]{6}$/i.test(config.primaryColor) ? config.primaryColor : DEFAULT_CONFIG.primaryColor;
    document.documentElement.style.setProperty("--widget-primary", validPrimaryColor);
    document.documentElement.style.setProperty("--widget-bot-name", `"${config.botName}"`);
    document.documentElement.style.setProperty("--widget-logo", isValidUrl(config.logoUrl) ? `url(${config.logoUrl})` : "none");
    document.documentElement.style.setProperty("--widget-avatar", isValidUrl(config.avatarUrl) ? `url(${config.avatarUrl})` : "none");

    // OQ2: init chrome i18n from the server-resolved locale AFTER the CSS side
    // effects. The memo runs once per mount and initAsync:false makes the init
    // synchronous, so every subsequent t() call in the same render tree sees
    // the initialized instance. A throwing i18n init must never blank the widget.
    try {
      initWidgetI18n(config.locale);
    } catch {
      // i18n is chrome-only — a failed init degrades to raw keys, never a crash
    }

    return config;
  }, []);
}
