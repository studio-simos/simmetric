// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { useArchive, useArchivePages, useArchives } from "@/queries/use-archives";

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

describe("archive queries", () => {
  it("normalizes the archive list", async () => {
    fetchMock.mockResolvedValue(ok([{ id: "a1", name: "Manuale", slug: "manuale" }]));
    const { result } = renderHook(() => useArchives(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0]?.name).toBe("Manuale");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/archives");
  });

  it("stays idle without a token", () => {
    localStorage.removeItem("token");
    const { result } = renderHook(() => useArchives(), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
  });

  it("loads one archive and its pages", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/archives/a1")) return Promise.resolve(ok({ id: "a1", name: "Manuale" }));
      return Promise.resolve(ok([{ id: "p1", slug: "intro", title: "Intro", bodyText: "" }]));
    });
    const { result } = renderHook(() => useArchive("a1"), { wrapper });
    await waitFor(() => expect(result.current.data?.id).toBe("a1"));

    const pages = renderHook(() => useArchivePages("a1"), { wrapper });
    await waitFor(() => expect(pages.result.current.data?.[0]?.slug).toBe("intro"));
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain("/archives/a1/pages");
  });
});
