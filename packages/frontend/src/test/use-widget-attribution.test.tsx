// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import { useLicenseFeature } from "@/queries/use-license-feature";
import { useUpdateWidgetAttribution, useWidgetUserSearch } from "@/queries/use-widget-attribution";

const fetchMock = vi.fn();

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}
function wrapperFor(client: QueryClient) {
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

it("legge il flag di licenza come booleano o sconosciuto", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ tier: "enterprise", features: { widget_enabled: true } }),
  } as Response);
  const { result } = renderHook(() => useLicenseFeature("widget_enabled", true), {
    wrapper: wrapperFor(makeClient()),
  });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toBe(true);
  expect(fetchMock.mock.calls[0]?.[0]).toContain("/license/info");
});

it("un flag assente resta sconosciuto", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  const { result } = renderHook(() => useLicenseFeature("widget_enabled", true), {
    wrapper: wrapperFor(makeClient()),
  });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toBeNull();
});

it("cerca gli utenti con la query, e senza query chiede i primi venti", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => [{ id: "u1", username: "anna" }],
  } as Response);
  const client = makeClient();
  const { result, rerender } = renderHook(
    ({ query }: { query: string }) => useWidgetUserSearch(query, true),
    { wrapper: wrapperFor(client), initialProps: { query: "an" } },
  );

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(fetchMock.mock.calls[0]?.[0]).toContain("/widgets/owner-user-search?q=an");

  rerender({ query: "" });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const urls = fetchMock.mock.calls.map(([url]) => String(url));
  expect(urls.some((url) => url.endsWith("/widgets/owner-user-search"))).toBe(true);
});

it("disabilitata non chiama il server", () => {
  renderHook(() => useWidgetUserSearch("an", false), { wrapper: wrapperFor(makeClient()) });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("un carattere solo non è una ricerca", () => {
  renderHook(() => useWidgetUserSearch("a", true), { wrapper: wrapperFor(makeClient()) });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("il salvataggio conferma solo se il server rilegge l'id inviato", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ id: "w1", costAttributionUserId: "u9" }),
  } as Response);
  const client = makeClient();
  client.setQueryData(queryKeys.widgets.list, { widgets: [], skipped: 0 });
  const { result } = renderHook(() => useUpdateWidgetAttribution(), {
    wrapper: wrapperFor(client),
  });

  const outcome = await result.current.mutateAsync({ id: "w1", userId: "u9" });

  expect(outcome).toEqual({ confirmed: true });
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(String(url)).toContain("/widgets/w1");
  expect((init as RequestInit).method).toBe("PUT");
  expect(JSON.parse(String((init as RequestInit).body))).toEqual({ costAttributionUserId: "u9" });
  expect(client.getQueryState(queryKeys.widgets.list)?.isInvalidated).toBe(true);
});

it("una risposta che non conferma non è un successo, e la lista viene riletta", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ id: "w1", costAttributionUserId: null }),
  } as Response);
  const client = makeClient();
  client.setQueryData(queryKeys.widgets.list, { widgets: [], skipped: 0 });
  const { result } = renderHook(() => useUpdateWidgetAttribution(), {
    wrapper: wrapperFor(client),
  });

  await expect(result.current.mutateAsync({ id: "w1", userId: "u9" })).resolves.toEqual({
    confirmed: false,
  });
  expect(client.getQueryState(queryKeys.widgets.list)?.isInvalidated).toBe(true);
});

it("una risposta illeggibile è un esito sconosciuto", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => "ok" } as Response);
  const { result } = renderHook(() => useUpdateWidgetAttribution(), {
    wrapper: wrapperFor(makeClient()),
  });

  await expect(result.current.mutateAsync({ id: "w1", userId: null })).resolves.toEqual({
    confirmed: false,
  });
});

it("un 2xx il cui corpo non si può parsare è sconosciuto, non un errore", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("empty body");
    },
  } as unknown as Response);
  const { result } = renderHook(() => useUpdateWidgetAttribution(), {
    wrapper: wrapperFor(makeClient()),
  });

  await expect(result.current.mutateAsync({ id: "w1", userId: "u9" })).resolves.toEqual({
    confirmed: false,
  });
});
