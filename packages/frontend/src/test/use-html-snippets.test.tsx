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
  useCreateHtmlSnippet,
  useDeleteHtmlSnippet,
  useUpdateHtmlSnippet,
} from "@/queries/use-html-snippets";

const fetchMock = vi.fn();

function ok(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapperFor(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("useCreateHtmlSnippet", () => {
  it("manda nome ripulito e html, e restituisce la riga conservata", async () => {
    fetchMock.mockResolvedValue(ok({ id: "s1", name: "Contatti", html: "<p>sanificato</p>" }, 201));
    const queryClient = client();
    const { result } = renderHook(() => useCreateHtmlSnippet(), {
      wrapper: wrapperFor(queryClient),
    });

    let created: unknown;
    await act(async () => {
      created = await result.current.mutateAsync({
        name: "  Contatti  ",
        html: "<script src='http://x'>x</script>",
      });
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/html-snippets");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Contatti",
      html: "<script src='http://x'>x</script>",
    });
    expect(created).toEqual({
      id: "s1",
      name: "Contatti",
      html: "<p>sanificato</p>",
      createdAt: null,
      updatedAt: null,
    });
  });
});

describe("useUpdateHtmlSnippet", () => {
  it("manda solo i campi presenti: non riscrive ciò che non si è toccato", async () => {
    fetchMock.mockResolvedValue(ok({ id: "s1", name: "Nuovo", html: "<p>x</p>" }));
    const queryClient = client();
    const { result } = renderHook(() => useUpdateHtmlSnippet(), {
      wrapper: wrapperFor(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({ id: "s1", name: "Nuovo" });
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/html-snippets/s1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Nuovo" });
  });
});

describe("useDeleteHtmlSnippet", () => {
  it("colpisce l'id indicato", async () => {
    fetchMock.mockResolvedValue(ok({ ok: true }));
    const queryClient = client();
    const { result } = renderHook(() => useDeleteHtmlSnippet(), {
      wrapper: wrapperFor(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({ id: "s1" });
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/html-snippets/s1");
    expect(init.method).toBe("DELETE");
  });
});

describe("invalidazione", () => {
  it("la lista si invalida anche quando la scrittura fallisce", async () => {
    fetchMock.mockResolvedValue(ok({ error: "Snippet not found" }, 404));
    const queryClient = client();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useUpdateHtmlSnippet(), {
      wrapper: wrapperFor(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({ id: "s1", name: "x" }).catch(() => {});
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.htmlSnippets.list });
  });
});
