// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  normalizeAuthorizeUrl,
  normalizeMcpConnectionList,
  normalizeMcpConnectionListDetailed,
  normalizeMcpOauthProviders,
  normalizeMcpTestResult,
} from "@/lib/mcp-normalize";
import type { McpConnectionListRead } from "@/lib/mcp-normalize";
import type {
  McpConnection,
  McpConnectionInput,
  McpOauthProvidersResponse,
  McpTestResult,
  McpUpdateInput,
} from "@/lib/mcp-types";
import { queryKeys } from "@/lib/query-keys";

/**
 * One raw read, two shapes. The cache holds the reply as it arrived; each hook
 * selects what it needs, so the list and the form share one request — and the
 * form can tell an unreadable reply from an empty one.
 */
const mcpListQuery = {
  queryKey: queryKeys.mcp.all,
  queryFn: async () => apiGet<unknown>("/mcp-connections/statuses"),
  staleTime: 15_000,
} as const;

/**
 * The array read, kept for consumers that only need the rows. It comes from
 * `/statuses` and not from `/`: only this route carries the live status, the
 * tool count and the stored headers the edit form seeds from.
 */
export function useMcpConnections(enabled: boolean) {
  return useQuery<unknown, ApiError, McpConnection[]>({
    ...mcpListQuery,
    enabled: enabled && hasToken(),
    select: normalizeMcpConnectionList,
  });
}

/**
 * Additive per-caller read options. The shared cache entry (`queryKey` and
 * `staleTime`) is untouched, so the MCP page and the Console still share one
 * request; only the caller that asks for it re-reads on mount.
 */
export interface McpReadOptions {
  /** `"always"` re-reads when the observer mounts, even on a fresh cache. */
  refetchOnMount?: "always";
  /**
   * Per-caller freshness. The shared cache entry keeps its own `staleTime`;
   * a caller that must read on every open passes `0`, otherwise a reopen
   * inside the cache's freshness window is served without a request (an
   * `enabled` toggle does not run the mount path).
   */
  staleTime?: number;
  /** Phase 270 (D-07): fast-poll while a row is pending/expiring/connecting, else 30 s. */
  polling?: boolean;
}

/** Phase 270 (A5): an abandoned pending row older than 10 minutes stops fast-polling. */
export const MCP_OAUTH_PENDING_STALE_MS = 10 * 60_000;

export function isStalePendingMcpConnection(row: McpConnection): boolean {
  if (row.oauthStatus !== "pending" || row.updatedAt === null) return false;
  const updatedMs = Date.parse(row.updatedAt);
  return Number.isFinite(updatedMs) && Date.now() - updatedMs > MCP_OAUTH_PENDING_STALE_MS;
}

/**
 * Phase 270 (D-07): 4 s while any row is pending (not stale), expiring or
 * live-connecting; 30 s otherwise. `connecting` is a liveStatus, not an
 * oauthStatus (Pitfall 7).
 */
export function mcpRefetchInterval(data: McpConnectionListRead | null | undefined): number {
  const rows = data?.connections ?? [];
  const fastPoll = rows.some(
    (row) =>
      (row.oauthStatus === "pending" && !isStalePendingMcpConnection(row)) ||
      row.oauthStatus === "expiring" ||
      row.liveStatus === "connecting",
  );
  return fastPoll ? 4000 : 30_000;
}

/** The list/form read: `null` keeps "unreadable reply" distinct from "empty". */
export function useMcpConnectionList(enabled: boolean, options: McpReadOptions = {}) {
  return useQuery<unknown, ApiError, McpConnectionListRead | null>({
    ...mcpListQuery,
    enabled: enabled && hasToken(),
    ...(options.refetchOnMount !== undefined
      ? { refetchOnMount: options.refetchOnMount }
      : {}),
    ...(options.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
    ...(options.polling === true
      ? {
          // TanStack Query stores the RAW queryFn result in `state.data` (the
          // array of statuses), not the `select`-ed McpConnectionListRead.
          refetchInterval: (query: Query<unknown, ApiError, unknown>) =>
            mcpRefetchInterval(normalizeMcpConnectionListDetailed(query.state.data)),
          refetchOnWindowFocus: true,
        }
      : {}),
    select: normalizeMcpConnectionListDetailed,
  });
}

function useRefreshMcp() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.mcp.all });
  };
}

/** Exactly one of the two scope fields may travel: the server rejects both. */
function scopeOf(input: McpConnectionInput): { projectId?: string; workspaceId?: string } {
  if (input.projectId) return { projectId: input.projectId };
  if (input.workspaceId) return { workspaceId: input.workspaceId };
  return {};
}

/**
 * quick 261117-stu: the static-auth fields travel only when defined. The
 * credential is write-only — omitted (not empty) it keeps the stored blob.
 */
