// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The editable widget row, field for field.
 *
 * `GET /widgets/:id` answers the stored columns; several of them are JSON
 * strings (`autoOpenUrlPatterns`, `allowedOrigins`) or nullable blobs
 * (`localizedTexts`, `suggestedQuestions`, `contactConfig`, `credits`). They
 * are parsed here, defensively: a column we cannot read is "not configured",
 * never a crash and never an invented value.
 */

// Quick 261116-prz: the chat-memory vocabulary and bounds are the SHARED ones
// (packages/shared/src/schemas/widget.schema.ts) — the form must never drift
// from the server write contract. Imported from the source subpath, never the
// barrel: the barrel pulls the node-only env module into the client graph, and
// the shared browser-barrel guard pins that.
import {
  CHAT_MEMORY_DAYS_MAX,
  CHAT_MEMORY_HOURS_MAX,
  CHAT_MEMORY_MODES,
  type ChatMemoryMode,
} from "@simmetric-chat/shared/schemas/widget.schema";

export const WIDGET_POSITIONS = ["bottom-right", "bottom-left"] as const;
type WidgetPosition = (typeof WIDGET_POSITIONS)[number];

/** The locales the widget ships copy for. */
export const WIDGET_LOCALES = ["it", "en", "de", "es", "fr", "pt", "ru", "zh"] as const;
type WidgetLocale = (typeof WIDGET_LOCALES)[number];

export const LEAD_TIMINGS = ["start", "end", "timeout"] as const;
type LeadTiming = (typeof LEAD_TIMINGS)[number];

export const BOOKING_MODES = ["inline", "end", "question"] as const;
type BookingMode = (typeof BOOKING_MODES)[number];

export interface LocaleTexts {
  welcomeMessage: string;
  fallbackMessage: string;
  placeholder: string;
  piiConsent: string;
  leadPrompt: string;
  botName: string;
  privacyUrl: string;
  contactFormUrl: string;
  contactBookingUrl: string;
  contactEmail: string;
  contactCustomUrl: string;
  contactCustomLabel: string;
  contactWarning: string;
  contactBookingHtml: string;
}

export const EMPTY_LOCALE_TEXTS: LocaleTexts = {
  welcomeMessage: "",
  fallbackMessage: "",
  placeholder: "",
  piiConsent: "",
  leadPrompt: "",
  botName: "",
  privacyUrl: "",
  contactFormUrl: "",
  contactBookingUrl: "",
  contactEmail: "",
  contactCustomUrl: "",
  contactCustomLabel: "",
  contactWarning: "",
  contactBookingHtml: "",
};

interface ContactConfig {
  formUrl: string;
  bookingUrl: string;
  email: string;
  customUrl: string;
  customLabel: string;
  warning: string;
}

const EMPTY_CONTACT_CONFIG: ContactConfig = {
  formUrl: "",
  bookingUrl: "",
  email: "",
  customUrl: "",
  customLabel: "",
  warning: "",
};

interface WidgetCredits {
  enabled: boolean;
  label: string;
  url: string;
}

export interface WidgetDetail {
  id: string;
  name: string;
  isActive: boolean;
  position: WidgetPosition;
  primaryColor: string | null;
  botName: string | null;
  logoUrl: string | null;
  avatarUrl: string | null;
  welcomeMessage: string | null;
  fallbackMessage: string | null;
  archiveId: string | null;
  systemPrompt: string | null;
  responseProviderId: string | null;
  responseModel: string | null;
  autoOpenUrlPatterns: string[];
  autoOpenDelay: number | null;
  exitIntentEnabled: boolean;
  exitIntentCooldownMs: number;
  sessionLimitPerDay: number | null;
  rateLimitPerMinute: number | null;
  // Quick 261116-prz: the client-side chat-memory window.
  chatMemoryMode: ChatMemoryMode;
  chatMemoryValue: number | null;
  allowedOrigins: string[];
  leadCaptureEnabled: boolean;
  leadCaptureTiming: LeadTiming;
  leadCaptureTimeoutSeconds: number | null;
  leadCapturePrompt: string | null;
  privacyUrl: string | null;
  bookingShowMode: BookingMode;
  contactConfig: ContactConfig;
  credits: WidgetCredits;
  fallbackLocale: string;
  localizedTexts: Record<string, LocaleTexts>;
  suggestedQuestions: Record<string, string[]>;
}

