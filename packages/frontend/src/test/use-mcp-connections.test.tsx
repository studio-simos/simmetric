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
  useCreateMcpConnection,
  useDeleteMcpConnection,
  useMcpConnectionList,
  useMcpConnections,
  useTestMcpConnection,
  useToggleMcpConnection,
  useUpdateMcpConnection,
} from "@/queries/use-mcp-connections";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const row = {
  id: "c1",
  name: "Documenti",
  url: "https://mcp.example/sse",
  transportType: "sse",
  enabled: true,
  projectId: "p1",
  workspaceId: null,
  liveStatus: "connected",
  toolCount: 7,
  lastError: null,
  headers: { Authorization: "Bearer x" },
  authType: "static",
};

function setup(seed = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  if (seed) client.setQueryData(queryKeys.mcp.all, []);
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("useMcpConnections", () => {
  it("carica le connessioni da /mcp-connections/statuses", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok([row]));
    const { result } = renderHook(() => useMcpConnections(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/mcp-connections/statuses");
    expect(result.current.data?.[0]?.toolCount).toBe(7);
  });

  it("non legge senza il permesso di amministrazione", () => {
    const { wrapper } = setup(false);
    renderHook(() => useMcpConnections(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useMcpConnectionList", () => {
  it("non legge senza il permesso nemmeno chiedendo il refetch all'apertura", () => {
    const { wrapper } = setup(false);
    renderHook(() => useMcpConnectionList(false, { refetchOnMount: "always" }), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("con l'opzione predefinita una cache fresca non viene riletta", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok([row]));
    const { result } = renderHook(() => useMcpConnectionList(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("con refetchOnMount 'always' rilegge anche una cache fresca", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok([row]));
    const { result } = renderHook(() => useMcpConnectionList(true, { refetchOnMount: "always" }), {
      wrapper,
    });

    await vi.waitFor(() => expect(result.current.data?.connections).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls()[0]?.[0]).toBe("/api/mcp-connections/statuses");
  });

  it("rilegge a ogni apertura del pannello, senza polling", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(ok([row]));
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useMcpConnectionList(enabled, { refetchOnMount: "always", staleTime: 0 }),
      { wrapper, initialProps: { enabled: false } },
    );

    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await vi.waitFor(() => expect(result.current.data?.connections).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Chiusura e riapertura dentro la finestra di freschezza della cache.
    rerender({ enabled: false });
    rerender({ enabled: true });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe("MCP mutations", () => {
  it("crea una connessione con un solo campo di destinazione", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(row, 201));
    const { result } = renderHook(() => useCreateMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "Documenti",
        url: "https://mcp.example/sse",
        transportType: "sse",
        projectId: "p1",
        workspaceId: "w1",
      });
    });

    // The server rejects both: exactly one of the two may travel.
    const body = JSON.parse(String(calls()[0]?.[1].body));
    expect(body.projectId).toBe("p1");
    expect(body).not.toHaveProperty("workspaceId");
  });

  it("aggiorna una connessione senza inviare gli header quando non sono indicati", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(row));
    const { result } = renderHook(() => useUpdateMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "c1",
        name: "Documenti 2",
        url: "https://mcp.example/sse",
        transportType: "sse",
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1");
    expect(init.method).toBe("PUT");
    // An OAuth connection's headers are not ours to rewrite from a rename.
    expect(JSON.parse(String(init.body))).not.toHaveProperty("headers");
  });

  it("attiva e disattiva una connessione", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "c1", enabled: false }));
    const { result } = renderHook(() => useToggleMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "c1", enabled: false });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1/toggle");
    expect(JSON.parse(String(init.body))).toEqual({ enabled: false });
  });

  it("prova una connessione e ne riporta l'esito", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ success: true, toolCount: 4 }));
    const { result } = renderHook(() => useTestMcpConnection(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync("c1");
    });

    expect(calls()[0]?.[0]).toBe("/api/mcp-connections/c1/test");
    expect(outcome).toEqual({ success: true, toolCount: 4, error: null });
  });

  it("elimina una connessione", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "deleted" }));
    const { result } = renderHook(() => useDeleteMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("c1");
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1");
    expect(init.method).toBe("DELETE");
  });
});
