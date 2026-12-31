// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { createQueryClient } from "@/lib/query-client";
import { readMessages, writeMessages } from "@/lib/chat-messages-cache";
import { createStreamState, reduceStreamEvent } from "@/lib/chat-stream";
import type { ChatMessage, ChatSummary } from "@/lib/chat-types";
import { queryKeys } from "@/lib/query-keys";
import {
  prependChatSummary,
  reconcileAdoptedMessages,
  seedAdoptedChatMessages,
  useSendChatMessage,
} from "@/queries/use-chat-messages";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

beforeEach(() => fetchEventSource.mockReset());

it("shows the user message immediately and streams into the cache", async () => {
  let handlers: {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  } = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as typeof handlers;
  });
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await result.current.send({ content: "Domanda" });
  });
  const messages = readMessages(client, "w1", "c1");
  expect(messages.some((m) => m.role === "user" && m.content === "Domanda")).toBe(true);
  act(() => {
    handlers.onmessage?.({ event: "token", data: "Risposta" });
    handlers.onmessage?.({
      event: "done",
      data: JSON.stringify({ chatId: "c1", messageId: "m2" }),
    });
    handlers.onclose?.();
  });
  const after = readMessages(client, "w1", "c1");
  expect(after.some((m) => m.role === "assistant" && m.content === "Risposta")).toBe(true);

  // The optimistic + streaming writes collapse the infinite cache back to ONE
  // page, ascending, so the view's flatten keeps rendering one thread.
  const stored = client.getQueryData<{
    pages: { items: { role: string; content: string }[]; nextCursor: string | null }[];
    pageParams: (string | null)[];
  }>(queryKeys.chats.messages("w1", "c1"));
  expect(stored?.pages).toHaveLength(1);
  expect(stored?.pages[0]?.items.map((m) => `${m.role}:${m.content}`)).toEqual([
    "user:Domanda",
    "assistant:Risposta",
  ]);
  expect(stored?.pageParams).toEqual([null]);
});

it("keeps a stopped answer when the next message starts a new run", async () => {
  type Handlers = {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  };
  const runs: Handlers[] = [];
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    runs.push(options as Handlers);
  });
  const client = createQueryClient();
  client.setQueryData(queryKeys.chats.messages("w1", "c1"), {
    pages: [
      {
        items: [
          { id: "u1", role: "user", content: "Prima", createdAt: "2026-11-03T10:00:00Z" },
        ],
        nextCursor: "older-than-prima",
      },
    ],
    pageParams: [null],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });

  await act(async () => {
    await result.current.send({ content: "Uno" });
  });
  act(() => {
    runs[0]?.onmessage?.({ event: "token", data: "Risposta uno" });
    runs[0]?.onclose?.();
  });

  await act(async () => {
    await result.current.send({ content: "Due" });
  });
  act(() => {
    runs[1]?.onmessage?.({ event: "token", data: "Risposta due" });
    runs[1]?.onmessage?.({
      event: "done",
      data: JSON.stringify({ chatId: "c1", messageId: "m2" }),
    });
    runs[1]?.onclose?.();
  });

  const messages = readMessages(client, "w1", "c1");
  expect(messages.map((m) => `${m.role}:${m.content}`)).toEqual([
    "user:Prima",
    "user:Uno",
    "assistant:Risposta uno",
    "user:Due",
    "assistant:Risposta due",
  ]);
  // The collapse keeps the OLDEST page's cursor, so `hasNextPage` still knows
  // that history older than "Prima" exists.
  const stored = client.getQueryData<{ pages: { nextCursor: string | null }[] }>(
    queryKeys.chats.messages("w1", "c1"),
  );
  expect(stored?.pages[0]?.nextCursor).toBe("older-than-prima");
});

it("marks an answer stopped when the stream closes without done", async () => {
  let handlers: {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  } = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as typeof handlers;
  });
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await result.current.send({ content: "Domanda" });
  });
  act(() => {
    handlers.onmessage?.({ event: "token", data: "Parziale" });
    handlers.onclose?.();
  });
  const messages = readMessages(client, "w1", "c1");
  expect(messages.at(-1)).toMatchObject({ content: "Parziale", status: "stopped" });
});

function finishedState(chatId: string, content: string, messageId: string | null) {
  const withContent = reduceStreamEvent(createStreamState(null), {
    event: "token",
    data: content,
  });
  return reduceStreamEvent(withContent, {
    event: "done",
    data: JSON.stringify({ chatId, messageId }),
  });
}