/** One line per entry: the form is a textarea, the wire is a JSON array. */
export type LimitMode = "default" | "unlimited" | "custom";

export interface WidgetFormState {
  name: string;
  botName: string;
  primaryColor: string;
  logoUrl: string;
  avatarUrl: string;
  position: WidgetPosition;
  welcomeMessage: string;
  fallbackMessage: string;
  archiveId: string;
  systemPrompt: string;
  responseProviderId: string;
  responseModel: string;
  autoOpenUrlPatterns: string;
  autoOpenDelay: string;
  exitIntentEnabled: boolean;
  exitIntentCooldownMin: string;
  allowedOrigins: string;
  sessionLimitMode: LimitMode;
  sessionLimitValue: string;
  rateLimitMode: LimitMode;
  rateLimitValue: string;
  // Quick 261116-prz: the chat-memory window is a mode + a text count.
  chatMemoryMode: ChatMemoryMode;
  chatMemoryValue: string;
  leadCaptureEnabled: boolean;
  leadCaptureTiming: LeadTiming;
  leadCaptureTimeoutSeconds: string;
  leadCapturePrompt: string;
  privacyUrl: string;
  bookingShowMode: BookingMode;
  contactFormUrl: string;
  contactBookingUrl: string;
  contactEmail: string;
  contactCustomUrl: string;
  contactCustomLabel: string;
  contactWarning: string;
  creditsEnabled: boolean;
  creditsLabel: string;
  creditsUrl: string;
  fallbackLocale: string;
  localizedTexts: Record<string, LocaleTexts>;
  suggestedQuestions: Record<string, string[]>;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
/** The schema's own floor/ceiling for the exit-intent cooldown. */
const COOLDOWN_MIN_MINUTES = 1;
const COOLDOWN_MAX_MINUTES = 1440;

export const EMPTY_WIDGET_FORM: WidgetFormState = {
  name: "",
  botName: "",
  primaryColor: "#4f46e5",
  logoUrl: "",
  avatarUrl: "",
  position: "bottom-right",
  welcomeMessage: "",
  fallbackMessage: "",
  archiveId: "",
  systemPrompt: "",
  responseProviderId: "",
  responseModel: "",
  autoOpenUrlPatterns: "",
  autoOpenDelay: "",
  exitIntentEnabled: false,
  exitIntentCooldownMin: "1",
  allowedOrigins: "",
  sessionLimitMode: "default",
  sessionLimitValue: "",
  rateLimitMode: "default",
  rateLimitValue: "",
  // Quick 261116-prz (D-04): the default window is days/1 (24 hours).
  chatMemoryMode: "days",
  chatMemoryValue: "1",
  leadCaptureEnabled: false,
  leadCaptureTiming: "end",
  leadCaptureTimeoutSeconds: "",
  leadCapturePrompt: "",
  privacyUrl: "",
  bookingShowMode: "inline",
  contactFormUrl: "",
  contactBookingUrl: "",
  contactEmail: "",
  contactCustomUrl: "",
  contactCustomLabel: "",
  contactWarning: "",
  creditsEnabled: true,
  creditsLabel: "",
  creditsUrl: "",
  fallbackLocale: "en",
  localizedTexts: {},
  suggestedQuestions: {},
};

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A JSON-string column, a real array, or nothing — never a thrown parse. */
function parseTextArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "");
  }
  if (typeof raw !== "string" || raw.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      : [];
  } catch {
    return [];
  }
}

function parseLocaleTexts(raw: unknown): Record<string, LocaleTexts> {
  const record = asRecord(raw);
  if (!record) return {};
  const texts: Record<string, LocaleTexts> = {};
  for (const [locale, value] of Object.entries(record)) {
    const fields = asRecord(value);
    if (!fields) continue;
    const entry: LocaleTexts = { ...EMPTY_LOCALE_TEXTS };
    for (const key of Object.keys(EMPTY_LOCALE_TEXTS) as Array<keyof LocaleTexts>) {
      entry[key] = asString(fields[key]);
    }
    texts[locale] = entry;
  }
  return texts;
}

