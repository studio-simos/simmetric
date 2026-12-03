// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import {
  useApproveSynthesisRun,
  useDeleteSynthesisRun,
  useRejectSynthesisRun,
  useRenameSynthesisRun,
} from "@/queries/use-synthesis";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function lastCall(): [string, RequestInit] {
  return fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
}

describe("synthesis mutations", () => {
  it("approves the selected pages and invalidates the run", async () => {
    fetchMock.mockResolvedValue(ok({}));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.synthesis.detail("r1"), { id: "r1" });
    client.setQueryData(queryKeys.synthesis.list(), []);

    const { result } = renderHook(() => useApproveSynthesisRun(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ runId: "r1", pageSlugs: ["intro"] });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/synthesis/r1/approve");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ pageSlugs: ["intro"] });
    expect(client.getQueryState(queryKeys.synthesis.detail("r1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.synthesis.list())?.isInvalidated).toBe(true);
  });

  it("approves everything with an empty body", async () => {
    fetchMock.mockResolvedValue(ok({}));
    const { wrapper } = setup();
    const { result } = renderHook(() => useApproveSynthesisRun(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ runId: "r1" });
    });

    const [, init] = lastCall();
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("rejects the selected pages", async () => {
    fetchMock.mockResolvedValue(ok({}));
    const { wrapper } = setup();
    const { result } = renderHook(() => useRejectSynthesisRun(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ runId: "r1", pageSlugs: ["intro"] });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/synthesis/r1/reject");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ pageSlugs: ["intro"] });
  });

  it("deletes a run and refreshes the pending count", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.synthesis.pendingCount, { count: 2 });
    const { result } = renderHook(() => useDeleteSynthesisRun(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("r1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/synthesis/r1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.synthesis.pendingCount)?.isInvalidated).toBe(true);
  });

  it("renames a run", async () => {
    fetchMock.mockResolvedValue(ok({}));
    const { wrapper } = setup();
    const { result } = renderHook(() => useRenameSynthesisRun(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ runId: "r1", name: "Nuovo nome" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/synthesis/r1/rename");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Nuovo nome" });
  });
});
