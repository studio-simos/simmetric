// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import { useChatTokens, useTodayTokens } from "@/queries/use-chat-tokens";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("chat token hooks", () => {
  it("legge i token di oggi dall'endpoint del workspace", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ totalInput: 1, totalOutput: 2, total: 3, since: "2026-11-08T00:00:00.000Z" }),
    );
    const { result } = renderHook(() => useTodayTokens("w1", true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/workspaces/w1/tokens/today");
    expect(result.current.data).toMatchObject({ totalInput: 1, totalOutput: 2, total: 3 });
  });

  it("legge i token della conversazione", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ totalInput: 5, totalOutput: 7, total: 12, perMessage: [] }),
    );
    const { result } = renderHook(() => useChatTokens("w1", "c1", true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/workspaces/w1/chats/c1/tokens");
    expect(result.current.data?.total).toBe(12);
  });

  it("non legge nulla a Console chiusa", () => {
    const { wrapper } = setup();
    renderHook(() => useTodayTokens("w1", false), { wrapper });
    renderHook(() => useChatTokens("w1", "c1", false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("non legge la conversazione senza una chat aperta", () => {
    const { wrapper } = setup();
    renderHook(() => useChatTokens("w1", null, true), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("un corpo senza i totali è illeggibile, non zero", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ totalInput: 1, totalOutput: 2 }));
    const { result } = renderHook(() => useTodayTokens("w1", true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });

  it("un giorno a zero resta un risultato leggibile", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ totalInput: 0, totalOutput: 0, total: 0, perMessage: [] }),
    );
    const { result } = renderHook(() => useChatTokens("w1", "c1", true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).not.toBeNull();
    expect(result.current.data?.total).toBe(0);
    expect(result.current.data?.perMessage).toEqual([]);
  });

  it("le chiavi di oggi e della chat hanno il prefisso del workspace", () => {
    const workspace = queryKeys.chatTokens.workspace("w1");
    expect(queryKeys.chatTokens.today("w1")).toEqual(expect.arrayContaining([...workspace]));
    expect(queryKeys.chatTokens.chat("w1", "c1")).toEqual(
      expect.arrayContaining([...workspace]),
    );
  });
});
