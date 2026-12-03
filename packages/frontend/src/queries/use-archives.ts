// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { i18n } from "@/i18n";

import { apiDelete, apiGet, apiPost, apiPut, ApiError } from "@/lib/api";
import {
  normalizeArchive,
  normalizeArchiveConfig,
  normalizeArchiveGraph,
  normalizeArchivePage,
  normalizeArchivePages,
  normalizeArchives,
} from "@/lib/archive-normalize";
import {
  downloadArchiveExport,
  ArchiveExportEmptyError,
  type ArchiveExportFormat,
} from "@/lib/archive-export";
import type {
  Archive,
  ArchiveCategory,
  ArchiveConfig,
  ArchiveGraph,
  ArchivePage,
} from "@/lib/archive-types";
import { hasToken } from "@/lib/auth-token";
import { mutationErrorMessage } from "@/lib/mutation-error";
import { queryKeys } from "@/lib/query-keys";

/** Archives are global for the user: the server scopes visibility. */
export function useArchives(enabled = true) {
  return useQuery<Archive[], ApiError>({
    queryKey: queryKeys.archives.all,
    queryFn: async () => normalizeArchives(await apiGet<unknown>("/archives")),
    enabled: enabled && hasToken(),
    staleTime: 10_000,
  });
}

export function useArchive(archiveId: string | null) {
  return useQuery<Archive | null, ApiError>({
    queryKey: queryKeys.archives.detail(archiveId ?? ""),
    queryFn: async () => normalizeArchive(await apiGet<unknown>(`/archives/${archiveId ?? ""}`)),
    enabled: Boolean(archiveId) && hasToken(),
    staleTime: 10_000,
  });
}

/**
 * The whole page list: the category filter is applied in the UI, so switching
 * categories never triggers a second request with a half-loaded list.
 */
export function useArchivePages(archiveId: string | null) {
  return useQuery<ArchivePage[], ApiError>({
    queryKey: queryKeys.archives.pages(archiveId ?? ""),
    queryFn: async () =>
      normalizeArchivePages(await apiGet<unknown>(`/archives/${archiveId ?? ""}/pages`)),
    enabled: Boolean(archiveId) && hasToken(),
    staleTime: 10_000,
  });
}

export function useArchivePage(archiveId: string | null, slug: string | null) {
  return useQuery<ArchivePage | null, ApiError>({
    queryKey: queryKeys.archives.page(archiveId ?? "", slug ?? ""),
    queryFn: async () =>
      normalizeArchivePage(
        await apiGet<unknown>(`/archives/${archiveId ?? ""}/pages/${slug ?? ""}`),
      ),
    enabled: Boolean(archiveId) && Boolean(slug) && hasToken(),
    staleTime: 10_000,
  });
}

/** `null` data means the server answer was not a graph (unreadable payload). */
export function useArchiveGraph(archiveId: string | null) {
  return useQuery<ArchiveGraph | null, ApiError>({
    queryKey: queryKeys.archives.graph(archiveId ?? ""),
    queryFn: async () =>
      normalizeArchiveGraph(await apiGet<unknown>(`/archives/${archiveId ?? ""}/graph`)),
    enabled: Boolean(archiveId) && hasToken(),
    staleTime: 10_000,
  });
}

/**
 * `null` data means the payload was not a readable config: the panel shows an
 * error with retry instead of seeding the form with made-up defaults.
 */
export function useArchiveConfig(archiveId: string | null) {
  return useQuery<ArchiveConfig | null, ApiError>({
    queryKey: queryKeys.archives.config(archiveId ?? ""),
    queryFn: async () =>
      normalizeArchiveConfig(await apiGet<unknown>(`/archives/${archiveId ?? ""}/config`)),
    enabled: Boolean(archiveId) && hasToken(),
    staleTime: 30_000,
  });
}

/* ------------------------------------------------------------------ */
/*  Mutations                                                          */
/* ------------------------------------------------------------------ */

export interface UpdateArchiveConfigInput {
  archiveId: string;
  /** Always the five fields together: a partial write could erase guidance. */
  config: ArchiveConfig;
}

export function useUpdateArchiveConfig() {
  const client = useQueryClient();

  return useMutation<void, ApiError, UpdateArchiveConfigInput>({
    mutationFn: async ({ archiveId, config }) => {
      await apiPut<unknown>(`/archives/${archiveId}/config`, config);
    },
    onError: (error) => toast.error(mutationErrorMessage(error)),
    onSuccess: (_data, { archiveId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.config(archiveId) });
    },
  });
}

export interface SetArchiveAutoIndexInput {
  archiveId: string;
  autoIndex: boolean;
}

