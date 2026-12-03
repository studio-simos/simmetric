// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPut, type ApiError } from "@/lib/api";
import {
  normalizeInstanceLicenseStatus,
  normalizeLicenseSaveResult,
} from "@/lib/license-normalize";
import type {
  LicenseSaveProjection,
  NormalizedInstanceLicenseStatus,
} from "@simmetric-chat/shared";
import { queryKeys } from "@/lib/query-keys";

/**
 * `GET /license/instance` sits behind `requireAdmin`, so the caller gates on
 * `admin:settings` and passes `enabled` down: nothing is fetched for someone
 * who would only get a 403.
 *
 * This is the only license read the panel uses. `GET /license/info` is public
 * and serves the runtime cache — two reads of the same thing are a way to
 * disagree on screen.
 */
export function useInstanceLicense(enabled = true) {
  return useQuery<NormalizedInstanceLicenseStatus | null, ApiError>({
    queryKey: queryKeys.license.instance,
    queryFn: async () => normalizeInstanceLicenseStatus(await apiGet<unknown>("/license/instance")),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * The pasted key travels as the mutation's `variables`, and TanStack keeps
 * those in the MutationCache after the mutation settles. Removing the entry
 * outright is the only way to make "never shown again" true in memory too —
 * `reset()` alone only detaches the observer.
 */
export function forgetLicenseSaves(client: QueryClient): void {
  for (const mutation of client.getMutationCache().findAll({
    mutationKey: queryKeys.license.save,
  })) {
    client.getMutationCache().remove(mutation);
  }
}

export function useSetInstanceLicense() {
  const client = useQueryClient();
  return useMutation<LicenseSaveProjection, ApiError, { licenseKey: string }>({
    mutationKey: queryKeys.license.save,
    mutationFn: async (input) =>
      normalizeLicenseSaveResult(await apiPut<unknown>("/license/instance", input)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.license.instance });
    },
  });
}

export function useClearInstanceLicense() {
  const client = useQueryClient();
  return useMutation<void, ApiError, void>({
    mutationFn: async () => {
      await apiDelete<unknown>("/license/instance");
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.license.instance });
    },
  });
}
