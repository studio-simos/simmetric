// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPost, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { normalizeProviderPresets } from "@/lib/provider-preset-normalize";
import type {
  ProviderPresetInstallInput,
  ProviderPresetView,
} from "@/lib/provider-preset-types";
import { queryKeys } from "@/lib/query-keys";

/**
 * The catalog is read only while the dialog is open (`enabled` is the dialog's
 * `open`), so opening Settings does not fetch twenty presets nobody asked for.
 */
export function useProviderPresets(enabled = true) {
  return useQuery<ProviderPresetView[], ApiError>({
    queryKey: queryKeys.providerPresets.all,
    queryFn: async () => normalizeProviderPresets(await apiGet<unknown>("/provider-presets")),
    enabled: enabled && hasToken(),
    staleTime: 60_000,
  });
}

export function useInstallProviderPreset() {
  const client = useQueryClient();

  return useMutation<unknown, Error, ProviderPresetInstallInput>({
    mutationFn: async ({ presetId, apiKey, name }) => {
      const body: { apiKey?: string; name?: string } = {};
      if (apiKey !== undefined && apiKey.length > 0) body.apiKey = apiKey;
      if (name !== undefined && name.length > 0) body.name = name;
      // A successful 201 is the fact: the response body is not normalized,
      // because an unreadable body must not turn an install into an error.
      return apiPost<unknown>(`/provider-presets/${presetId}/install`, body);
    },
    onSuccess: () => {
      // Three lists go stale at once: the catalog's installed flag, the
      // provider panel, and the chat model picker.
      void client.invalidateQueries({ queryKey: queryKeys.providerPresets.all });
      void client.invalidateQueries({ queryKey: queryKeys.providers.all });
      void client.invalidateQueries({ queryKey: queryKeys.providers.available });
    },
  });
}