function parseSuggestedQuestions(raw: unknown): Record<string, string[]> {
  const record = asRecord(raw);
  if (!record) return {};
  const questions: Record<string, string[]> = {};
  for (const [locale, value] of Object.entries(record)) {
    if (!Array.isArray(value)) continue;
    const rows = value.filter(
      (entry): entry is string => typeof entry === "string" && entry.trim() !== "",
    );
    if (rows.length > 0) questions[locale] = rows;
  }
  return questions;
}

function parseContactConfig(raw: unknown): ContactConfig {
  const record = asRecord(raw);
  if (!record) return { ...EMPTY_CONTACT_CONFIG };
  return {
    formUrl: asString(record["formUrl"]),
    bookingUrl: asString(record["bookingUrl"]),
    email: asString(record["email"]),
    customUrl: asString(record["customUrl"]),
    customLabel: asString(record["customLabel"]),
    warning: asString(record["warning"]),
  };
}

function parseCredits(raw: unknown): WidgetCredits {
  const record = asRecord(raw);
  if (!record) return { enabled: true, label: "", url: "" };
  return {
    enabled: record["enabled"] !== false,
    label: asString(record["label"]),
    url: asString(record["url"]),
  };
}

function asPosition(value: unknown): WidgetPosition {
  return typeof value === "string" && (WIDGET_POSITIONS as readonly string[]).includes(value)
    ? (value as WidgetPosition)
    : "bottom-right";
}

function asLeadTiming(value: unknown): LeadTiming {
  return typeof value === "string" && (LEAD_TIMINGS as readonly string[]).includes(value)
    ? (value as LeadTiming)
    : "end";
}

function asBookingMode(value: unknown): BookingMode {
  return typeof value === "string" && (BOOKING_MODES as readonly string[]).includes(value)
    ? (value as BookingMode)
    : "inline";
}

/** Quick 261116-prz: an unknown/absent mode reads as "days" — the D-04 default
 *  and the same degradation the server and the widget block apply. */
function asChatMemoryMode(value: unknown): ChatMemoryMode {
  return typeof value === "string" && (CHAT_MEMORY_MODES as readonly string[]).includes(value)
    ? (value as ChatMemoryMode)
    : "days";
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** `null` = the row cannot be read (not "a widget with no fields"). */
export function normalizeWidgetDetail(raw: unknown): WidgetDetail | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asText(record["id"]);
  const name = asText(record["name"]);
  if (!id || !name) return null;
  return {
    id,
    name,
    isActive: record["isActive"] === true,
    position: asPosition(record["position"]),
    primaryColor: asText(record["primaryColor"]),
    botName: asText(record["botName"]),
    logoUrl: asText(record["logoUrl"]),
    avatarUrl: asText(record["avatarUrl"]),
    welcomeMessage: asText(record["welcomeMessage"]),
    fallbackMessage: asText(record["fallbackMessage"]),
    archiveId: asText(record["archiveId"]),
    systemPrompt: asText(record["systemPrompt"]),
    responseProviderId: asText(record["responseProviderId"]),
    responseModel: asText(record["responseModel"]),
    autoOpenUrlPatterns: parseTextArray(record["autoOpenUrlPatterns"]),
    autoOpenDelay: asNumberOrNull(record["autoOpenDelay"]),
    exitIntentEnabled: record["exitIntentEnabled"] === true,
    exitIntentCooldownMs: asNumberOrNull(record["exitIntentCooldownMs"]) ?? 60_000,
    sessionLimitPerDay: asNumberOrNull(record["sessionLimitPerDay"]),
    rateLimitPerMinute: asNumberOrNull(record["rateLimitPerMinute"]),
    chatMemoryMode: asChatMemoryMode(record["chatMemoryMode"]),
    chatMemoryValue: asNumberOrNull(record["chatMemoryValue"]),
    allowedOrigins: parseTextArray(record["allowedOrigins"]),
    leadCaptureEnabled: record["leadCaptureEnabled"] === true,
    leadCaptureTiming: asLeadTiming(record["leadCaptureTiming"]),
    leadCaptureTimeoutSeconds: asNumberOrNull(record["leadCaptureTimeoutSeconds"]),
    leadCapturePrompt: asText(record["leadCapturePrompt"]),
    privacyUrl: asText(record["privacyUrl"]),
    bookingShowMode: asBookingMode(record["bookingShowMode"]),
    contactConfig: parseContactConfig(record["contactConfig"]),
    credits: parseCredits(record["credits"]),
    fallbackLocale: asText(record["fallbackLocale"]) ?? "en",
    localizedTexts: parseLocaleTexts(record["localizedTexts"]),
    suggestedQuestions: parseSuggestedQuestions(record["suggestedQuestions"]),
  };
}

