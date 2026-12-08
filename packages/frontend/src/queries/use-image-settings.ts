// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";

/** Instance-global config keys written through the dedicated image route. */
export const IMAGE_RETENTION_KEY = "image_retention_days";
export const IMAGE_QUOTA_KEY = "image_quota_mb";

export interface ImageSettingsInput {
  /** `null` is OFF (keep indefinitely); a number is the whole-day window. */
  retentionDays: number | null;
  /** `null` is UNLIMITED; a positive number is the per-workspace cap in MB. */
  quotaMb: number | null;
}

/**
 * Phase 264 (IMG-03, D-11) — the dedicated whole-pair write.
 *
 * The bulk settings route REJECTS both image keys (their dedicated route is the
 * sole write path), so the panel must use `/system/settings/images`. The server
 * answers the effective echo but the panel re-reads `systemSettings`, which is
 * invalidated here; `onSuccess` returns the invalidation promise so `isPending`
 * lasts until the refetch lands (same shape as the language/avatar writers).
 */
export function useUpdateImageSettings() {
  const client = useQueryClient();
  return useMutation<void, ApiError, ImageSettingsInput>({
    mutationFn: async (input) => {
      await apiPut<unknown>("/system/settings/images", input);
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: queryKeys.systemSettings.all }),
  });
}
