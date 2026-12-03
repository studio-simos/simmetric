// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { McpConnection, McpLiveStatus, McpTestResult, McpTransport } from "./mcp-types";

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
    headers: asHeaders(record["headers"]),
    authType: asString(record["authType"]) ?? "none",
    // quick 261117-stu: only a literal `true` means configured; anything else
    // is "no credential". The blob never reaches this layer.
    hasCredential: record["hasCredential"] === true,
    authHeaderName: asString(record["authHeaderName"]) ?? "Authorization",
    // An empty prefix is meaningful; only a non-string falls back to "Bearer ".
    authValuePrefix:
      typeof record["authValuePrefix"] === "string" ? record["authValuePrefix"] : "Bearer ",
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
  if (!record) return { success: false, toolCount: null, error: null };
  const count = record["toolCount"];
  return {
    success: record["success"] === true,
    toolCount: typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : null,
    error: asString(record["error"]),
  };
}
