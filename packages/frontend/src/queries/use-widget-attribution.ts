// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, apiGet, apiPut } from "@/lib/api";
import { normalizeWidgetUsers, type WidgetUser } from "@/lib/widget-user-normalize";
import { queryKeys } from "@/lib/query-keys";

/**
 * The attribution picker's user search. The route needs `widget:manage`; an
 * empty query asks for the first twenty usernames, which is what the reference
 * panel shows before the administrator types.
 *
 * A single character is not a search: the query is disabled there and the
 * previous list stays on screen, so typing does not blank the picker nor fire
 * one request per keystroke.
 */
export function useWidgetUserSearch(query: string, enabled = true) {
  const trimmed = query.trim();
  return useQuery<WidgetUser[] | null, ApiError>({
    queryKey: queryKeys.widgets.users(trimmed),
    queryFn: async () => {
      const suffix = trimmed === "" ? "" : `?q=${encodeURIComponent(trimmed)}`;
      return normalizeWidgetUsers(await apiGet<unknown>(`/widgets/owner-user-search${suffix}`));
    },
    enabled: enabled && trimmed.length !== 1,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}

export interface UpdateAttributionInput {
  id: string;
  /** `null` restores the server's default resolution. */
  userId: string | null;
}

export interface AttributionOutcome {
  /**
   * The server answered 2xx AND its body echoes the id we sent. A 2xx whose
   * body we cannot read is an unknown outcome, not a success.
   */
  confirmed: boolean;
}

export function useUpdateWidgetAttribution() {
  const client = useQueryClient();
  return useMutation<AttributionOutcome, ApiError, UpdateAttributionInput>({
    mutationFn: async ({ id, userId }) => {
      let body: unknown;
      try {
        body = await apiPut<unknown>(`/widgets/${encodeURIComponent(id)}`, {
          costAttributionUserId: userId,
        });
      } catch (error) {
        // A 4xx/5xx is the server's answer: the panel classifies it. A parse
        // failure or a network error after sending is neither success nor
        // failure — we do not know whether the write landed.
        if (error instanceof ApiError) throw error;
        return { confirmed: false };
      }
      const record =
        typeof body === "object" && body !== null && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : null;
      return { confirmed: record !== null && record["costAttributionUserId"] === userId };
    },
    // The server may have changed even when it did not echo the value back, or
    // when the request failed after being sent; re-reading the list is what
    // makes the next render honest.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.widgets.list });
    },
  });
}
