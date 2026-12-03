// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import type { ChatTokenRead, TodayTokenRead } from "@/lib/chat-tokens-normalize";
import { queryKeys } from "@/lib/query-keys";
import { getWasmNormalizers, WASM_LOAD_FAILED } from "@/lib/wasm-normalizers";

// WASM normalizers only, no TS fallback (Q6=b): a failed load surfaces as a
// query error so the Console renders the `wasm.loadError` state.
async function wasmOrLoadError() {
  const result = await getWasmNormalizers();
  if (!result.ok) throw new Error(WASM_LOAD_FAILED);
  return result.normalizers;
}

/**
 * The Console's two token reads. Both are gated on `enabled` — which the panel
 * passes as `open` — so a closed Console issues no request at all, and both
 * refetch on mount so every open reads the server again. Deliberately no
 * `staleTime` and no `refetchInterval`: the phase has no polling.
 */
export function useTodayTokens(workspaceId: string | null, enabled: boolean) {
  return useQuery<TodayTokenRead | null, ApiError | Error>({
    queryKey: queryKeys.chatTokens.today(workspaceId ?? ""),
    queryFn: async () => {
      if (!workspaceId) return null;
      const normalizers = await wasmOrLoadError();
      return normalizers.normalizeTodayTokens(
        await apiGet<unknown>(`/workspaces/${workspaceId}/tokens/today`),
      ) as TodayTokenRead | null;
    },
    enabled: enabled && workspaceId !== null && hasToken(),
    refetchOnMount: "always",
  });
}

export function useChatTokens(
  workspaceId: string | null,
  chatId: string | null,
  enabled: boolean,
) {
  return useQuery<ChatTokenRead | null, ApiError | Error>({
    queryKey: queryKeys.chatTokens.chat(workspaceId ?? "", chatId ?? ""),
    queryFn: async () => {
      if (!workspaceId || !chatId) return null;
      const normalizers = await wasmOrLoadError();
      return normalizers.normalizeChatTokens(
        await apiGet<unknown>(`/workspaces/${workspaceId}/chats/${chatId}/tokens`),
      ) as ChatTokenRead | null;
    },
    enabled: enabled && workspaceId !== null && chatId !== null && hasToken(),
    refetchOnMount: "always",
  });
}
