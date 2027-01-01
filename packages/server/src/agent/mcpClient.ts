// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MCP Client — connects to external MCP servers and registers their tools as Agent Skills.
 *
 * When an admin configures an MCP connection for a project/workspace,
 * this service connects to the MCP server, discovers available tools,
 * and registers them as skills in the Agent's skill registry.
 *
 * MCP v2 (`2026-07-28`) notes:
 * - Transport fallback: StreamableHTTP primary → 4xx → SSE fallback (D-09).
 *   The client-side SSE transport REMAINS in v2 for connecting to legacy
 *   SSE-only servers (server-side SSE is what v2 removed); it is a
 *   grace-period fallback, not the primary path.
 * - `callTool` no longer takes an explicit result schema parameter in v2.
 * - Version negotiation defaults to `legacy` (initialize handshake) so we
 *   remain compatible with v1 servers; servers advertising `2026-07-28`
 *   upgrade transparently via the SDK's negotiation.
 *
 * Security: MCP tool execution is sandboxed — tools run in the MCP server's
 * process, not in our server. We only pass the query and workspace context.
 *
 * Phase 63 (D-09/D-10/D-11/D-12/D-17):
 * - Transport fallback: StreamableHTTP primary → 4xx → SSE fallback (D-09).
 * - SSE-declared connections do NOT attempt streamable (D-11 single direction).
 * - 5xx does NOT trigger fallback (D-09).
 * - effectiveTransport cached in runtime state only (D-10, NOT persisted to DB).
 * - Headers read-side validation via mcpHeadersSchema (D-12) — parse failures
 *   surface to connectionErrors, never swallowed to {} (T-63-swallow).
 * - testMCPServerConnection honors transportType (D-17).
 */

