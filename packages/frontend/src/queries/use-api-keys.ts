// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { normalizeApiKeys, normalizeCreatedApiKey } from "@/lib/api-key-normalize";
import type { ApiKeyInfo, CreateApiKeyInput, CreatedApiKey } from "@/lib/api-key-types";
import { apiDelete, apiGet, apiPost, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";

/**
 * The caller's own keys. `GET /api-keys` is self-scoped by `createdBy` — there
 * is no administrative view of someone else's keys — so no permission beyond a
 * session is involved.
 */
export function useApiKeys(enabled = true) {
  return useQuery<ApiKeyInfo[], ApiError>({
    queryKey: queryKeys.apiKeys.list,
    queryFn: async () => normalizeApiKeys(await apiGet<unknown>("/api-keys")),
    enabled,
    staleTime: 30_000,
  });
}

/** A `201` without a key has nothing to show once: it is a failure, not a success. */
export class ApiKeyCreateError extends Error {
  constructor() {
    super("api_key_create_unreadable");
    this.name = "ApiKeyCreateError";
  }
}

/**
 * The plain key travels in this mutation's `data`. TanStack keeps that after
 * the mutation settles, so once the caller has shown it, the cache entry is
 * dropped whole — `reset()` alone only detaches the observer.
 */
export function forgetApiKeyCreations(client: QueryClient): void {
  for (const mutation of client.getMutationCache().findAll({
    mutationKey: queryKeys.apiKeys.create,
  })) {
    client.getMutationCache().remove(mutation);
  }
}

export function useCreateApiKey() {
  const client = useQueryClient();
  return useMutation<CreatedApiKey, ApiError | ApiKeyCreateError, CreateApiKeyInput>({
    mutationKey: queryKeys.apiKeys.create,
    mutationFn: async (input) => {
      // No expiry means the key never expires; the server reads the absence,
      // so the field must not travel as 0 or null.
      const body: CreateApiKeyInput = { name: input.name };
      if (input.expiresInDays !== undefined && input.expiresInDays > 0) {
        body.expiresInDays = input.expiresInDays;
      }
      const created = normalizeCreatedApiKey(await apiPost<unknown>("/api-keys", body));
      if (!created) throw new ApiKeyCreateError();
      return created;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.apiKeys.list });
    },
  });
}

export function useRevokeApiKey() {
  const client = useQueryClient();
  return useMutation<void, ApiError, string>({
    mutationFn: async (id) => {
      await apiDelete<unknown>(`/api-keys/${id}`);
    },
    // Settled, not success: a key that was already gone answers 404, and the
    // list is the only thing that knows whether it exists. Leaving the row up
    // would offer a "revoke" on something that is not there any more.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.apiKeys.list });
    },
  });
}