it("seeds the created chat cache once under the created id", () => {
  const client = createQueryClient();
  const withToken = reduceStreamEvent(createStreamState(null), {
    event: "token",
    data: "Risposta",
  });
  const state = reduceStreamEvent(withToken, {
    event: "done",
    data: JSON.stringify({
      chatId: "c9",
      messageId: "m2",
      userMessage: { id: "u9", content: "Domanda" },
    }),
  });
  const input = {
    createdAt: "2026-12-21T10:00:00.000Z",
    attachments: [{ id: "d1", name: "Manuale.pdf" }],
    state,
  };

  seedAdoptedChatMessages(client, "w1", "c9", input);

  const seeded = readMessages(client, "w1", "c9");
  expect(seeded.map((message) => `${message.role}:${message.content}`)).toEqual([
    "user:Domanda",
    "assistant:Risposta",
  ]);
  expect(seeded[0]?.createdAt).toBe("2026-12-21T10:00:00.000Z");
  expect(seeded[0]?.metadata?.attachedDocumentIds).toEqual(["d1"]);
  expect(seeded[1]?.id).toBe("m2");
  expect(seeded[1]?.status).toBe("done");
  // Another chat id is untouched (T-272-01 cross-id isolation).
  expect(readMessages(client, "w1", "other-chat")).toEqual([]);

  // Repeating the seed over the same id must not duplicate the turn.
  seedAdoptedChatMessages(client, "w1", "c9", input);
  expect(readMessages(client, "w1", "c9")).toHaveLength(2);
});

it("never seeds a raw prompt when done carries no userMessage (WR-10)", () => {
  const client = createQueryClient();
  const state = finishedState("c9", "Risposta", "m2");
  seedAdoptedChatMessages(client, "w1", "c9", {
    createdAt: "2026-12-21T10:00:00.000Z",
    state,
  });
  const seeded = readMessages(client, "w1", "c9");
  expect(seeded.map((message) => `${message.role}:${message.content}`)).toEqual([
    "assistant:Risposta",
  ]);
});

it("does not seed when the workspace is missing", () => {
  const client = createQueryClient();
  seedAdoptedChatMessages(client, null, "c9", {
    createdAt: "2026-12-21T10:00:00.000Z",
    state: finishedState("c9", "Risposta", "m2"),
  });
  expect(readMessages(client, "w1", "c9")).toEqual([]);
  expect(readMessages(client, "", "c9")).toEqual([]);
});

it("hands the finished new-chat run to onChatCreated at done", async () => {
  let handlers: {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  } = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as typeof handlers;
  });
  const client = createQueryClient();
  const onChatCreated = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useSendChatMessage({ workspaceId: "w1", chatId: null, onChatCreated }),
    { wrapper },
  );
  await act(async () => {
    await result.current.send({ content: "Domanda" });
  });
  act(() => {
    handlers.onmessage?.({ event: "chat", data: JSON.stringify({ chatId: "c9" }) });
  });
  expect(onChatCreated).not.toHaveBeenCalled();

  act(() => {
    handlers.onmessage?.({ event: "token", data: "Risposta" });
    handlers.onmessage?.({
      event: "done",
      data: JSON.stringify({ chatId: "c9", messageId: "m2" }),
    });
    handlers.onclose?.();
  });
  expect(onChatCreated).toHaveBeenCalledTimes(1);
  const [createdId, finalState] = onChatCreated.mock.calls[0] as [
    string,
    { content: string; done: { messageId: string } | null },
  ];
  expect(createdId).toBe("c9");
  expect(finalState.content).toBe("Risposta");
  expect(finalState.done?.messageId).toBe("m2");
});

it("reconciles server rows over the seeded turn without duplicates", () => {
  const seededUser: ChatMessage = {
    id: "seeded-user-1",
    role: "user",
    content: "Domanda",
    createdAt: "2026-12-21T10:00:00.000Z",
    status: "done",
  };
  const seededAssistant: ChatMessage = {
    id: "seeded-assistant-1",
    role: "assistant",
    content: "Risposta",
    createdAt: "2026-12-21T10:00:00.000Z",
    status: "streaming",
  };
  const serverUser: ChatMessage = {
    id: "u9",
    role: "user",
    content: "Domanda",
    createdAt: "2026-12-21T10:00:00.000Z",
  };
  const serverAssistant: ChatMessage = {
    id: "m2",
    role: "assistant",
    content: "Risposta",
    createdAt: "2026-12-21T10:00:00.000Z",
  };

  const reconciled = reconcileAdoptedMessages([
    seededUser,
    seededAssistant,
    serverUser,
    serverAssistant,
  ]);
  expect(reconciled.map((message) => message.id)).toEqual(["u9", "m2"]);
  // Server rows alone are left untouched.
  expect(reconcileAdoptedMessages([serverUser, serverAssistant])).toHaveLength(2);
});

