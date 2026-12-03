// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiPost, type ApiError } from "@/lib/api";

/**
 * The dedicated destructive reset. The server demands the literal
 * `{ confirm: "RESET" }` and deletes documents, chats and messages only.
 * Everything the app displays may now be gone, so every query is invalidated.
 */
export function useResetDatabase() {
  const client = useQueryClient();
  return useMutation<void, ApiError, void>({
    mutationFn: async () => {
      await apiPost<unknown>("/system/reset-db", { confirm: "RESET" });
    },
    onSuccess: () => {
      void client.invalidateQueries();
    },
    onError: () => {
      // The response may only have been lost: the transaction could have
      // committed. Re-read everything instead of trusting the stale cache.
      void client.invalidateQueries();
    },
  });
}
