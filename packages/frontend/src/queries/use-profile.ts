// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiPatch, apiUpload } from "@/lib/api";
import { normalizeAvatarPath, normalizeProfileFields } from "@/lib/profile-normalize";
import { queryKeys } from "@/lib/query-keys";
import type { AuthUser } from "./use-auth";

const INVALID_RESPONSE = "Risposta inattesa dal server";

export interface ProfilePatch {
  firstName: string;
  lastName: string | null;
  email: string;
}

/**
 * The auth cache is the single source of truth for the signed-in user, so a
 * saved field is written there: the sidebar and every other consumer see the
 * new name without a refetch.
 */
function useApplyToAuthCache() {
  const client = useQueryClient();
  return (fields: Partial<AuthUser>) => {
    client.setQueryData<AuthUser>(queryKeys.auth.me, (prev) =>
      prev ? { ...prev, ...fields } : prev,
    );
  };
}

export function useUpdateProfile(userId: string) {
  const apply = useApplyToAuthCache();

  return useMutation<ProfilePatch, Error, ProfilePatch>({
    mutationFn: async (patch) => {
      // The response proves the server accepted the change; what reaches the
      // cache is the patch itself. Reading the whole echoed user would write
      // `null` over every field the response happens not to carry.
      if (!normalizeProfileFields(await apiPatch<unknown>(`/users/${userId}`, patch))) {
        throw new Error(INVALID_RESPONSE);
      }
      return patch;
    },
    onSuccess: (patch) => apply(patch),
  });
}

export function useUpdateInstructions(userId: string) {
  const apply = useApplyToAuthCache();

  return useMutation<string | null, Error, string | null>({
    mutationFn: async (instructions) => {
      await apiPatch<unknown>(`/users/${userId}`, { customInstructions: instructions });
      return instructions;
    },
    onSuccess: (instructions) => apply({ customInstructions: instructions }),
  });
}

export function useUploadAvatar(userId: string) {
  const apply = useApplyToAuthCache();

  return useMutation<string, Error, File>({
    mutationFn: async (file) => {
      const formData = new FormData();
      formData.append("avatar", file);
      const path = normalizeAvatarPath(
        await apiUpload<unknown>(`/users/${userId}/avatar`, formData),
      );
      if (!path) throw new Error(INVALID_RESPONSE);
      return path;
    },
    onSuccess: (path) => apply({ avatar: path }),
  });
}

export function useRemoveAvatar(userId: string) {
  const apply = useApplyToAuthCache();

  return useMutation<void, Error, void>({
    mutationFn: async () => {
      await apiDelete<unknown>(`/users/${userId}/avatar`);
    },
    onSuccess: () => apply({ avatar: null }),
  });
}
