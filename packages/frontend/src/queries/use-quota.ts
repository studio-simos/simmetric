// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { normalizeQuotaUsage } from "@/lib/quota-normalize";
import type { QuotaUsage } from "@/lib/quota-types";
import { queryKeys } from "@/lib/query-keys";

const INVALID_RESPONSE = "invalid_quota_response";

/**
 * The caller's own quota. `GET /quota/me` is self-service — the server ignores
 * any id and reads the authenticated user — so this is the one settings read
 * that needs no permission beyond a session.
 */
export function useMyQuota(enabled = true) {
  return useQuery<QuotaUsage | null, ApiError>({
    queryKey: queryKeys.quota.me,
    queryFn: async () => normalizeQuotaUsage(await apiGet<unknown>("/quota/me")),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * The write body. Every field is optional because a body that omits a key
 * leaves that column untouched server-side (the sponsor arm relies on it);
 * `null` is the explicit "inherit" sentinel, never `0`.
 */
export interface UpdateUserQuotaBody {
  tokenQuotaLimit?: number | null;
  tokenQuotaUnlimited?: boolean;
  storageQuotaGb?: number | null;
  storageQuotaUnlimited?: boolean;
  resetAnchorDate?: string | null;
}

/**
 * One user's resolved quota. `agency:users:manage` is the server gate; the
 * caller passes `enabled` so a row the caller may not manage issues no
 * request at all.
 */
export function useUserQuota(userId: string | null, enabled = true) {
  return useQuery<QuotaUsage | null, ApiError>({
    queryKey: queryKeys.quota.user(userId ?? ""),
    queryFn: async () => normalizeQuotaUsage(await apiGet<unknown>("/quota/" + (userId ?? ""))),
    enabled: enabled && userId !== null,
    staleTime: 30_000,
  });
}

/**
 * The prefix covers `me` and every per-user read, so one call refreshes the
 * dialog, the row indicator and the self-service panel together.
 */
function useRefreshQuota() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.quota.all });
  };
}

export function useUpdateUserQuota() {
  const refresh = useRefreshQuota();

  return useMutation<QuotaUsage, Error, { userId: string; body: UpdateUserQuotaBody }>({
    mutationFn: async ({ userId, body }) => {
      const usage = normalizeQuotaUsage(await apiPut<unknown>("/quota/" + userId, body));
      // A 200 without a cost block is not a saved quota: reporting success
      // before the normalized answer resolves would be a claim nobody checked.
      if (!usage) throw new Error(INVALID_RESPONSE);
      return usage;
    },
    onSuccess: refresh,
  });
}

/**
 * The manual reset. The server's resettable kind is the cost window
 * (`manualResetSchema` admits only `"cost"`): storage is a cap, never reset,
 * and the token counter is swept by the recurring job instead.
 */
export function useResetUserQuota() {
  const refresh = useRefreshQuota();

  return useMutation<unknown, ApiError, string>({
    mutationFn: async (userId) => apiPost<unknown>("/quota/" + userId + "/reset", { kind: "cost" }),
    onSuccess: refresh,
  });
}
