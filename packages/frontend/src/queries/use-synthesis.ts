// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiDelete, apiGet, apiPatch, apiPost, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import { normalizeSynthesisRun, normalizeSynthesisRuns } from "@/lib/synthesis-normalize";
import type { SynthesisRun } from "@/lib/synthesis-types";

/** Every run, newest first as the server orders them. */
export function useSynthesisRuns(archiveId?: string) {
  return useQuery<SynthesisRun[], ApiError>({
    queryKey: queryKeys.synthesis.list(archiveId),
    queryFn: async () => {
      const query = archiveId ? `?archiveId=${encodeURIComponent(archiveId)}` : "";
      return normalizeSynthesisRuns(await apiGet<unknown>(`/synthesis/status${query}`));
    },
    enabled: hasToken(),
    staleTime: 10_000,
  });
}

export function useSynthesisRun(runId: string | null) {
  return useQuery<SynthesisRun | null, ApiError>({
    queryKey: queryKeys.synthesis.detail(runId ?? ""),
    queryFn: async () => normalizeSynthesisRun(await apiGet<unknown>(`/synthesis/${runId ?? ""}`)),
    enabled: Boolean(runId) && hasToken(),
    staleTime: 10_000,
  });
}

export function useSynthesisPendingCount(enabled = true) {
  return useQuery<{ count: number }, ApiError>({
    queryKey: queryKeys.synthesis.pendingCount,
    queryFn: () => apiGet<{ count: number }>("/synthesis/pending/count"),
    enabled: enabled && hasToken(),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

/* ------------------------------------------------------------------ */
/*  Mutations                                                          */
/* ------------------------------------------------------------------ */

interface ReviewSynthesisInput {
  runId: string;
  /** Omitted or empty means every change of the run. */
  pageSlugs?: string[];
}

export interface RenameSynthesisInput {
  runId: string;
  name: string;
}

function reviewBody(pageSlugs: string[] | undefined): { pageSlugs?: string[] } {
  return pageSlugs && pageSlugs.length > 0 ? { pageSlugs } : {};
}

function useReviewMutation(action: "approve" | "reject") {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, ReviewSynthesisInput>({
    mutationFn: ({ runId, pageSlugs }) =>
      apiPost<unknown>(`/synthesis/${runId}/${action}`, reviewBody(pageSlugs)),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, { runId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.lists });
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.detail(runId) });
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.pendingCount });
    },
  });
}

export function useApproveSynthesisRun() {
  return useReviewMutation("approve");
}

export function useRejectSynthesisRun() {
  return useReviewMutation("reject");
}

export function useDeleteSynthesisRun() {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: (runId) => apiDelete<void>(`/synthesis/${runId}`),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, runId) => {
      client.removeQueries({ queryKey: queryKeys.synthesis.detail(runId) });
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.lists });
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.pendingCount });
    },
  });
}

export function useRenameSynthesisRun() {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, RenameSynthesisInput>({
    mutationFn: ({ runId, name }) => apiPatch<unknown>(`/synthesis/${runId}/rename`, { name }),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, { runId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.lists });
      void client.invalidateQueries({ queryKey: queryKeys.synthesis.detail(runId) });
    },
  });
}
