// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeAnalyticsWidgets } from "@/lib/analytics-normalize";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import {
  useAnalyticsModels,
  useAnalyticsSpend,
  useAnalyticsTokens,
  useAnalyticsTopUsers,
} from "@/queries/use-analytics";
import {
  useAnalyticsWidgets,
  useWidgetAnalyticsDaily,
  useWidgetAnalyticsSummary,
  useWidgetAnalyticsTopics,
} from "@/queries/use-widget-analytics";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function wrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

/** An unreadable body must fail now, not after the default retry delay. */
const noRetryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe("hook analytics di sistema", () => {
  it("chiama i tre endpoint di sistema con i parametri giusti", async () => {
    fetchMock.mockResolvedValue(
      ok([{ date: "2026-11-03", promptTokens: 1, completionTokens: 2, totalTokens: 3, count: 1 }]),
    );
    const client = createQueryClient();
    renderHook(() => useAnalyticsTokens(30), { wrapper: wrapper(client) });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/system/analytics/tokens?days=30",
        expect.anything(),
      ),
    );
  });

  it("passa limit e days alla top-users", async () => {
    fetchMock.mockResolvedValue(ok([]));
    renderHook(() => useAnalyticsTopUsers(7, 5), { wrapper: wrapper(createQueryClient()) });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/system/analytics/top-users?days=7&limit=5",
        expect.anything(),
      ),
    );
  });

  it("tratta un corpo illeggibile come errore, non come elenco vuoto", async () => {
    fetchMock.mockResolvedValue(ok({ nope: true }));
    const { result } = renderHook(() => useAnalyticsModels(), {
      wrapper: wrapper(noRetryClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("la spesa legge /spend?days=N con chiave per periodo e staleTime 30s", async () => {
    const payload = {
      days: 30,
      currencies: [],
      buckets: {
        unpriced: 0,
        nullCurrency: 0,
        orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
      },
      defaultOrg: null,
    };
    fetchMock.mockResolvedValue(ok(payload));
    const client = createQueryClient();
    const { result } = renderHook(() => useAnalyticsSpend(30), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/system/analytics/spend?days=30",
      expect.anything(),
    );
    const entry = client.getQueryCache().find({ queryKey: ["analytics", "spend", 30] });
    expect(entry).toBeDefined();
    expect((entry?.options as { staleTime?: number } | undefined)?.staleTime).toBe(30_000);
    expect(result.current.data).toEqual(payload);
  });

  it("una risposta spesa illeggibile è un errore esplicito", async () => {
    fetchMock.mockResolvedValue(ok({ nope: true }));
    const { result } = renderHook(() => useAnalyticsSpend(7), {
      wrapper: wrapper(noRetryClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeInstanceOf(Error);
  });
});

describe("hook analytics dei widget", () => {
  it("i widget passano days e widgetId solo quando presenti", async () => {
    fetchMock.mockResolvedValue(ok([{ id: "w1", name: "Bot" }]));
    renderHook(() => useAnalyticsWidgets(), { wrapper: wrapper(createQueryClient()) });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/widgets/analytics/widgets", expect.anything()),
    );

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(ok([]));
    renderHook(() => useWidgetAnalyticsDaily(90, "w1"), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/widgets/analytics/daily?days=90&widgetId=w1",
        expect.anything(),
      ),
    );
  });

  it("omette widgetId quando non c'è e legge topic e summary", async () => {
    fetchMock.mockResolvedValue(ok([{ topic: "supporto", count: 4 }]));
    renderHook(() => useWidgetAnalyticsTopics(7), { wrapper: wrapper(createQueryClient()) });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/widgets/analytics/topics?days=7",
        expect.anything(),
      ),
    );

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(
      ok({ totalConversations: 3, unansweredRate: 0.2, qualityRate: 0.8 }),
    );
    const { result } = renderHook(() => useWidgetAnalyticsSummary(30), {
      wrapper: wrapper(createQueryClient()),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/widgets/analytics/summary?days=30",
      expect.anything(),
    );
    expect(result.current.data).toEqual({
      totalConversations: 3,
      unansweredRate: 0.2,
      qualityRate: 0.8,
    });
  });

  it("uno summary illeggibile è un errore, non uno zero inventato", async () => {
    fetchMock.mockResolvedValue(ok({ totalConversations: 3 }));
    const { result } = renderHook(() => useWidgetAnalyticsSummary(7), {
      wrapper: wrapper(noRetryClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});

describe("normalizeAnalyticsWidgets", () => {
  it("tiene id e nome, scarta le righe senza id e distingue illeggibile da vuoto", () => {
    expect(
      normalizeAnalyticsWidgets([{ id: "w1", name: "Bot" }, { name: "senza-id" }, { id: "w2" }]),
    ).toEqual([
      { id: "w1", name: "Bot" },
      { id: "w2", name: "" },
    ]);
    expect(normalizeAnalyticsWidgets({ nope: true })).toBeNull();
    expect(normalizeAnalyticsWidgets([])).toEqual([]);
  });
});