function limitMode(value: number | null): { mode: LimitMode; value: string } {
  if (value === null) return { mode: "default", value: "" };
  if (value === 0) return { mode: "unlimited", value: "" };
  return { mode: "custom", value: String(value) };
}

export function formFromWidgetDetail(detail: WidgetDetail): WidgetFormState {
  const session = limitMode(detail.sessionLimitPerDay);
  const rate = limitMode(detail.rateLimitPerMinute);
  return {
    name: detail.name,
    botName: detail.botName ?? "",
    primaryColor: detail.primaryColor ?? "",
    logoUrl: detail.logoUrl ?? "",
    avatarUrl: detail.avatarUrl ?? "",
    position: detail.position,
    welcomeMessage: detail.welcomeMessage ?? "",
    fallbackMessage: detail.fallbackMessage ?? "",
    archiveId: detail.archiveId ?? "",
    systemPrompt: detail.systemPrompt ?? "",
    responseProviderId: detail.responseProviderId ?? "",
    responseModel: detail.responseModel ?? "",
    autoOpenUrlPatterns: detail.autoOpenUrlPatterns.join("\n"),
    autoOpenDelay: detail.autoOpenDelay === null ? "" : String(detail.autoOpenDelay),
    exitIntentEnabled: detail.exitIntentEnabled,
    exitIntentCooldownMin: String(Math.round(detail.exitIntentCooldownMs / 60_000)),
    allowedOrigins: detail.allowedOrigins.join("\n"),
    sessionLimitMode: session.mode,
    sessionLimitValue: session.value,
    rateLimitMode: rate.mode,
    rateLimitValue: rate.value,
    chatMemoryMode: detail.chatMemoryMode,
    // Quick 261116-prz: hours/days with no count show the runtime default (1);
    // never/session show an empty value (there is no count to type).
    chatMemoryValue:
      detail.chatMemoryMode === "hours" || detail.chatMemoryMode === "days"
        ? String(detail.chatMemoryValue ?? 1)
        : "",
    leadCaptureEnabled: detail.leadCaptureEnabled,
    leadCaptureTiming: detail.leadCaptureTiming,
    leadCaptureTimeoutSeconds:
      detail.leadCaptureTimeoutSeconds === null ? "" : String(detail.leadCaptureTimeoutSeconds),
    leadCapturePrompt: detail.leadCapturePrompt ?? "",
    privacyUrl: detail.privacyUrl ?? "",
    bookingShowMode: detail.bookingShowMode,
    contactFormUrl: detail.contactConfig.formUrl,
    contactBookingUrl: detail.contactConfig.bookingUrl,
    contactEmail: detail.contactConfig.email,
    contactCustomUrl: detail.contactConfig.customUrl,
    contactCustomLabel: detail.contactConfig.customLabel,
    contactWarning: detail.contactConfig.warning,
    creditsEnabled: detail.credits.enabled,
    creditsLabel: detail.credits.label,
    creditsUrl: detail.credits.url,
    fallbackLocale: detail.fallbackLocale,
    localizedTexts: detail.localizedTexts,
    suggestedQuestions: detail.suggestedQuestions,
  };
}

function isValidHexColor(value: string): boolean {
  return HEX_COLOR.test(value);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.host !== "";
  } catch {
    return false;
  }
}

/** Non-empty lines, trimmed — one pattern/origin per line in the form. */
function splitLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function optionalText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function limitFor(mode: LimitMode, value: string): number | null {
  if (mode === "default") return null;
  if (mode === "unlimited") return 0;
  return Number(value);
}

