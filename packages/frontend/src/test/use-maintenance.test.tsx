// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { useRunMaintenance } from "@/queries/use-maintenance";

const fetchMock = vi.fn();
function wrapper() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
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

const OK = {
  reindexed: 2,
  skipped: 1,
  errors: [],
  totalDocuments: 3,
  durationSeconds: 1.5,
};

it("reindex chiama /system/reindex-documents con corpo vuoto", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => OK } as Response);
  const { result } = renderHook(() => useRunMaintenance(), { wrapper: wrapper() });

  let value: unknown;
  await act(async () => {
    value = await result.current.mutateAsync("reindex");
  });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/reindex-documents");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({});
  expect(value).toEqual({
    reindexed: 2,
    skipped: 1,
    errorCount: 0,
    totalDocuments: 3,
    durationSeconds: 1.5,
  });
});

it("reembed chiama /system/reembed-documents", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => OK } as Response);
  const { result } = renderHook(() => useRunMaintenance(), { wrapper: wrapper() });

  await act(async () => {
    await result.current.mutateAsync("reembed");
  });

  const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/reembed-documents");
});

it("una risposta illeggibile fa rigettare la mutazione", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  const { result } = renderHook(() => useRunMaintenance(), { wrapper: wrapper() });

  await expect(result.current.mutateAsync("reindex")).rejects.toThrow("maintenance_unreadable");
});

it("un 2xx non JSON è un esito sconosciuto, non un fallimento", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
  } as unknown as Response);
  const { result } = renderHook(() => useRunMaintenance(), { wrapper: wrapper() });

  await expect(result.current.mutateAsync("reindex")).rejects.toThrow("maintenance_unreadable");
});

it("una rete caduta è un esito sconosciuto", async () => {
  fetchMock.mockRejectedValue(new TypeError("network"));
  const { result } = renderHook(() => useRunMaintenance(), { wrapper: wrapper() });

  await expect(result.current.mutateAsync("reindex")).rejects.toThrow("maintenance_unreadable");
});

it("un errore HTTP conserva lo status del server", async () => {
  fetchMock.mockResolvedValue({
    ok: false,
    status: 500,
    statusText: "Internal Server Error",
    json: async () => ({ error: "boom" }),
  } as Response);
  const { result } = renderHook(() => useRunMaintenance(), { wrapper: wrapper() });

  await expect(result.current.mutateAsync("reindex")).rejects.toMatchObject({ status: 500 });
});
