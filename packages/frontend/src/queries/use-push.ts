// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery } from "@tanstack/react-query";

import { apiGet, apiPost, type ApiError } from "@/lib/api";
import {
  normalizeTestPushResult,
  normalizeVapidKey,
  type TestPushResult,
} from "@/lib/push-normalize";
import { queryKeys } from "@/lib/query-keys";

/**
 * The VAPID public key, and only that: the key pair lives in the server's
 * environment (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`) and no route writes it.
 */
export function useVapidKey(enabled = true) {
  return useQuery<string | null, ApiError>({
    queryKey: queryKeys.push.vapidKey,
    queryFn: async () => normalizeVapidKey(await apiGet<unknown>("/system/push/vapid-key")),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/**
 * The test broadcast is admin-only and reaches EVERY subscription stored in the
 * database — the server does not filter by caller. The panel says so before the
 * button is pressed.
 */
export function useSendTestPush() {
  return useMutation<TestPushResult | null, ApiError, void>({
    mutationFn: async () =>
      normalizeTestPushResult(await apiPost<unknown>("/system/push/test", {})),
  });
}
