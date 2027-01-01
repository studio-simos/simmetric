// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { toast } from "sonner";

import { apiDelete, apiGet, apiPatch, apiPost, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import type { ChatFolder, ChatMessage, ChatMessagesPage, ChatSummary } from "@/lib/chat-types";
import { queryKeys } from "@/lib/query-keys";
import { getWasmNormalizers, WASM_LOAD_FAILED } from "@/lib/wasm-normalizers";

export interface ChatTarget {
  workspaceId: string;
  chatId: string;
}

export interface UpdateChatModelInput {
  chatId: string;
  providerId: string;
  model: string;
}

export interface RenameChatInput extends ChatTarget {
  name: string;
}

export interface MoveChatInput extends ChatTarget {
  folderId: string | null;
}

export interface WorkspaceTarget {
  workspaceId: string;
}

interface FolderTarget extends WorkspaceTarget {
  folderId: string;
}

export interface CreateFolderInput extends WorkspaceTarget {
  name: string;
}

export interface RenameFolderInput extends FolderTarget {
  name: string;
}

export interface DeleteFolderInput extends FolderTarget {
  cascade: boolean;
}

// The WASM normalizers are the single client-side surface; if the module
// failed to load there is no TS fallback (Q6=b) and the query surfaces the
// load failure as an error so the shell renders the `wasm.loadError` state.
async function wasmOrLoadError() {
  const result = await getWasmNormalizers();
  if (!result.ok) throw new Error(WASM_LOAD_FAILED);
  return result.normalizers;
}

/** One page of the workspace chat list (server envelope mode). */
export interface ChatsPage {
  items: ChatSummary[];
  nextCursor: string | null;
}

/** Chats fetched per page. The sidebar shows recent conversations; older
 * pages are one explicit "load more" away. */
const CHATS_PAGE_SIZE = 100;

export function useChats(workspaceId: string | null) {
  return useInfiniteQuery<
    ChatsPage,
    ApiError | Error,
    ChatSummary[],
    readonly unknown[],
    string | null
  >({
    queryKey: queryKeys.chats.list(workspaceId ?? ""),
    queryFn: async ({ pageParam }) => {
      const normalizers = await wasmOrLoadError();
      // Envelope mode is always requested: the legacy paramless shape is an
      // unbounded (safety-capped) array and cannot be paged. A bare array is
      // still accepted defensively from an older server.
      const params = new URLSearchParams({ limit: String(CHATS_PAGE_SIZE) });
      if (pageParam) params.set("cursor", pageParam);
      const raw = await apiGet<unknown>(
        `/workspaces/${workspaceId ?? ""}/chats?${params.toString()}`,
      );
      const envelope = Array.isArray(raw)
        ? { items: raw, nextCursor: null }
        : (raw as { items?: unknown[]; nextCursor?: string | null });
      return {
        items: normalizers.normalizeChatList(envelope.items ?? []) as ChatSummary[],
        nextCursor: envelope.nextCursor ?? null,
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Consumers keep receiving a flat, already-ordered array; the paging
    // controls read hasNextPage/fetchNextPage off the same query object.
    select: (data) => data.pages.flatMap((page) => page.items),
    enabled: Boolean(workspaceId) && hasToken(),
    staleTime: 10_000,
  });
}

export function useChatFolders(workspaceId: string | null) {
  return useQuery<ChatFolder[], ApiError>({
    queryKey: queryKeys.chats.folders(workspaceId ?? ""),
    queryFn: () => apiGet<ChatFolder[]>(`/workspaces/${workspaceId ?? ""}/folders`),
    enabled: Boolean(workspaceId) && hasToken(),
    staleTime: 10_000,
  });
}

/**
 * Page size for the paginated message read. The server accepts 1..200 and
 * treats a request carrying `limit` as envelope mode; 50 keeps the first
 * paint small while leaving the older history one click away.
 */
const CHAT_MESSAGES_PAGE_SIZE = 50;

interface MessagesPageWire {
  items: unknown[];
  nextCursor: string | null;
}

/**
 * Accepts the cursor envelope `{ items, nextCursor }`. A legacy bare array is
 * read as a single final page so an older server cannot blank the view.
 */
function readMessagesPageWire(raw: unknown): MessagesPageWire {
  if (Array.isArray(raw)) return { items: raw, nextCursor: null };
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>;
    return {
      items: Array.isArray(record["items"]) ? (record["items"] as unknown[]) : [],
      nextCursor: typeof record["nextCursor"] === "string" ? record["nextCursor"] : null,
    };
  }
  return { items: [], nextCursor: null };
}

/**
 * The chat thread as an infinite query. Page 0 is the NEWEST page; the page
 * param is the `before` cursor of the next, older page. Consumers flatten with
 * `flattenMessagePages` (pages reversed, then concatenated) to get the
 * chronological order the view expects.
 */
export function useChatMessages(workspaceId: string | null, chatId: string | null) {
  return useInfiniteQuery<
    ChatMessagesPage,
    ApiError | Error,
    InfiniteData<ChatMessagesPage, string | null>,
    ReturnType<typeof queryKeys.chats.messages>,
    string | null
  >({
    queryKey: queryKeys.chats.messages(workspaceId ?? "", chatId ?? ""),
    queryFn: async ({ pageParam }): Promise<ChatMessagesPage> => {
      const normalizers = await wasmOrLoadError();
      const params = new URLSearchParams({ limit: String(CHAT_MESSAGES_PAGE_SIZE) });
      if (pageParam) params.set("before", pageParam);
      const page = readMessagesPageWire(
        await apiGet<unknown>(
          `/workspaces/${workspaceId ?? ""}/chats/${chatId ?? ""}/messages?${params.toString()}`,
        ),
      );
      return {
        items: normalizers.normalizeChatMessages(page.items) as ChatMessage[],
        nextCursor: page.nextCursor,
      };
    },
    initialPageParam: null as string | null,
    // TanStack treats null/undefined as "no older page" — exactly the server's
    // contract for nextCursor.
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: Boolean(workspaceId && chatId) && hasToken(),
    staleTime: 10_000,
  });
}

/**
 * Single-chat summary for deep-link resolution. Audit fix: the sidebar list is
 * paginated (100 per page), so a link to an older chat resolves directly via
 * GET /workspaces/:workspaceId/chats/:chatId instead of being declared missing.
 */
export function useChat(workspaceId: string | null, chatId: string | null) {
  return useQuery<ChatSummary, ApiError | Error>({
    queryKey: queryKeys.chats.detail(workspaceId ?? "", chatId ?? ""),
    queryFn: async () => {
      const normalizers = await wasmOrLoadError();
      const raw = await apiGet<unknown>(`/workspaces/${workspaceId ?? ""}/chats/${chatId ?? ""}`);
      const list = normalizers.normalizeChatList(Array.isArray(raw) ? raw : [raw]) as ChatSummary[];
      const chat = list[0];
      if (!chat) throw new Error("Invalid chat payload");
      return chat;
    },
    enabled: Boolean(workspaceId && chatId) && hasToken(),
    retry: false,
    staleTime: 10_000,
  });
}

/* ------------------------------------------------------------------ */
/*  Chat mutations                                                     */
/* ------------------------------------------------------------------ */

function useChatMutation<TInput extends WorkspaceTarget>(
  mutationFn: (input: TInput) => Promise<void>,
) {
  const queryClient = useQueryClient();

  return useMutation<void, ApiError, TInput>({
    mutationFn,
    onError: (error) => {
      toast.error(error.message);
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.chats.list(variables.workspaceId),
      });
    },
  });
}