function cleanedTexts(texts: Record<string, LocaleTexts>): Record<string, unknown> | null {
  const cleaned: Record<string, unknown> = {};
  for (const [locale, entry] of Object.entries(texts)) {
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(entry)) {
      if (value.trim().length > 0) fields[key] = value;
    }
    if (Object.keys(fields).length > 0) cleaned[locale] = fields;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function cleanedQuestions(questions: Record<string, string[]>): Record<string, string[]> | null {
  const cleaned: Record<string, string[]> = {};
  for (const [locale, rows] of Object.entries(questions)) {
    const values = rows
      .map((row) => row.trim())
      .filter((row) => row.length > 0)
      .slice(0, 10);
    if (values.length > 0) cleaned[locale] = values;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function contactBody(form: WidgetFormState): Record<string, unknown> | null {
  const body: Record<string, unknown> = {};
  for (const key of [
    "contactFormUrl",
    "contactBookingUrl",
    "contactEmail",
    "contactCustomUrl",
    "contactCustomLabel",
    "contactWarning",
  ] as const) {
    const value = form[key].trim();
    if (value.length > 0) {
      const wireKey =
        key === "contactFormUrl"
          ? "formUrl"
          : key === "contactBookingUrl"
            ? "bookingUrl"
            : key === "contactEmail"
              ? "email"
              : key === "contactCustomUrl"
                ? "customUrl"
                : key === "contactCustomLabel"
                  ? "customLabel"
                  : "warning";
      body[wireKey] = value;
    }
  }
  return Object.keys(body).length > 0 ? body : null;
}

/**
 * The fields both write calls share. Empty text is sent as `null` (the
 * documented "clear" value), so emptying a field in the form actually empties
 * it instead of leaving the previous value in place.
 */
function sharedBody(form: WidgetFormState, includeCredits: boolean): Record<string, unknown> {
  const patterns = splitLines(form.autoOpenUrlPatterns);
  const origins = splitLines(form.allowedOrigins);
  const delay = form.autoOpenDelay.trim();
  const timeout = form.leadCaptureTimeoutSeconds.trim();
  const cooldown = Number(form.exitIntentCooldownMin);
  const body: Record<string, unknown> = {
    name: form.name.trim(),
    position: form.position,
    // These three are plain strings on the server (not nullable): an empty
    // string is how the column is cleared, and `null` would be a 400.
    botName: form.botName.trim(),
    welcomeMessage: form.welcomeMessage.trim(),
    fallbackMessage: form.fallbackMessage.trim(),
    logoUrl: optionalText(form.logoUrl),
    avatarUrl: optionalText(form.avatarUrl),
    archiveId: optionalText(form.archiveId),
    systemPrompt: optionalText(form.systemPrompt),
    responseProviderId: optionalText(form.responseProviderId),
    responseModel: optionalText(form.responseModel),
    autoOpenUrlPatterns: patterns.length > 0 ? JSON.stringify(patterns) : null,
    autoOpenDelay: delay.length > 0 ? Number(delay) : null,
    exitIntentEnabled: form.exitIntentEnabled,
    exitIntentCooldownMs: Number.isFinite(cooldown) && cooldown > 0 ? cooldown * 60_000 : 60_000,
    allowedOrigins: origins.length > 0 ? JSON.stringify(origins) : null,
    sessionLimitPerDay: limitFor(form.sessionLimitMode, form.sessionLimitValue),
    rateLimitPerMinute: limitFor(form.rateLimitMode, form.rateLimitValue),
    // Quick 261116-prz: the mode always travels; the count is numeric for the
    // two time-based modes and null for never/session.
    chatMemoryMode: form.chatMemoryMode,
    chatMemoryValue:
      form.chatMemoryMode === "hours" || form.chatMemoryMode === "days"
        ? Number(form.chatMemoryValue)
        : null,
    leadCaptureEnabled: form.leadCaptureEnabled,
    leadCaptureTiming: form.leadCaptureTiming,
    leadCaptureTimeoutSeconds: timeout.length > 0 ? Number(timeout) : null,
    leadCapturePrompt: optionalText(form.leadCapturePrompt),
    privacyUrl: optionalText(form.privacyUrl),
    bookingShowMode: form.bookingShowMode,
    contactConfig: contactBody(form),
    fallbackLocale: form.fallbackLocale,
    localizedTexts: cleanedTexts(form.localizedTexts),
    suggestedQuestions: cleanedQuestions(form.suggestedQuestions),
  };
  if (isValidHexColor(form.primaryColor.trim())) body["primaryColor"] = form.primaryColor.trim();
  if (includeCredits) {
    const label = form.creditsLabel.trim();
    const url = form.creditsUrl.trim();
    // The server's credits blob is strict: an enabled footer needs BOTH a
    // label and an http(s) URL. Enabled with either missing would be a 400,
    // so it is sent as "not configured" (null) instead — the same value the
    // widget starts with.
    body["credits"] = !form.creditsEnabled
      ? { enabled: false, label, url }
      : label.length > 0 && isHttpUrl(url)
        ? { enabled: true, label, url }
        : null;
  }
  return body;
}

export function buildWidgetCreateBody(
  form: WidgetFormState,
  includeCredits = true,
): Record<string, unknown> {
  return sharedBody(form, includeCredits);
}

export function buildWidgetUpdateBody(
  form: WidgetFormState,
  isActive: boolean,
  includeCredits = true,
): Record<string, unknown> {
  return { ...sharedBody(form, includeCredits), isActive };
}

export type FormProblem =
  | "name"
  | "color"
  | "delay"
  | "cooldown"
  | "sessionLimit"
  | "rateLimit"
  | "chatMemory"
  | "leadTimeout"
  | "logoUrl"
  | "avatarUrl"
  | "privacyUrl"
  | "contactFormUrl"
  | "contactBookingUrl"
  | "contactCustomUrl"
  | "contactEmail"
  | null;

/** Why the form cannot be submitted, or `null` when it can. */
export function formProblem(form: WidgetFormState): FormProblem {
  if (form.name.trim().length === 0) return "name";
  const color = form.primaryColor.trim();
  if (color.length > 0 && !isValidHexColor(color)) return "color";
  const delay = form.autoOpenDelay.trim();
  if (delay.length > 0) {
    const value = Number(delay);
    if (!Number.isInteger(value) || value < 1 || value > 300) return "delay";
  }
  const cooldown = Number(form.exitIntentCooldownMin.trim());
  if (
    form.exitIntentEnabled &&
    (!Number.isInteger(cooldown) ||
      cooldown < COOLDOWN_MIN_MINUTES ||
      cooldown > COOLDOWN_MAX_MINUTES)
  ) {
    return "cooldown";
  }
  if (form.sessionLimitMode === "custom") {
    const value = Number(form.sessionLimitValue.trim());
    if (!Number.isInteger(value) || value < 1) return "sessionLimit";
  }
  if (form.rateLimitMode === "custom") {
    const value = Number(form.rateLimitValue.trim());
    if (!Number.isInteger(value) || value < 1) return "rateLimit";
  }
  // Quick 261116-prz: the two time-based modes need an integer inside the
  // shared bounds. never/session carry no count, so they never block.
  if (form.chatMemoryMode === "hours" || form.chatMemoryMode === "days") {
    const raw = form.chatMemoryValue.trim();
    const value = Number(raw);
    const max = form.chatMemoryMode === "hours" ? CHAT_MEMORY_HOURS_MAX : CHAT_MEMORY_DAYS_MAX;
    if (raw.length === 0 || !Number.isInteger(value) || value < 1 || value > max) {
      return "chatMemory";
    }
  }
  const timeout = form.leadCaptureTimeoutSeconds.trim();
  if (timeout.length > 0) {
    const value = Number(timeout);
    if (!Number.isInteger(value) || value < 5 || value > 86_400) return "leadTimeout";
  }
  for (const [key, problem] of [
    ["logoUrl", "logoUrl"],
    ["avatarUrl", "avatarUrl"],
    ["privacyUrl", "privacyUrl"],
    ["contactFormUrl", "contactFormUrl"],
    ["contactBookingUrl", "contactBookingUrl"],
    ["contactCustomUrl", "contactCustomUrl"],
  ] as const) {
    const value = form[key].trim();
    if (value.length > 0 && !isHttpUrl(value)) return problem;
  }
  const email = form.contactEmail.trim();
  if (email.length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "contactEmail";
  return null;
}

/**
 * `GET /widgets/:id/workspaces` → the linked workspace ids. The rows carry a
 * nested `workspace` object; only its id matters here, because the dialog
 * lists the workspaces it already knows. `null` = unreadable body.
 */
export function normalizeWidgetWorkspaceIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const ids: string[] = [];
  for (const row of raw) {
    const record = asRecord(row);
    if (!record) continue;
    const direct = asText(record["workspaceId"]);
    if (direct) {
      ids.push(direct);
      continue;
    }
    const nested = asRecord(record["workspace"]);
    const id = nested ? asText(nested["id"]) : null;
    if (id) ids.push(id);
  }
  return ids;
}
