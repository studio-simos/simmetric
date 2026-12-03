// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import type { AgentConfigBody } from "@/lib/workspace-form";
import {
  normalizeWorkspace,
  normalizeWorkspaces,
  normalizeWorkspacesDetailed,
} from "@/lib/workspace-normalize";
import type { WorkspaceListRead } from "@/lib/workspace-normalize";
import type {
  CreateWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceConfigInput,
  WorkspaceSummary,
} from "@/lib/workspace-types";

/**
 * One raw read, two shapes. The cache holds the reply as it arrived; each hook
 * selects what it needs, so the sidebar and the settings panel share a single
 * request and a single invalidation (the whole `["workspaces"]` prefix).
 */
const workspaceListQuery = {
  queryKey: queryKeys.workspaces.all,
  queryFn: async () => apiGet<unknown>("/workspaces"),
  staleTime: 30_000,
} as const;

export function useWorkspaces(enabled = true) {
  return useQuery<unknown, ApiError, WorkspaceSummary[]>({
    ...workspaceListQuery,
    enabled: enabled && hasToken(),
    select: normalizeWorkspaces,
  });
}

/**
 * The soft-deleted half of the list, admin only. A connection can outlive the
 * workspace it was attached to; naming that workspace ("Elegregio (eliminato)")
 * is what keeps five otherwise identical rows distinguishable.
 */
export function useDeletedWorkspaces(enabled = true) {
  return useQuery<unknown, ApiError, WorkspaceSummary[]>({
    queryKey: queryKeys.workspaces.deleted,
    queryFn: async () => apiGet<unknown>("/workspaces?deleted=true"),
    enabled: enabled && hasToken(),
    staleTime: 30_000,
    select: normalizeWorkspaces,
  });
}

/**
 * The settings section's read: the same cached reply, selected strictly so an
 * unreadable payload (`null`) stays distinct from an empty list.
 */
export function useAdminWorkspaceList(enabled = true) {
  return useQuery<unknown, ApiError, WorkspaceListRead | null>({
    ...workspaceListQuery,
    enabled: enabled && hasToken(),
    select: normalizeWorkspacesDetailed,
  });
}

/** The body both mutations send: only the fields the caller actually set. */
function configBody(input: WorkspaceConfigInput): Record<string, unknown> {
  return {
    ...(input.templateId !== undefined ? { templateId: input.templateId } : {}),
    ...(input.embeddingModel !== undefined ? { embeddingModel: input.embeddingModel } : {}),
    ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.skills !== undefined ? { skills: input.skills } : {}),
    ...(input.constraints !== undefined ? { constraints: input.constraints } : {}),
    ...(input.parsingConfig !== undefined ? { parsingConfig: input.parsingConfig } : {}),
    ...(input.allowMemberUploads !== undefined
      ? { allowMemberUploads: input.allowMemberUploads }
      : {}),
    ...(input.dlpDocumentScanEnabled !== undefined
      ? { dlpDocumentScanEnabled: input.dlpDocumentScanEnabled }
      : {}),
  };
}

export function useCreateWorkspace() {
  const client = useQueryClient();

  return useMutation<WorkspaceSummary | null, ApiError, CreateWorkspaceInput>({
    mutationFn: async (input) =>
      normalizeWorkspace(
        await apiPost<unknown>("/workspaces", {
          projectId: input.projectId,
          name: input.name,
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
          ...configBody(input),
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}

export function useUpdateWorkspace() {
  const client = useQueryClient();

  return useMutation<WorkspaceSummary | null, ApiError, UpdateWorkspaceInput>({
    mutationFn: async ({ id, name, instructions, ...config }) =>
      normalizeWorkspace(
        await apiPut<unknown>(`/workspaces/${id}`, {
          ...(name !== undefined ? { name } : {}),
          ...(instructions !== undefined ? { instructions } : {}),
          ...configBody(config),
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}

export function useDeleteWorkspace() {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: (workspaceId) => apiDelete<void>(`/workspaces/${workspaceId}`),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}

/**
 * `PUT /workspaces/:workspaceId/agent-config`. A separate call from the
 * workspace PUT because the server upserts the agent-config row there: running
 * the workspace PUT first guarantees this one takes the update arm.
 */
export function useUpdateAgentConfig() {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, { workspaceId: string; body: AgentConfigBody }>({
    mutationFn: async ({ workspaceId, body }) =>
      apiPut<unknown>(`/workspaces/${workspaceId}/agent-config`, body),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}
