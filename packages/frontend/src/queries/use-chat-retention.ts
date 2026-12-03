// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiPut, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsEntry } from "@/lib/system-settings-types";

export const CHAT_RETENTION_KEY = "chat_message_retention_days";

/**
 * The bulk settings route REJECTS this key (it has a dedicated audited write
 * path), so the panel must use `/system/chat-retention`. The route demands
 * `confirmDataLoss: true` on every write; `null` stores the empty string (OFF).
 */
export function useUpdateChatRetention() {
  const client = useQueryClient();
  return useMutation<void, ApiError, { retentionDays: number | null }>({
    mutationFn: async ({ retentionDays }) => {
      await apiPut<unknown>("/system/chat-retention", {
        retentionDays,
        confirmDataLoss: true,
      });
    },
    onSuccess: (_reply, variables) => {
      const value = variables.retentionDays === null ? "" : String(variables.retentionDays);
      client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, (current) =>
        current?.map((entry) => (entry.key === CHAT_RETENTION_KEY ? { ...entry, value } : entry)),
      );
      void client.invalidateQueries({ queryKey: queryKeys.systemSettings.all });
    },
  });
}
