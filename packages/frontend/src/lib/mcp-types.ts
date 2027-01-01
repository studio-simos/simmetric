// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export const MCP_TRANSPORTS = ["sse", "streamable-http"] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

/** The live status the runtime reports for one connection. */
const MCP_LIVE_STATUSES = ["connected", "connecting", "disconnected", "error"] as const;
export type McpLiveStatus = (typeof MCP_LIVE_STATUSES)[number];

/**
 * Phase 270 (CONN-02, D-03): closed OAuth status enum on the wire/client.
 * `expiring` is derived server-side (authorized + token expires inside the
 * 5-minute window); the persisted column and shared schema stay 4-value.
 */
export const MCP_OAUTH_STATUSES = ["none", "pending", "authorized", "expiring", "error"] as const;
export type McpOauthStatus = (typeof MCP_OAUTH_STATUSES)[number];

/**
 * Phase 290 (DIAG-02, D-10): closed error taxonomy shared with the server.
 * Only these codes may drive a localized hint lookup on the client — an
 * unknown or malformed value normalizes to `null`.
 */
export const MCP_ERROR_CODES = [
  "dns",
  "connect_refused",
  "timeout",
  "tls",
  "http_401",
  "http_403",
  "http_404",
  "http_429",
  "http_5xx",
  "protocol",
  "oauth_refresh_failed",
  "empty_tools",
  "unknown",
] as const;
export type McpErrorCode = (typeof MCP_ERROR_CODES)[number];

export function isMcpErrorCode(value: unknown): value is McpErrorCode {
  return typeof value === "string" && (MCP_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * One MCP server as `GET /mcp-connections/statuses` reports it. `headers` rides
 * along on purpose: the edit dialog seeds from it, and a dialog that seeded
 * from an empty object would wipe the stored static headers on the next save.
 */
export interface McpConnection {
  id: string;
  name: string;
  url: string;
  transportType: McpTransport;
  enabled: boolean;
  projectId: string | null;
  workspaceId: string | null;
  liveStatus: McpLiveStatus;
  toolCount: number;
  lastError: string | null;
  /** Phase 290 (DIAG-02, D-10): closed-enum classification of the last error. */
  lastErrorCode: McpErrorCode | null;
  /** Phase 290 (DIAG-02, D-10): when the last error was recorded, if parseable. */
  lastErrorAt: string | null;
  headers: Record<string, string>;
  authType: string;
  /**
   * quick 261117-stu: the only credential-derived field any response carries.
   * The blob and the plaintext never reach the client; the form uses this to
   * show "configured" without ever pre-filling the secret.
   */
  hasCredential: boolean;
  /** Non-secret injection shape for a static credential. */
  authHeaderName: string;
  authValuePrefix: string;
  /** Phase 270 (CONN-02, D-03): non-secret OAuth projection. */
  oauthProvider: string | null;
  oauthStatus: McpOauthStatus;
  oauthErrorSummary: string | null;
  tokenExpiresAt: string | null;
  oauthScopes: string[];
  /** Phase 293 (MCP-01, D-05): non-secret per-connection client projection. */
  oauthClientId: string | null;
  clientConfigured: boolean;
  hasOAuthClientSecret: boolean;
  updatedAt: string | null;
}

/**
 * Create and update share this shape. Exactly one of `projectId`/`workspaceId`
 * may be set — the server's schema rejects both and neither. Fields left
 * undefined are not sent: an update that does not mention `headers` keeps the
 * stored ones.
 */
export interface McpConnectionInput {
  name: string;
  url: string;
  transportType: McpTransport;
  projectId?: string;
  workspaceId?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  /** quick 261117-stu: only meaningful with authType "static". */
  authType?: "none" | "static" | "oauth";
  /** Write-only: an omitted credential keeps the stored blob. */
  credential?: string;
  authHeaderName?: string;
  authValuePrefix?: string;
  /** Phase 270 (D-09): OAuth provider and space-separated scopes. */
  oauthProvider?: string;
  oauthScopes?: string;
  /** Phase 293 (MCP-01, D-06): per-connection OAuth client credentials. */
  oauthClientId?: string;
  /** Write-only: an omitted/empty secret keeps the stored blob. */
  oauthClientSecret?: string;
  clearOAuthClientCredentials?: boolean;
}

export interface McpUpdateInput extends McpConnectionInput {
  id: string;
}

export interface McpTestResult {
  success: boolean;
  toolCount: number | null;
  error: string | null;
  /** Phase 290 (DIAG-02, D-10): closed-enum classification of the probe outcome. */
  code: McpErrorCode | null;
}

/** Phase 270 (D-08): non-secret provider readiness/scope payload. */
export interface McpOauthProviderReadiness {
  id: string;
  configured: boolean;
  /** Phase 293 (MCP-02, D-09): public clients (`tokenAuthMethod: "none"`) need only a client id. */
  requiresSecret?: boolean;
}

export interface McpOauthProvidersResponse {
  providers: McpOauthProviderReadiness[];
  scopeOptions: Record<string, string[]>;
  desktop?: { redirectUriConfigured: boolean };
}