import { Client, SSEClientTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { mcpHeadersSchema } from "@simmetric-chat/shared";
import { registerSkill, unregisterSkillsForConnection, type SkillParams, type SkillResult } from "../agent/skills";
import prisma from "../utils/prisma";
// Phase 195 (MCPO-01 D-11/D-13): OAuth header injection + reactive refresh
// ride the Plan 01 services — decrypt the blob, build the Bearer SERVER-SIDE,
// refresh through the provider registry. Never user input.
import { decryptTokenBlob } from "../services/oauthTokenLifecycle";
// quick 261117-stu: the static credential is a plain-string AES-256-GCM blob
// (encryptionService), not the OAuth JSON blob handled by decryptTokenBlob.
import { decrypt } from "../services/encryptionService";
import {
  resolveProvider,
  hasClientConfigured,
  resolveMcpClientCredentials,
  resolveScopes,
} from "../services/oauthProviderRegistry";
import { isOAuthAuthorizedRow } from "../services/mcpOauthStatus";
import { encryptTokenBlob, refreshAccessToken } from "../services/oauthTokenLifecycle";
import { logMcpEvent, recordMcpConnectionFailure } from "../services/mcpLastErrorService";
import {
  mcpErrorHintKeyFor,
  sanitizeMcpFailure,
  sanitizeUrlForLog,
  type McpErrorCode,
} from "../services/mcpErrorClassifier";
// Type-only: the probe path's pinned fetch (quick 261117-smc). The live
// connection path never receives one — no runtime dependency is created.
import type { McpProbeFetch } from "../services/mcpProbe";
import {
  isAccessTokenFresh,
  isRefreshBusy,
  readStoredCredentials,
  withMcpRefreshLock,
} from "../services/mcpRefreshCoordination";
import { getEnv } from "../config/env";
// Phase 10 (D-135.a): the core is the ONLY signer of the per-call actor claim.
// `X-WS-Actor` is a custom header because the MCP client SDK reserves and
// silently drops a per-call `Authorization`.
import { buildActorClaim } from "./actorClaim";

export interface DiscoveredTool {
  name: string;
  description: string;
  // Phase 10 fix (2026-10-31): the connection this tool was discovered on.
  // Optional so existing test fixtures that only carry name/description/
  // inputSchema keep compiling; every tool produced by `connectMCPServer`
  // sets it. `unionWorkspaceMcpSkills` matches on the (connectionId, name)
  // pair so two connections exposing the same tool names cannot shadow each
  // other (the live symptom was `ws_agent_forbidden` on every tool).
  connectionId?: string;
  // D-08: opaque JSON-schema payload from the MCP server. Narrowed at the
  // registration boundary (registerSkill) where it flows into the skill input
  // shape; the discovered-tool surface itself only carries the raw schema
  // object verbatim. `Record<string, unknown>` matches the downstream cast
  // at line ~266 (`tool.inputSchema as Record<string, unknown>`).
  inputSchema: Record<string, unknown>;
}

/**
 * Phase 10 (D-135.a) — per-call options for `client.callTool`.
 *
 * For `source === "plugin"` connections the core signs a short-lived actor
 * claim and sends it on `X-WS-Actor`; `Authorization` is never sent per-call
 * (the SDK reserves it and drops it silently). When the secret or the runId is
 * absent, NO header is invented — the plugin's MCP server answers
 * `ws_agent_unavailable` rather than authorizing on a weaker signal.
 *
 * The signal is always forwarded when present so stopping a generation aborts
 * an in-flight tool call (AGNT-05), regardless of the connection source.
 */
function buildCallToolOptions(
  connection: { source?: string | null },
  params: SkillParams,
): { headers?: Record<string, string>; signal?: AbortSignal } {
  const options: { headers?: Record<string, string>; signal?: AbortSignal } = {};
  if (params.signal) options.signal = params.signal;
  if (connection.source === "plugin" && params.runId) {
    const secret = getEnv().WEBSTUDIO_AGENT_CLAIM_SECRET;
    if (secret) {
      options.headers = {
        "X-WS-Actor": buildActorClaim(secret, {
          userId: params.userId,
          workspaceId: params.workspaceId,
          chatId: params.chatId ?? "",
          runId: params.runId,
        }),
      };
    }
  }
  return options;
}

type EffectiveTransport = "sse" | "streamable-http";

interface MCPConnectionState {
  client: Client;
  transport: SSEClientTransport | StreamableHTTPClientTransport;
  tools: DiscoveredTool[];
  connected: boolean;
  lastError: string | null;
  // D-10: runtime cache of which transport actually succeeded. NOT persisted to DB.
  effectiveTransport: EffectiveTransport;
  // D-13: human-readable connection name cached at connect time so resolveMcpSourceName
  // can map a UUID-prefixed tool name back to a display name without a DB round-trip.
  connectionName: string;
  // D-14 / MCP-05: scope metadata populated at connect time from the prisma row.
  // Used by getMCPToolsForWorkspace to filter activeConnections by workspaceId
  // (a both-null scope is excluded fail-closed). Prevents T-63-idor.
  scope: { workspaceId: string | null; projectId: string | null };
  // Audit follow-up: the row's org cached at connect time so runtime tool
  // resolution can exclude connections of another organization even when the
  // admin bypass skips the tenant scope extension (the Map holds every org's
  // connected rows — initializeMCPConnections runs outside ALS).
  organizationId: string | null;
  // Phase 10 fix: the row's `source`, cached so `abortPluginRun` can target the
  // plugin connection without a second DB read.
  source: string | null;
}

export interface ConnectionRuntimeStatus {
  liveStatus: "connected" | "disconnected" | "error";
  toolCount: number;
  lastError: string | null;
  effectiveTransport: EffectiveTransport | null;
}

// Active connections cache
const activeConnections = new Map<string, MCPConnectionState>();

// Connection error tracking
const connectionErrors = new Map<string, string>();

// D-06: Per-connection mutex. Each entry is the in-flight gate Promise for that
// connectionId. Serializes concurrent connect/disconnect/probe operations on the
// same connection so toggle/test/reaper cycles cannot race on the same socket
// (T-63-leak mitigation). The Map is keyed by connectionId and the entry is
// deleted in the `withConnectionLock` finally block — no leak across cycles.
const connectionLocks = new Map<string, Promise<void>>();

/**
 * D-06: Serialize an async operation against a single connectionId.
 *
 * - If a lock is already in-flight for this connectionId, AWAIT it first (catch
 *   swallowed — we only care about ordering, not the prior result).
 * - Install a new gate Promise, run `fn`, and in `finally` release the gate +
 *   delete the Map entry so the next caller does not see a stale lock.
 *
 * This prevents the toggle handler's disconnect racing the reaper's probe, the
 * test endpoint's connect+close racing a concurrent toggle, etc. One entry per
 * connectionId at a time; unrelated connectionIds proceed concurrently.
 */
export async function withConnectionLock<T>(
  connectionId: string,
  fn: () => Promise<T>
): Promise<T> {
  // WINDOWS #36/#37 idiom fix (same chain-tail re-arm gap as the connectors
  // withSessionLock — see the full rationale there): arm the gate BEFORE
  // awaiting the prior tail, and delete only an entry still holding OUR gate
  // (a successor overwrote it = don't drop their pending chain). Without
  // this, N concurrent same-connection callers resumed from the same
  // resolved gate and raced their re-arms — overlapped bodies.
  const existing = connectionLocks.get(connectionId);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  connectionLocks.set(connectionId, gate);
  if (existing) {
    await existing.catch(() => {
      // Swallow — we only need the ordering guarantee, not the prior result.
    });
  }
  try {
    return await fn();
  } finally {
    release();
    if (connectionLocks.get(connectionId) === gate) {
      connectionLocks.delete(connectionId);
    }
  }
}

/**
 * D-09: Detect a 4xx HTTP status from a thrown SDK error.
 * SDK 1.29 duck-types the status on `err.code` (StreamableHTTP/SSE) or `err.status`
 * (forward-compatible with v2 SdkHttpError). 5xx returns false → no fallback.
 */
function is4xx(err: unknown): boolean {
  const code =
    (err as { code?: number; status?: number }).code ??
    (err as { status?: number }).status;
  return typeof code === "number" && code >= 400 && code < 500;
}

/**
 * Phase 195 (MCPO-01 D-13): detect a 401 from a thrown SDK error — the
 * reactive-refresh trigger. Dual detection per RESEARCH Open Question 1:
 * numeric status via the is4xx duck-typing shape (err.code ?? err.status)
 * OR a message match /401|unauthorized/i (some SDK paths stringify the
 * status into the message). A false positive costs at most one refresh +
 * one retry (bounded by the caller's attempt flag); never a loop.
 */
function is401(err: unknown): boolean {
  const code =
    (err as { code?: number; status?: number }).code ??
    (err as { status?: number }).status;
  if (typeof code === "number" && code === 401) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /401|unauthorized/i.test(message);
}

type TransportKind = "sse" | "streamable-http";

/**
 * D-09/D-10/D-11: Build a transport of the requested kind with optional requestInit headers.
 *
 * `fetchImpl` is supplied ONLY by the SSRF-pinned probe path (quick
 * 261117-smc); the live connection path leaves it undefined and keeps the
 * global fetch. Both transports take it as a top-level option — in the
 * installed SDK (2.3.1) it covers the SSE stream and its recurring POSTs as
 * well, so `eventSourceInit` is not needed. `redirectPolicy` is left at its
 * default; the probe fetch itself forces `redirect: "error"`.
 */
function buildTransport(
  kind: TransportKind,
  url: URL,
  headers: Record<string, string>,
  fetchImpl?: McpProbeFetch
): SSEClientTransport | StreamableHTTPClientTransport {
  const hasHeaders = Object.keys(headers).length > 0;
  // Keep `undefined` when there is neither headers nor a fetch: the live-path
  // tests pin that exact shape.
  const options = hasHeaders || fetchImpl
    ? {
        ...(hasHeaders ? { requestInit: { headers: new Headers(headers) } } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      }
    : undefined;
  return kind === "streamable-http"
    ? new StreamableHTTPClientTransport(url, options)
    : new SSEClientTransport(url, options);
}

interface FallbackResult {
  client: Client;
  transport: SSEClientTransport | StreamableHTTPClientTransport;
  effectiveTransport: EffectiveTransport;
}

/**
 * D-09/D-10/D-11: Connect with transport fallback.
 *
 * - declared="streamable-http": try StreamableHTTP first, fall back to SSE on 4xx (D-09).
 *   5xx does NOT trigger fallback. SSE failure surfaces error (D-11: single fallback, no loops).
 * - declared="sse": try SSE only (D-11 single direction — no streamable attempt).
 *
 * On both transports failing, the error is thrown — caller is responsible for
 * setting connectionErrors + disconnecting.
 */
async function connectWithFallback(
  url: URL,
  headers: Record<string, string>,
  declared: TransportKind,
  fetchImpl?: McpProbeFetch
): Promise<FallbackResult> {
  const tryOrder: TransportKind[] =
    declared === "streamable-http" ? ["streamable-http", "sse"] : ["sse"];

  for (let i = 0; i < tryOrder.length; i++) {
    const kind = tryOrder[i];
    if (!kind) continue;
    const transport = buildTransport(kind, url, headers, fetchImpl);
    const client = new Client(
      { name: "simmetric-chat-mcp-client", version: "0.1.0" },
      { capabilities: {} }
    );
    try {
      await client.connect(transport);
      return { client, transport, effectiveTransport: kind };
    } catch (err) {
      try { await client.close(); } catch { /* ignore close errors on failed connect */ }
      // D-09: only 4xx on streamable triggers fallback to SSE; 5xx or SSE-fail throws.
      if (kind === "streamable-http" && is4xx(err) && i < tryOrder.length - 1) continue;
      throw err;
    }
  }
  // Unreachable: loop above either returns or throws.
  throw new Error("connectWithFallback exhausted without result");
}

/**
 * D-12 read-side: parse + validate stored headers. Returns validated record or
 * surfaces a descriptive error. NEVER swallows malformed config to {} (T-63-swallow).
 */
function parseAndValidateHeaders(
  raw: string | null | undefined,
  connectionId: string,
  connectionName: string
): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    const msg = `Invalid headers JSON for connection ${connectionName}`;
    logMcpEvent(
      "mcp.headers_invalid",
      { connectionId, name: connectionName, phase: "connect", code: "unknown", category: "unknown" },
      "warn",
    );
    activeConnections.delete(connectionId);
    connectionErrors.set(connectionId, msg);
    return { ok: false, error: msg };
  }
  const validation = mcpHeadersSchema.safeParse(parsed);
  if (!validation.success) {
    const msg = `Invalid MCP headers for connection ${connectionName}: ${validation.error.issues.map((i: { message: string }) => i.message).join("; ")}`;
    logMcpEvent(
      "mcp.headers_invalid",
      { connectionId, name: connectionName, phase: "connect", code: "unknown", category: "unknown" },
      "warn",
    );
    activeConnections.delete(connectionId);
    connectionErrors.set(connectionId, msg);
    return { ok: false, error: msg };
  }
  return { ok: true, headers: validation.data };
}

