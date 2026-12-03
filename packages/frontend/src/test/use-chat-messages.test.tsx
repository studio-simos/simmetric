// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { createQueryClient } from "@/lib/query-client";
import { readMessages } from "@/lib/chat-messages-cache";
import { queryKeys } from "@/lib/query-keys";
import { useSendChatMessage } from "@/queries/use-chat-messages";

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
