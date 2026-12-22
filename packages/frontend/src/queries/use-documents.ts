// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  hasActiveDocuments,
  normalizeDocumentAclPayload,
  normalizeDocuments,
} from "@/lib/document-normalize";
import type {
  BulkDeleteResult,
  DocumentAcl,
  DocumentAclMode,
  DocumentAclRole,
  DocumentSummary,
  DocumentText,
} from "@/lib/document-types";
import { isDocumentStatus } from "@/lib/document-types";
import { mutationErrorMessage } from "@/lib/mutation-error";
import { queryKeys } from "@/lib/query-keys";
import { shouldRetry } from "@/lib/query-client";

export interface DocumentsOptions {
  refetchIntervalMs?: number;
  /** Admin-only view: `GET /documents` with no workspace filter. */
  allWorkspaces?: boolean;
  /** Permission gate: no request while the caller lacks `document:read`. */
  enabled?: boolean;
}

function invalidResponse(): ApiError {
  return new ApiError(200, "invalid_response", undefined, "invalid_response");
}

/** Repeating a request will not make an unreadable 2xx body readable. */
function retryUnlessUnreadable(failureCount: number, error: ApiError): boolean {
  if (error.code === "invalid_response") return false;
  return shouldRetry(failureCount, error);
}

/**
 * `POST /documents/bulk-delete` answers `{ deleted, failed }`. A body missing
 * either list is unreadable: reporting it as an empty cleanup would hide every
 * failure it may have carried.
 */
function normalizeBulkDeleteResult(raw: unknown): BulkDeleteResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalidResponse();

  const record = raw as Record<string, unknown>;
  const deleted = record["deleted"];
  const failed = record["failed"];
  if (!Array.isArray(deleted) || !Array.isArray(failed)) throw invalidResponse();

  const deletedIds: string[] = [];
  for (const id of deleted) {
    if (typeof id !== "string") throw invalidResponse();
    deletedIds.push(id);
  }

  const failures: BulkDeleteResult["failed"] = [];
  for (const entry of failed) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw invalidResponse();
    }
    const row = entry as Record<string, unknown>;
    const id = row["id"];
    const error = row["error"];
    if (typeof id !== "string" || typeof error !== "string") throw invalidResponse();
    failures.push({ id, error });
  }

  return { deleted: deletedIds, failed: failures };
}

export function useDocuments(workspaceId: string | null, options?: DocumentsOptions) {
  const refetchIntervalMs = options?.refetchIntervalMs ?? 4000;
  const allWorkspaces = options?.allWorkspaces ?? false;
  const enabled = options?.enabled ?? true;

  return useQuery<DocumentSummary[], ApiError>({
    queryKey: queryKeys.documents.list(allWorkspaces ? "all" : (workspaceId ?? "")),
    queryFn: async () => {
      const documents = normalizeDocuments(
        await apiGet<unknown>(
          allWorkspaces ? "/documents" : `/documents?workspaceId=${workspaceId ?? ""}`,
        ),
      );
      // A 2xx with an unreadable body is not an empty workspace.
      if (documents === null) throw invalidResponse();
      return documents;
    },
    enabled: hasToken() && enabled && (allWorkspaces || Boolean(workspaceId)),
    staleTime: 10_000,
    retry: retryUnlessUnreadable,
    // Ingestion is asynchronous: the rows refresh while any document is in
    // flight and stop as soon as every row is terminal.
    refetchInterval: (query) =>
      hasActiveDocuments(query.state.data ?? []) ? refetchIntervalMs : false,
  });
}

/**
 * `GET /documents/:id/text` → the viewer's shape. A body without a string
 * `text` is unreadable, not an empty document.
 */
function normalizeDocumentText(raw: unknown): DocumentText {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalidResponse();

  const record = raw as Record<string, unknown>;
  const text = record["text"];
  if (typeof text !== "string") throw invalidResponse();

  const length = record["length"];
  const status = record["status"];

  return {
    text,
    length: typeof length === "number" && Number.isFinite(length) ? length : text.length,
    name: typeof record["name"] === "string" ? record["name"] : "",
    type: typeof record["type"] === "string" ? record["type"] : "",
    // An unknown status must not pass for "completed": keep the viewer on the
    // processing state until the server says otherwise.
    status: isDocumentStatus(status) ? status : "processing",
  };
}

/**
 * The masked text is the default; `unmask` selects the privileged variant and
 * the key carries the flag so both cache separately.
 */
