// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-01, D-03/D-04) — pure chat error classifier.
 *
 * Leaf purity: only pure helpers are imported (`describeFetchFailureCause` is
 * itself a pure cause walker; no I/O, no logger, no clock). Callers hand in
 * the raw thrown value; this module maps it to the closed 11-code taxonomy and
 * emits ONLY fixed short phrases.
 *
 * SECURITY (T-290-01): the raw exception may embed provider text, hostnames,
 * URLs, credentials, stack frames or upstream bodies. `detail` is ALWAYS one
 * of the fixed phrases below — it never copies `err.message`, a URL, a token
 * or any upstream text. `withChatErrorDetail` returns the legacy payload
 * byte-identical unless the per-request gate is enabled AND the request is
 * not a widget request.
 */

import { describeFetchFailureCause } from "../utils/fetchDiagnostics";

export const CHAT_ERROR_CODES = [
  "provider_unreachable",
  "provider_auth_failed",
  "model_not_found",
  "quota",
  "timeout",
  "tool_loop",
  "dlp_blocked",
  "attachment_not_ready",
  "skill_not_found",
  "invalid_request",
  "internal_error",
] as const;

export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number];

export interface ClassifiedChatError {
  code: ChatErrorCode;
  detail: string;
}

export interface ClassifyChatErrorOptions {
  /** Explicit classification chosen by the caller at a known emit site. */
  code?: ChatErrorCode;
}

export interface ChatErrorDetailGate {
  enabled: boolean;
  isWidgetSource: boolean;
}

const FIXED_DETAIL: Record<ChatErrorCode, string> = {
  provider_unreachable: "Provider unreachable",
  provider_auth_failed: "Provider authentication failed",
  model_not_found: "Model not available",
  quota: "Quota exceeded",
  timeout: "Timeout",
  tool_loop: "Tool loop detected",
  dlp_blocked: "Blocked by data loss prevention",
  attachment_not_ready: "Attachment not ready",
  skill_not_found: "Skill not found",
  invalid_request: "Invalid request",
  internal_error: "Internal error",
};

export function isChatErrorCode(value: unknown): value is ChatErrorCode {
  return typeof value === "string" && (CHAT_ERROR_CODES as readonly string[]).includes(value);
}

/** The fixed, sanitized phrase for a chat error code (never derived from input). */
export function chatErrorDetail(code: ChatErrorCode): string {
  return FIXED_DETAIL[code];
}

function errorName(err: unknown): string {
  return err instanceof Error && typeof err.name === "string" ? err.name : "";
}

/**
 * QuotaError is detected structurally so this leaf never imports the quota
 * service (which pulls in the DB client). QuotaError carries `status` +
 * `payload` own properties and its constructor name.
 */
function isQuotaError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const ctorName = (err as { constructor?: { name?: unknown } }).constructor?.name;
  if (ctorName === "QuotaError") return true;
  const candidate = err as { status?: unknown; payload?: unknown };
  return (
    typeof candidate.status === "number" &&
    candidate.payload !== null &&
    typeof candidate.payload === "object"
  );
}

function errorStatus(err: unknown): number | null {
  const candidate = err as { status?: unknown; statusCode?: unknown } | null;
  const status = candidate?.status ?? candidate?.statusCode;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

/** Collect bounded message + cause code text for classification ONLY. */
function collectErrorText(err: unknown, depth = 0, seen = new Set<unknown>()): string {
  if (err === null || err === undefined || depth > 4) return "";
  if (typeof err === "string") return err;
  if (typeof err !== "object") return String(err);
  if (seen.has(err)) return "";
  seen.add(err);
  const record = err as { message?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
  const parts: string[] = [];
  if (typeof record.message === "string") parts.push(record.message);
  if (typeof record.code === "string" || typeof record.code === "number") {
    parts.push(String(record.code));
  }
  if (record.cause !== undefined) {
    parts.push(collectErrorText(record.cause, depth + 1, seen));
  }
  if (Array.isArray(record.errors)) {
    for (const entry of record.errors) {
      parts.push(collectErrorText(entry, depth + 1, seen));
    }
  }
  return parts.join(" ");
}

function detectCode(err: unknown): ChatErrorCode {
  if (isQuotaError(err)) return "quota";
  const name = errorName(err);
  const text = collectErrorText(err);
  const status = errorStatus(err);

  if (name === "ModelNotAvailableError" || /\[MODEL_NOT_AVAILABLE\]/.test(text)) {
    return "model_not_found";
  }
  if (
    /\[CLOUD_MODEL_AUTH_FAILED\]|\[CLOUD_MODEL_OFFLINE\]|API key not configured/i.test(text) ||
    status === 401 ||
    status === 403 ||
    /\b(?:HTTP\s+)?(?:401|403)\b/i.test(text)
  ) {
    return "provider_auth_failed";
  }
  if (
    name === "AgentSkillTimeoutError" ||
    /ETIMEDOUT|ECONNABORTED|UND_ERR_CONNECT_TIMEOUT/i.test(text) ||
    /\btimeout\b|\btimed\s*out\b/i.test(text)
  ) {
    return "timeout";
  }
  if (
    describeFetchFailureCause(err) !== null ||
    /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|fetch failed/i.test(text)
  ) {
    return "provider_unreachable";
  }
  if (name === "AgentConcurrencyError") return "invalid_request";
  return "internal_error";
}

export function classifyChatError(
  err: unknown,
  opts: ClassifyChatErrorOptions = {},
): ClassifiedChatError {
  const code = opts.code ?? detectCode(err);
  return { code, detail: FIXED_DETAIL[code] };
}

/**
 * Additive payload gate (D-03). When the setting is off or the request comes
 * from the widget, `base` is returned untouched (byte-identical legacy body).
 * Otherwise `code` and `detail` are added at the top level without mutating
 * `base`.
 */
export function withChatErrorDetail<T extends Record<string, unknown>>(
  base: T,
  classification: ClassifiedChatError,
  opts: ChatErrorDetailGate,
): T | (T & { code: ChatErrorCode; detail: string }) {
  if (!opts.enabled || opts.isWidgetSource) return base;
  return { ...base, code: classification.code, detail: classification.detail };
}
