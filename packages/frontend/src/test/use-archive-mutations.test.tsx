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
  useCreateArchive,
  useCreatePage,
  useDeleteArchive,
  useDeletePage,
  useUpdateArchive,
  useUpdatePage,
} from "@/queries/use-archives";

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

function lastCall(): [string, RequestInit] {
  const call = fetchMock.mock.calls.at(-1);
  return call as unknown as [string, RequestInit];
}

describe("archive mutations", () => {
  it("creates an archive and invalidates the list", async () => {
    fetchMock.mockResolvedValue(ok({ id: "a1", name: "Nuovo" }, 201));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.all, []);
    const { result } = renderHook(() => useCreateArchive(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "Nuovo", description: "d" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Nuovo", description: "d" });
    expect(client.getQueryState(queryKeys.archives.all)?.isInvalidated).toBe(true);
  });

  it("renames an archive and invalidates its detail", async () => {
    fetchMock.mockResolvedValue(ok({ id: "a1", name: "Rinominato" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.detail("a1"), { id: "a1", name: "Vecchio" });
    const { result } = renderHook(() => useUpdateArchive(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "a1", name: "Rinominato" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1");
    expect(init.method).toBe("PUT");
    expect(client.getQueryState(queryKeys.archives.detail("a1"))?.isInvalidated).toBe(true);
  });

  it("deletes an archive and drops its cached detail", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.detail("a1"), { id: "a1" });
    const { result } = renderHook(() => useDeleteArchive(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("a1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.archives.detail("a1"))).toBeUndefined();
  });

  it("creates a page and invalidates pages, detail and list", async () => {
    fetchMock.mockResolvedValue(ok({ id: "p1", slug: "intro" }, 201));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.pages("a1"), []);
    client.setQueryData(queryKeys.archives.detail("a1"), { id: "a1" });
    client.setQueryData(queryKeys.archives.all, []);
    const { result } = renderHook(() => useCreatePage(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        archiveId: "a1",
        title: "Intro",
        content: "# Ciao",
        category: "concepts",
      });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/pages");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      title: "Intro",
      content: "# Ciao",
      category: "concepts",
    });
    expect(client.getQueryState(queryKeys.archives.pages("a1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.archives.detail("a1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.archives.all)?.isInvalidated).toBe(true);
  });

  it("saves a page body without resending the whole page", async () => {
    fetchMock.mockResolvedValue(ok({ id: "p1", slug: "intro" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.page("a1", "intro"), { id: "p1" });
    const { result } = renderHook(() => useUpdatePage(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ archiveId: "a1", slug: "intro", body: "# Nuovo" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/pages/intro");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ body: "# Nuovo" });
    expect(client.getQueryState(queryKeys.archives.page("a1", "intro"))?.isInvalidated).toBe(true);
  });

  it("deletes a page and invalidates the list it came from", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.archives.pages("a1"), []);
    const { result } = renderHook(() => useDeletePage(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ archiveId: "a1", slug: "intro" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/archives/a1/pages/intro");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.archives.pages("a1"))?.isInvalidated).toBe(true);
  });
});
