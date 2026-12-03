// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, type ApiError } from "@/lib/api";
import {
  buildCreateEntryBody,
  buildInstallBody,
  buildUninstallBody,
  normalizeMarketplaceCatalog,
} from "@/lib/marketplace-normalize";
import type { CreateMarketplaceEntryInput } from "@/lib/marketplace-types";
import { normalizeMcpTestResult } from "@/lib/mcp-normalize";
import type { McpTestResult } from "@/lib/mcp-types";
import { queryKeys } from "@/lib/query-keys";

const INVALID_RESPONSE = "unreadable_marketplace_catalog";

/**
 * The catalog, with `isInstalled` resolved for one workspace. Without a
 * workspace the endpoint still lists everything — it just cannot say what is
 * installed, which the page states instead of showing "installa" wrongly.
 */
export function useMarketplaceCatalog(workspaceId: string | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.marketplace.catalog(workspaceId ?? ""),
    queryFn: async () => {
      const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
      const catalog = normalizeMarketplaceCatalog(
        await apiGet<unknown>(`/mcp-marketplace${query}`),
      );
      if (!catalog) throw new Error(INVALID_RESPONSE);
      return catalog;
    },
    enabled,
    staleTime: 30_000,
  });
}

function useCatalogMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation<unknown, ApiError, TInput>({
    mutationFn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["marketplace"] });
    },
  });
}

export function useInstallMarketplaceEntry() {
  return useCatalogMutation<{
    entryId: string;
    workspaceId: string;
    name?: string;
    credential?: string;
  }>(({ entryId, workspaceId, name, credential }) =>
    apiPost<unknown>(
      `/mcp-marketplace/${entryId}/install`,
      buildInstallBody(workspaceId, name, credential),
    ),
  );
}

export function useUninstallMarketplaceEntry() {
  return useCatalogMutation<{ entryId: string; workspaceId: string }>(({ entryId, workspaceId }) =>
    apiPost<unknown>(`/mcp-marketplace/${entryId}/uninstall`, buildUninstallBody(workspaceId)),
  );
}

export function useCreateMarketplaceEntry() {
  return useCatalogMutation<CreateMarketplaceEntryInput>((input) =>
    apiPost<unknown>("/mcp-marketplace", buildCreateEntryBody(input)),
  );
}

export function useDeleteMarketplaceEntry() {
  return useCatalogMutation<{ entryId: string }>(({ entryId }) =>
    apiDelete<unknown>(`/mcp-marketplace/${entryId}`),
  );
}

/**
 * The single entry, for a direct link to its detail page. `isInstalled` is
 * resolved for the named workspace, so the read cannot answer it without one:
 * the id rides both the URL and the cache key, and a workspace switch refetches.
 */
export function useMarketplaceEntry(entryId: string, workspaceId: string | null, enabled = true) {
  return useQuery({
    queryKey: ["marketplace", "entry", entryId, workspaceId ?? ""] as const,
    queryFn: async () => {
      const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
      const catalog = normalizeMarketplaceCatalog([
        await apiGet<unknown>(`/mcp-marketplace/${entryId}${query}`),
      ]);
      const entry = catalog?.[0];
      if (!entry) throw new Error(INVALID_RESPONSE);
      return entry;
    },
    enabled: enabled && entryId.length > 0,
    staleTime: 30_000,
  });
}

/**
 * The pre-install probe. The route is admin-only and answers HTTP 200 with
 * `{ success: false, error }` for a failed probe, so callers must inspect
 * `result.success`, not only the mutation state. Invalidate on settle (not
 * success): a failed probe still rewrites `healthStatus`/`lastHealthError`.
 */
export function useTestMarketplaceEntry() {
  const client = useQueryClient();
  return useMutation<McpTestResult, ApiError, { entryId: string }>({
    mutationFn: async ({ entryId }) =>
      normalizeMcpTestResult(await apiPost<unknown>(`/mcp-marketplace/${entryId}/test`, {})),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["marketplace"] });
    },
  });
}
