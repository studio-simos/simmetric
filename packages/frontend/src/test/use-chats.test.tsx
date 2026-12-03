// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useChatMessages, useChats, usePinChat } from "@/queries/use-chats";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

function wrapperFor(client: ReturnType<typeof createQueryClient>) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("chat queries", () => {
  it("normalizes the paginated chat list", async () => {
    fetchMock.mockResolvedValue(
      response({ items: [{ id: "c1", name: "A", workspaceId: "w1" }], nextCursor: null }),
    );
    const client = createQueryClient();
    const { result } = renderHook(() => useChats("w1"), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    // Envelope mode is always requested (page size 100): the legacy paramless
    // shape is an unbounded, non-pageable array.
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/w1/chats?limit=100",
      expect.anything(),
    );
  });

  it("normalizes message metadata strings from the cursor envelope", async () => {
    fetchMock.mockResolvedValue(
      response({
        items: [{ id: "m1", role: "assistant", content: "x", metadata: '{"modelUsed":"m"}' }],
        nextCursor: null,
      }),
    );
    const client = createQueryClient();
    const { result } = renderHook(() => useChatMessages("w1", "c1"), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() =>
      expect(result.current.data?.pages[0]?.items[0]?.metadata?.modelUsed).toBe("m"),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces/w1/chats/c1/messages?limit=50",
      expect.anything(),
    );
  });

  it("requests the older page with the nextCursor as `before`", async () => {
    fetchMock
      .mockResolvedValueOnce(
        response({
          items: [{ id: "m2", role: "user", content: "newer", createdAt: "2026-11-03T10:00:00Z" }],
          nextCursor: "cursor-1",
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [{ id: "m1", role: "user", content: "older", createdAt: "2026-11-03T09:00:00Z" }],
          nextCursor: null,
        }),
      );
    const client = createQueryClient();
    const { result } = renderHook(() => useChatMessages("w1", "c1"), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => {
      await result.current.fetchNextPage();
    });

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/workspaces/w1/chats/c1/messages?limit=50&before=cursor-1",
      expect.anything(),
    );
    expect(result.current.hasNextPage).toBe(false);
  });

  it("invalidates the chat list after pinning", async () => {
    const client = createQueryClient();
    client.setQueryData(queryKeys.chats.list("w1"), []);
    fetchMock.mockResolvedValue(response({}));
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => usePinChat(), { wrapper: wrapperFor(client) });

    await result.current.mutateAsync({ workspaceId: "w1", chatId: "c1" });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.chats.list("w1") });
  });

  it("reports mutation failures to the user", async () => {
    fetchMock.mockResolvedValue(
      response({ error: { code: "FORBIDDEN", message: "No" } }, { ok: false, status: 403 }),
    );
    const errorSpy = vi.spyOn(toast, "error");
    const client = createQueryClient();
    const { result } = renderHook(() => usePinChat(), { wrapper: wrapperFor(client) });

    await result.current.mutateAsync({ workspaceId: "w1", chatId: "c1" }).catch(() => undefined);

    expect(errorSpy).toHaveBeenCalled();
  });
});
