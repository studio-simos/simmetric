// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import type { DlpPattern, DlpPatternsRead } from "@/lib/dlp-pattern-normalize";
import { queryKeys } from "@/lib/query-keys";
import { getWasmNormalizers, WASM_LOAD_FAILED } from "@/lib/wasm-normalizers";

// WASM normalizers only, no TS fallback (Q6=b): a failed load surfaces as a
// query/mutation error so the panel renders the `wasm.loadError` state.
async function wasmOrLoadError() {
  const result = await getWasmNormalizers();
  if (!result.ok) throw new Error(WASM_LOAD_FAILED);
  return result.normalizers;
}

export interface CreateDlpPatternInput {
  name: string;
  displayName: string;
  pattern: string;
  patternFlags?: string;
  replacement?: string;
  isEnabled?: boolean;
}

export interface UpdateDlpPatternInput {
  displayName?: string;
  pattern?: string;
  patternFlags?: string;
  replacement?: string;
  isEnabled?: boolean;
}

export function useDlpPatterns(enabled = true) {
  return useQuery<DlpPatternsRead | null, ApiError | Error>({
    queryKey: queryKeys.dlp.patterns,
    queryFn: async () => {
      const normalizers = await wasmOrLoadError();
      return normalizers.normalizeDlpPatterns(
        await apiGet<unknown>("/system/dlp/patterns"),
      ) as DlpPatternsRead | null;
    },
    enabled,
    staleTime: 15_000,
  });
}

function invalidatePatterns(client: ReturnType<typeof useQueryClient>) {
  void client.invalidateQueries({ queryKey: queryKeys.dlp.patterns });
}

export function useCreateDlpPattern() {
  const client = useQueryClient();
  return useMutation<DlpPattern, ApiError | Error, CreateDlpPatternInput>({
    mutationFn: async (input) => {
      const normalizers = await wasmOrLoadError();
      const created = normalizers.normalizeDlpPatternEnvelope(
        await apiPost<unknown>("/system/dlp/patterns", input),
      ) as DlpPattern | null;
      if (!created) throw new Error("dlp_pattern_unreadable");
      return created;
    },
    onSuccess: () => invalidatePatterns(client),
  });
}

export function useUpdateDlpPattern() {
  const client = useQueryClient();
  return useMutation<DlpPattern, ApiError | Error, { id: string; data: UpdateDlpPatternInput }>({
    mutationFn: async ({ id, data }) => {
      const normalizers = await wasmOrLoadError();
      const updated = normalizers.normalizeDlpPatternEnvelope(
        await apiPut<unknown>(`/system/dlp/patterns/${encodeURIComponent(id)}`, data),
      ) as DlpPattern | null;
      if (!updated) throw new Error("dlp_pattern_unreadable");
      return updated;
    },
    onSuccess: () => invalidatePatterns(client),
  });
}

export function useDeleteDlpPattern() {
  const client = useQueryClient();
  return useMutation<void, ApiError | Error, string>({
    mutationFn: async (id) => {
      try {
        await apiDelete<unknown>(`/system/dlp/patterns/${encodeURIComponent(id)}`);
      } catch (error) {
        // A 2xx is the delete's outcome even when its body is empty or not
        // JSON; a dropped connection or a non-2xx is not.
        if (error instanceof SyntaxError) return;
        throw error;
      }
    },
    onSuccess: () => invalidatePatterns(client),
  });
}
