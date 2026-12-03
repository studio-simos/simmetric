// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import {
  forgetProviderKeySave,
  useSetProviderKey,
  useVerifyProviderKey,
} from "@/queries/use-provider-keys";

const fetchMock = vi.fn();

function ok(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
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

describe("useSetProviderKey", () => {
  it("manda la chiave ripulita degli spazi al provider indicato", async () => {
    fetchMock.mockResolvedValue(ok({ providerId: "p1", maskedKey: "sk-1****7890", saved: true }));
    const queryClient = client();
    const { result } = renderHook(() => useSetProviderKey(), {
      wrapper: wrapperFor(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({ providerId: "p1", apiKey: "  sk-1234567890  " });
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/me/provider-keys/p1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ apiKey: "sk-1234567890" });
  });

  it("dopo il salvataggio la chiave non resta né in cache né sull'osservatore", async () => {
    fetchMock.mockResolvedValue(ok({ providerId: "p1", maskedKey: "sk-1****7890", saved: true }));
    const queryClient = client();
    const { result } = renderHook(() => useSetProviderKey(), {
      wrapper: wrapperFor(queryClient),
    });

    await act(async () => {
      await result.current.mutateAsync({ providerId: "p1", apiKey: "sk-SUPERSECRET" });
    });

    // `remove()` toglie la voce dalla cache; `reset()` stacca l'osservatore, che
    // altrimenti continua a esporre `variables` — cioè la chiave in chiaro. Non
    // ci si affida al fatto che `gcTime: 0` raccolga presto: quel momento non è
    // garantito.
    await act(async () => {
      forgetProviderKeySave(result.current, queryClient);
    });

    await waitFor(() => expect(result.current.variables).toBeUndefined());
    await waitFor(() =>
      expect(
        queryClient.getMutationCache().findAll({ mutationKey: queryKeys.me.providerKeys.save }),
      ).toHaveLength(0),
    );
  });

  it("non sfratta la scrittura di un'altra riga ancora in volo", async () => {
    let release: (() => void) | undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(ok({ providerId: "p2", maskedKey: "sk-2****2222", saved: true }));
        }),
    );
    const queryClient = client();
    const pending = renderHook(() => useSetProviderKey(), { wrapper: wrapperFor(queryClient) });

    let running: Promise<unknown> | undefined;
    act(() => {
      running = pending.result.current.mutateAsync({ providerId: "p2", apiKey: "sk-22222222" });
    });
    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .findAll({ mutationKey: queryKeys.me.providerKeys.save, exact: true })
          .some((mutation) => mutation.state.status === "pending"),
      ).toBe(true),
    );

    await act(async () => {
      forgetProviderKeySave(pending.result.current, queryClient);
    });

    expect(
      queryClient.getMutationCache().findAll({ mutationKey: queryKeys.me.providerKeys.save }),
    ).toHaveLength(1);

    await act(async () => {
      release?.();
      await running;
    });
  });

  it("invalida la lista anche quando la scrittura fallisce", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: "Provider not found" }),
    } as Response);
    const queryClient = client();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useSetProviderKey(), {
      wrapper: wrapperFor(queryClient),
    });

    await act(async () => {
      await result.current
        .mutateAsync({ providerId: "p1", apiKey: "sk-1234567890" })
        .catch(() => {});
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.me.providerKeys.list });
  });
});

describe("useVerifyProviderKey", () => {
  it("legge il 400 della sonda come esito, non come errore di rete", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ verified: false, error: "auth" }),
    } as Response);
    const queryClient = client();
    const { result } = renderHook(() => useVerifyProviderKey(), {
      wrapper: wrapperFor(queryClient),
    });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ providerId: "p1" });
    });

    expect(outcome).toEqual({ verified: false, reason: "auth" });
  });
});
