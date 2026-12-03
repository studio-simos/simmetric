// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import {
  normalizeProviderKeySave,
  normalizeProviderKeys,
  normalizeVerifyResult,
  validateApiKey,
} from "@/lib/provider-key-normalize";
import type {
  ProviderKey,
  ProviderKeySave,
  ProviderKeyVerification,
} from "@/lib/provider-key-types";
import { queryKeys } from "@/lib/query-keys";

/**
 * The caller's own keys, masked by the server. `GET /me/provider-keys` is
 * self-service: the provider id comes from the path, so no request can touch
 * another user's key, and no permission beyond a session is involved.
 */
export function useProviderKeys(enabled = true) {
  return useQuery<ProviderKey[], ApiError>({
    queryKey: queryKeys.me.providerKeys.list,
    queryFn: async () => normalizeProviderKeys(await apiGet<unknown>("/me/provider-keys")),
    enabled,
    staleTime: 30_000,
  });
}

/** The key never reached the server, or the answer did not carry one back. */
export class ProviderKeyInvalidError extends Error {
  constructor() {
    super("api_key_invalid");
    this.name = "ProviderKeyInvalidError";
  }
}

/**
 * The plain key travels in this mutation's `variables`, and TanStack hands them
 * back from the hook after the mutation settles. `reset()` detaches the
 * observer so the hook stops exposing them; removing the cache entry drops the
 * settled mutations themselves. Both halves are needed — either one alone
 * leaves the key reachable.
 *
 * A mutation still in flight belongs to another row: it is not touched, because
 * removing it from under its own observer would strand the row that started it.
 */
export function forgetProviderKeySave(mutation: { reset: () => void }, client: QueryClient): void {
  mutation.reset();
  for (const cached of client.getMutationCache().findAll({
    mutationKey: queryKeys.me.providerKeys.save,
  })) {
    if (cached.state.status === "pending") continue;
    client.getMutationCache().remove(cached);
  }
}

export function useSetProviderKey() {
  const client = useQueryClient();
  return useMutation<
    ProviderKeySave,
    ApiError | ProviderKeyInvalidError,
    { providerId: string; apiKey: string }
  >({
    mutationKey: queryKeys.me.providerKeys.save,
    gcTime: 0,
    mutationFn: async ({ providerId, apiKey }) => {
      // The rule mirrors the server's schema, so an impossible key is refused
      // here instead of travelling to be refused there.
      if (validateApiKey(apiKey) !== null) throw new ProviderKeyInvalidError();
      const saved = normalizeProviderKeySave(
        await apiPut<unknown>(`/me/provider-keys/${encodeURIComponent(providerId)}`, {
          apiKey: apiKey.trim(),
        }),
      );
      if (!saved) throw new ProviderKeyInvalidError();
      return saved;
    },
    onSuccess: (saved) => {
      // The server already answered with the mask: showing it now means the row
      // does not depend on a second round trip to tell the truth.
      client.setQueryData<ProviderKey[]>(queryKeys.me.providerKeys.list, (previous) => {
        const rest = (previous ?? []).filter((key) => key.providerId !== saved.providerId);
        return [
          ...rest,
          { providerId: saved.providerId, maskedKey: saved.maskedKey, updatedAt: null },
        ];
      });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.me.providerKeys.list });
    },
  });
}

export function useDeleteProviderKey() {
  const client = useQueryClient();
  return useMutation<unknown, ApiError, { providerId: string }>({
    mutationFn: ({ providerId }) =>
      apiDelete<unknown>(`/me/provider-keys/${encodeURIComponent(providerId)}`),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.me.providerKeys.list });
    },
  });
}

/**
 * The probe is not a gate: the key is already stored, and a failed probe is a
 * result to report, not an error that undoes anything.
 */
export function useVerifyProviderKey() {
  return useMutation<ProviderKeyVerification, ApiError, { providerId: string }>({
    mutationFn: async ({ providerId }) => {
      try {
        return normalizeVerifyResult(
          await apiPost<unknown>(`/me/provider-keys/${encodeURIComponent(providerId)}/verify`, {}),
        );
      } catch (error) {
        // "No key stored" is a 400, not a network fault: the server answers with
        // the same `{verified,error}` shape, so it is a result like any other.
        if (error instanceof ApiError && error.status === 400) {
          const probe = normalizeVerifyResult(error.details);
          if (probe.reason) return probe;
        }
        throw error;
      }
    },
  });
}
