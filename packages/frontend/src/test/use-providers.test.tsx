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
  useCreateProvider,
  useDeleteModel,
  useDeleteProvider,
  useProviders,
  useRefreshModels,
  useSetDefaultModel,
  useSetDefaultProvider,
  useUpdateModel,
  useUpdateProvider,
} from "@/queries/use-providers";
import * as providerQueries from "@/queries/use-providers";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const provider = {
  id: "p1",
  name: "Anthropic",
  type: "anthropic",
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-a****wxyz",
  isEnabled: true,
  isDefault: false,
  models: [{ id: "m1", name: "claude-sonnet-5" }],
};

function setup(seed = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  if (seed) client.setQueryData(queryKeys.providers.all, []);
  return { client, wrapper };
}

function lastCall(): [string, RequestInit] {
  return fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
}

describe("useProviders", () => {
  it("carica la lista da /providers", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok([provider]));
    const { result } = renderHook(() => useProviders(), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(lastCall()[0]).toBe("/api/providers");
    expect(result.current.data?.[0]?.name).toBe("Anthropic");
  });
});

describe("provider mutations", () => {
  it("crea un provider e invalida la lista", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(provider, 201));
    const { result } = renderHook(() => useCreateProvider(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "Anthropic",
        type: "anthropic",
        baseUrl: "https://api.anthropic.com",
      });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Anthropic",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
    });
    expect(client.getQueryState(queryKeys.providers.all)?.isInvalidated).toBe(true);
  });

  it("rifiuta una risposta di creazione senza id", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "ok" }, 201));
    const { result } = renderHook(() => useCreateProvider(), { wrapper });

    await expect(
      result.current.mutateAsync({ name: "X", type: "ollama", baseUrl: "http://x:11434" }),
    ).rejects.toThrow("Risposta inattesa dal server");
  });

  it("aggiorna un provider", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ ...provider, isEnabled: false }));
    const { result } = renderHook(() => useUpdateProvider(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "p1", patch: { isEnabled: false } });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ isEnabled: false });
  });

  it("elimina un provider", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "Provider deleted successfully" }));
    const { result } = renderHook(() => useDeleteProvider(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("p1");
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.providers.all)?.isInvalidated).toBe(true);
  });

  it("rende un provider predefinito", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ ...provider, isDefault: true }));
    const { result } = renderHook(() => useSetDefaultProvider(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("p1");
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/set-default");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("aggiorna i modelli e restituisce il conteggio", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({
        refreshed: 2,
        models: [
          { id: "m1", name: "a" },
          { id: "m2", name: "b" },
        ],
      }),
    );
    const { result } = renderHook(() => useRefreshModels(), { wrapper });

    const outcome = await act(async () => result.current.mutateAsync("p1"));

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/refresh");
    expect(init.method).toBe("POST");
    expect(outcome).toEqual({ refreshed: 2, models: expect.any(Array) });
  });

  it("invalida anche i modelli disponibili in chat", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.providers.available, []);
    fetchMock.mockResolvedValueOnce(ok({ message: "Model deleted successfully" }));
    const { result } = renderHook(() => useDeleteModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ providerId: "p1", modelId: "m1" });
    });

    // A deleted or disabled model must leave the chat picker immediately.
    expect(client.getQueryState(queryKeys.providers.available)?.isInvalidated).toBe(true);
  });

  it("non invalida la lista quando la mutazione fallisce", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      json: async () => ({ error: "Forbidden" }),
    } as Response);
    const { result } = renderHook(() => useDeleteProvider(), { wrapper });

    await expect(result.current.mutateAsync("p1")).rejects.toThrow();
    expect(client.getQueryState(queryKeys.providers.all)?.isInvalidated).toBe(false);
  });
});

describe("useProbeProvider", () => {
  it("invia la Prova senza invalidare la lista", async () => {
    const { client, wrapper } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce(ok({ ok: true, models: ["a", "b"] }));
    const { result } = renderHook(() => providerQueries.useProbeProvider(), { wrapper });

    const outcome = await act(async () =>
      result.current.mutateAsync({
        endpointType: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-prova",
      }),
    );

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/probe");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-prova",
    });
    expect(outcome).toEqual({ ok: true, models: ["a", "b"] });
    // The probe writes nothing: the provider list must not be refetched.
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("rifiuta una risposta della Prova senza ok booleano", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ models: ["a"] }));
    const { result } = renderHook(() => providerQueries.useProbeProvider(), { wrapper });

    await expect(
      result.current.mutateAsync({
        endpointType: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-prova",
      }),
    ).rejects.toThrow("Risposta inattesa dal server");
  });
});

describe("model mutations", () => {
  it("aggiorna un modello", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "m1", name: "claude-sonnet-5", isEnabled: false }));
    const { result } = renderHook(() => useUpdateModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        providerId: "p1",
        modelId: "m1",
        patch: { isEnabled: false },
      });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/m1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ isEnabled: false });
  });

  it("rifiuta una risposta di modello senza id", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "ok" }));
    const { result } = renderHook(() => useUpdateModel(), { wrapper });

    await expect(
      result.current.mutateAsync({ providerId: "p1", modelId: "m1", patch: { isEnabled: true } }),
    ).rejects.toThrow("Risposta inattesa dal server");
  });

  it("rende predefinito un modello", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "Default model updated" }));
    const { result } = renderHook(() => useSetDefaultModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ providerId: "p1", modelId: "m1" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/m1/set-default");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({});
    expect(client.getQueryState(queryKeys.providers.all)?.isInvalidated).toBe(true);
  });

  it("elimina un modello", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "Model deleted successfully" }));
    const { result } = renderHook(() => useDeleteModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ providerId: "p1", modelId: "m1" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/m1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.providers.all)?.isInvalidated).toBe(true);
  });
});