/**
 * Merge a server-built credential header over caller-supplied static headers.
 *
 * HTTP header names are case-insensitive: a static `authorization` must not
 * survive alongside the injected `Authorization`. The credential wins, and the
 * FINAL record passes the same `mcpHeadersSchema` trust boundary as every other
 * header set (hop-by-hop, name syntax, count, length, control chars). The error
 * is fixed and generic — it never echoes the value (quick 261117-stu security
 * review: header injection, hop-by-hop parity, case-insensitive collision).
 */
function mergeHeadersCredentialWins(
  base: Record<string, string>,
  headerName: string,
  headerValue: string
): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
  const lowerName = headerName.toLowerCase();
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (key.toLowerCase() === lowerName) continue;
    merged[key] = value;
  }
  merged[headerName] = headerValue;
  const validation = mcpHeadersSchema.safeParse(merged);
  if (!validation.success) {
    return {
      ok: false,
      error: "Credential header failed validation — check the header name and prefix",
    };
  }
  return { ok: true, headers: validation.data };
}

/**
 * Phase 195 (MCPO-01 D-11/D-15a): resolve the request headers for a
 * connection, switching on authType.
 *
 * - "none" (and any legacy null/undefined): the EXISTING
 *   parseAndValidateHeaders path verbatim — byte-identical behavior for
 *   non-oauth rows (D-02).
 * - "static" with a stored blob (quick 261117-stu): decrypts the write-only
 *   credential and injects it server-side under `authHeaderName` with
 *   `authValuePrefix` (defaults "Authorization" / "Bearer "), merging the row's
 *   static headers UNDER the credential (the credential wins on a same-name
 *   collision). Fail-closed: a decrypt throw surfaces a fixed generic message
 *   and never includes the ciphertext, the plaintext or the thrown text.
 *   A static row with NO blob keeps the headers-only path (legacy rows).
 * - "oauth": oauthStatus !== "authorized" → refuses to start with a clear
 *   error (mirrors the parseAndValidateHeaders error posture: connectionErrors
 *   + activeConnections.delete, never swallowed — T-63-swallow). Otherwise
 *   decrypts the AES-256-GCM blob once and builds
 *   `Authorization: Bearer <accessToken>` SERVER-SIDE (never from user
 *   input), merging the row's static headers (still parsed through
 *   mcpHeadersSchema for X-Project-style extras) UNDER the Bearer — the
 *   OAuth token wins on collision (T-195-11: static headers still pass the
 *   schema's hop-by-hop blocklist BEFORE merging; the Bearer is
 *   server-constructed, never user input).
 *   Decrypt failure → same not-started posture; the error message discloses
 *   nothing about the blob contents (T-195-01 posture).
 *
 * Shared by connectMCPServer AND the routes/mcp.ts test-connection probe
 * (D-15a — the admin validates the config the SAME way the live path will).
 * Return shape matches parseAndValidateHeaders' family so callers handle
 * both with one error path.
 */
export function resolveConnectionHeaders(connection: {
  authType?: string | null;
  oauthStatus?: string | null;
  oauthProvider?: string | null;
  oauthScopes?: string | null;
  credentialsEncrypted?: string | null;
  authHeaderName?: string | null;
  authValuePrefix?: string | null;
  headers: string | null | undefined;
  name: string;
  id: string;
}): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
  // quick 261117-stu: the static credential arm runs BEFORE the oauth arm's
  // non-oauth fallthrough, but AFTER oauth is excluded — an oauth row never
  // takes this path. Fail-closed: any decrypt failure stops the connection
  // with a fixed message that discloses nothing about the blob.
  if (
    connection.authType === "static" &&
    typeof connection.credentialsEncrypted === "string" &&
    connection.credentialsEncrypted.length > 0
  ) {
    let secret: string;
    try {
      secret = decrypt(connection.credentialsEncrypted);
    } catch {
      const msg = "Static credential could not be decrypted — re-enter it";
      connectionErrors.set(connection.id, msg);
      activeConnections.delete(connection.id);
      return { ok: false, error: msg };
    }
    // Static headers still pass mcpHeadersSchema (hop-by-hop blocklist).
    const staticResult = parseAndValidateHeaders(connection.headers, connection.id, connection.name);
    if (!staticResult.ok) {
      return staticResult; // error posture already applied by the helper
    }
    // The credential is merged LAST so it wins on a same-name collision — it is
    // server-constructed, never overridable by user static headers.
    const headerName = connection.authHeaderName?.trim() || "Authorization";
    // An empty prefix is meaningful; only a non-string falls back to "Bearer ".
    const prefix = typeof connection.authValuePrefix === "string" ? connection.authValuePrefix : "Bearer ";
    const merged = mergeHeadersCredentialWins(staticResult.headers, headerName, `${prefix}${secret}`);
    if (!merged.ok) {
      connectionErrors.set(connection.id, merged.error);
      activeConnections.delete(connection.id);
      return { ok: false, error: merged.error };
    }
    return { ok: true, headers: merged.headers };
  }

  // D-02: non-oauth rows keep the static path byte-identical (legacy null
  // authType = "none" semantics — no header semantics change).
  if (connection.authType !== "oauth") {
    return parseAndValidateHeaders(connection.headers, connection.id, connection.name);
  }

  // OAuth arm — unauthorized rows refuse to start (D-11).
  if (connection.oauthStatus !== "authorized") {
    const msg = `OAuth connection is not authorized (status: ${connection.oauthStatus ?? "none"}) — authorize it before connecting`;
    connectionErrors.set(connection.id, msg);
    activeConnections.delete(connection.id);
    return { ok: false, error: msg };
  }

  if (!connection.credentialsEncrypted) {
    const msg = "OAuth connection has no stored credentials — re-authorize required";
    connectionErrors.set(connection.id, msg);
    activeConnections.delete(connection.id);
    return { ok: false, error: msg };
  }

  const decoded = decryptTokenBlob(connection.credentialsEncrypted);
  if (!decoded.ok) {
    // Disclose nothing about the blob (T-195-01 posture) — the lifecycle
    // service already normalized the message.
    connectionErrors.set(connection.id, decoded.errorDescription);
    activeConnections.delete(connection.id);
    return { ok: false, error: decoded.errorDescription };
  }

  // Static headers still pass mcpHeadersSchema (T-195-11) — X-Project-style
  // extras stay validated. OAuth Bearer is server-constructed below.
  const staticResult = parseAndValidateHeaders(connection.headers, connection.id, connection.name);
  if (!staticResult.ok) {
    return staticResult; // error posture already applied by the helper
  }

  // Merge: the server-built Bearer WINS on collision (never overridable by
  // user static headers — T-195-11). Case-insensitive, so a static
  // `authorization` cannot coexist with it.
  const merged = mergeHeadersCredentialWins(
    staticResult.headers,
    "Authorization",
    `Bearer ${decoded.blob.accessToken}`
  );
  if (!merged.ok) {
    connectionErrors.set(connection.id, merged.error);
    activeConnections.delete(connection.id);
    return { ok: false, error: merged.error };
  }
  return { ok: true, headers: merged.headers };
}

