// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-02, D-07/D-08) — deployment/env state and the app restart
 * mutation. The restart POST may drop the connection as the server begins its
 * graceful shutdown: only an explicit `ApiError` is a server refusal; any
 * transport failure is reported as "restart started" so the UI enters its
 * persistent restarting state and polls for the server to come back.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, apiGet, apiPost } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { normalizeSystemEnv, type SystemEnvState } from "@/lib/system-env-normalize";

/** Post-202 polling cadence and give-up deadline for the lightweight health read. */
export const RESTART_POLL_INTERVAL_MS = 2000;
export const RESTART_POLL_TIMEOUT_MS = 60000;

/** `GET /system/env` — admin-only deployment/editor shell, never contains values. */
export function useSystemEnv(enabled = true) {
  return useQuery<SystemEnvState | null, ApiError>({
    queryKey: queryKeys.systemEnv.all,
    queryFn: async () => normalizeSystemEnv(await apiGet<unknown>("/system/env")),
    enabled,
    staleTime: 30_000,
  });
}

export interface RestartResult {
  restarting: true;
}

/**
 * `POST /system/restart` — the server answers 202 and then tears down. A
 * subsequent connection failure means the shutdown may already be underway,
 * so it is not surfaced as a failure; only a real `ApiError` is.
 */
export function useRestartApp() {
  const client = useQueryClient();
  return useMutation<RestartResult, ApiError | Error, void>({
    mutationFn: async () => {
      try {
        await apiPost<unknown>("/system/restart", {});
        return { restarting: true as const };
      } catch (error) {
        if (error instanceof ApiError) throw error;
        return { restarting: true as const };
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.systemEnv.all });
    },
  });
}
