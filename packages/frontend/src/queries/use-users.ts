// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { normalizeAdminUsers } from "@/lib/user-normalize";
import type {
  AdminUser,
  CreateUserInput,
  UpdateUserInput,
  UpdateUserRolesInput,
} from "@/lib/user-types";

/**
 * The profile saved, the role change did not. `stage` says which half: an
 * assignment that failed leaves the roles untouched, a revocation that failed
 * leaves the person holding the old role *and* the new one — two different
 * things to tell an administrator.
 */
export class UserRolesError extends Error {
  stage: "assign" | "revoke";

  constructor(stage: "assign" | "revoke") {
    super("user_roles_failed");
    this.name = "UserRolesError";
    this.stage = stage;
  }
}

/**
 * The administration list. The server already scopes it by visibility — an
 * administrator sees the whole organisation, an agency its own sub-users, a
 * plain user only themselves — and drops the widget service account. The
 * client never computes the scope.
 */
export function useAdminUsers() {
  return useQuery<AdminUser[], ApiError>({
    queryKey: queryKeys.users.admin,
    queryFn: async () => normalizeAdminUsers(await apiGet<unknown>("/auth/users")),
    staleTime: 30_000,
  });
}

function useRefreshUsers() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.users.admin });
    // The workspace-access picker offers people from the same source: a new
    // hire must be grantable, a deleted one must stop being offerable.
    void client.invalidateQueries({ queryKey: queryKeys.users.all });
  };
}

export function useCreateUser() {
  const refresh = useRefreshUsers();

  return useMutation<unknown, ApiError, CreateUserInput>({
    mutationFn: async ({ username, email, password, roleName }) =>
      apiPost<unknown>("/auth/admin-register", {
        username,
        email,
        password,
        // An empty name is not a role: it travels as "absent" so the server
        // keeps the default one instead of looking up a role called "".
        ...(roleName ? { role: roleName } : {}),
      }),
    onSuccess: refresh,
  });
}

export function useUpdateUser() {
  const client = useQueryClient();
  const refresh = useRefreshUsers();

  return useMutation<unknown, ApiError, UpdateUserInput>({
    mutationFn: async ({ id, username, email, maxSponsoredUsers }) =>
      apiPut<unknown>(`/users/${id}`, { username, email, maxSponsoredUsers }),
    onSuccess: () => {
      refresh();
      // An administrator may be editing their own row: the sidebar and the
      // profile panel read the same datum from auth.me.
      void client.invalidateQueries({ queryKey: queryKeys.auth.me });
    },
  });
}

/**
 * Assignments go out before revocations. If the assign fails the person keeps
 * the role they had, which is recoverable; revoking first would leave them
 * with nothing while the window is open.
 */
export function useUpdateUserRoles() {
  const client = useQueryClient();

  return useMutation<unknown, UserRolesError, UpdateUserRolesInput>({
    mutationFn: async ({ userId, assign, revoke }) => {
      try {
        for (const roleId of assign) {
          await apiPost<unknown>("/roles/assign", { userId, roleId });
        }
      } catch {
        throw new UserRolesError("assign");
      }
      try {
        for (const roleId of revoke) {
          await apiPost<unknown>("/roles/revoke", { userId, roleId });
        }
      } catch {
        throw new UserRolesError("revoke");
      }
    },
    // A role change moves the effective permission set of the person touched,
    // who may be the caller: the sidebar must not keep the old one.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.users.admin });
      void client.invalidateQueries({ queryKey: queryKeys.auth.me });
      void client.invalidateQueries({ queryKey: queryKeys.auth.menuSections });
    },
  });
}

export function useResetUserPassword() {
  return useMutation<unknown, ApiError, { userId: string; newPassword: string }>({
    mutationFn: async (input) => apiPost<unknown>("/auth/admin-reset-password", input),
  });
}

export function useDeleteUser() {
  const refresh = useRefreshUsers();

  return useMutation<unknown, ApiError, string>({
    mutationFn: async (id) => apiDelete<unknown>(`/users/${id}`),
    onSuccess: refresh,
  });
}
