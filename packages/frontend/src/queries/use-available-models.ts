// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { normalizeAvailableModels, type AvailableModel } from "@/lib/available-models";
import { queryKeys } from "@/lib/query-keys";

/**
 * The models this caller may chat with. The server already scopes the list by
 * enablement, availability and per-user access, so the selector shows exactly
 * what a request would accept.
 */
export function useAvailableModels(enabled = true) {
  return useQuery<AvailableModel[], ApiError>({
    queryKey: queryKeys.providers.available,
    queryFn: async () =>
      normalizeAvailableModels(await apiGet<unknown>("/providers/models/available")),
    enabled: enabled && hasToken(),
    staleTime: 30_000,
  });
}