const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;
const MAX_TOKEN_LIFETIME_SECONDS = 365 * 24 * 60 * 60;

/**
 * WR-05: derive tokenExpiresAt from the provider-issued `expires_in` (with a
 * 1h fallback and sane bounds for missing/malformed/absurd values).
 */
function tokenExpiresAtFromBlob(blob: { obtainedAt: string; expires_in?: number }): Date {
  const obtainedAtMs = Date.parse(blob.obtainedAt);
  const baseMs = Number.isFinite(obtainedAtMs) ? obtainedAtMs : Date.now();
  const raw = blob.expires_in;
  const expiresInSeconds =
    typeof raw === "number" && Number.isFinite(raw) && raw > 0
      ? Math.max(1, Math.min(Math.floor(raw), MAX_TOKEN_LIFETIME_SECONDS))
      : DEFAULT_TOKEN_LIFETIME_SECONDS;
  return new Date(baseMs + expiresInSeconds * 1000);
}

/**
 * Phase 195 (MCPO-01 D-13): refresh an oauth connection's token blob
 * synchronously (reactive 401 arm). Resolves the provider def + env client
 * creds, decrypts the existing blob, calls refreshAccessToken, re-encrypts
 * the CURRENT-key blob (rotation chain rides decrypt) and updates the row.
 * Returns the new access token, or null with the failure already surfaced to
 * the row (oauthStatus=error + oauthError, D-13 immediate surfacing).
 */
async function refreshConnectionToken(
  connection: {
    id: string;
    oauthProvider?: string | null;
    oauthScopes?: string | null;
    credentialsEncrypted?: string | null;
    oauthClientId?: string | null;
    oauthClientSecretEncrypted?: string | null;
    name?: string | null;
    transportType?: string | null;
    url?: string | null;
  }
): Promise<string | null> {
  // Scaling step 5: the CR-02 in-process mutex is taken by the caller; this
  // lease adds the CROSS-REPLICA half, fails CLOSED on contention (two
  // refreshes destroy a rotating credential rather than merely duplicating
  // work), and the row is re-read inside it.
  try {
    return await withMcpRefreshLock(connection.id, () =>
      refreshConnectionTokenLocked(connection),
    );
  } catch (err: unknown) {
    if (isRefreshBusy(err)) {
      // A peer is refreshing this connection right now: stand down. The tool
      // call surfaces the original 401; the reconnect that the peer's refresh
      // triggers will deliver a working transport.
      logMcpEvent(
        "mcp.refresh.skip_busy",
        {
          connectionId: connection.id,
          name: connection.name ?? null,
          transport: connection.transportType ?? null,
          phase: "refresh",
          hostPath: sanitizeUrlForLog(connection.url ?? null),
          provider: connection.oauthProvider ?? null,
        },
        "warn",
      );
      return null;
    }
    throw err;
  }
}

async function refreshConnectionTokenLocked(
  connection: {
    id: string;
    oauthProvider?: string | null;
    oauthScopes?: string | null;
    credentialsEncrypted?: string | null;
    oauthClientId?: string | null;
    oauthClientSecretEncrypted?: string | null;
    name?: string | null;
    transportType?: string | null;
    url?: string | null;
  }
): Promise<string | null> {
  const providerId = connection.oauthProvider ?? "";
  if (!providerId) return null;

  // The row as it stands NOW, not what this replica captured at connect time.
  const stored = await readStoredCredentials(connection.id);

  // A re-authorization flow owns the row while oauthStatus is "pending"
  // (oauth/start leaves the old blob/expiry in place). Refreshing or marking
  // error here would flip the row out of pending and make the callback fail
  // closed as a replay — matching the proactive refresh job.
  if (stored?.oauthStatus === "pending") {
    logMcpEvent("mcp.refresh.skip_pending", {
      connectionId: connection.id,
      name: connection.name ?? null,
      transport: connection.transportType ?? null,
      phase: "refresh",
      hostPath: sanitizeUrlForLog(connection.url ?? null),
      provider: connection.oauthProvider ?? null,
    });
    return null;
  }

  // A provider change since connect means the connection was re-authorized
  // elsewhere. Refreshing the stored blob with THIS provider's client would
  // post the new provider's refresh token to the old provider's token endpoint
  // — a credential disclosed to a third party. Let the reconnect path pick up
  // the new identity instead.
  if (stored !== null && stored.oauthProvider !== (connection.oauthProvider ?? null)) {
    logMcpEvent(
      "mcp.refresh.skip_provider_changed",
      {
        connectionId: connection.id,
        name: connection.name ?? null,
        transport: connection.transportType ?? null,
        phase: "refresh",
        hostPath: sanitizeUrlForLog(connection.url ?? null),
        provider: connection.oauthProvider ?? null,
      },
      "warn",
    );
    return null;
  }

  // Phase 293 (MCP-01, D-03/Pitfall 7): a per-connection OAuth client
  // credential change since connect means the stored grant no longer belongs
  // to this client identity. Abort instead of pairing a stale/foreign client
  // with the stored refresh token.
  if (
    stored !== null &&
    (stored.oauthClientId !== (connection.oauthClientId ?? null) ||
      stored.oauthClientSecretEncrypted !== (connection.oauthClientSecretEncrypted ?? null))
  ) {
    logMcpEvent(
      "mcp.refresh.skip_credentials_changed",
      {
        connectionId: connection.id,
        name: connection.name ?? null,
        transport: connection.transportType ?? null,
        phase: "refresh",
        hostPath: sanitizeUrlForLog(connection.url ?? null),
        provider: connection.oauthProvider ?? null,
      },
      "warn",
    );
    return null;
  }

  const storedBlob = stored?.credentialsEncrypted ?? null;
  if (storedBlob !== null && storedBlob !== connection.credentialsEncrypted) {
    const peer = decryptTokenBlob(storedBlob);
    if (peer.ok && peer.blob.accessToken && isAccessTokenFresh(stored?.tokenExpiresAt ?? null)) {
      // A peer already refreshed while we waited. Refreshing from OUR stale
      // blob would fail (the provider rotated the refresh token) and could
      // burn theirs — reuse it instead.
      logMcpEvent("mcp.refresh.reuse_peer", {
        connectionId: connection.id,
        name: connection.name ?? null,
        transport: connection.transportType ?? null,
        phase: "refresh",
        hostPath: sanitizeUrlForLog(connection.url ?? null),
        provider: connection.oauthProvider ?? null,
      });
      return peer.blob.accessToken;
    }
  }

  const credentialsEncrypted = storedBlob ?? connection.credentialsEncrypted ?? null;
  if (!credentialsEncrypted) return null;
  // Scopes, like the provider, are re-read: whenever the stored row exists it
  // is authoritative (even when oauthScopes is null — provider defaults). The
  // captured connection scopes are the fallback only when no row could be read.
  const scopes = stored !== null ? stored.oauthScopes : (connection.oauthScopes ?? null);
  const def = resolveProvider(providerId);
  // Every status write below is a compare-and-set on the blob this attempt
  // read: a peer that stored a fresher blob meanwhile must not be marked
  // errored, or overwritten, by a stale racer.
  const markError = (oauthError: string) => {
    const { lastError } = sanitizeMcpFailure(oauthError, {
      code: "oauth_refresh_failed",
      url: connection.url ?? null,
    });
    return prisma.mCPConnection.updateMany({
      where: { id: connection.id, credentialsEncrypted, oauthStatus: { not: "pending" } },
      data: {
        oauthStatus: "error",
        oauthError,
        lastError,
        lastErrorCode: "oauth_refresh_failed",
        lastErrorAt: new Date(),
      },
    });
  };

  // Phase 270 (D-09): non-refreshable providers (Slack) have no refresh arm —
  // skip instead of marking the row error, matching the proactive job.
  if (def && def.refreshable === false) {
    logMcpEvent("mcp.refresh.skip_non_refreshable", {
      connectionId: connection.id,
      name: connection.name ?? null,
      transport: connection.transportType ?? null,
      phase: "refresh",
      hostPath: sanitizeUrlForLog(connection.url ?? null),
      provider: providerId,
    });
    return null;
  }
  if (!def || !hasClientConfigured(providerId, stored ?? undefined)) {
    await markError("provider client not configured");
    return null;
  }
  const decoded = decryptTokenBlob(credentialsEncrypted);
  if (!decoded.ok || !decoded.blob.refreshToken) {
    await markError("no refresh token available — re-authorize the connection");
    return null;
  }
  // Phase 293 (MCP-01, D-03): the single row→env resolver — the row override
  // wins over provider env; a partial row pair yields source null (never mixes
  // identities). Pass only the stored (inside-the-lease) row.
  const resolvedCredentials = resolveMcpClientCredentials(providerId, stored ?? undefined);
  if (resolvedCredentials.source === null) {
    await markError("provider client not configured");
    return null;
  }
  const { clientId, clientSecret } = resolvedCredentials;
  const result = await refreshAccessToken(def, {
    refreshToken: decoded.blob.refreshToken,
    clientId,
    clientSecret,
    // The row's stored scopes only — never an input that could amplify
    // (T-195-02 backstop).
    scopes: resolveScopes(def, scopes ?? undefined),
  });
  if (!result.ok) {
    // D-13: immediate surfacing — no strike counter; the stale token keeps
    // the tool path alive until the next 401; log provider + status only.
    await markError(result.errorDescription);
    logMcpEvent(
      "mcp.refresh",
      {
        connectionId: connection.id,
        name: connection.name ?? null,
        transport: connection.transportType ?? null,
        phase: "refresh",
        hostPath: sanitizeUrlForLog(connection.url ?? null),
        provider: providerId,
        code: "oauth_refresh_failed",
        category: "oauth",
      },
      "warn",
    );
    return null;
  }
  // Re-encrypt CURRENT-key blob (rotation chain rides decrypt — spec §9-5);
  // tokenExpiresAt advanced from the provider expires_in (1h fallback).
  const tokenExpiresAt = tokenExpiresAtFromBlob(result.blob);
  const written = await prisma.mCPConnection.updateMany({
    where: { id: connection.id, credentialsEncrypted, oauthStatus: { not: "pending" } },
    data: {
      credentialsEncrypted: encryptTokenBlob(result.blob),
      tokenExpiresAt,
      oauthStatus: "authorized",
      oauthError: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorAt: null,
    },
  });
  if (written.count === 0) {
    // A peer replaced the blob between our read and this write (only reachable
    // when the lease could not be taken, e.g. Redis unreachable). The token we
    // minted is valid but not stored — say so loudly instead of pretending.
    logMcpEvent(
      "mcp.refresh.peer_newer_blob",
      {
        connectionId: connection.id,
        name: connection.name ?? null,
        transport: connection.transportType ?? null,
        phase: "refresh",
        hostPath: sanitizeUrlForLog(connection.url ?? null),
        provider: providerId,
      },
      "warn",
    );
  }
  return result.blob.accessToken;
}

