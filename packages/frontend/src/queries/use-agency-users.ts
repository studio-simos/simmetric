// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  normalizeAgencyCeiling,
  normalizeAgencySubUsers,
  normalizeCreatedSubUser,
  normalizeDelegatablePermissions,
  normalizeTempPassword,
} from "@/lib/agency-normalize";
import type {
  AgencyCeiling,
  AgencySubUser,
  CreateSubUserInput,
  CreatedSubUser,
  UpdateSubUserPermissionsInput,
} from "@/lib/agency-types";
import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";

/**
 * The sponsor's own sub-users. Every `/agency/*` route sits behind
 * `agency:users:manage` (not `requireAdmin`), so the caller gates on that and
 * passes `enabled` down: nothing is fetched for someone who would only get a
 * 403.
 */
export function useAgencyUsers(enabled = true) {
  return useQuery<AgencySubUser[], ApiError>({
    queryKey: queryKeys.agency.users,
    queryFn: async () => normalizeAgencySubUsers(await apiGet<unknown>("/agency/users")),
    enabled,
    staleTime: 30_000,
  });
}

export function useAgencyCeiling(enabled = true) {
  return useQuery<AgencyCeiling | null, ApiError>({
    queryKey: queryKeys.agency.ceiling,
    queryFn: async () => normalizeAgencyCeiling(await apiGet<unknown>("/agency/ceiling")),
    enabled,
    staleTime: 30_000,
  });
}

export function useDelegatablePermissions(enabled = true) {
  return useQuery<string[], ApiError>({
    queryKey: queryKeys.agency.delegatable,
    queryFn: async () =>
      normalizeDelegatablePermissions(await apiGet<unknown>("/agency/delegatable-permissions")),
    enabled,
    staleTime: 60_000,
  });
}

function useRefreshUsers() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.agency.users });
  };
}

/**
 * A `201` whose body does not name the created user is not a success the UI
 * can act on: the row would be invisible and the generated password, if any,
 * lost. The caller reports it instead of pretending.
 */
export class AgencyCreateError extends Error {
  constructor() {
    super("agency_create_unreadable");
    this.name = "AgencyCreateError";
  }
}

export function useCreateSubUser() {
  const client = useQueryClient();
  return useMutation<CreatedSubUser, ApiError | AgencyCreateError, CreateSubUserInput>({
    mutationFn: async (input) => {
      // The server generates the password when the field is absent; sending an
      // empty string would fail its 8-character floor instead.
      const body: CreateSubUserInput = { username: input.username, email: input.email };
      if (input.password && input.password.length > 0) body.password = input.password;
      const created = normalizeCreatedSubUser(await apiPost<unknown>("/agency/users", body));
      if (!created) throw new AgencyCreateError();
      return created;
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.agency.users });
      // A new sub-user is one more against the ceiling.
      void client.invalidateQueries({ queryKey: queryKeys.agency.ceiling });
    },
    // The response may carry a generated password: an inactive mutation must
    // not keep it alive after the caller has shown it.
    gcTime: 0,
  });
}

export interface SetSubUserDisabledInput {
  id: string;
  disabled: boolean;
}

export interface SetSubUserDisabledResult {
  id: string;
  disabledAt: string | null;
}

/** Disabling keeps the sponsorship row, so the ceiling still counts the user. */
export function useSetSubUserDisabled() {
  const refresh = useRefreshUsers();
  return useMutation<SetSubUserDisabledResult, ApiError, SetSubUserDisabledInput>({
    mutationFn: async (input) => {
      const action = input.disabled ? "disable" : "enable";
      const raw = await apiPost<{ id?: unknown; disabledAt?: unknown }>(
        `/agency/users/${input.id}/${action}`,
        {},
      );
      return {
        id: typeof raw?.id === "string" ? raw.id : input.id,
        disabledAt: typeof raw?.disabledAt === "string" ? raw.disabledAt : null,
      };
    },
    onSuccess: refresh,
  });
}

/**
 * Removing tombstones the sponsorship, which frees the seat — unlike a
 * suspension, so both the list and the ceiling must refresh.
 */
export function useRemoveSubUser() {
  const client = useQueryClient();
  return useMutation<void, ApiError, string>({
    mutationFn: async (id) => {
      await apiDelete<unknown>(`/agency/users/${id}`);
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.agency.users });
      void client.invalidateQueries({ queryKey: queryKeys.agency.ceiling });
    },
  });
}

export function useResetSubUserPassword() {
  const refresh = useRefreshUsers();
  return useMutation<{ tempPassword: string }, ApiError | Error, string>({
    mutationFn: async (id) => {
      const tempPassword = normalizeTempPassword(
        await apiPost<unknown>(`/agency/users/${id}/reset-password`, {}),
      );
      if (!tempPassword) throw new Error("temp_password_missing");
      return { tempPassword };
    },
    // The row flips to "must change password" only after a successful reset.
    onSuccess: refresh,
    // `tempPassword` is a secret: drop it once nobody is observing the result.
    gcTime: 0,
  });
}

export function useUpdateSubUserPermissions() {
  const refresh = useRefreshUsers();
  return useMutation<{ count: number }, ApiError, UpdateSubUserPermissionsInput>({
    mutationFn: async (input) => {
      const raw = await apiPut<{ count?: unknown }>(`/agency/users/${input.userId}/permissions`, {
        permissions: input.permissions,
      });
      // The count is advisory (the list is what the UI shows); a missing one
      // is reported as the number of grants actually sent.
      return { count: typeof raw?.count === "number" ? raw.count : input.permissions.length };
    },
    onSuccess: refresh,
  });
}
