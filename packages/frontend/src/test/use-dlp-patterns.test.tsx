// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import {
  useCreateDlpPattern,
  useDeleteDlpPattern,
  useDlpPatterns,
  useUpdateDlpPattern,
} from "@/queries/use-dlp-patterns";

vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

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

const ROW = {
  id: "p1",
  name: "iban_it",
  displayName: "IBAN",
  pattern: "IT",
  patternFlags: "gu",
  replacement: "[REDACTED]",
  isEnabled: true,
  isBuiltIn: false,
};

it("legge la lista dei pattern", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ patterns: [ROW] }),
  } as Response);
  const { result } = renderHook(() => useDlpPatterns(), { wrapper: wrapper() });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.patterns).toHaveLength(1);
  expect(fetchMock.mock.calls[0]?.[0]).toContain("/system/dlp/patterns");
});

it("disabilitato non legge i pattern", () => {
  renderHook(() => useDlpPatterns(false), { wrapper: wrapper() });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("crea con POST e invalida la lista", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 201,
    json: async () => ({ pattern: ROW }),
  } as Response);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapperWithClient = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useCreateDlpPattern(), { wrapper: wrapperWithClient });

  let value: unknown;
  await act(async () => {
    value = await result.current.mutateAsync({
      name: "iban_it",
      displayName: "IBAN",
      pattern: "IT",
    });
  });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/dlp/patterns");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({
    name: "iban_it",
    displayName: "IBAN",
    pattern: "IT",
  });
  expect((value as { id: string }).id).toBe("p1");
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.dlp.patterns });
});

it("una risposta di creazione senza pattern è illeggibile", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({}) } as Response);
  const { result } = renderHook(() => useCreateDlpPattern(), { wrapper: wrapper() });

  await expect(
    result.current.mutateAsync({ name: "x", displayName: "X", pattern: "x" }),
  ).rejects.toThrow("dlp_pattern_unreadable");
});

it("modifica con PUT e invalida", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ pattern: ROW }),
  } as Response);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapperWithClient = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useUpdateDlpPattern(), { wrapper: wrapperWithClient });

  await act(async () => {
    await result.current.mutateAsync({ id: "p1", data: { isEnabled: false } });
  });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/dlp/patterns/p1");
  expect(init.method).toBe("PUT");
  expect(JSON.parse(String(init.body))).toEqual({ isEnabled: false });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.dlp.patterns });
});

it("elimina con DELETE e tollera un corpo vuoto su 2xx", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("empty body");
    },
  } as unknown as Response);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapperWithClient = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDeleteDlpPattern(), { wrapper: wrapperWithClient });

  await act(async () => {
    await result.current.mutateAsync("p1");
  });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/dlp/patterns/p1");
  expect(init.method).toBe("DELETE");
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.dlp.patterns });
});