/**
 * Connect to an external MCP server and discover its tools.
 *
 * MCP-03 (D-06): the entire body is serialized per-connectionId by
 * `withConnectionLock`. The `ensureConnected` guard at the top short-circuits
 * a redundant connect when an existing healthy connection is already cached —
 * 2x call = 1 connect under the mutex (T-63-leak mitigation).
 */
export async function connectMCPServer(connectionId: string): Promise<{
  tools: DiscoveredTool[];
  code?: McpErrorCode;
  hintKey?: string;
  lastError?: string;
}> {
  // MCP-03 ensureConnected: if a healthy connection is already cached, return its
  // tools without re-connecting. Read the cached state OUTSIDE the lock — the
  // lock below still serializes any caller that actually needs to connect.
  const cached = activeConnections.get(connectionId);
  if (cached && cached.connected && !cached.lastError) {
    return { tools: cached.tools };
  }

  return withConnectionLock(connectionId, async () => {
    const startedAt = Date.now();
    // Re-check inside the lock: a concurrent caller may have just connected.
    const recached = activeConnections.get(connectionId);
    if (recached && recached.connected && !recached.lastError) {
      return { tools: recached.tools };
    }

    const connection = await prisma.mCPConnection.findUnique({
      where: { id: connectionId },
    });

    if (!connection || !connection.enabled) {
      logMcpEvent("mcp.connect", { connectionId, phase: "connect", code: "unknown", category: "unknown" }, "warn");
      return { tools: [] };
    }

    // Phase 195 (D-11/D-15a): header resolution switches on authType through
    // resolveConnectionHeaders — none/static keep the existing
    // parseAndValidateHeaders path byte-identical; oauth decrypts the blob
    // and injects the server-built Bearer. Transport fallback logic
    // (buildTransport, StreamableHTTP → 4xx → SSE) untouched.
    const hdr = resolveConnectionHeaders(connection);
    if (!hdr.ok) {
      // Error already surfaced to connectionErrors + activeConnections.delete; not swallowed.
      // Phase 290 (D-08): persist the classified/sanitized last error and
      // replace the in-memory raw error with the fixed safe phrase.
      const { classification, lastError } = await recordMcpConnectionFailure(
        connectionId,
        hdr.error,
        {
          url: connection.url,
          name: connection.name,
          transport: connection.transportType,
          phase: "connect",
          durationMs: Date.now() - startedAt,
        },
      );
      connectionErrors.set(connectionId, lastError);
      return { tools: [], code: classification.code, hintKey: classification.hintKey, lastError };
    }
    const parsedHeaders = hdr.headers;

    try {
      const url = new URL(connection.url);
      const declared = (connection.transportType as TransportKind) ?? "sse";
      const { client, transport, effectiveTransport } = await connectWithFallback(url, parsedHeaders, declared);

      // Discover tools
      const toolsResult = await client.listTools();
      const tools: DiscoveredTool[] = ((toolsResult.tools as Array<{ name: string; description?: string; inputSchema: unknown }>) || []).map((tool) => ({
        name: tool.name as string,
        description: (tool.description || "") as string,
        inputSchema: tool.inputSchema as Record<string, unknown>,
        connectionId,
      }));

      // Register each tool as an agent skill
      for (const tool of tools) {
        // D-13: skill name prefix uses connection.id (UUID) — collision-free.
        // UUIDs contain no underscores, so `mcp_<id>_<tool>` prefix matching is unambiguous.
        const skillName = `mcp_${connection.id}_${tool.name}`;
        registerSkill({
          name: skillName,
          displayName: `[MCP] ${tool.name}`,
          description: tool.description,
          // Phase 95-05 (G-95-7/G-95-8 closure): surface the MCP server's
          // declared input schema so buildProviderTools can thread it into
          // OpenAI function.parameters / Anthropic input_schema. MCP tools
          // already carry inputSchema (DiscoveredTool.inputSchema, line 37);
          // this just hands it to the registry.
          inputSchema: tool.inputSchema,
          type: "mcp",
          async execute(params: SkillParams): Promise<SkillResult> {
            try {
              const result = await client.callTool(
                {
                  name: tool.name,
                  arguments: {
                    query: params.query,
                    workspaceId: params.workspaceId,
                    ...params.metadata,
                  },
                },
                buildCallToolOptions(connection, params),
              );

              const content = (result.content as Array<{ type: string; text?: string }>)?.map((c) => c.text || c.type || "").join("\n") || "No result";

              return {
                success: true,
                data: content,
              };
            } catch (err: unknown) {
              // Phase 195 (MCPO-01 D-13 / Pitfall 12): reactive-401 arm — ONE
              // synchronous refresh + reconnect + ONE retry, never a loop.
              // Detection is dual (RESEARCH Open Question 1): numeric status
              // via the is4xx duck-typing shape (err.code ?? err.status) OR
              // message match /401|unauthorized/i — misdetection degrades to
              // today's error return, never a loop. Guarded by per-call
              // attempt flag so the retry path cannot re-enter the arm.
              const attempt401 = is401(err);
              if (attempt401 && connection.authType === "oauth") {
                logMcpEvent(
                  "mcp.call_tool",
                  {
                    connectionId: connection.id,
                    name: connection.name,
                    transport: connection.transportType,
                    phase: "callTool",
                    hostPath: sanitizeUrlForLog(connection.url),
                    method: "tools/call",
                    code: "http_401",
                    category: "auth",
                  },
                  "warn",
                );
                try {
                  // CR-02 fix: the reactive refresh contends on the SAME
                  // withConnectionLock mutex as the proactive cron (mcpOAuth-
                  // RefreshJob.ts) — serializing both paths prevents a
                  // double-refresh race that can store an already-invalidated
                  // refresh token (Microsoft rotates refresh tokens; the stale
                  // write would invalidate the fresh one).
                  const refreshed = await withConnectionLock(connection.id, () =>
                    refreshConnectionToken(connection),
                  );
                  if (refreshed) {
                    // Reconnect once with the fresh token (the old client's
                    // transport still carries the stale Bearer).
                    await disconnectMCPServer(connection.id);
                    await connectMCPServer(connection.id);
                    // CR-01 fix: retry on the FRESH client — the disconnect
                    // above closed the client object this tool's execute
                    // closure captured (delete-first, D-07); calling the
                    // closed client always throws "Not connected" and the
                    // refreshed token never delivers its result.
                    const fresh = getActiveConnectionState(connection.id);
                    if (!fresh?.connected) {
                      // Reconnect produced no connected client — surface the
                      // ORIGINAL 401 (the trigger of this arm) rather than
                      // throwing an uncaused error inside the try (the
                      // preserve-caught-error rule + cleaner logging).
                      const { lastError } = sanitizeMcpFailure(err, { url: connection.url });
                      return { success: false, error: `MCP tool error: ${lastError}` };
                    }
                    const retryResult = await fresh.client.callTool(
                      {
                        name: tool.name,
                        arguments: {
                          query: params.query,
                          workspaceId: params.workspaceId,
                          ...params.metadata,
                        },
                      },
                      buildCallToolOptions(connection, params),
                    );
                    const retryContent = (retryResult.content as Array<{ type: string; text?: string }>)?.map((c) => c.text || c.type || "").join("\n") || "No result";
                    return { success: true, data: retryContent };
                  }
                  // Refresh failed — the row already carries oauthStatus=error.
                } catch (retryErr: unknown) {
                  const { classification } = sanitizeMcpFailure(retryErr, { url: connection.url });
                  logMcpEvent(
                    "mcp.call_tool",
                    {
                      connectionId: connection.id,
                      name: connection.name,
                      transport: connection.transportType,
                      phase: "callTool",
                      hostPath: classification.hostPath,
                      method: "tools/call",
                      status: classification.status,
                      code: classification.code,
                      category: classification.category,
                    },
                    "warn",
                  );
                }
                // Max 1 retry — any second failure falls through to the
                // standard error return. Never loop (Pitfall 12).
              }
              // Phase 290 (D-09): metadata-only callTool failure log — never
              // err.message (the SDK embeds the upstream response body).
              const { classification, lastError } = sanitizeMcpFailure(err, { url: connection.url });
              logMcpEvent(
                "mcp.call_tool",
                {
                  connectionId: connection.id,
                  name: connection.name,
                  transport: connection.transportType,
                  phase: "callTool",
                  hostPath: classification.hostPath,
                  method: "tools/call",
                  status: classification.status,
                  code: classification.code,
                  category: classification.category,
                },
                "warn",
              );
              return { success: false, error: `MCP tool error: ${lastError}` };
            }
          },
        });
      }

      // Cache the connection state
      connectionErrors.delete(connectionId);
      activeConnections.set(connectionId, {
        client,
        transport,
        tools,
        connected: true,
        lastError: null,
        effectiveTransport,
        connectionName: connection.name,
        // D-14 / MCP-05: capture scope at connect time so getMCPToolsForWorkspace
        // can filter by workspaceId (a both-null scope is excluded fail-closed).
        scope: { workspaceId: connection.workspaceId, projectId: connection.projectId },
        organizationId: connection.organizationId ?? null,
        source: connection.source ?? null,
      });

      // Update last sync time + clear the persisted last failure (D-08).
      await prisma.mCPConnection.update({
        where: { id: connectionId },
        data: {
          lastSyncAt: new Date(),
          lastError: null,
          lastErrorCode: null,
          lastErrorAt: null,
        },
      });

      logMcpEvent("mcp.connect", {
        connectionId,
        name: connection.name,
        transport: effectiveTransport,
        phase: "connect",
        hostPath: sanitizeUrlForLog(connection.url),
        toolCount: tools.length,
        durationMs: Date.now() - startedAt,
      });
      return { tools };
    } catch (err: unknown) {
      // Phase 290 (D-07/D-08/D-09): classify + sanitize; never log or persist
      // err.message (the SDK embeds the upstream response body in it).
      const { classification, lastError } = await recordMcpConnectionFailure(
        connectionId,
        err,
        {
          url: connection.url,
          name: connection.name,
          transport: connection.transportType,
          phase: "connect",
          durationMs: Date.now() - startedAt,
        },
      );
      activeConnections.delete(connectionId);
      connectionErrors.set(connectionId, lastError);
      return { tools: [], code: classification.code, hintKey: classification.hintKey, lastError };
    }
  });
}

