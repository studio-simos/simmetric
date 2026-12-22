// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";
import type { ChatSearchResult } from "@simmetric-chat/shared";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { normalizeChatSearchResults } from "@/lib/chat-search-normalize";
import { queryKeys } from "@/lib/query-keys";

/**
 * Phase 276 (SEARCH-03, D-06/D-07): workspace-scoped full-text chat search.
 * Keyed on workspace and query so a stale response can never overwrite the
 * current entry; no `placeholderData`, so a new key resolves fresh.
 */
export function useChatSearch(workspaceId: string | null, query: string) {
  return useQuery<ChatSearchResult[], ApiError>({
    queryKey: queryKeys.chats.search(workspaceId ?? "", query),
    queryFn: async () => {
      const params = new URLSearchParams({ q: query, limit: "20" });
      const raw = await apiGet<unknown>(
        `/workspaces/${workspaceId ?? ""}/chats/search?${params.toString()}`,
      );
      return normalizeChatSearchResults(raw);
    },
    enabled: Boolean(workspaceId) && query.trim().length >= 2 && hasToken(),
    staleTime: 10_000,
    retry: false,
  });
}
