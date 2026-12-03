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
import { useDlpBackfill, useDlpEvalResult, useRunDlpEval } from "@/queries/use-dlp-docs";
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

const NO_RUN = { noRun: true, passed: false };
const BACKFILL = { enqueued: 2, skipped: 1, totalEligible: 3, errors: [] };

it("legge il risultato della valutazione", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => NO_RUN } as Response);
  const { result } = renderHook(() => useDlpEvalResult(), { wrapper: wrapper() });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toEqual(NO_RUN);
  expect(fetchMock.mock.calls[0]?.[0]).toContain("/system/dlp/eval/result");
});

it("disabilitato non legge la valutazione", () => {
  renderHook(() => useDlpEvalResult(false), { wrapper: wrapper() });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("l'esecuzione usa POST e invalida il risultato", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ ...NO_RUN, durationSeconds: 1 }),
  } as Response);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapperWithClient = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useRunDlpEval(), { wrapper: wrapperWithClient });

  await act(async () => {
    await result.current.mutateAsync();
  });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/dlp/eval/run");
  expect(init.method).toBe("POST");
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.dlp.evalResult });
});

it("il backfill usa POST e invalida i workspace", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => BACKFILL } as Response);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapperWithClient = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDlpBackfill(), { wrapper: wrapperWithClient });

  let value: unknown;
  await act(async () => {
    value = await result.current.mutateAsync();
  });

  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/system/dlp/backfill");
  expect(init.method).toBe("POST");
  expect(value).toEqual({ enqueued: 2, skipped: 1, totalEligible: 3, errorCount: 0 });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.workspaces.all });
});

it("una risposta illeggibile fa rigettare la valutazione", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  const { result } = renderHook(() => useRunDlpEval(), { wrapper: wrapper() });

  await expect(result.current.mutateAsync()).rejects.toThrow("dlp_eval_unreadable");
});