/**
 * Disconnect from an MCP server.
 *
 * D-07 (delete-first): removes the entry from `activeConnections` BEFORE
 * awaiting `client.close()`. This prevents a concurrent probe/toggle from
 * observing and reusing a socket that is mid-teardown (T-63-leak).
 * D-06: the entire operation is serialized per-connectionId by
 * `withConnectionLock` so the reaper, toggle handler, and test endpoint
 * cannot race on the same socket.
 * Idempotent: calling on a non-existent connectionId is a no-op (no throw).
 */
export async function disconnectMCPServer(connectionId: string): Promise<void> {
  await withConnectionLock(connectionId, async () => {
    const state = activeConnections.get(connectionId);
    // DELETE-FIRST (D-07): drop from the Map before awaiting close so a
    // concurrent caller never sees a dying socket in activeConnections.
    // Phase 290 (D-12): always clear runtime error state and registered skills,
    // even when no active socket is cached (a failed connect leaves an entry
    // in connectionErrors without an activeConnections state).
    activeConnections.delete(connectionId);
    connectionErrors.delete(connectionId);
    unregisterSkillsForConnection(connectionId); // D-13: by-id prefix removal
    if (!state) return; // idempotent — no-op when not connected
    try {
      await state.client.close();
    } catch (err: unknown) {
      const { classification } = sanitizeMcpFailure(err);
      logMcpEvent(
        "mcp.disconnect",
        {
          connectionId,
          name: state.connectionName,
          transport: state.effectiveTransport,
          phase: "disconnect",
          code: classification.code,
          category: classification.category,
        },
        "warn",
      );
    }
    logMcpEvent("mcp.disconnect", {
      connectionId,
      name: state.connectionName,
      transport: state.effectiveTransport,
      phase: "disconnect",
    });
  });
}

