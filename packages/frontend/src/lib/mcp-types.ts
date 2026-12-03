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
}

export interface McpUpdateInput extends McpConnectionInput {
  id: string;
}

export interface McpTestResult {
  success: boolean;
  toolCount: number | null;
  error: string | null;
}