it("keeps a repeated optimistic bubble in an existing chat (CR-01)", () => {
  const earlierServerUser: ChatMessage = {
    id: "u1",
    role: "user",
    content: "hello",
    createdAt: "2026-12-21T09:00:00.000Z",
    status: "done",
  };
  const optimisticUser: ChatMessage = {
    id: "temp-user-2",
    role: "user",
    content: "hello",
    createdAt: "2026-12-21T10:00:00.000Z",
    status: "done",
  };
  const optimisticAssistant: ChatMessage = {
    id: "temp-assistant-2",
    role: "assistant",
    content: "hello",
    createdAt: "2026-12-21T10:00:01.000Z",
    status: "streaming",
  };

  const reconciled = reconcileAdoptedMessages([
    earlierServerUser,
    optimisticUser,
    optimisticAssistant,
  ]);

  expect(reconciled.map((message) => message.id)).toEqual([
    "u1",
    "temp-user-2",
    "temp-assistant-2",
  ]);
});

it("prepends the created chat summary while preserving pages and cursors", () => {
  const client = createQueryClient();
  const key = queryKeys.chats.list("w1");
  const existing: ChatSummary = {
    id: "c1",
    name: "Prova",
    workspaceId: "w1",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
  client.setQueryData(key, {
    pages: [{ items: [existing], nextCursor: "older-cursor" }],
    pageParams: [null],
  });
  const summary: ChatSummary = {
    id: "c9",
    name: "Domanda",
    workspaceId: "w1",
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    providerId: "p1",
    model: "claude-sonnet-5",
  };

  prependChatSummary(client, "w1", summary);
  prependChatSummary(client, "w1", summary);

  const data = client.getQueryData<{
    pages: { items: ChatSummary[]; nextCursor: string | null }[];
    pageParams: (string | null)[];
  }>(key);
  expect(data?.pages).toHaveLength(1);
  expect(data?.pages[0]?.items.map((item) => item.id)).toEqual(["c9", "c1"]);
  expect(data?.pages[0]?.nextCursor).toBe("older-cursor");
  expect(data?.pageParams).toEqual([null]);
});

it("reconciles the optimistic user bubble to done.userMessage and invalidates messages", async () => {
  type Handlers = {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  };
  let handlers: Handlers = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as Handlers;
  });
  const client = createQueryClient();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });

  await act(async () => {
    await result.current.send({
      content: "RAW_SECRET_SENTINEL",
      attachments: [{ id: "d1", name: "Manuale.pdf" }],
    });
  });
  // The optimistic bubble temporarily holds the raw typed text before `done`.
  expect(
    readMessages(client, "w1", "c1").some(
      (message) => message.role === "user" && message.content === "RAW_SECRET_SENTINEL",
    ),
  ).toBe(true);

  act(() => {
    handlers.onmessage?.({ event: "token", data: "Risposta [SECRET_2]" });
    handlers.onmessage?.({
      event: "done",
      data: JSON.stringify({
        chatId: "c1",
        messageId: "m2",
        userMessage: { id: "u9", content: "[SECRET_1]" },
      }),
    });
    handlers.onclose?.();
  });

  const messages = readMessages(client, "w1", "c1");
  const user = messages.find((message) => message.role === "user");
  expect(user).toMatchObject({ id: "u9", content: "[SECRET_1]", status: "done" });
  expect(user?.metadata?.attachedDocumentIds).toEqual(["d1"]);
  expect(user?.metadata?.attachedDocumentNames).toEqual(["Manuale.pdf"]);
  expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain(
    "RAW_SECRET_SENTINEL",
  );
  expect(invalidateSpy).toHaveBeenCalledWith({
    queryKey: queryKeys.chats.messages("w1", "c1"),
  });
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.chats.list("w1") });
  for (const call of setItemSpy.mock.calls) {
    expect(JSON.stringify(call)).not.toContain("RAW_SECRET_SENTINEL");
    expect(JSON.stringify(call)).not.toContain("[SECRET_1]");
  }
  invalidateSpy.mockRestore();
  setItemSpy.mockRestore();
});

