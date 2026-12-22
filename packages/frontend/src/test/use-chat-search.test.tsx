// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useChatSearch } from "@/queries/use-chat-search";

const response = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

function result(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chatId: "c1",
    chatTitle: "Chat",
    messageId: "m1",
    role: "user",
    snippet: "found",
    createdAt: "2026-12-01T10:00:00.000Z",
    match: "content",
    ...overrides,
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
});

function wrapperFor(client: ReturnType<typeof createQueryClient>) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("useChatSearch", () => {
  it("is disabled when the workspace is null", () => {
    renderHook(() => useChatSearch(null, "hello"), {
      wrapper: wrapperFor(createQueryClient()),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is disabled when the trimmed query is shorter than two characters", () => {
    const wrapper = wrapperFor(createQueryClient());
    renderHook(() => useChatSearch("w1", ""), { wrapper });
    renderHook(() => useChatSearch("w1", "a"), { wrapper });
    renderHook(() => useChatSearch("w1", " a "), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is disabled without a token", () => {
    clearToken();
    renderHook(() => useChatSearch("w1", "hello"), {
      wrapper: wrapperFor(createQueryClient()),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is enabled at trimmed length >= 2 and calls the search endpoint", async () => {
    fetchMock.mockResolvedValue(response({ results: [result()] }));
    const client = createQueryClient();
    const { result: hook } = renderHook(() => useChatSearch("w1", "  hello  "), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(hook.current.isSuccess).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/workspaces/w1/chats/search?q=++hello++&limit=20",
    );
  });

  it("builds the URL with q and limit=20", async () => {
    fetchMock.mockResolvedValue(response({ results: [result()] }));
    const { result: hook } = renderHook(() => useChatSearch("w1", "hello"), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(hook.current.isSuccess).toBe(true));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/workspaces/w1/chats/search?q=hello&limit=20");
  });

  it("keys the cache on both workspace and query", async () => {
    fetchMock.mockResolvedValue(response({ results: [result()] }));
    const client = createQueryClient();
    const { result: hook } = renderHook(() => useChatSearch("w1", "hello"), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(hook.current.isSuccess).toBe(true));
    expect(queryKeys.chats.search("w1", "hello")).toEqual(["chats", "search", "w1", "hello"]);
    const keys = client.getQueryCache().getAll().map((entry) => entry.queryKey);
    expect(keys).toContainEqual(["chats", "search", "w1", "hello"]);
    expect(queryKeys.chats.search("w2", "hello")).not.toEqual(
      queryKeys.chats.search("w1", "hello"),
    );
    expect(queryKeys.chats.search("w1", "other")).not.toEqual(
      queryKeys.chats.search("w1", "hello"),
    );
  });

  it("normalizes the raw payload", async () => {
    fetchMock.mockResolvedValue(
      response({
        results: [
          result({ chatId: "c1" }),
          result({ chatId: "c2", match: "bogus" }),
          result({ chatId: "c3", match: "title", role: "unknown", messageId: null, snippet: null }),
        ],
      }),
    );
    const { result: hook } = renderHook(() => useChatSearch("w1", "hello"), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(hook.current.isSuccess).toBe(true));
    expect(hook.current.data).toHaveLength(2);
    expect(hook.current.data?.[1]).toMatchObject({
      chatId: "c3",
      match: "title",
      role: null,
      messageId: null,
      snippet: null,
    });
  });

  it("does not carry stale data across query changes (no placeholderData)", async () => {
    let resolveSecond!: (value: Response) => void;
    const second = new Promise<Response>((resolve) => {
      resolveSecond = resolve;
    });
    fetchMock
      .mockResolvedValueOnce(response({ results: [result({ chatId: "c1" })] }))
      .mockReturnValueOnce(second);

    const client = createQueryClient();
    const { result: hook, rerender } = renderHook(
      ({ query }: { query: string }) => useChatSearch("w1", query),
      { wrapper: wrapperFor(client), initialProps: { query: "first" } },
    );

    await waitFor(() => expect(hook.current.data?.[0]?.chatId).toBe("c1"));

    rerender({ query: "second" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(hook.current.data).toBeUndefined();
    expect(hook.current.isPending).toBe(true);

    resolveSecond(response({ results: [result({ chatId: "c2" })] }));
    await waitFor(() => expect(hook.current.data?.[0]?.chatId).toBe("c2"));
  });
});
