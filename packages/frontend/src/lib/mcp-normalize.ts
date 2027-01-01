// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { isMcpErrorCode, MCP_OAUTH_STATUSES } from "./mcp-types";
import type {
  McpConnection,
  McpErrorCode,
  McpLiveStatus,
  McpOauthProviderReadiness,
  McpOauthProvidersResponse,
  McpOauthStatus,
  McpTestResult,
  McpTransport,
} from "./mcp-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asTransport(value: unknown): McpTransport {
  return value === "streamable-http" ? "streamable-http" : "sse";
}

/** Anything the runtime reports that we do not know is simply "not connected". */
function asStatus(value: unknown): McpLiveStatus {
  return value === "connected" || value === "connecting" || value === "error"
    ? value
    : "disconnected";
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

/** Phase 270 (D-04): unknown/malformed OAuth status degrades to "none", never "authorized". */
function asOauthStatus(value: unknown): McpOauthStatus {
  return typeof value === "string" && (MCP_OAUTH_STATUSES as readonly string[]).includes(value)
    ? (value as McpOauthStatus)
    : "none";
}

/** Phase 270 (D-04): a parseable timestamp string survives; anything else is null. */
function asTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
}

/** Phase 270 (Pitfall 5): string[] or whitespace-separated string; invalid → []. */
function asScopes(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (typeof value === "string") {
    return value
      .split(/\s+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function asErrorSummary(value: unknown): string | null {
  return asString(value);
}

/** Phase 290 (D-10): only a code from the closed taxonomy survives; else null. */
function asErrorCode(value: unknown): McpErrorCode | null {
  return isMcpErrorCode(value) ? value : null;
}

/**
 * A corrupt header blob degrades to `{}` for that row only: dropping the row
 * would hide a connection the administrator needs to see and fix.
 */
function asHeaders(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) return {};
  const headers: Record<string, string> = {};
  for (const [name, raw] of Object.entries(record)) {
    if (typeof raw === "string") headers[name] = raw;
  }
  return headers;
}

export function normalizeMcpConnection(raw: unknown): McpConnection | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const name = asString(record["name"]);
  if (!id || !name) return null;
  return {
    id,
    name,
    url: asString(record["url"]) ?? "",
    transportType: asTransport(record["transportType"]),
    enabled: record["enabled"] === true,
    projectId: asString(record["projectId"]),
    workspaceId: asString(record["workspaceId"]),
    liveStatus: asStatus(record["liveStatus"]),
    toolCount: asCount(record["toolCount"]),
    lastError: asString(record["lastError"]),
    // Phase 290 (D-10): closed-enum classification and timestamp; anything
    // unknown or unparseable degrades to null, and no unknown key is copied.
    lastErrorCode: asErrorCode(record["lastErrorCode"]),
    lastErrorAt: asTimestamp(record["lastErrorAt"]),
    headers: asHeaders(record["headers"]),
    authType: asString(record["authType"]) ?? "none",
    // quick 261117-stu: only a literal `true` means configured; anything else
    // is "no credential". The blob never reaches this layer.
    hasCredential: record["hasCredential"] === true,
    authHeaderName: asString(record["authHeaderName"]) ?? "Authorization",
    // An empty prefix is meaningful; only a non-string falls back to "Bearer ".
    authValuePrefix:
      typeof record["authValuePrefix"] === "string" ? record["authValuePrefix"] : "Bearer ",
    // Phase 270 (CONN-02 D-03): non-secret OAuth projection, fail-safe defaults.
    // Secret keys (credentialsEncrypted, oauthError, tokens) are never copied.
    oauthProvider: asString(record["oauthProvider"]),
    oauthStatus: asOauthStatus(record["oauthStatus"]),
    oauthErrorSummary: asErrorSummary(record["oauthErrorSummary"]),
    tokenExpiresAt: asTimestamp(record["tokenExpiresAt"]),
    oauthScopes: asScopes(record["oauthScopes"]),
    // Phase 293 (MCP-01, D-05): non-secret per-connection client projection.
    // Only the client id (trimmed) and literal-true booleans survive; the
    // secret and its encrypted blob are never copied.
    oauthClientId: asString(record["oauthClientId"]),
    clientConfigured: record["clientConfigured"] === true,
    hasOAuthClientSecret: record["hasOAuthClientSecret"] === true,
    updatedAt: asTimestamp(record["updatedAt"]),
  };
}

export function normalizeMcpConnectionList(raw: unknown): McpConnection[] {
  if (!Array.isArray(raw)) return [];
  const rows: McpConnection[] = [];
  for (const item of raw) {
    const connection = normalizeMcpConnection(item);
    if (connection) rows.push(connection);
  }
  return rows;
}

export interface McpConnectionListRead {
  connections: McpConnection[];
  /** Rows the reply named but that could not be read. */
  skipped: number;
}

/**
 * The statuses read used by the list and the form: `null` means the reply was
 * not a list at all, so "no connections" and "I could not read the reply" do
 * not collapse into one.
 */
export function normalizeMcpConnectionListDetailed(raw: unknown): McpConnectionListRead | null {
  if (!Array.isArray(raw)) return null;
  const connections: McpConnection[] = [];
  let skipped = 0;
  for (const item of raw) {
    const connection = normalizeMcpConnection(item);
    if (connection) connections.push(connection);
    else skipped += 1;
  }
  return { connections, skipped };
}

/**
 * A failed probe answers `{ success: false, error }` with HTTP 200 — the
 * request succeeded, the connection did not. Both are modelled here so the
 * caller never has to guess which happened.
 */
export function normalizeMcpTestResult(raw: unknown): McpTestResult {
  const record = asRecord(raw);
  if (!record) return { success: false, toolCount: null, error: null, code: null };
  const count = record["toolCount"];
  return {
    success: record["success"] === true,
    toolCount: typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : null,
    error: asString(record["error"]),
    // Phase 290 (D-10): only a closed-enum code survives; never a raw key.
    code: asErrorCode(record["code"]),
  };
}

/**
 * Phase 270 (D-08): provider readiness + scope options. Constructs a fresh
 * non-secret object (never spreads raw keys): providers with a valid id and a
 * boolean readiness flag survive (unconfigured ones are kept so the selector
 * can show every provider and readiness stays a per-entry check), scopeOptions
 * keeps string-array entries only, and the optional desktop readiness carries
 * only the boolean literal.
 */
export function normalizeMcpOauthProviders(raw: unknown): McpOauthProvidersResponse {
  const record = asRecord(raw);
  if (!record) return { providers: [], scopeOptions: {} };

  const providers: McpOauthProviderReadiness[] = [];
  if (Array.isArray(record["providers"])) {
    for (const item of record["providers"]) {
      const provider = asRecord(item);
      if (!provider) continue;
      const id = asString(provider["id"]);
      if (id && typeof provider["configured"] === "boolean") {
        // Phase 293 (MCP-02, D-09): requiresSecret is additive; a missing or
        // non-boolean value defaults to true (fail-safe: an unreadable payload
        // requires a secret).
        const requiresSecret =
          typeof provider["requiresSecret"] === "boolean" ? provider["requiresSecret"] : true;
        providers.push({ id, configured: provider["configured"], requiresSecret });
      }
    }
  }

  const scopeOptions: Record<string, string[]> = {};
  const rawScopes = asRecord(record["scopeOptions"]);
  if (rawScopes) {
    for (const [id, value] of Object.entries(rawScopes)) {
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        scopeOptions[id] = value.map((item) => (item as string).trim()).filter((item) => item.length > 0);
      }
    }
  }

  const result: McpOauthProvidersResponse = { providers, scopeOptions };
  const desktop = asRecord(record["desktop"]);
  if (desktop) {
    result.desktop = { redirectUriConfigured: desktop["redirectUriConfigured"] === true };
  }
  return result;
}

/** Phase 270 (D-06): accept only a trimmed http(s) authorize URL. */
export function normalizeAuthorizeUrl(raw: unknown): string | null {
  const record = asRecord(raw);
  if (!record) return null;
  const value = asString(record["authorizeUrl"]);
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}
