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
  forgetApiKeyCreations,
  useApiKeys,
  useCreateApiKey,
  useRevokeApiKey,
} from "@/queries/use-api-keys";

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
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("useApiKeys", () => {
  it("legge le proprie chiavi", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok([{ id: "k1", name: "n", prefix: "sk_ab", createdAt: "2026-11-01T10:00:00.000Z" }]),
    );
    const { result } = renderHook(() => useApiKeys(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/api-keys");
    expect(result.current.data?.[0]?.prefix).toBe("sk_ab");
  });

  it("non legge senza sessione", () => {
    const { wrapper } = setup();
    renderHook(() => useApiKeys(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useCreateApiKey", () => {
  it("crea una chiave senza scadenza quando non è indicata", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ id: "k1", name: "n", key: "sk_segreta", expiresAt: null }, 201),
    );
    const { result } = renderHook(() => useCreateApiKey(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ name: "n" });
    });

    expect(JSON.parse(String(calls()[0]?.[1].body))).toEqual({ name: "n" });
    expect(outcome).toMatchObject({ id: "k1", key: "sk_segreta" });
  });

  it("crea una chiave con scadenza quando è indicata", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "k1", name: "n", key: "sk" }, 201));
    const { result } = renderHook(() => useCreateApiKey(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "n", expiresInDays: 30 });
    });

    expect(JSON.parse(String(calls()[0]?.[1].body))).toEqual({ name: "n", expiresInDays: 30 });
  });

  it("una risposta senza chiave non è una creazione riuscita", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "k1", name: "n" }, 201));
    const { result } = renderHook(() => useCreateApiKey(), { wrapper });

    await expect(
      act(async () => {
        await result.current.mutateAsync({ name: "n" });
      }),
    ).rejects.toThrow("api_key_create_unreadable");
  });

  it("la creazione si può dimenticare: la chiave non resta in cache", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ id: "k1", name: "n", key: "sk_segreta", expiresAt: null }, 201),
    );
    const { result } = renderHook(() => useCreateApiKey(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "n" });
    });
    act(() => {
      result.current.reset();
      forgetApiKeyCreations(client);
    });

    const cached = client
      .getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state))
      .join(" ");
    expect(cached).not.toContain("sk_segreta");
  });
});

describe("useRevokeApiKey", () => {
  it("revoca con una DELETE e invalida l'elenco", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.apiKeys.list, []);
    fetchMock.mockResolvedValueOnce(ok({ message: "API key revoked" }));
    const { result } = renderHook(() => useRevokeApiKey(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("k1");
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/api-keys/k1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.apiKeys.list)?.isInvalidated).toBe(true);
  });
});