export function useRenameChat() {
  return useChatMutation<RenameChatInput>(({ workspaceId, chatId, name }) =>
    apiPut<void>(`/workspaces/${workspaceId}/chats/${chatId}`, { name }),
  );
}

export function useDeleteChat() {
  return useChatMutation<ChatTarget>(({ workspaceId, chatId }) =>
    apiDelete<void>(`/workspaces/${workspaceId}/chats/${chatId}`),
  );
}

export function usePinChat() {
  return useChatMutation<ChatTarget>(({ workspaceId, chatId }) =>
    apiPost<void>(`/workspaces/${workspaceId}/chats/${chatId}/pin`, {}),
  );
}

export function useUnpinChat() {
  return useChatMutation<ChatTarget>(({ workspaceId, chatId }) =>
    apiDelete<void>(`/workspaces/${workspaceId}/chats/${chatId}/pin`),
  );
}

export function useMoveChat() {
  return useChatMutation<MoveChatInput>(({ workspaceId, chatId, folderId }) =>
    apiPut<void>(`/workspaces/${workspaceId}/chats/${chatId}/move`, { folderId }),
  );
}

/* ------------------------------------------------------------------ */
/*  Folder mutations                                                   */
/* ------------------------------------------------------------------ */

function useFolderMutation<TInput extends WorkspaceTarget>(
  mutationFn: (input: TInput) => Promise<unknown>,
  invalidateChats = false,
) {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, TInput>({
    mutationFn,
    onError: (error) => {
      toast.error(error.message);
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.chats.folders(variables.workspaceId),
      });
      if (invalidateChats) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.chats.list(variables.workspaceId),
        });
      }
    },
  });
}

export function useCreateFolder() {
  const queryClient = useQueryClient();

  return useMutation<ChatFolder, ApiError, CreateFolderInput>({
    mutationFn: ({ workspaceId, name }) =>
      apiPost<ChatFolder>(`/workspaces/${workspaceId}/folders`, { name }),
    onError: (error) => {
      toast.error(error.message);
    },
    onSuccess: (_folder, variables) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.chats.folders(variables.workspaceId),
      });
    },
  });
}

export function useRenameFolder() {
  return useFolderMutation<RenameFolderInput>(({ workspaceId, folderId, name }) =>
    apiPut<void>(`/workspaces/${workspaceId}/folders/${folderId}`, { name }),
  );
}

export function useDeleteFolder() {
  return useFolderMutation<DeleteFolderInput>(
    ({ workspaceId, folderId, cascade }) =>
      apiDelete<void>(`/workspaces/${workspaceId}/folders/${folderId}?cascade=${cascade}`),
    true,
  );
}

/**
 * The model a conversation answers with. The server also writes it on the chat
 * row it creates, so this is only needed when the choice changes mid-chat.
 */
export function useUpdateChatModel(workspaceId: string | null) {
  const client = useQueryClient();

  return useMutation<void, ApiError, UpdateChatModelInput>({
    mutationFn: async ({ chatId, providerId, model }) => {
      await apiPatch<unknown>(`/workspaces/${workspaceId ?? ""}/chats/${chatId}/model`, {
        providerId,
        model,
      });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.chats.list(workspaceId ?? "") });
    },
    // Every other mutation in this file reports; this one used to fail in
    // silence, leaving the selector showing a choice the server never stored.
    onError: (error) => {
      toast.error(error.message);
    },
  });
}
