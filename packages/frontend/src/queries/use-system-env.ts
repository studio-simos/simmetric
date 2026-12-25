// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-02, D-07/D-08) — deployment/env state and the app restart
 * mutation. The restart POST may drop the connection as the server begins its
 * graceful shutdown (or a reverse proxy may answer 502/503/504 while the
 * process tears down): only a definite server refusal is an `ApiError`; a
 * lost response is reported as "restart started" so the UI enters its
 * persistent restarting state and polls for the server to come back.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, apiGet, apiPost, apiPut } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import {
  normalizeEnvUpdateResult,
  normalizeSystemEnv,
  type EnvUpdateResult,
  type SystemEnvState,
} from "@/lib/system-env-normalize";

export type { EnvUpdateResult };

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

/** `PUT /system/env` — partial write of the editable allowlist (D-06). */
export interface EnvUpdateInput {
  updates: Record<string, string>;
}

/**
 * The masked env editor write. A 200 whose body does not prove the write
 * (`restartRequired: true`, boolean backup flag, non-empty key list) is not a
 * success, so the mutation rejects with `env_update_unreadable` and the panel
 * shows its fixed save error.
 */
export function useUpdateSystemEnv() {
  const client = useQueryClient();
  return useMutation<EnvUpdateResult, ApiError | Error, EnvUpdateInput>({
    mutationFn: async (input) => {
      const result = normalizeEnvUpdateResult(await apiPut<unknown>("/system/env", input));
      if (result === null) throw new Error("env_update_unreadable");
      return result;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.systemEnv.all });
    },
  });
}

export interface RestartResult {
  restarting: true;
  /** Old process boot marker carried by the 202 (null when unreadable). */
  bootId: string | null;
  /** Old process start time (epoch ms) carried by the 202 (null when unreadable). */
  startedAt: number | null;
  /** Server timestamp of the restart request (epoch ms) carried by the 202. */
  requestedAt: number | null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Per-process identity of the old process, captured before the POST (WR-01). */
export interface RestartIdentity {
  bootId: string | null;
  startedAt: number | null;
}

/** Lazily read the old-process identity captured when the dialog opened. */
export type RestartIdentityReader = () => RestartIdentity | null;

/**
 * Read the old-process identity from the 202 body; untrusted input. When the
 * response lost fields (or was lost entirely), the captured old identity fills
 * `bootId`/`startedAt`; a server-supplied `requestedAt` is always preferred
 * and never synthesized from the fallback.
 */
function readRestartResult(
  raw: unknown,
  fallback: RestartIdentity | null = null,
): Pick<RestartResult, "bootId" | "startedAt" | "requestedAt"> {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  const bootId = record?.["bootId"];
  return {
    bootId:
      typeof bootId === "string" && bootId.length > 0 ? bootId : (fallback?.bootId ?? null),
    startedAt: asFiniteNumber(record?.["startedAt"]) ?? fallback?.startedAt ?? null,
    requestedAt: asFiniteNumber(record?.["requestedAt"]),
  };
}

/**
 * Reverse-proxy statuses that do not prove the restart POST was refused: the
 * old process may already be tearing down behind the proxy when it answers
 * 502/503/504. They are treated like a lost response so polling can still
 * confirm the new process against the captured identity.
 */
const INDETERMINATE_RESTART_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * `POST /system/restart` — the server answers 202 with the old process's boot
 * marker and then tears down. A subsequent connection failure or a proxy
 * 502/503/504 means the shutdown may already be underway, so it is not
 * surfaced as a failure; the caller-supplied old identity keeps the polling
 * baseline usable when the 202 body is lost. Only a definite server refusal
 * (e.g. 403, 409, 500) rejects.
 */
export function useRestartApp() {
  const client = useQueryClient();
  return useMutation<RestartResult, ApiError | Error, RestartIdentityReader | undefined>({
    mutationFn: async (readCaptured) => {
      try {
        const raw = await apiPost<unknown>("/system/restart", {});
        return { restarting: true as const, ...readRestartResult(raw, readCaptured?.() ?? null) };
      } catch (error) {
        if (error instanceof ApiError && !INDETERMINATE_RESTART_STATUSES.has(error.status)) {
          throw error;
        }
        // Read the capture lazily: it may have settled while the POST was in
        // flight and the response was lost.
        const captured = readCaptured?.() ?? null;
        return {
          restarting: true as const,
          bootId: captured?.bootId ?? null,
          startedAt: captured?.startedAt ?? null,
          requestedAt: null,
        };
      }
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.systemEnv.all });
    },
  });
}
