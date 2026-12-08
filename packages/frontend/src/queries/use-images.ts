// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  isTerminalImageStatus,
  normalizeImageGalleryList,
  normalizeImageGalleryPage,
  normalizeImageStatusResponse,
} from "@/lib/image-normalize";
import type {
  ImageGalleryPage,
  ImageGalleryRowView,
  ImageStatusRowView,
} from "@/lib/image-types";
import { queryKeys } from "@/lib/query-keys";

/** Gallery page size — the server defaults to the same value. */
const IMAGE_GALLERY_PAGE_SIZE = 24;

/** First polling delay while an image row is still running (D-05). */
const IMAGE_POLL_BASE_MS = 1500;
/** The backoff cap — never slower than this, so a long run stays observable. */
const IMAGE_POLL_MAX_MS = 8000;

/**
 * D-05 — conditional polling with a doubling backoff to an 8s cap.
 *
 * `dataUpdateCount` is the number of successful fetches TanStack has recorded
 * for this query, so the delay is derived without extra state: 1500, 3000,
 * 6000, then 8000 for every later round. It returns `false` on an empty list
 * and as soon as every row is terminal, so the card stops asking the server.
 */
export function imagePollInterval(
  dataUpdateCount: number,
  images: ImageStatusRowView[] | undefined,
): number | false {
  // WR-06: no successful fetch yet (initial mount or a transient error) must
  // NOT stop polling — one blip would otherwise freeze the card until a manual
  // retry. An empty successful array is a real "no rows" answer and stops.
  if (images === undefined) return IMAGE_POLL_BASE_MS;
  if (images.length === 0) return false;
  if (images.every((image) => isTerminalImageStatus(image.status))) return false;
  const step = Math.max(0, dataUpdateCount - 1);
  return Math.min(IMAGE_POLL_BASE_MS * 2 ** step, IMAGE_POLL_MAX_MS);
}

export interface CreateImageRequestInput {
  chatId: string;
  modelId: string;
  prompt: string;
  count: number;
  width?: number | undefined;
  height?: number | undefined;
  negativePrompt?: string | undefined;
  seed?: number | undefined;
  steps?: number | undefined;
  cfgScale?: number | undefined;
}

export interface CreateImageRequestResult {
  requestId: string;
}

/**
 * Submit one image request. The panel validates its own input first (D-02),
 * so this mutation only forwards what the user asked for — the shared
 * `imageRequestSchema` remains the server-side authority.
 */
export function useCreateImageRequest(workspaceId: string | null, chatId: string | null) {
  const client = useQueryClient();

  return useMutation<CreateImageRequestResult, ApiError, CreateImageRequestInput>({
    mutationFn: async (input) => {
      if (!workspaceId) throw new Error("A workspace is required");
      return apiPost<CreateImageRequestResult>(
        `/workspaces/${workspaceId}/image-requests`,
        input,
      );
    },
    onSuccess: () => {
      // The new request's rows are written BEFORE the 202, so re-reading the
      // chat list is enough to surface the queued card (D-04/D-07).
      void client.invalidateQueries({
        queryKey: queryKeys.images.list(workspaceId ?? "", chatId),
      });
    },
  });
}

/** Poll one request's image rows through the 263 status route (D-05). */
export function useImageRequestStatus(
  workspaceId: string | null,
  requestId: string | null,
) {
  return useQuery({
    queryKey: queryKeys.images.status(workspaceId ?? "", requestId ?? ""),
    queryFn: async () =>
      normalizeImageStatusResponse(
        await apiGet<unknown>(
          `/workspaces/${workspaceId ?? ""}/image-requests/${requestId ?? ""}`,
        ),
      ),
    enabled: Boolean(workspaceId) && Boolean(requestId) && hasToken(),
    refetchInterval: (query) =>
      imagePollInterval(query.state.dataUpdateCount, query.state.data?.images),
    staleTime: 0,
  });
}

/** The chat-scoped rows that let a card survive a reload (D-07/D-22). */
export function useChatImages(workspaceId: string | null, chatId: string | null) {
  return useQuery<ImageGalleryRowView[], ApiError>({
    queryKey: queryKeys.images.list(workspaceId ?? "", chatId),
    queryFn: async () =>
      normalizeImageGalleryList(
        await apiGet<unknown>(
          `/workspaces/${workspaceId ?? ""}/images?chatId=${encodeURIComponent(chatId ?? "")}`,
        ),
      ),
    enabled: Boolean(workspaceId) && Boolean(chatId) && hasToken(),
    staleTime: 0,
  });
}

/**
 * Phase 264 (IMG-03, D-09) — the workspace gallery's cursor list.
 *
 * An infinite query in CURSOR mode (never infinite scroll): `Load more`
 * fetches the next opaque page. A null workspace disables the read instead of
 * asking for a workspace-less list.
 */
export function useImages(workspaceId: string | null) {
  const query = useInfiniteQuery<ImageGalleryPage, ApiError>({
    queryKey: queryKeys.images.gallery(workspaceId ?? ""),
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({
        limit: String(IMAGE_GALLERY_PAGE_SIZE),
      });
      if (typeof pageParam === "string" && pageParam !== "") {
        params.set("cursor", pageParam);
      }
      return normalizeImageGalleryPage(
        await apiGet<unknown>(
          `/workspaces/${workspaceId ?? ""}/images?${params.toString()}`,
        ),
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: Boolean(workspaceId) && hasToken(),
    staleTime: 0,
  });

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  // The quota is workspace-wide, so every page carries the same value; read
  // the first so it is stable while later pages append.
  const quota = query.data?.pages[0]?.quota ?? null;

  return {
    ...query,
    items,
    quota,
    hasMore: query.hasNextPage,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) {
        void query.fetchNextPage();
      }
    },
  };
}

/**
 * Phase 264 (IMG-03, D-10) — soft-delete one workspace image.
 *
 * The DELETE tombstones the row synchronously; `images.all` is invalidated so
 * the gallery (and the chat card's list) re-read the server truth. No undo:
 * the row is gone from the list and its bytes are purged out of band.
 */
export function useDeleteImage(workspaceId: string | null) {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: async (imageId) => {
      if (!workspaceId) throw new Error("A workspace is required");
      await apiDelete<unknown>(`/workspaces/${workspaceId}/images/${imageId}`);
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.images.all });
    },
  });
}

/** Cancel the non-terminal rows of one request (D-06). */
export function useCancelImageRequest(
  workspaceId: string | null,
  requestId: string,
) {
  const client = useQueryClient();

  return useMutation<void, ApiError, void>({
    mutationFn: async () => {
      if (!workspaceId) throw new Error("A workspace is required");
      await apiPost<unknown>(
        `/workspaces/${workspaceId}/image-requests/${requestId}/cancel`,
        {},
      );
    },
    onSuccess: () => {
      void client.invalidateQueries({
        queryKey: queryKeys.images.status(workspaceId ?? "", requestId),
      });
    },
  });
}
