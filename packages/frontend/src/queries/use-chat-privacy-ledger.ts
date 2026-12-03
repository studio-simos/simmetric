// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  normalizePrivacyLedger,
  type PrivacyLedgerRead,
} from "@/lib/privacy-ledger-normalize";
import { queryKeys } from "@/lib/query-keys";

/**
 * The chat-scoped privacy ledger behind one message's badge.
 *
 * `enabled` is composed by the caller from the panel being open, the chat id
 * being resolved **and** a target being set, so opening the Privacy tab from
 * the trigger fires nothing. `from`/`to` are the derived turn window and only
 * travel in the query string when known. `refetchOnMount: "always"` reads the
 * server on every open; there is deliberately no `staleTime` and no polling.
 */
export function useChatPrivacyLedger(params: {
  workspaceId: string | null;
  chatId: string | null;
  from: string | null;
  to: string | null;
  enabled: boolean;
}) {
  const { workspaceId, chatId, from, to, enabled } = params;

  return useQuery<PrivacyLedgerRead | null, ApiError>({
    queryKey: queryKeys.privacyLedger.chat(workspaceId ?? "", chatId ?? "", from, to),
    queryFn: async () => {
      if (!workspaceId || !chatId) return null;
      const qs = new URLSearchParams();
      qs.set("limit", "20");
      if (from !== null) qs.set("from", from);
      if (to !== null) qs.set("to", to);
      return normalizePrivacyLedger(
        await apiGet<unknown>(
          `/workspaces/${workspaceId}/chats/${chatId}/privacy-ledger?${qs.toString()}`,
        ),
      );
    },
    enabled: enabled && Boolean(workspaceId && chatId) && hasToken(),
    refetchOnMount: "always",
  });
}