it("drops the raw optimistic user bubble and refetches when the stream errors (WR-04)", async () => {
  type Handlers = {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  };
  let handlers: Handlers = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as Handlers;
  });
  const client = createQueryClient();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });

  await act(async () => {
    await result.current.send({ content: "RAW_SECRET_SENTINEL" });
  });
  expect(
    readMessages(client, "w1", "c1").some(
      (message) => message.role === "user" && message.content === "RAW_SECRET_SENTINEL",
    ),
  ).toBe(true);

  act(() => {
    handlers.onmessage?.({ event: "error", data: JSON.stringify({ error: "boom" }) });
    handlers.onclose?.();
  });

  const messages = readMessages(client, "w1", "c1");
  expect(JSON.stringify(messages)).not.toContain("RAW_SECRET_SENTINEL");
  expect(messages.some((message) => message.role === "user")).toBe(false);
  expect(invalidateSpy).toHaveBeenCalledWith({
    queryKey: queryKeys.chats.messages("w1", "c1"),
  });
  invalidateSpy.mockRestore();
});

it("attaches the live-only errorDetail to the cached error message, never metadata (D-05)", async () => {
  let handlers: {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  } = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as typeof handlers;
  });
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await result.current.send({ content: "Domanda" });
  });
  act(() => {
    handlers.onmessage?.({
      event: "error",
      data: JSON.stringify({
        error: "Agent execution failed",
        code: "provider_unreachable",
        detail: "upstream down",
      }),
    });
    handlers.onclose?.();
  });

  const errorMessage = readMessages(client, "w1", "c1").find(
    (message) => message.role === "assistant" && message.status === "error",
  );
  expect(errorMessage?.errorDetail).toEqual({
    code: "provider_unreachable",
    detail: "upstream down",
  });
  // The detail is live-only: never in persisted metadata or content.
  const metadata = (errorMessage?.metadata ?? {}) as Record<string, unknown>;
  expect("errorDetail" in metadata).toBe(false);
  expect("errorCode" in metadata).toBe(false);
  expect(JSON.stringify(metadata)).not.toContain("provider_unreachable");
  expect(errorMessage?.content ?? "").not.toContain("upstream down");
});

it("only attaches errorDetail for a closed-enum code and seeds it on adopt", () => {
  const client = createQueryClient();
  const errorState = reduceStreamEvent(createStreamState("c9"), {
    event: "error",
    data: JSON.stringify({ error: "boom", code: "unknown_code", detail: "raw" }),
  });
  seedAdoptedChatMessages(client, "w1", "c9", {
    createdAt: "2026-12-21T10:00:00.000Z",
    state: errorState,
  });
  expect(readMessages(client, "w1", "c9").at(-1)?.errorDetail).toBeUndefined();

  const validState = reduceStreamEvent(createStreamState("c10"), {
    event: "error",
    data: JSON.stringify({ error: "boom", code: "timeout", detail: "took too long" }),
  });
  seedAdoptedChatMessages(client, "w1", "c10", {
    createdAt: "2026-12-21T10:00:00.000Z",
    state: validState,
  });
  const seeded = readMessages(client, "w1", "c10").at(-1);
  expect(seeded?.status).toBe("error");
  expect(seeded?.errorDetail).toEqual({ code: "timeout", detail: "took too long" });
  expect(
    "errorDetail" in ((seeded?.metadata ?? {}) as Record<string, unknown>),
  ).toBe(false);
});

it("a server refetch drops the client-only errorDetail (D-05)", async () => {
  const client = createQueryClient();
  const key = queryKeys.chats.messages("w1", "c1");
  const serverRows: ChatMessage[] = [
    { id: "u1", role: "user", content: "Domanda", createdAt: "2026-12-21T10:00:00.000Z" },
    {
      id: "m2",
      role: "assistant",
      content: "",
      status: "error",
      createdAt: "2026-12-21T10:00:01.000Z",
    },
  ];
  await client.prefetchInfiniteQuery({
    queryKey: key,
    queryFn: async () => ({ items: serverRows, nextCursor: null }),
    initialPageParam: null,
    getNextPageParam: () => null,
  });
  writeMessages(client, "w1", "c1", [
    serverRows[0]!,
    {
      ...serverRows[1]!,
      errorDetail: { code: "timeout", detail: "raw" },
    },
  ]);
  expect(readMessages(client, "w1", "c1").at(-1)?.errorDetail).toEqual({
    code: "timeout",
    detail: "raw",
  });

  await client.refetchQueries({ queryKey: key });

  expect(readMessages(client, "w1", "c1").at(-1)?.errorDetail).toBeUndefined();
});

