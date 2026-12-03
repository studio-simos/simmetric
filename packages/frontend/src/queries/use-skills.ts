// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import {
  normalizeSkillCatalog,
  type SkillCatalogRead,
  type SkillScope,
} from "@/lib/skill-row-normalize";

export function useSkillCatalog(enabled = true) {
  return useQuery<SkillCatalogRead | null, ApiError>({
    queryKey: queryKeys.skills.list,
    queryFn: async () => normalizeSkillCatalog(await apiGet<unknown>("/skills")),
    enabled,
    staleTime: 30_000,
  });
}

export interface SkillDraft {
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  workspaceId?: string;
  template: string;
  defaultParams: Record<string, string>;
  inputSchema: Record<string, unknown>;
}

/** The create body the server accepts: prompt mode only, `injectAs` fixed to "user". */
function createBody(input: SkillDraft): Record<string, unknown> {
  return {
    slug: input.slug,
    name: input.name,
    description: input.description,
    skillMode: "prompt",
    config: { template: input.template, defaultParams: input.defaultParams, injectAs: "user" },
    inputSchema: input.inputSchema,
    scope: input.scope,
    ...(input.scope === "workspace" && input.workspaceId ? { workspaceId: input.workspaceId } : {}),
  };
}

/** The slug is the slash-command identity: it is never part of an update. */
function updateBody(input: SkillDraft): Record<string, unknown> {
  const body = createBody(input);
  delete body["slug"];
  return body;
}

function useInvalidateSkills() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.skills.list });
  };
}

export function useCreateSkill() {
  const invalidate = useInvalidateSkills();
  return useMutation<void, ApiError, SkillDraft>({
    mutationFn: async (input) => {
      await apiPost<unknown>("/skills", createBody(input));
    },
    onSettled: invalidate,
  });
}

export function useUpdateSkill() {
  const invalidate = useInvalidateSkills();
  return useMutation<void, ApiError, { id: string; draft: SkillDraft }>({
    mutationFn: async ({ id, draft }) => {
      await apiPut<unknown>(`/skills/${encodeURIComponent(id)}`, updateBody(draft));
    },
    onSettled: invalidate,
  });
}

export function useDeleteSkill() {
  const invalidate = useInvalidateSkills();
  return useMutation<void, ApiError, string>({
    mutationFn: async (id) => {
      await apiDelete<unknown>(`/skills/${encodeURIComponent(id)}`);
    },
    onSettled: invalidate,
  });
}
