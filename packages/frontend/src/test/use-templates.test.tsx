// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import { useCreateTemplate, useDeleteTemplate, useUpdateTemplate } from "@/queries/use-templates";

const fetchMock = vi.fn();
function ok(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}
function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}
function wrapperFor(c: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={c}>{children}</QueryClientProvider>
  );
}
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("crea con POST e invalida il catalogo su successo", async () => {
  fetchMock.mockResolvedValue(ok({}, 201));
  const c = client();
  const invalidate = vi.spyOn(c, "invalidateQueries");
  const { result } = renderHook(() => useCreateTemplate(), { wrapper: wrapperFor(c) });
  await act(async () => {
    await result.current.mutateAsync({
      slug: "legale",
      name: "Legale",
      systemPrompt: "Sei un assistente legale.",
      skills: ["rag_search"],
      persistToDisk: true,
    });
  });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/templates");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({
    slug: "legale",
    name: "Legale",
    systemPrompt: "Sei un assistente legale.",
    skills: ["rag_search"],
    persistToDisk: true,
  });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.templates.all });
});

it("invalida il catalogo anche quando la scrittura fallisce", async () => {
  fetchMock.mockResolvedValue(ok({ error: "boom" }, 500));
  const c = client();
  const invalidate = vi.spyOn(c, "invalidateQueries");
  const { result } = renderHook(() => useCreateTemplate(), { wrapper: wrapperFor(c) });
  await act(async () => {
    await expect(
      result.current.mutateAsync({ slug: "legale", name: "Legale", systemPrompt: "p" }),
    ).rejects.toThrow();
  });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.templates.all });
});

it("aggiorna con PUT e manda null per i campi svuotati", async () => {
  fetchMock.mockResolvedValue(ok({}));
  const c = client();
  const { result } = renderHook(() => useUpdateTemplate(), { wrapper: wrapperFor(c) });
  await act(async () => {
    await result.current.mutateAsync({
      id: "t3",
      data: {
        name: "Zeta",
        description: null,
        icon: null,
        systemPrompt: "p",
        skills: [],
        embeddingModel: null,
      },
    });
  });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/templates/t3");
  expect(init.method).toBe("PUT");
  expect(JSON.parse(String(init.body))).toEqual({
    name: "Zeta",
    description: null,
    icon: null,
    systemPrompt: "p",
    skills: [],
    embeddingModel: null,
  });
});

it("elimina con DELETE e invalida il catalogo", async () => {
  fetchMock.mockResolvedValue(ok({ message: "Template deleted" }));
  const c = client();
  const invalidate = vi.spyOn(c, "invalidateQueries");
  const { result } = renderHook(() => useDeleteTemplate(), { wrapper: wrapperFor(c) });
  await act(async () => {
    await result.current.mutateAsync({ id: "t3" });
  });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toContain("/templates/t3");
  expect(init.method).toBe("DELETE");
  expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.templates.all });
});
