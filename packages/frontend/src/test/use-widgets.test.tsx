// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { useWidgets } from "@/queries/use-widgets";

const fetchMock = vi.fn();
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("legge la lista dei widget", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => [
      {
        id: "w1",
        name: "Supporto",
        isActive: true,
        position: "bottom-right",
        primaryColor: null,
        logoUrl: null,
        botName: null,
      },
    ],
  } as Response);
  const { result } = renderHook(() => useWidgets(true), { wrapper: wrapper() });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(fetchMock.mock.calls[0]?.[0]).toContain("/widgets");
  expect(result.current.data?.widgets).toHaveLength(1);
});

it("disabilitato non chiama il server", () => {
  renderHook(() => useWidgets(false), { wrapper: wrapper() });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("una risposta illeggibile non diventa una lista vuota", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  const { result } = renderHook(() => useWidgets(true), { wrapper: wrapper() });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toBeNull();
});
