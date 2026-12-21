// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, setToken } from "@/lib/auth-token";
import { useAvailableModels } from "@/queries/use-available-models";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

describe("useAvailableModels", () => {
  it("carica i modelli disponibili da /providers/models/available", async () => {
    setToken("jwt");
    fetchMock.mockResolvedValueOnce(
      ok([
        {
          id: "p1",
          name: "Anthropic",
          type: "anthropic",
          models: [{ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet" }],
        },
      ]),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useAvailableModels(), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/providers/models/available");
    expect(result.current.data?.[0]?.providerName).toBe("Anthropic");
    expect(result.current.data?.[0]?.name).toBe("claude-sonnet-5");
  });

  it("non interroga il server senza token", async () => {
    clearToken();
    const { wrapper } = setup();
    const { result } = renderHook(() => useAvailableModels(), { wrapper });

    await vi.waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dopo un caricamento riuscito un refetch fallito mantiene i dati in cache", async () => {
    setToken("jwt");
    fetchMock.mockResolvedValueOnce(
      ok([
        {
          id: "p1",
          name: "Anthropic",
          type: "anthropic",
          models: [{ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet" }],
        },
      ]),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useAvailableModels(), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    const cached = result.current.data;

    // TanStack Query v5 sets status=error on a failed background refetch while
    // keeping the previous data — the data-aware gates rely on this.
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: async () => ({ error: "Internal server error" }),
    } as Response);
    await result.current.refetch();

    await vi.waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toEqual(cached);
  });
});
