// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { mutationErrorMessage } from "@/lib/mutation-error";
import { queryKeys } from "@/lib/query-keys";
import { shouldRetry } from "@/lib/query-client";
import {
  destinationToAssignBody,
  hasInFlightDraft,
  normalizeUploadDraft,
  normalizeUploadDrafts,
} from "@/lib/upload-draft-normalize";
import { stageUploadDraft } from "@/lib/upload-draft-transport";
import type { DraftDestination, DraftLeg, UploadDraft } from "@/lib/upload-draft-types";

function invalidResponse(): ApiError {
  return new ApiError(200, "invalid_response", undefined, "invalid_response");
}

/** Repeating a request will not make an unreadable 2xx body readable. */
function retryUnlessUnreadable(failureCount: number, error: ApiError): boolean {
  if (error.code === "invalid_response") return false;
  return shouldRetry(failureCount, error);
}

export interface StageUploadInput {
  file: File;
  workspaceId: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { name?: unknown }).name === "AbortError";
}

export interface StageUploadUrlInput {
  url: string;
  archiveId: string;
  ocrMode?: string;
  workspaceId: string;
}

export interface AssignDraftInput {
  id: string;
  destination: DraftDestination;
  archiveId?: string;
}

export interface RetryLegInput {
  id: string;
  leg: DraftLeg;
  archiveId?: string;
}

export interface CancelDraftLegInput {
  id: string;
  leg?: DraftLeg;
}

export interface RenameDraftInput {
  id: string;
  originalName: string;
}

export interface DeleteDraftInput {
  id: string;
}

/**
 * `GET /uploads/pending?workspaceId=` — the workspace's unassigned drafts.
 * Polls every 3 s while any draft still has a leg in flight and stops as soon
 * as every leg settles. A 2xx with an unreadable body is an error, never an
 * empty panel.
 */
export function useUploadDrafts(workspaceId: string | null) {
  return useQuery<UploadDraft[], ApiError>({
    queryKey: queryKeys.uploads.pending(workspaceId ?? ""),
    queryFn: async () => {
      const drafts = normalizeUploadDrafts(
        await apiGet<unknown>(
          `/uploads/pending?workspaceId=${encodeURIComponent(workspaceId ?? "")}`,
        ),
      );
      if (drafts === null) throw invalidResponse();
      return drafts;
    },
    enabled: hasToken() && Boolean(workspaceId),
    staleTime: 3_000,
    retry: retryUnlessUnreadable,
    refetchInterval: (query) => (hasInFlightDraft(query.state.data) ? 3_000 : false),
  });
}

/**
 * Stages a file with real progress (XHR), then refreshes the pending list so
 * the draft appears straight away.
 */
export function useStageUpload() {
  const client = useQueryClient();

  return useMutation<UploadDraft, ApiError, StageUploadInput>({
    mutationFn: ({ file, workspaceId, onProgress, signal }) =>
      stageUploadDraft({
        file,
        workspaceId,
        ...(onProgress ? { onProgress } : {}),
        ...(signal ? { signal } : {}),
      }),
    onError: (error) => {
      if (isAbortError(error)) return;
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: (_draft, { workspaceId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}

/**
 * URL ingest: plain JSON, KB-only. The server dispatches the KB leg itself,
 * so the draft appears already in flight and the query's polling picks it up.
 */
export function useStageUploadUrl() {
  const client = useQueryClient();

  return useMutation<UploadDraft, ApiError, StageUploadUrlInput>({
    mutationFn: async ({ url, archiveId, ocrMode, workspaceId }) => {
      const draft = normalizeUploadDraft(
        await apiPost<unknown>("/uploads", {
          sourceType: "url",
          url,
          archiveId,
          ocrMode,
          workspaceId,
        }),
      );
      if (!draft) throw invalidResponse();
      return draft;
    },
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: (_draft, { workspaceId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}

/**
 * The guard in `destinationToAssignBody` throws a plain `Error` before any
 * request is sent, so the mutation's error is wider than `ApiError`.
 */
export function useAssignDraft(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<unknown, Error | ApiError, AssignDraftInput>({
    mutationFn: ({ id, destination, archiveId }) =>
      apiPost<unknown>(`/uploads/${id}/assign`, destinationToAssignBody(destination, archiveId)),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}

/** Retries one leg; the KB leg needs the archive it targets. */
export function useRetryLeg(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<unknown, Error | ApiError, RetryLegInput>({
    mutationFn: ({ id, leg, archiveId }) =>
      apiPost<unknown>(`/uploads/${id}/retry`, destinationToAssignBody(leg, archiveId)),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}

/** Cancels one in-flight leg, or every in-flight leg when none is named. */
export function useCancelDraftLeg(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, CancelDraftLegInput>({
    mutationFn: ({ id, leg }) => apiPost<unknown>(`/uploads/${id}/cancel`, leg ? { leg } : {}),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}

export function useRenameDraft(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, RenameDraftInput>({
    mutationFn: ({ id, originalName }) => apiPatch<unknown>(`/uploads/${id}`, { originalName }),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}

export function useDeleteDraft(workspaceId: string) {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, DeleteDraftInput>({
    mutationFn: ({ id }) => apiDelete<unknown>(`/uploads/${id}`),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.uploads.pending(workspaceId) });
    },
  });
}
