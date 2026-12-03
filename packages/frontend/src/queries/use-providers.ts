// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  normalizeModel,
  normalizeProbeResult,
  normalizeProvider,
  normalizeProviders,
  normalizeRefreshResult,
} from "@/lib/provider-normalize";
import type {
  ModelPatch,
  ProbeProviderInput,
  ProbeProviderResult,
  ProviderInput,
  ProviderModelSummary,
  ProviderUpdate,
  ProviderView,
  RefreshOutcome,
} from "@/lib/provider-types";
import { queryKeys } from "@/lib/query-keys";

const INVALID_RESPONSE = "Risposta inattesa dal server";

export function useProviders(enabled = true) {
  return useQuery<ProviderView[], ApiError>({
    queryKey: queryKeys.providers.all,
    queryFn: async () => normalizeProviders(await apiGet<unknown>("/providers")),
    enabled: enabled && hasToken(),
    staleTime: 30_000,
  });
}

/**
 * Every mutation refreshes the whole list: a provider write can change the
 * default flag on a sibling, and the model counts come with the same payload.
 */
function useRefreshList() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.providers.all });
    // The chat picker is a different key: a deleted or disabled model must
    // leave it at once, or a chat keeps sending a model the server rejects.
    void client.invalidateQueries({ queryKey: queryKeys.providers.available });
  };
}

export function useCreateProvider() {
  const refresh = useRefreshList();

  return useMutation<ProviderView, Error, ProviderInput>({
    mutationFn: async (input) => {
      const created = normalizeProvider(await apiPost<unknown>("/providers", input));
      if (!created) throw new Error(INVALID_RESPONSE);
      return created;
    },
    onSuccess: refresh,
  });
}

export function useUpdateProvider() {
  const refresh = useRefreshList();

  return useMutation<ProviderView, Error, { id: string; patch: ProviderUpdate }>({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: ProviderUpdate;
    }): Promise<ProviderView> => {
      const updated = normalizeProvider(await apiPut<unknown>(`/providers/${id}`, patch));
      if (!updated) throw new Error(INVALID_RESPONSE);
      return updated;
    },
    onSuccess: refresh,
  });
}

export function useDeleteProvider() {
  const refresh = useRefreshList();

  return useMutation<void, Error, string>({
    mutationFn: async (id) => {
      await apiDelete<unknown>(`/providers/${id}`);
    },
    onSuccess: refresh,
  });
}

export function useSetDefaultProvider() {
  const refresh = useRefreshList();

  return useMutation<ProviderView, Error, string>({
    mutationFn: async (id) => {
      const provider = normalizeProvider(await apiPut<unknown>(`/providers/${id}/set-default`, {}));
      if (!provider) throw new Error(INVALID_RESPONSE);
      return provider;
    },
    onSuccess: refresh,
  });
}

export function useRefreshModels() {
  const refresh = useRefreshList();

  return useMutation<RefreshOutcome, Error, string>({
    mutationFn: async (id) => {
      const outcome = normalizeRefreshResult(
        await apiPost<unknown>(`/providers/${id}/models/refresh`, {}),
      );
      if (!outcome) throw new Error(INVALID_RESPONSE);
      return outcome;
    },
    onSuccess: refresh,
  });
}

/**
 * The pre-save dry-run probe (D-06). It writes nothing, so it must NOT
 * invalidate the provider list, and the key travels in the request body only:
 * no query entry, no toast containing the outcome.
 *
 * The key DOES pass through the MutationCache as `variables`, so the mutation is
 * keyed and `gcTime: 0`: the entry is dropped as soon as nothing observes it
 * (the dialog closing), instead of lingering for the default five minutes.
 */
export function useProbeProvider() {
  return useMutation<ProbeProviderResult, Error, ProbeProviderInput>({
    mutationKey: queryKeys.providers.probe,
    gcTime: 0,
    mutationFn: async (input) => {
      const outcome = normalizeProbeResult(await apiPost<unknown>("/providers/probe", input));
      if (!outcome) throw new Error(INVALID_RESPONSE);
      return outcome;
    },
  });
}

export function useUpdateModel() {
  const refresh = useRefreshList();

  return useMutation<
    ProviderModelSummary,
    Error,
    { providerId: string; modelId: string; patch: ModelPatch }
  >({
    mutationFn: async ({ providerId, modelId, patch }) => {
      const model = normalizeModel(
        await apiPut<unknown>(`/providers/${providerId}/models/${modelId}`, patch),
      );
      if (!model) throw new Error(INVALID_RESPONSE);
      return model;
    },
    onSuccess: refresh,
  });
}

export function useSetDefaultModel() {
  const refresh = useRefreshList();

  return useMutation<void, Error, { providerId: string; modelId: string }>({
    mutationFn: async ({ providerId, modelId }) => {
      await apiPut<unknown>(`/providers/${providerId}/models/${modelId}/set-default`, {});
    },
    onSuccess: refresh,
  });
}

export function useDeleteModel() {
  const refresh = useRefreshList();

  return useMutation<void, Error, { providerId: string; modelId: string }>({
    mutationFn: async ({ providerId, modelId }) => {
      await apiDelete<unknown>(`/providers/${providerId}/models/${modelId}`);
    },
    onSuccess: refresh,
  });
}

export interface ModelPricingUpdate {
  providerId: string;
  modelId: string;
  /** Per-token rate; omitted means "clear" — the server nullifies it. */
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  currency?: string;
}

/**
 * Both pricing mutations refresh the provider list: the row model carries the
 * cost snapshot, and the list payload is what the dialog seeds from on reopen.
 */
function useInvalidateProviderList() {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: queryKeys.providers.all });
}

export function useUpdateModelPricing() {
  const refresh = useInvalidateProviderList();

  return useMutation<void, Error, ModelPricingUpdate>({
    mutationFn: async ({
      providerId,
      modelId,
      inputCostPerToken,
      outputCostPerToken,
      currency,
    }) => {
      // The server answers with the stored pricing, but this layer renders
      // from the refreshed list payload, so the body is not normalized here.
      await apiPut<unknown>(`/providers/${providerId}/models/${modelId}/pricing`, {
        inputCostPerToken,
        outputCostPerToken,
        currency,
      });
    },
    onSuccess: refresh,
  });
}

export function useResetModelPricing() {
  const refresh = useInvalidateProviderList();

  return useMutation<void, Error, { providerId: string; modelId: string }>({
    mutationFn: async ({ providerId, modelId }) => {
      await apiPost<unknown>(`/providers/${providerId}/models/${modelId}/pricing/reset`, {});
    },
    onSuccess: refresh,
  });
}
