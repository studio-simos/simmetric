// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import { normalizeHtmlSnippet, normalizeHtmlSnippets } from "@/lib/html-snippet-normalize";
import type { HtmlSnippet, SnippetInput } from "@/lib/html-snippet-types";
import { queryKeys } from "@/lib/query-keys";

/**
 * The organisation's snippet library. The whole `/html-snippets` router sits
 * behind `requireAdmin`, so the panel only asks when the caller may see it.
 */
export function useHtmlSnippets(enabled = true) {
  return useQuery<HtmlSnippet[], ApiError>({
    queryKey: queryKeys.htmlSnippets.list,
    queryFn: async () => normalizeHtmlSnippets(await apiGet<unknown>("/html-snippets")),
    enabled,
    staleTime: 30_000,
  });
}

export class HtmlSnippetError extends Error {
  constructor() {
    super("html_snippet_unreadable");
    this.name = "HtmlSnippetError";
  }
}

export function useCreateHtmlSnippet() {
  const client = useQueryClient();
  return useMutation<HtmlSnippet, ApiError | HtmlSnippetError, SnippetInput>({
    mutationFn: async (input) => {
      const created = normalizeHtmlSnippet(
        await apiPost<unknown>("/html-snippets", { name: input.name.trim(), html: input.html }),
      );
      if (!created) throw new HtmlSnippetError();
      return created;
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.htmlSnippets.list });
    },
  });
}

export function useUpdateHtmlSnippet() {
  const client = useQueryClient();
  return useMutation<
    HtmlSnippet,
    ApiError | HtmlSnippetError,
    { id: string; name?: string; html?: string }
  >({
    mutationFn: async ({ id, name, html }) => {
      // Only what changed travels: sending the untouched half back would let a
      // stale form overwrite a concurrent edit.
      const body: { name?: string; html?: string } = {};
      if (name !== undefined) body.name = name.trim();
      if (html !== undefined) body.html = html;
      const updated = normalizeHtmlSnippet(
        await apiPut<unknown>(`/html-snippets/${encodeURIComponent(id)}`, body),
      );
      if (!updated) throw new HtmlSnippetError();
      return updated;
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.htmlSnippets.list });
    },
  });
}

export function useDeleteHtmlSnippet() {
  const client = useQueryClient();
  return useMutation<unknown, ApiError, { id: string }>({
    mutationFn: ({ id }) => apiDelete<unknown>(`/html-snippets/${encodeURIComponent(id)}`),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.htmlSnippets.list });
    },
  });
}