function staticAuthFields(input: McpConnectionInput): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.authType !== undefined) fields["authType"] = input.authType;
  if (input.authHeaderName !== undefined) fields["authHeaderName"] = input.authHeaderName;
  if (input.authValuePrefix !== undefined) fields["authValuePrefix"] = input.authValuePrefix;
  if (typeof input.credential === "string" && input.credential.length > 0) {
    fields["credential"] = input.credential;
  }
  // Phase 270 (D-09): OAuth fields travel only when defined; callers set them
  // only on OAuth rows.
  if (input.oauthProvider !== undefined) fields["oauthProvider"] = input.oauthProvider;
  if (input.oauthScopes !== undefined) fields["oauthScopes"] = input.oauthScopes;
  // Phase 293 (MCP-01, D-05/D-06): per-connection client credentials travel
  // only when set; the secret is write-only and an empty value is never sent
  // (omitted = unchanged), while the clear flag travels only when true.
  if (input.oauthClientId !== undefined) fields["oauthClientId"] = input.oauthClientId;
  if (typeof input.oauthClientSecret === "string" && input.oauthClientSecret.length > 0) {
    fields["oauthClientSecret"] = input.oauthClientSecret;
  }
  if (input.clearOAuthClientCredentials === true) {
    fields["clearOAuthClientCredentials"] = true;
  }
  return fields;
}

export function useCreateMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<unknown, ApiError, McpConnectionInput>({
    mutationFn: async (input) =>
      apiPost<unknown>("/mcp-connections", {
        name: input.name,
        url: input.url,
        transportType: input.transportType,
        ...scopeOf(input),
        ...(input.headers ? { headers: input.headers } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...staticAuthFields(input),
      }),
    onSuccess: refresh,
  });
}

export function useUpdateMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<unknown, ApiError, McpUpdateInput>({
    mutationFn: async ({ id, headers, ...rest }) =>
      apiPut<unknown>(`/mcp-connections/${id}`, {
        name: rest.name,
        url: rest.url,
        transportType: rest.transportType,
        // Omitted, not empty: an update that does not mention the headers
        // leaves the stored ones alone.
        ...(headers ? { headers } : {}),
        ...staticAuthFields(rest),
      }),
    onSuccess: refresh,
  });
}

export function useToggleMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<unknown, ApiError, { id: string; enabled: boolean }>({
    mutationFn: async ({ id, enabled }) =>
      apiPost<unknown>(`/mcp-connections/${id}/toggle`, { enabled }),
    onSuccess: refresh,
  });
}

export function useTestMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<McpTestResult, ApiError, string>({
    mutationFn: async (id) =>
      normalizeMcpTestResult(await apiPost<unknown>(`/mcp-connections/${id}/test`, {})),
    // A probe can change the live status: refresh whatever it moved.
    onSettled: refresh,
  });
}

/**
 * Phase 290 (DIAG-02, D-10/D-12): explicit Reconnect action. Mirrors the Test
 * mutation — the reconnect can move `lastError*`/status, so the MCP cache is
 * invalidated on settle, not optimistically patched.
 */
export function useReconnectMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<McpTestResult, ApiError, string>({
    mutationFn: async (id) =>
      normalizeMcpTestResult(await apiPost<unknown>(`/mcp-connections/${id}/reconnect`, {})),
    onSettled: refresh,
  });
}

export function useDeleteMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<unknown, ApiError, string>({
    mutationFn: async (id) => apiDelete<unknown>(`/mcp-connections/${id}`),
    onSuccess: refresh,
  });
}

/** Phase 270 (D-08): provider readiness + non-secret scope options. */
export function useMcpOauthProviders(enabled: boolean) {
  return useQuery<unknown, ApiError, McpOauthProvidersResponse>({
    queryKey: queryKeys.mcp.oauthProviders,
    queryFn: async () => apiGet<unknown>("/mcp-connections/oauth/providers"),
    staleTime: 15_000,
    enabled: enabled && hasToken(),
    select: normalizeMcpOauthProviders,
  });
}

/** Phase 270 (D-06): start the authorization flow and return the authorize URL. */
export function useStartMcpOauth() {
  const refresh = useRefreshMcp();

  return useMutation<{ authorizeUrl: string }, ApiError, string>({
    mutationFn: async (id) => {
      const authorizeUrl = normalizeAuthorizeUrl(
        await apiPost<unknown>(`/mcp-connections/${id}/oauth/start`, {}),
      );
      if (!authorizeUrl) throw new Error("OAuth start response did not include a valid authorizeUrl");
      return { authorizeUrl };
    },
    onSettled: refresh,
  });
}

/** Phase 270 (D-12): revoke the OAuth grant (server wipes blob and disables). */
export function useRevokeMcpOauth() {
  const refresh = useRefreshMcp();

  return useMutation<unknown, ApiError, string>({
    mutationFn: async (id) => apiDelete<unknown>(`/mcp-connections/${id}/oauth`),
    onSuccess: refresh,
  });
}
