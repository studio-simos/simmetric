// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { normalizeTemplates, type SectorTemplateList } from "@/lib/templates-normalize";

/** The template catalog (`GET /templates`). Reading is open to any authenticated user. */
export function useTemplates(enabled = true) {
  return useQuery<SectorTemplateList | null, ApiError>({
    queryKey: queryKeys.templates.all,
    queryFn: async () => normalizeTemplates(await apiGet<unknown>("/templates")),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * `POST /templates` — open to any authenticated user, unlike the section that
 * shows it. Optional fields left absent keep the server's own defaults; the
 * reply is not read, because the catalog it lands in is the truth.
 */
export interface CreateTemplateInput {
  slug: string;
  name: string;
  systemPrompt: string;
  description?: string | null;
  icon?: string | null;
  skills?: string[];
  constraints?: {
    localLLMOnly: boolean;
    hybridSearchForced: boolean;
    citationRequired: boolean;
    allowGeneralKnowledge?: boolean;
  };
  parsingConfig?: { ocrRequired: boolean };
  embeddingModel?: string | null;
  persistToDisk?: boolean;
}

/** `PUT /templates/:id` — admin only; the slug is not part of the editable set. */
export interface UpdateTemplateInput {
  name: string;
  description: string | null;
  icon: string | null;
  systemPrompt: string;
  skills: string[];
  embeddingModel: string | null;
}

/**
 * A write we cannot read is not a write we can trust: the catalog is
 * invalidated on success and on failure alike, so the panel always re-reads
 * the server before claiming what happened.
 */
function useCatalogInvalidation() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.templates.all });
  };
}

export function useCreateTemplate() {
  const invalidate = useCatalogInvalidation();
  return useMutation<void, ApiError, CreateTemplateInput>({
    mutationFn: async (input) => {
      await apiPost<unknown>("/templates", input);
    },
    onSettled: invalidate,
  });
}

export function useUpdateTemplate() {
  const invalidate = useCatalogInvalidation();
  return useMutation<void, ApiError, { id: string; data: UpdateTemplateInput }>({
    mutationFn: async ({ id, data }) => {
      await apiPut<unknown>(`/templates/${encodeURIComponent(id)}`, data);
    },
    onSettled: invalidate,
  });
}

export function useDeleteTemplate() {
  const invalidate = useCatalogInvalidation();
  return useMutation<void, ApiError, { id: string }>({
    mutationFn: async ({ id }) => {
      await apiDelete<unknown>(`/templates/${encodeURIComponent(id)}`);
    },
    onSettled: invalidate,
  });
}
