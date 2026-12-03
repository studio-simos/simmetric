// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import {
  normalizeAccessGrants,
  normalizeBulkGrantResult,
  normalizeWorkspaceUsers,
} from "@/lib/workspace-access-normalize";
import type {
  BulkGrantResult,
  WorkspaceAccessGrant,
  WorkspaceAccessRole,
  WorkspaceUserOption,
} from "@/lib/workspace-access-types";

export interface GrantAccessInput {
  userId: string;
  role: WorkspaceAccessRole;
}

export interface BulkGrantAccessInput {
  userIds: string[];
  role: WorkspaceAccessRole;
}

/**
 * Grants are only read while a dialog is open, so the cache is short-lived and
 * keyed per workspace.
 */
export function useWorkspaceAccess(workspaceId: string | null) {
  return useQuery<WorkspaceAccessGrant[], ApiError>({
    queryKey: queryKeys.workspaces.access(workspaceId ?? ""),
    queryFn: async () =>
      normalizeAccessGrants(await apiGet<unknown>(`/workspaces/${workspaceId}/access`)),
    enabled: workspaceId !== null && hasToken(),
    staleTime: 15_000,
  });
}

/**
 * The selectable users. The server already scopes the list by visibility, so
 * the dialog shows exactly what this caller may grant.
 */
export function useWorkspaceUsers(enabled: boolean) {
  return useQuery<WorkspaceUserOption[], ApiError>({
    queryKey: queryKeys.users.all,
    queryFn: async () => normalizeWorkspaceUsers(await apiGet<unknown>("/users")),
    enabled: enabled && hasToken(),
    staleTime: 60_000,
  });
}

/** Every mutation below refreshes the grant list; none touches the workspace list. */
export function useGrantWorkspaceAccess(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<void, ApiError, GrantAccessInput>({
    mutationFn: async ({ userId, role }) => {
      await apiPost<unknown>(`/workspaces/${workspaceId}/access`, { userId, role });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.access(workspaceId) });
    },
  });
}

export function useRevokeWorkspaceAccess(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: (userId) => apiDelete<void>(`/workspaces/${workspaceId}/access/${userId}`),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.access(workspaceId) });
    },
  });
}

export function useBulkGrantWorkspaceAccess(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<BulkGrantResult, ApiError, BulkGrantAccessInput>({
    mutationFn: async ({ userIds, role }) => {
      const raw = await apiPost<unknown>(`/workspaces/${workspaceId}/access/bulk`, {
        userIds,
        role,
      });
      const result = normalizeBulkGrantResult(raw);
      // A success the server did not confirm is worse than a visible error: the
      // count must account for every requested user.
      if (!result || result.granted + result.failed.length !== userIds.length) {
        throw new Error("Risposta inattesa dal server");
      }
      return result;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.access(workspaceId) });
    },
  });
}