/** `autoIndex` lives on the archive row, not in the config blob: its own PUT. */
export function useSetArchiveAutoIndex() {
  const client = useQueryClient();

  return useMutation<void, ApiError, SetArchiveAutoIndexInput>({
    mutationFn: async ({ archiveId, autoIndex }) => {
      await apiPut<unknown>(`/archives/${archiveId}`, { autoIndex });
    },
    onError: (error) => toast.error(mutationErrorMessage(error)),
    onSuccess: (_data, { archiveId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.detail(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}

export interface ExportArchiveInput {
  archiveId: string;
  archiveName: string;
  format: ArchiveExportFormat;
}

export function useExportArchive() {
  return useMutation<void, Error, ExportArchiveInput>({
    mutationFn: ({ archiveId, archiveName, format }) =>
      downloadArchiveExport({ archiveId, archiveName, format }),
    onError: (error) => {
      toast.error(
        error instanceof ArchiveExportEmptyError
          ? i18n.t("knowledge.wiki.export.empty")
          : error instanceof ApiError
            ? error.message
            : i18n.t("knowledge.wiki.export.error"),
      );
    },
  });
}

export interface CreateArchiveInput {
  name: string;
  description?: string;
}

export interface UpdateArchiveInput {
  id: string;
  name?: string;
  description?: string | null;
}

export interface CreatePageInput {
  archiveId: string;
  /** Omitted means the server derives the title from the body. */
  title?: string;
  content: string;
  category: ArchiveCategory;
}

export interface UpdatePageInput {
  archiveId: string;
  slug: string;
  /** Body-only edit: the server recomposes the frontmatter. */
  body: string;
}

export interface DeletePageInput {
  archiveId: string;
  slug: string;
}

export function useCreateArchive() {
  const client = useQueryClient();

  return useMutation<Archive | null, ApiError, CreateArchiveInput>({
    mutationFn: async (input) =>
      normalizeArchive(
        await apiPost<unknown>("/archives", {
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}

export function useUpdateArchive() {
  const client = useQueryClient();

  return useMutation<Archive | null, ApiError, UpdateArchiveInput>({
    mutationFn: async ({ id, name, description }) =>
      normalizeArchive(
        await apiPut<unknown>(`/archives/${id}`, {
          ...(name !== undefined ? { name } : {}),
          ...(description !== undefined ? { description } : {}),
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, { id }) => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
      void client.invalidateQueries({ queryKey: queryKeys.archives.detail(id) });
    },
  });
}

export function useDeleteArchive() {
  const client = useQueryClient();

  return useMutation<void, ApiError, string>({
    mutationFn: (archiveId) => apiDelete<void>(`/archives/${archiveId}`),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, archiveId) => {
      client.removeQueries({ queryKey: queryKeys.archives.detail(archiveId) });
      client.removeQueries({ queryKey: queryKeys.archives.pages(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}

export function useCreatePage() {
  const client = useQueryClient();

  return useMutation<ArchivePage | null, ApiError, CreatePageInput>({
    mutationFn: async ({ archiveId, title, content, category }) =>
      normalizeArchivePage(
        await apiPost<unknown>(`/archives/${archiveId}/pages`, {
          ...(title !== undefined && title.trim() !== "" ? { title: title.trim() } : {}),
          content,
          category,
        }),
      ),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, { archiveId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.pages(archiveId) });
      // The page count shown in the header changes with every page.
      void client.invalidateQueries({ queryKey: queryKeys.archives.detail(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}

export function useUpdatePage() {
  const client = useQueryClient();

  return useMutation<ArchivePage | null, ApiError, UpdatePageInput>({
    mutationFn: async ({ archiveId, slug, body }) =>
      normalizeArchivePage(await apiPut<unknown>(`/archives/${archiveId}/pages/${slug}`, { body })),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, { archiveId, slug }) => {
      void client.invalidateQueries({ queryKey: queryKeys.archives.page(archiveId, slug) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.pages(archiveId) });
    },
  });
}

export function useDeletePage() {
  const client = useQueryClient();

  return useMutation<void, ApiError, DeletePageInput>({
    mutationFn: ({ archiveId, slug }) => apiDelete<void>(`/archives/${archiveId}/pages/${slug}`),
    onError: (error) => toast.error(error.message),
    onSuccess: (_data, { archiveId, slug }) => {
      client.removeQueries({ queryKey: queryKeys.archives.page(archiveId, slug) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.pages(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.detail(archiveId) });
      void client.invalidateQueries({ queryKey: queryKeys.archives.all });
    },
  });
}
