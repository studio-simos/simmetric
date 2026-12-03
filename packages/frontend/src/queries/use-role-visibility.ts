// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { normalizeRoleVisibility } from "@/lib/visibility-normalize";
import type { RoleVisibilityEntry, SectionPatch } from "@/lib/visibility-types";

const INVALID_RESPONSE = "Risposta inattesa dal server";

/**
 * What this role's sections resolve to. The server does the resolving — menu
 * rows, explicit overrides and the permission-derived defaults — and tags each
 * entry with its source. The client never recomputes any of it.
 */
export function useRoleVisibility(roleId: string | null) {
  return useQuery<RoleVisibilityEntry[], ApiError>({
    queryKey: queryKeys.roles.visibility(roleId ?? ""),
    queryFn: async () => {
      const sections = normalizeRoleVisibility(
        await apiGet<unknown>(`/roles/${roleId ?? ""}/visibility`),
      );
      if (!sections) throw new Error(INVALID_RESPONSE);
      return sections;
    },
    enabled: roleId !== null,
    staleTime: 0,
  });
}

export interface SaveRoleVisibilityInput {
  roleId: string;
  sections: SectionPatch[];
}

export function useSaveRoleVisibility() {
  const client = useQueryClient();

  return useMutation<unknown, ApiError, SaveRoleVisibilityInput>({
    mutationFn: async ({ roleId, sections }) =>
      apiPut<unknown>(`/roles/${roleId}/visibility`, { sections }),
    onSuccess: (_data, { roleId }) => {
      void client.invalidateQueries({ queryKey: queryKeys.roles.visibility(roleId) });
      // The resolution of the person doing the editing may just have changed:
      // the sidebar and the knowledge gate read theirs from this cache.
      void client.invalidateQueries({ queryKey: queryKeys.auth.menuSections });
    },
  });
}
