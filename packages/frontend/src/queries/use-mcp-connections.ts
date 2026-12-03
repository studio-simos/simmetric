// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  normalizeMcpConnectionList,
  normalizeMcpConnectionListDetailed,
  normalizeMcpTestResult,
} from "@/lib/mcp-normalize";
import type { McpConnectionListRead } from "@/lib/mcp-normalize";
import type {
  McpConnection,
  McpConnectionInput,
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

export function useDeleteMcpConnection() {
  const refresh = useRefreshMcp();

  return useMutation<unknown, ApiError, string>({
    mutationFn: async (id) => apiDelete<unknown>(`/mcp-connections/${id}`),
    onSuccess: refresh,
  });
}