export function useDocumentText(documentId: string | null, unmask = false) {
  return useQuery<DocumentText, ApiError>({
    queryKey: queryKeys.documents.text(documentId ?? "", unmask),
    queryFn: async () =>
      normalizeDocumentText(
        await apiGet<unknown>(
          unmask ? `/documents/${documentId}/text?unmask=true` : `/documents/${documentId}/text`,
        ),
      ),
    enabled: Boolean(documentId) && hasToken(),
    staleTime: 30_000,
    retry: retryUnlessUnreadable,
  });
}

/**
 * Phase 278 (D-13): one document's effective ACL. A 2xx body that does not
 * validate is unreadable (`invalid_response`), never a guessed baseline.
 */
export function useDocumentAcl(documentId: string | null) {
  return useQuery<DocumentAcl, ApiError>({
    queryKey: queryKeys.documents.acl(documentId ?? ""),
    queryFn: async () => {
      const acl = normalizeDocumentAclPayload(
        await apiGet<unknown>(`/documents/${documentId}/acl`),
      );
      if (acl === null) throw invalidResponse();
      return acl;
    },
    enabled: Boolean(documentId) && hasToken(),
    staleTime: 0,
    retry: retryUnlessUnreadable,
  });
}

export interface UpdateDocumentAclInput {
  documentId: string;
  mode: DocumentAclMode;
  roles: DocumentAclRole[];
}

/**
 * `PUT /documents/:id/acl` replaces the mode and the role rows. The 200 echo
 * seeds the ACL cache before the invalidation refetches, and the returned
 * invalidation promises keep the mutation pending until the cache refresh
 * lands. No `onError` toast: the dialog owns the status-mapped inline error.
 */
export function useUpdateDocumentAcl() {
  const client = useQueryClient();

  return useMutation<DocumentAcl, ApiError, UpdateDocumentAclInput>({
    mutationFn: async ({ documentId, mode, roles }) => {
      const parsed = normalizeDocumentAclPayload(
        await apiPut<unknown>(`/documents/${documentId}/acl`, { mode, roles }),
      );
      if (parsed === null) throw invalidResponse();
      return parsed;
    },
    onSuccess: (parsed, { documentId }) => {
      client.setQueryData(queryKeys.documents.acl(documentId), parsed);
      return Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.documents.acl(documentId) }),
        client.invalidateQueries({ queryKey: queryKeys.documents.lists }),
      ]);
    },
  });
}

export interface UpdateDocumentTextInput {
  documentId: string;
  body: string;
}

export function useUpdateDocumentText() {
  const client = useQueryClient();

  return useMutation<void, ApiError, UpdateDocumentTextInput>({
    mutationFn: async ({ documentId, body }) => {
      await apiPut<unknown>(`/documents/${documentId}/text`, { body });
    },
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: (_data, { documentId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.documents.text(documentId, false) });
      void client.invalidateQueries({ queryKey: queryKeys.documents.text(documentId, true) });
      // The row flips to pending/processing while the server re-indexes. This
      // mutation has no workspace input, so every list (including the admin
      // "all" one) refreshes.
      void client.invalidateQueries({ queryKey: queryKeys.documents.lists });
    },
  });
}

export function useBulkDeleteDocuments(workspaceId: string | null) {
  const client = useQueryClient();

  return useMutation<BulkDeleteResult, ApiError, string[]>({
    mutationFn: async (documentIds) =>
      normalizeBulkDeleteResult(await apiPost<unknown>("/documents/bulk-delete", { documentIds })),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.documents.list(workspaceId ?? "") });
      void client.invalidateQueries({ queryKey: queryKeys.documents.list("all") });
    },
  });
}

export function useCancelDocument(workspaceId: string | null) {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: async (documentId) => {
      await apiPost<unknown>(`/documents/${documentId}/cancel`, {});
    },
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.documents.list(workspaceId ?? "") });
      void client.invalidateQueries({ queryKey: queryKeys.documents.list("all") });
    },
  });
}

export interface CopyDocumentsToArchiveInput {
  archiveId: string;
  documentIds: string[];
}

export function useCopyDocumentsToArchive() {
  const client = useQueryClient();

  return useMutation<void, ApiError, CopyDocumentsToArchiveInput>({
    mutationFn: async ({ archiveId, documentIds }) => {
      await apiPost<unknown>(`/archives/${archiveId}/copy-from-doc`, { documentIds });
    },
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}

export function useDeleteDocument(_workspaceId: string | null) {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: (documentId) => apiDelete<void>(`/documents/${documentId}`),
    onError: (error) => {
      toast.error(mutationErrorMessage(error));
    },
    onSuccess: () => {
      // The prefix covers the workspace list and the admin "all" one: a single
      // delete must refresh whichever view mounted it.
      void client.invalidateQueries({ queryKey: queryKeys.documents.lists });
    },
  });
}