it("drops the raw optimistic user bubble and refetches when the run is stopped (WR-04)", async () => {
  fetchEventSource.mockImplementation(async () => undefined);
  const client = createQueryClient();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });

  await act(async () => {
    await result.current.send({ content: "RAW_SECRET_SENTINEL" });
  });
  expect(
    readMessages(client, "w1", "c1").some(
      (message) => message.role === "user" && message.content === "RAW_SECRET_SENTINEL",
    ),
  ).toBe(true);

  await act(async () => {
    await result.current.stop();
  });

  const messages = readMessages(client, "w1", "c1");
  expect(JSON.stringify(messages)).not.toContain("RAW_SECRET_SENTINEL");
  expect(messages.some((message) => message.role === "user")).toBe(false);
  expect(invalidateSpy).toHaveBeenCalledWith({
    queryKey: queryKeys.chats.messages("w1", "c1"),
  });
  invalidateSpy.mockRestore();
});

it("restores the draft when the stream fails before persisting the user row (WR-11)", async () => {
  let handlers: {
    onopen?: (response: unknown) => Promise<void>;
    onerror?: (error: unknown) => void;
    onclose?: () => void;
  } = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as typeof handlers;
  });
  const client = createQueryClient();
  const onDraftRestore = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useSendChatMessage({ workspaceId: "w1", chatId: "c1", onDraftRestore }),
    { wrapper },
  );

  await act(async () => {
    await result.current.send({ content: "RAW_SECRET_SENTINEL" });
  });
  let failure: unknown;
  await act(async () => {
    try {
      await handlers.onopen?.({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({ error: "Authentication required" }),
      });
    } catch (error) {
      failure = error;
    }
    try {
      handlers.onerror?.(failure);
    } catch {
      // The hook's onerror rethrows to stop fetchEventSource retries.
    }
    handlers.onclose?.();
  });

  expect(failure).toBeDefined();
  await waitFor(() =>
    expect(onDraftRestore).toHaveBeenCalledWith("RAW_SECRET_SENTINEL"),
  );
  const messages = readMessages(client, "w1", "c1");
  expect(JSON.stringify(messages)).not.toContain("RAW_SECRET_SENTINEL");
  expect(messages.some((message) => message.role === "user")).toBe(false);
});

it("restores the draft for a new-chat failure using the chat id from the SSE chat event (WR-10)", async () => {
  type Handlers = {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  };
  let handlers: Handlers = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as Handlers;
  });
  const client = createQueryClient();
  const onDraftRestore = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useSendChatMessage({ workspaceId: "w1", chatId: null, onDraftRestore }),
    { wrapper },
  );

  await act(async () => {
    await result.current.send({ content: "RAW_SECRET_SENTINEL" });
  });
  act(() => {
    handlers.onmessage?.({ event: "chat", data: JSON.stringify({ chatId: "c9" }) });
  });
  act(() => {
    handlers.onmessage?.({ event: "error", data: JSON.stringify({ error: "boom" }) });
    handlers.onclose?.();
  });

  await waitFor(() => expect(onDraftRestore).toHaveBeenCalledWith("RAW_SECRET_SENTINEL"));
  expect(readMessages(client, "w1", "c9")).toEqual([]);
});

it("restores the draft when the stream closes without done or error (WR-17)", async () => {
  type Handlers = {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  };
  let handlers: Handlers = {};
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  fetchEventSource.mockImplementation((_url: string, options: Record<string, unknown>) => {
    handlers = options as Handlers;
    return gate;
  });
  const client = createQueryClient();
  const onDraftRestore = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useSendChatMessage({ workspaceId: "w1", chatId: "c1", onDraftRestore }),
    { wrapper },
  );

  let sending!: Promise<void>;
  act(() => {
    sending = result.current.send({ content: "RAW_SECRET_SENTINEL" });
  });
  act(() => {
    handlers.onmessage?.({ event: "token", data: "Parziale" });
    handlers.onclose?.();
  });

  await waitFor(() =>
    expect(onDraftRestore).toHaveBeenCalledWith("RAW_SECRET_SENTINEL"),
  );
  const messages = readMessages(client, "w1", "c1");
  expect(JSON.stringify(messages)).not.toContain("RAW_SECRET_SENTINEL");
  expect(messages.some((message) => message.role === "user")).toBe(false);
  await act(async () => {
    finish();
    await sending;
  });
});

