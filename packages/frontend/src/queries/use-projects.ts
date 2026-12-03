// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import { normalizeProject, normalizeProjects } from "@/lib/workspace-normalize";
import type { Project } from "@/lib/workspace-types";

export function useProjects(enabled = true) {
  return useQuery<Project[], ApiError>({
    queryKey: queryKeys.projects.all,
    queryFn: async () => normalizeProjects(await apiGet<unknown>("/projects")),
    enabled: enabled && hasToken(),
    staleTime: 30_000,
  });
}

export interface CreateProjectInput {
  name: string;
  description?: string;
}

export interface UpdateProjectInput {
  id: string;
  name?: string;
  description?: string | null;
}

export function useCreateProject() {
  const client = useQueryClient();

  return useMutation<Project | null, ApiError, CreateProjectInput>({
    mutationFn: async (input) =>
      normalizeProject(
        await apiPost<unknown>("/projects", {
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.projects.all });
    },
  });
}

export function useUpdateProject() {
  const client = useQueryClient();

  return useMutation<Project | null, ApiError, UpdateProjectInput>({
    mutationFn: async ({ id, name, description }) =>
      normalizeProject(
        await apiPut<unknown>(`/projects/${id}`, {
          ...(name !== undefined ? { name } : {}),
          ...(description !== undefined ? { description } : {}),
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.projects.all });
      // The workspace rows render `project.name`.
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}

export function useDeleteProject() {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: (projectId) => apiDelete<void>(`/projects/${projectId}`),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.projects.all });
      // The workspace list carries the project relation and its visibility.
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}
