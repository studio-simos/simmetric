// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPost, type ApiError } from "@/lib/api";
import type { DlpBackfillResult, DlpEvalResult } from "@/lib/dlp-eval-normalize";
import { queryKeys } from "@/lib/query-keys";
import { getWasmNormalizers, WASM_LOAD_FAILED } from "@/lib/wasm-normalizers";

// WASM normalizers only, no TS fallback (Q6=b): a failed load surfaces as a
// query/mutation error so the panel renders the `wasm.loadError` state.
async function wasmOrLoadError() {
  const result = await getWasmNormalizers();
  if (!result.ok) throw new Error(WASM_LOAD_FAILED);
  return result.normalizers;
}

/** The persisted last evaluation. `null` means the reply could not be read. */
export function useDlpEvalResult(enabled = true) {
  return useQuery<DlpEvalResult | null, ApiError | Error>({
    queryKey: queryKeys.dlp.evalResult,
    queryFn: async () => {
      const normalizers = await wasmOrLoadError();
      return normalizers.normalizeDlpEvalResult(
        await apiGet<unknown>("/system/dlp/eval/result"),
      ) as DlpEvalResult | null;
    },
    enabled,
    staleTime: 30_000,
  });
}

export function useRunDlpEval() {
  const client = useQueryClient();
  return useMutation<DlpEvalResult, ApiError | Error, void>({
    mutationFn: async () => {
      const normalizers = await wasmOrLoadError();
      const result = normalizers.normalizeDlpEvalResult(
        await apiPost<unknown>("/system/dlp/eval/run", {}),
      ) as DlpEvalResult | null;
      if (!result) throw new Error("dlp_eval_unreadable");
      return result;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.dlp.evalResult });
    },
  });
}

export function useDlpBackfill() {
  const client = useQueryClient();
  return useMutation<DlpBackfillResult, ApiError | Error, void>({
    mutationFn: async () => {
      const normalizers = await wasmOrLoadError();
      const result = normalizers.normalizeDlpBackfill(
        await apiPost<unknown>("/system/dlp/backfill", {}),
      ) as DlpBackfillResult | null;
      if (!result) throw new Error("dlp_backfill_unreadable");
      return result;
    },
    onSuccess: () => {
      // Re-enqueued scans flip the workspace scan state: that list is shared.
      void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
  });
}
