// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  isTerminalStatus,
  normalizeOcrJob,
  normalizeOcrJobs,
  normalizePageRetryResult,
} from "@/lib/ocr-normalize";
import type { OcrJobView, OcrPageRetryResult } from "@/lib/ocr-types";
import { queryKeys } from "@/lib/query-keys";

/** Polling period while at least one job is still running. */
const OCR_POLL_INTERVAL_MS = 4000;

/**
 * A queue with nothing left to do must not keep asking the server.
 */
export function ocrPollInterval(jobs: OcrJobView[] | undefined): number | false {
  if (!jobs || jobs.length === 0) return false;
  return jobs.some((job) => !isTerminalStatus(job.status)) ? OCR_POLL_INTERVAL_MS : false;
}

export function useOcrJobs(archiveId: string) {
  return useQuery<OcrJobView[], ApiError>({
    queryKey: queryKeys.ocr.list(archiveId),
    queryFn: async () => normalizeOcrJobs(await apiGet<unknown>(`/archives/${archiveId}/jobs`)),
    enabled: hasToken(),
    refetchInterval: (query) => ocrPollInterval(query.state.data),
    staleTime: 0,
  });
}

/** The full job (with its pages) — asked for only while a preview is open. */
export function useOcrJob(archiveId: string, jobId: string | null) {
  return useQuery<OcrJobView | null, ApiError>({
    queryKey: queryKeys.ocr.job(archiveId, jobId ?? ""),
    queryFn: async () =>
      normalizeOcrJob(await apiGet<unknown>(`/archives/${archiveId}/jobs/${jobId}`)),
    enabled: jobId !== null && hasToken(),
    staleTime: 0,
  });
}

export function useRetryOcrPages(archiveId: string) {
  const client = useQueryClient();

  return useMutation<OcrPageRetryResult, ApiError, string>({
    mutationFn: async (jobId) =>
      normalizePageRetryResult(
        await apiPost<unknown>(`/archives/${archiveId}/jobs/${jobId}/pages/retry`, {}),
      ),
    onSuccess: (_result, jobId) => {
      void client.invalidateQueries({ queryKey: queryKeys.ocr.job(archiveId, jobId) });
      void client.invalidateQueries({ queryKey: queryKeys.ocr.list(archiveId) });
    },
  });
}

function useInvalidateQueue(archiveId: string) {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.ocr.list(archiveId) });
  };
}

export function useCancelOcrJob(archiveId: string) {
  const invalidate = useInvalidateQueue(archiveId);

  return useMutation<void, ApiError, string>({
    mutationFn: async (jobId) => {
      await apiPost<unknown>(`/archives/${archiveId}/jobs/${jobId}/cancel`, {});
    },
    onSuccess: invalidate,
  });
}

export function useApproveOcrJob(archiveId: string) {
  const invalidate = useInvalidateQueue(archiveId);
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: async (jobId) => {
      await apiPost<unknown>(`/archives/${archiveId}/jobs/${jobId}/approve`, {});
    },
    onSuccess: () => {
      invalidate();
      // Approving creates archive pages: the page list and the page count on
      // the same screen would otherwise keep showing the previous state.
      void client.invalidateQueries({ queryKey: queryKeys.archives.pages(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.detail(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}

export interface RejectOcrJobInput {
  jobId: string;
  reason?: string;
}

export function useRejectOcrJob(archiveId: string) {
  const invalidate = useInvalidateQueue(archiveId);

  return useMutation<void, ApiError, RejectOcrJobInput>({
    mutationFn: async ({ jobId, reason }) => {
      const trimmed = reason?.trim();
      await apiPost<unknown>(
        `/archives/${archiveId}/jobs/${jobId}/reject`,
        trimmed ? { reason: trimmed } : {},
      );
    },
    onSuccess: invalidate,
  });
}

export function useDeleteOcrJob(archiveId: string) {
  const invalidate = useInvalidateQueue(archiveId);

  return useMutation<void, ApiError, string>({
    mutationFn: (jobId) => apiDelete<void>(`/archives/${archiveId}/jobs/${jobId}`),
    onSuccess: invalidate,
  });
}