/**
 * D-08: Close all active MCP connections (delete-first) for graceful shutdown.
 *
 * `shutdownMCPConnections` iterates a snapshot of the connection IDs so
 * concurrent disconnects cannot mutate the iteration. Each disconnect goes
 * through `disconnectMCPServer` (mutex + delete-first + idempotent).
 */
export async function shutdownMCPConnections(): Promise<void> {
  const ids = Array.from(activeConnections.keys());
  for (const id of ids) {
    await disconnectMCPServer(id);
  }
  logMcpEvent("mcp.shutdown", { phase: "shutdown", count: ids.length });
}

/**
 * MCP-03: Return a snapshot of active connections as an array of
 * `{ id, state }` pairs. `getActiveConnectionsSnapshot` is used by the reaper
 * job (`mcpReaperJob.ts`) to iterate connections without holding a reference
 * to the module-private `activeConnections` Map.
 */
export function getActiveConnectionsSnapshot(): Array<{ id: string; state: MCPConnectionState }> {
  return Array.from(activeConnections.entries()).map(([id, state]) => ({ id, state }));
}

/**
 * MCP-03 / WR-07: Look up a single active connection by id. Used by the reaper
 * to re-check `connected` inside `withConnectionLock` after awaiting the gate —
 * a concurrent disconnect may have torn down the client while we waited.
 * Returns `undefined` if the connection is no longer cached.
 */
export function getActiveConnectionState(connectionId: string): MCPConnectionState | undefined {
  return activeConnections.get(connectionId);
}

/**
 * Initialize all enabled MCP connections on server startup.
 */
export async function initializeMCPConnections(): Promise<void> {
  const connections = await prisma.mCPConnection.findMany({
    where: { enabled: true },
  });

  let skipped = 0;
  logMcpEvent("mcp.init", { phase: "init", count: connections.length });

  for (const conn of connections) {
    // Phase 270 (D-11/D-13): skip unauthorized OAuth rows (pending/none/error
    // or missing blob) — no outbound probe until a fresh authorization.
    if (!isOAuthAuthorizedRow(conn)) {
      skipped += 1;
      continue;
    }
    await connectMCPServer(conn.id);
  }

  if (skipped > 0) {
    logMcpEvent("mcp.init.skip_unauthorized", { phase: "init", count: skipped });
  }
}

/**
 * Get all discovered tools for a workspace/project's MCP connections.
 *
 * D-14 / MCP-05 (T-63-idor mitigation): filters `activeConnections` by scope.
 * - Workspace-scoped connections (scope.workspaceId set) are included only when
 *   `scope.workspaceId === workspaceId`.
 * - Disconnected connections are always excluded.
 *
 * Invariant: `createMcpConnectionSchema` and `updateMcpConnectionSchema` require
 * exactly one of `projectId` or `workspaceId`, so a both-null scope is
 * unreachable through schema-validated writes. A corrupt both-null row is
 * intentionally excluded fail-closed by the workspace equality check below.
 *
 * The `workspaceId` argument MUST be honored — never iterate without the filter
 * (that was the latent IDOR this function replaced). Do NOT match `projectId`:
 * project-scoped connections are excluded from workspace-chat tool resolution.
 *
 * Runtime caller: `resolveSkillsForChat` in
 * `packages/server/src/agent/skills.ts` uses this to compute the
 * workspace-scoped MCP tool set.
 */
export function getMCPToolsForWorkspace(
  workspaceId: string,
  organizationId?: string,
): DiscoveredTool[] {
  const tools: DiscoveredTool[] = [];

  for (const [, state] of activeConnections) {
    if (!state.connected) continue;
    // Audit follow-up: when the caller supplies its org, a connection row
    // bound to a foreign org (legacy cross-org scope) is excluded fail-closed
    // — the Map holds connections of every organization.
    if (organizationId !== undefined && state.organizationId !== organizationId) continue;
    if (state.scope.workspaceId === workspaceId) {
      tools.push(...state.tools);
    }
  }

  return tools;
}

/**
 * Phase 10 fix (D-138): notify the plugin that a run was stopped, so its task
 * is discarded even when NO tool call was in flight when the user pressed stop.
 * D-135.a aborts an in-flight `callTool`; with fast tools the stop usually
 * lands between calls, and the task then stayed `aperto` until the 30-minute
 * TTL (observed live: stop at 2.55s, task still open). This sends ONE
 * best-effort `tools/call` carrying `X-WS-Abort: 1`; the plugin discards the
 * task bound to the signed claim's `runId` before running the tool. Errors
 * never propagate — a stop must not fail the request.
 */
export async function abortPluginRun(params: {
  workspaceId: string;
  userId: string;
  chatId: string;
  runId: string;
}): Promise<void> {
  const secret = getEnv().WEBSTUDIO_AGENT_CLAIM_SECRET;
  if (!secret) return;
  for (const [connectionId, state] of activeConnections) {
    if (!state.connected || state.source !== "plugin") continue;
    if (state.scope.workspaceId !== params.workspaceId) continue;
    const tool = state.tools[0];
    if (!tool) continue;
    try {
      await state.client.callTool(
        { name: tool.name, arguments: {} },
        {
          headers: {
            "X-WS-Actor": buildActorClaim(secret, {
              userId: params.userId,
              workspaceId: params.workspaceId,
              chatId: params.chatId,
              runId: params.runId,
            }),
            "X-WS-Abort": "1",
          },
        },
      );
    } catch (err) {
      const { classification } = sanitizeMcpFailure(err);
      logMcpEvent(
        "mcp.call_tool",
        {
          connectionId,
          name: state.connectionName,
          transport: state.effectiveTransport,
          phase: "callTool",
          method: "tools/call",
          code: classification.code,
          category: classification.category,
        },
        "warn",
      );
    }
    return;
  }
}

/**
 * Get runtime status of all active MCP connections.
 */
