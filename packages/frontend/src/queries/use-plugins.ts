// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, apiUpload, type ApiError } from "@/lib/api";
import { normalizePluginList } from "@/lib/plugin-normalize";
import type { PluginList } from "@/lib/plugin-types";
import { queryKeys } from "@/lib/query-keys";

const INVALID_RESPONSE = "unreadable_plugin_list";

export function usePlugins(enabled = true) {
  return useQuery<PluginList, ApiError>({
    queryKey: queryKeys.plugins.list,
    queryFn: async () => {
      const list = normalizePluginList(await apiGet<unknown>("/plugins"));
      if (!list) throw new Error(INVALID_RESPONSE);
      return list;
    },
    enabled,
    staleTime: 0,
  });
}

function usePluginMutation<TInput>(
  mutationFn: (input: TInput) => Promise<unknown>,
  refresh: boolean,
) {
  const client = useQueryClient();
  return useMutation<unknown, ApiError, TInput>({
    mutationFn,
    onSuccess: () => {
      if (refresh) void client.invalidateQueries({ queryKey: queryKeys.plugins.list });
    },
  });
}

export function useTogglePlugin() {
  return usePluginMutation<{ id: string; enabled: boolean }>(
    ({ id, enabled }) => apiPut<unknown>(`/plugins/${id}`, { enabled }),
    true,
  );
}

/** Multipart upload — the .zip is the body, not a JSON field. */
export function useUploadPlugin() {
  return usePluginMutation<File>((file) => {
    const body = new FormData();
    body.append("file", file);
    return apiUpload<unknown>("/plugins", body);
  }, true);
}

export function useUninstallPlugin() {
  return usePluginMutation<{ id: string }>(({ id }) => apiDelete<unknown>(`/plugins/${id}`), true);
}

export function useSavePluginLicense() {
  return usePluginMutation<{ id: string; licenseKey: string }>(
    ({ id, licenseKey }) => apiPut<unknown>(`/plugins/${id}/license`, { licenseKey }),
    true,
  );
}

/** Probe-only: verifies a pasted key without persisting it. */
export function useVerifyPluginLicense() {
  return useMutation<
    { licenseStatus: string } | null,
    ApiError,
    { id: string; licenseKey: string }
  >({
    mutationFn: async ({ id, licenseKey }) => {
      const body = await apiPost<unknown>(`/plugins/${id}/verify-license`, { licenseKey });
      if (body === null || typeof body !== "object") return null;
      const status = (body as { licenseStatus?: unknown }).licenseStatus;
      return typeof status === "string" ? { licenseStatus: status } : null;
    },
  });
}

/**
 * The restart answers 202 and then the process tears down, so the call may not
 * even resolve: the caller must treat "sent" as the outcome, not "reloaded".
 */
export function useRestartServer() {
  return useMutation<void, ApiError, void>({
    mutationFn: async () => {
      await apiPost<unknown>("/plugins/restart", {});
    },
  });
}
