// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import {
  useSynthesisPendingCount,
  useSynthesisRun,
  useSynthesisRuns,
} from "@/queries/use-synthesis";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const run = {
  id: "r1",
  archiveId: "a1",
  name: "Prima",
  status: "COMPLETED",
  createdAt: "2026-11-03T10:00:00Z",
  archive: { slug: "manuale", name: "Manuale" },
};

describe("synthesis queries", () => {
  it("loads and normalizes the run list, optionally by archive", async () => {
    fetchMock.mockResolvedValue(ok([run]));
    const { result } = renderHook(() => useSynthesisRuns("a1"), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.id).toBe("r1"));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/synthesis/status?archiveId=a1");
    expect(result.current.data?.[0]?.archiveName).toBe("Manuale");
  });

  it("asks for every run when no archive is given", async () => {
    fetchMock.mockResolvedValue(ok([run]));
    const { result } = renderHook(() => useSynthesisRuns(), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/synthesis/status");
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain("archiveId");
  });

  it("loads one run and the pending count", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/synthesis/pending/count")) return Promise.resolve(ok({ count: 2 }));
      return Promise.resolve(ok(run));
    });

    const detail = renderHook(() => useSynthesisRun("r1"), { wrapper });
    await waitFor(() => expect(detail.result.current.data?.id).toBe("r1"));

    const count = renderHook(() => useSynthesisPendingCount(), { wrapper });
    await waitFor(() => expect(count.result.current.data?.count).toBe(2));
  });

  it("stays idle without a token", () => {
    localStorage.removeItem("token");
    const { result } = renderHook(() => useSynthesisRuns(), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
  });
});