it("drops the raw optimistic bubble and refetches when unmounted mid-stream (WR-15)", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  fetchEventSource.mockReturnValueOnce(gate);
  const client = createQueryClient();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result, unmount } = renderHook(
    () => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }),
    { wrapper },
  );

  let sending!: Promise<void>;
  act(() => {
    sending = result.current.send({ content: "RAW_SECRET_SENTINEL" });
  });
  expect(
    readMessages(client, "w1", "c1").some(
      (message) => message.role === "user" && message.content === "RAW_SECRET_SENTINEL",
    ),
  ).toBe(true);

  unmount();

  const messages = readMessages(client, "w1", "c1");
  expect(JSON.stringify(messages)).not.toContain("RAW_SECRET_SENTINEL");
  expect(messages.some((message) => message.role === "user")).toBe(false);
  expect(invalidateSpy).toHaveBeenCalledWith({
    queryKey: queryKeys.chats.messages("w1", "c1"),
  });
  invalidateSpy.mockRestore();
  finish();
  await sending;
});

it("leaves user bubbles unchanged when done carries no userMessage (regeneration)", async () => {
  type Handlers = {
    onmessage?: (e: { event: string; data: string }) => void;
    onclose?: () => void;
  };
  let handlers: Handlers = {};
  fetchEventSource.mockImplementation(async (_url: string, options: Record<string, unknown>) => {
    handlers = options as Handlers;
  });
  const client = createQueryClient();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  client.setQueryData(queryKeys.chats.messages("w1", "c1"), {
    pages: [
      {
        items: [
          { id: "u1", role: "user", content: "Domanda", createdAt: "2026-11-03T10:00:00Z" },
          { id: "m1", role: "assistant", content: "Prima risposta", createdAt: "2026-11-03T10:01:00Z" },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [null],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });

  await act(async () => {
    await result.current.send({ content: "Domanda", isRegeneration: true });
  });
  act(() => {
    handlers.onmessage?.({ event: "token", data: "Risposta rigenerata" });
    handlers.onmessage?.({
      event: "done",
      data: JSON.stringify({ chatId: "c1", messageId: "m2" }),
    });
    handlers.onclose?.();
  });

  const users = readMessages(client, "w1", "c1").filter((message) => message.role === "user");
  expect(users).toHaveLength(1);
  expect(users[0]).toMatchObject({ id: "u1", content: "Domanda" });
  // No persisted-user-row signal → the streamed turn is not refreshed away.
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.chats.list("w1") });
  expect(invalidateSpy).not.toHaveBeenCalledWith({
    queryKey: queryKeys.chats.messages("w1", "c1"),
  });
  invalidateSpy.mockRestore();
});

it("seeds the adopted chat with the masked done.userMessage when present", () => {
  const client = createQueryClient();
  const withToken = reduceStreamEvent(createStreamState(null), {
    event: "token",
    data: "Risposta [SECRET_2]",
  });
  const state = reduceStreamEvent(withToken, {
    event: "done",
    data: JSON.stringify({
      chatId: "c9",
      messageId: "m2",
      userMessage: { id: "u9", content: "[SECRET_1]" },
    }),
  });

  seedAdoptedChatMessages(client, "w1", "c9", {
    createdAt: "2026-12-21T10:00:00.000Z",
    attachments: [{ id: "d1", name: "Manuale.pdf" }],
    state,
  });

  const seeded = readMessages(client, "w1", "c9");
  expect(seeded.map((message) => `${message.role}:${message.id}:${message.content}`)).toEqual([
    "user:u9:[SECRET_1]",
    "assistant:m2:Risposta [SECRET_2]",
  ]);
  expect(seeded[0]?.metadata?.attachedDocumentIds).toEqual(["d1"]);
  expect(JSON.stringify(seeded)).not.toContain("RAW_SECRET_SENTINEL");
});

it("ignores a second send while the first one is streaming", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  fetchEventSource.mockReturnValueOnce(gate);
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useSendChatMessage({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });

  let first!: Promise<void>;
  act(() => {
    first = result.current.send({ content: "Uno" });
  });
  await act(async () => {
    await result.current.send({ content: "Due" });
  });

  const messages = readMessages(client, "w1", "c1");
  expect(messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["Uno"]);

  await act(async () => {
    release();
    await first;
  });
});
