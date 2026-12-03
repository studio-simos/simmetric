// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPatch, type ApiError } from "@/lib/api";
import { normalizeFilterPlugins, type FilterPluginList } from "@/lib/filters-normalize";
import { queryKeys } from "@/lib/query-keys";

/** The registered filter plugins. Both the read and the write need `filters:manage`. */
export function useFilters(enabled = true) {
  return useQuery<FilterPluginList | null, ApiError>({
    queryKey: queryKeys.filters.all,
    queryFn: async () => normalizeFilterPlugins(await apiGet<unknown>("/filters")),
    enabled,
    staleTime: 30_000,
  });
}

export interface UpdateFilterInput {
  name: string;
  enabled: boolean;
}

/**
 * One toggle. The server writes the dynamic `filter_<name>_enabled` key, flips
 * the in-memory registry and audit-logs the change; the reply carries only a
 * message, so success is the 2xx itself.
 */
export function useUpdateFilter() {
  const client = useQueryClient();
  return useMutation<void, ApiError, UpdateFilterInput>({
    mutationFn: async ({ name, enabled }) => {
      await apiPatch<unknown>(`/filters/${encodeURIComponent(name)}`, { enabled });
    },
    onSuccess: (_reply, variables) => {
      // Show what the server confirmed, not what the click hoped for.
      client.setQueryData<FilterPluginList | null>(queryKeys.filters.all, (current) => {
        if (!current) return current;
        return {
          ...current,
          plugins: current.plugins.map((plugin) =>
            plugin.name === variables.name ? { ...plugin, enabled: variables.enabled } : plugin,
          ),
        };
      });
      void client.invalidateQueries({ queryKey: queryKeys.filters.all });
    },
  });
}
