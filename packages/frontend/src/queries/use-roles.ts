// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { normalizeRole, normalizeRoles } from "@/lib/role-normalize";
import type { RolePatch, RoleView } from "@/lib/role-view";

const INVALID_RESPONSE = "Risposta inattesa dal server";

/** The role row saved, its menu sections did not: the caller must say so. */
export class MenuSectionsError extends Error {
  constructor() {
    super("menu_sections_failed");
    this.name = "MenuSectionsError";
  }
}

/**
 * The edit form is seeded from the server, not from the list snapshot: a role
 * fetched minutes ago may have been changed by someone else, and saving the
 * snapshot back would silently revert their change.
 */
export function useRole(roleId: string | null) {
  return useQuery<RoleView, ApiError>({
    queryKey: queryKeys.roles.detail(roleId ?? ""),
    queryFn: async () => {
      const role = normalizeRole(await apiGet<unknown>(`/roles/${roleId ?? ""}`));
      if (!role) throw new Error(INVALID_RESPONSE);
      return role;
    },
    enabled: roleId !== null,
    staleTime: 0,
  });
}

export function useRoles(enabled = true) {
  return useQuery<RoleView[], ApiError>({
    queryKey: queryKeys.roles.all,
    queryFn: async () => normalizeRoles(await apiGet<unknown>("/roles")),
    enabled,
    staleTime: 30_000,
  });
}

function useRefreshRoles() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.roles.all });
  };
}

export interface CreateRoleInput {
  name: string;
  description?: string;
  permissionNames: string[];
  /** Sent in a second request: the create endpoint has no field for it. */
  menuSections: string[];
}

export function useCreateRole() {
  const refresh = useRefreshRoles();

  return useMutation<RoleView, Error, CreateRoleInput>({
    mutationFn: async ({ menuSections, ...input }) => {
      const created = normalizeRole(await apiPost<unknown>("/roles", input));
      if (!created) throw new Error(INVALID_RESPONSE);
      if (menuSections.length > 0) {
        try {
          await apiPut<unknown>(`/roles/${created.id}/menu-sections`, { menuSections });
        } catch {
          throw new MenuSectionsError();
        }
      }
      return created;
    },
    onSettled: refresh,
  });
}

export interface UpdateRoleInput {
  id: string;
  patch: RolePatch;
  /** `null` means "the menu sections did not change": no second request. */
  menuSections: string[] | null;
}

/**
 * One save, two endpoints: the role row and its menu sections live behind
 * different routes. A failure in either fails the whole save, so the dialog
 * can say the change did not land instead of leaving half of it applied.
 */
export function useUpdateRole() {
  const refresh = useRefreshRoles();

  return useMutation<RoleView, Error, UpdateRoleInput>({
    mutationFn: async ({ id, patch, menuSections }) => {
      const updated = normalizeRole(await apiPut<unknown>(`/roles/${id}`, patch));
      if (!updated) throw new Error(INVALID_RESPONSE);
      if (menuSections !== null) {
        try {
          await apiPut<unknown>(`/roles/${id}/menu-sections`, { menuSections });
        } catch {
          // Half the save landed: refresh anyway so the list shows the truth.
          throw new MenuSectionsError();
        }
      }
      return updated;
    },
    // Settled, not success: a half-applied save still changed the role row.
    onSettled: refresh,
  });
}

export function useDeleteRole() {
  const refresh = useRefreshRoles();

  return useMutation<void, Error, string>({
    mutationFn: async (id) => {
      await apiDelete<unknown>(`/roles/${id}`);
    },
    onSuccess: refresh,
  });
}
