// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useRegenerateLast } from "@/queries/use-chat-mutations";

const { fetchEventSource } = vi.hoisted(() => ({ fetchEventSource: vi.fn() }));
vi.mock("@microsoft/fetch-event-source", () => ({ fetchEventSource }));

/** The production cache shape: one page, oldest→newest, no older history. */
function messagesPage(items: unknown[]) {
  return { pages: [{ items, nextCursor: null }], pageParams: [null] };
}

beforeEach(() => {
  fetchEventSource.mockReset();
  fetchEventSource.mockResolvedValue(undefined);
});

it("deletes the last assistant and resends the last user as a regeneration", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as Response);
  vi.stubGlobal("fetch", fetchMock);
  const client = createQueryClient();
  client.setQueryData(queryKeys.chats.messages("w1", "c1"), messagesPage([
    { id: "u1", role: "user", content: "Domanda", createdAt: "2026-11-03T10:00:00Z" },
    { id: "a1", role: "assistant", content: "Vecchia", createdAt: "2026-11-03T10:01:00Z" },
  ]));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useRegenerateLast({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await result.current.regenerate();
  });
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/workspaces/w1/chats/c1/messages/a1",
    expect.objectContaining({ method: "DELETE" }),
  );
  const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
  expect(JSON.parse(options.body)).toMatchObject({ message: "Domanda", isRegeneration: true });
  vi.unstubAllGlobals();
});

it("skips the delete for an answer that never got a server id", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as Response);
  vi.stubGlobal("fetch", fetchMock);
  const client = createQueryClient();
  client.setQueryData(queryKeys.chats.messages("w1", "c1"), messagesPage([
    { id: "u1", role: "user", content: "Domanda", createdAt: "2026-11-03T10:00:00Z" },
    {
      id: "temp-assistant-7",
      role: "assistant",
      content: "Parziale",
      status: "stopped",
      createdAt: "2026-11-03T10:01:00Z",
    },
  ]));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useRegenerateLast({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await result.current.regenerate();
  });
  expect(fetchMock).not.toHaveBeenCalled();
  const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
  expect(JSON.parse(options.body)).toMatchObject({ message: "Domanda", isRegeneration: true });
  vi.unstubAllGlobals();
});

it("resends even when deleting the old answer fails", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: false,
    status: 404,
    statusText: "Not Found",
    json: async () => ({ error: "Message not found" }),
  } as Response);
  vi.stubGlobal("fetch", fetchMock);
  const client = createQueryClient();
  client.setQueryData(queryKeys.chats.messages("w1", "c1"), messagesPage([
    { id: "u1", role: "user", content: "Domanda", createdAt: "2026-11-03T10:00:00Z" },
    { id: "a1", role: "assistant", content: "Vecchia", createdAt: "2026-11-03T10:01:00Z" },
  ]));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useRegenerateLast({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await expect(result.current.regenerate()).resolves.toBeUndefined();
  });
  const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
  expect(JSON.parse(options.body)).toMatchObject({ message: "Domanda", isRegeneration: true });
  vi.unstubAllGlobals();
});

it("does not delete the answer of a previous turn when the last turn has none", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as Response);
  vi.stubGlobal("fetch", fetchMock);
  const client = createQueryClient();
  client.setQueryData(queryKeys.chats.messages("w1", "c1"), messagesPage([
    { id: "u1", role: "user", content: "Prima", createdAt: "2026-11-03T10:00:00Z" },
    { id: "a1", role: "assistant", content: "Risposta", createdAt: "2026-11-03T10:01:00Z" },
    { id: "u2", role: "user", content: "Seconda", createdAt: "2026-11-03T10:02:00Z" },
  ]));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useRegenerateLast({ workspaceId: "w1", chatId: "c1" }), {
    wrapper,
  });
  await act(async () => {
    await result.current.regenerate();
  });
  expect(fetchMock).not.toHaveBeenCalled();
  const options = fetchEventSource.mock.calls[0]?.[1] as RequestInit & { body: string };
  expect(JSON.parse(options.body)).toMatchObject({ message: "Seconda", isRegeneration: true });
  vi.unstubAllGlobals();
});