export function getConnectionStatuses(): Map<string, ConnectionRuntimeStatus> {
  const result = new Map<string, ConnectionRuntimeStatus>();
  for (const [connectionId, state] of activeConnections) {
    result.set(connectionId, {
      liveStatus: state.connected ? "connected" : "error",
      toolCount: state.tools.length,
      lastError: connectionErrors.get(connectionId) ?? state.lastError ?? null,
      effectiveTransport: state.effectiveTransport,
    });
  }
  return result;
}

/**
 * Clear the stored error for a connection (e.g. before retry).
 */
export function clearConnectionError(connectionId: string): void {
  connectionErrors.delete(connectionId);
}

/**
 * TEST ONLY — populate activeConnections with a synthetic state for IDOR
 * scope-filter tests. Not part of the public runtime API; only used by
 * `mcpClient.test.ts` to set up workspace-scoped / global connection states
 * without going through `connectMCPServer` (which requires a live MCP server).
 *
 * @internal
 */
export function __setActiveConnectionForTest(
  connectionId: string,
  state: {
    tools: DiscoveredTool[];
    connected: boolean;
    scope: { workspaceId: string | null; projectId: string | null };
    organizationId?: string | null;
    source?: string | null;
  }
): void {
  activeConnections.set(connectionId, {
    client: {} as Client,
    transport: {} as SSEClientTransport | StreamableHTTPClientTransport,
    tools: state.tools,
    connected: state.connected,
    lastError: null,
    effectiveTransport: "sse",
    connectionName: "test-connection",
    scope: state.scope,
    organizationId: state.organizationId ?? null,
    source: state.source ?? null,
  });
}

/**
 * TEST ONLY — remove a synthetic state set by `__setActiveConnectionForTest`.
 *
 * @internal
 */
export function __clearActiveConnectionForTest(connectionId: string): void {
  activeConnections.delete(connectionId);
}

/**
 * D-13: Resolve a UUID-prefixed MCP tool name back to the human-readable
 * connection.name for mcpSources reporting.
 *
 * Skill names follow the `mcp_<connectionId>_<toolName>` pattern where
 * `connectionId` is a UUID (8-4-4-4-12 hyphen groups, zero underscores).
 * The UUID is the segment between `mcp_` and the first `_` after it.
 *
 * Lookup order:
 *   1. activeConnections Map (live, O(1)) — populated at connect time
 *   2. prisma.mCPConnection.findUnique — fallback if disconnected mid-stream
 *
 * Returns null for non-mcp tools or unknown UUIDs (caller filters nulls).
 *
 * Pitfall 2 (RESEARCH.md): the old `lastIndexOf("_")` split broke under UUID
 * prefixes because tool names may contain underscores; UUIDs never do, so
 * the FIRST underscore after `mcp_` is the unambiguous UUID boundary.
 */
export async function resolveMcpSourceName(toolName: string): Promise<string | null> {
  if (!toolName.startsWith("mcp_")) return null;
  const rest = toolName.slice(4); // strip "mcp_"
  const uuidEnd = rest.indexOf("_");
  if (uuidEnd <= 0) return null;
  const uuid = rest.slice(0, uuidEnd);

  // 1. Live connection lookup — O(1) Map access, no DB hit.
  const state = activeConnections.get(uuid);
  if (state) return state.connectionName;

  // 2. DB fallback — connection may have been disconnected mid-stream.
  try {
    const row = await prisma.mCPConnection.findUnique({
      where: { id: uuid },
      select: { name: true },
    });
    return row?.name ?? null;
  } catch (err: unknown) {
    const { classification } = sanitizeMcpFailure(err);
    logMcpEvent(
      "mcp.resolve_source",
      {
        connectionId: uuid,
        phase: "resolve",
        code: classification.code,
        category: classification.category,
      },
      "warn",
    );
    return null;
  }
}

/**
 * Test connectivity to an MCP server without persisting any state.
 * Returns discovered tools on success or an error message on failure.
 *
 * D-17: honors transportType — streamable-http tries StreamableHTTP first with
 * 4xx→SSE fallback (same connectWithFallback helper as the live path).
 *
 * `fetchImpl` exists for the SSRF-pinned probe path only (quick 261117-smc):
 * the caller passes the fetch of `createPinnedMcpProbeTarget`, whose name
 * resolution is pinned to the validated address and which fails closed on
 * redirects. It must never be used to weaken the live path, which calls
 * `connectMCPServer` and keeps the global fetch.
 */
export async function testMCPServerConnection(
  url: string,
  headers?: Record<string, string>,
  transportType?: TransportKind,
  fetchImpl?: McpProbeFetch
): Promise<
  | {
      success: true;
      toolCount: number;
      tools: Array<{ name: string; description: string }>;
      code?: McpErrorCode;
      hintKey?: string;
    }
  | { success: false; error: string; code: McpErrorCode; hintKey: string }
> {
  const declared: TransportKind = transportType ?? "sse";
  // WR-03: validate headers at the client boundary so the test path enforces
  // the same hop-by-hop blocklist (D-12) as the live connect path. Legacy DB
  // rows that predate write-side validation, or rows inserted via the
  // marketplace gap (CR-01), would otherwise be forwarded to the transport
  // unvalidated. Admin-only endpoint, so this is defense-in-depth.
  let validatedHeaders: Record<string, string> = {};
  if (headers) {
    const hdr = mcpHeadersSchema.safeParse(headers);
    if (!hdr.success) {
      // Phase 290 (D-07): classified + sanitized — never raw validation text.
      const message = `Invalid headers: ${hdr.error.issues.map((i) => i.message).join("; ")}`;
      const { classification, lastError } = sanitizeMcpFailure(message);
      return {
        success: false,
        error: lastError,
        code: classification.code,
        hintKey: classification.hintKey,
      };
    }
    validatedHeaders = hdr.data;
  }

  try {
    const { client, effectiveTransport } = await connectWithFallback(new URL(url), validatedHeaders, declared, fetchImpl);

    const toolsResult = await client.listTools();
    const tools = (toolsResult.tools || []).map((tool: Record<string, unknown>) => ({
      name: tool.name,
      description: tool.description || "",
    }));

    await client.close();

    // Phase 290 (D-09): metadata-only probe log — never the raw URL.
    logMcpEvent("mcp.probe", {
      transport: effectiveTransport,
      phase: "test",
      hostPath: sanitizeUrlForLog(url),
      toolCount: tools.length,
    });

    const mappedTools = tools.map((t) => ({
      name: t.name as string,
      description: t.description as string,
    }));
    if (mappedTools.length === 0) {
      // Phase 290 (D-07): zero-tool success is classified empty_tools.
      return {
        success: true,
        toolCount: 0,
        tools: [],
        code: "empty_tools",
        hintKey: mcpErrorHintKeyFor("empty_tools"),
      };
    }
    return {
      success: true,
      toolCount: mappedTools.length,
      tools: mappedTools,
    };
  } catch (err: unknown) {
    // Phase 290 (D-07): classified/sanitized for every caller — never err.message
    // (the MCP SDK embeds the upstream response body in it).
    const { classification, lastError } = sanitizeMcpFailure(err, { url });
    return {
      success: false,
      error: lastError,
      code: classification.code,
      hintKey: classification.hintKey,
    };
  }
}