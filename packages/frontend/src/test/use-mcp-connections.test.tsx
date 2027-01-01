// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import type { McpConnectionListRead } from "@/lib/mcp-normalize";
import type { McpConnection } from "@/lib/mcp-types";
import { queryKeys } from "@/lib/query-keys";
import {
  MCP_OAUTH_PENDING_STALE_MS,
  isStalePendingMcpConnection,
  mcpRefetchInterval,
  useCreateMcpConnection,
  useDeleteMcpConnection,
  useMcpConnectionList,
  useMcpConnections,
  useMcpOauthProviders,
  useReconnectMcpConnection,
  useRevokeMcpOauth,
  useStartMcpOauth,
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
  lastErrorCode: null,
  lastErrorAt: null,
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

const baseConnection: McpConnection = {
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
  lastErrorCode: null,
  lastErrorAt: null,
  headers: { Authorization: "Bearer x" },
  authType: "oauth",
  hasCredential: false,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
  oauthProvider: "google",
  oauthStatus: "none",
  oauthErrorSummary: null,
  tokenExpiresAt: null,
  oauthScopes: [],
  oauthClientId: null,
  clientConfigured: false,
  hasOAuthClientSecret: false,
  updatedAt: "2026-12-15T12:00:00.000Z",
};

function conn(overrides: Partial<McpConnection> = {}): McpConnection {
  return { ...baseConnection, ...overrides };
}

function read(connections: McpConnection[]): McpConnectionListRead {
  return { connections, skipped: 0 };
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

  it("con polling true passa un refetchInterval all'osservatore senza toccare la cache condivisa", () => {
    const { client, wrapper } = setup();
    renderHook(() => useMcpConnectionList(true, { polling: true }), { wrapper });

    const query = client.getQueryCache().find({ queryKey: queryKeys.mcp.all });
    expect(query).toBeDefined();
    expect(query?.observers.length).toBeGreaterThan(0);
    expect(query?.state.data).toEqual([]);
    // Shared cache entry untouched: a fresh seeded cache is not refetched on mount.
    expect(fetchMock).not.toHaveBeenCalled();

    const observer = query!.observers[0]!;
    expect(typeof observer.options.refetchInterval).toBe("function");
    expect(observer.options.refetchOnWindowFocus).toBe(true);
    const intervalFn = observer.options.refetchInterval as (q: unknown) => number;
    // query.state.data is the RAW statuses array (queryFn result), not the
    // parsed `{ connections }` shape from `select`.
    expect(
      intervalFn({
        state: {
          data: [conn({ oauthStatus: "pending", updatedAt: new Date().toISOString() })],
        },
      }),
    ).toBe(4000);
    expect(intervalFn({ state: { data: [conn({ oauthStatus: "authorized" })] } })).toBe(30000);
  });

  it("calcola l'intervallo dal payload grezzo array ritornato da /statuses", async () => {
    const { client, wrapper } = setup(false);
    const rawPending = {
      ...row,
      authType: "oauth",
      oauthProvider: "google",
      oauthStatus: "pending",
      updatedAt: new Date().toISOString(),
    };
    fetchMock.mockResolvedValueOnce(ok([rawPending]));
    renderHook(() => useMcpConnectionList(true, { polling: true }), { wrapper });

    await vi.waitFor(() =>
      expect(
        client.getQueryCache().find({ queryKey: queryKeys.mcp.all })?.state.data,
      ).toEqual([expect.objectContaining({ id: "c1" })]),
    );
    const query = client.getQueryCache().find({ queryKey: queryKeys.mcp.all })!;
    const observer = query.observers[0]!;
    const intervalFn = observer.options.refetchInterval as (q: unknown) => number;
    // The raw cache value is an array; feeding it straight through must still
    // activate the 4s fast-poll cadence for a pending row.
    expect(intervalFn({ state: { data: query.state.data } })).toBe(4000);
  });
});

describe("mcpRefetchInterval / stale pending (D-07, A5)", () => {
  const recent = new Date().toISOString();
  const stale = new Date(Date.now() - 11 * 60_000).toISOString();

  it("ritorna 4000 per pending recente, expiring o liveStatus connecting", () => {
    expect(mcpRefetchInterval(read([conn({ oauthStatus: "pending", updatedAt: recent })]))).toBe(
      4000,
    );
    expect(mcpRefetchInterval(read([conn({ oauthStatus: "expiring" })]))).toBe(4000);
    expect(
      mcpRefetchInterval(read([conn({ oauthStatus: "authorized", liveStatus: "connecting" })])),
    ).toBe(4000);
  });

  it("ritorna 30000 quando le righe sono ferme o pending è più vecchio di 10 minuti", () => {
    expect(mcpRefetchInterval(read([conn({ oauthStatus: "authorized" })]))).toBe(30_000);
    expect(mcpRefetchInterval(read([conn({ oauthStatus: "error" })]))).toBe(30_000);
    expect(mcpRefetchInterval(read([conn({ oauthStatus: "pending", updatedAt: stale })]))).toBe(
      30_000,
    );
    expect(mcpRefetchInterval(read([]))).toBe(30_000);
    expect(mcpRefetchInterval(null)).toBe(30_000);
    expect(mcpRefetchInterval(undefined)).toBe(30_000);
  });

  it("isStalePendingMcpConnection riconosce solo pending con updatedAt oltre la soglia", () => {
    expect(MCP_OAUTH_PENDING_STALE_MS).toBe(600_000);
    expect(isStalePendingMcpConnection(conn({ oauthStatus: "pending", updatedAt: stale }))).toBe(
      true,
    );
    expect(isStalePendingMcpConnection(conn({ oauthStatus: "pending", updatedAt: recent }))).toBe(
      false,
    );
    expect(isStalePendingMcpConnection(conn({ oauthStatus: "pending", updatedAt: null }))).toBe(
      false,
    );
    expect(isStalePendingMcpConnection(conn({ oauthStatus: "authorized", updatedAt: stale }))).toBe(
      false,
    );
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
    expect(outcome).toEqual({ success: true, toolCount: 4, error: null, code: null });
  });

  it("useReconnectMcpConnection chiama /reconnect, normalizza e invalida queryKeys.mcp.all", async () => {
    const { client, wrapper } = setup();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce(
      ok({ success: false, error: "boom", code: "connect_refused", hintKey: "ignored" }),
    );
    const { result } = renderHook(() => useReconnectMcpConnection(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync("c1");
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1/reconnect");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
    expect(outcome).toEqual({
      success: false,
      toolCount: null,
      error: "boom",
      code: "connect_refused",
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.mcp.all });
  });

  it("useReconnectMcpConnection invalida la cache anche quando la mutazione fallisce", async () => {
    const { client, wrapper } = setup();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      statusText: "Conflict",
      json: async () => ({ error: "Connection is disabled" }),
    } as Response);
    const { result } = renderHook(() => useReconnectMcpConnection(), { wrapper });

    await act(async () => {
      try {
        await result.current.mutateAsync("c1");
      } catch {
        // expected rejection
      }
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.mcp.all });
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

  it("crea una connessione OAuth con provider e scopes solo quando definiti", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(row, 201));
    const { result } = renderHook(() => useCreateMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "OAuth",
        url: "https://mcp.example/sse",
        transportType: "sse",
        authType: "oauth",
        oauthProvider: "google",
        oauthScopes: "drive.readonly gmail.readonly",
      });
    });

    const body = JSON.parse(String(calls()[0]?.[1].body));
    expect(body.authType).toBe("oauth");
    expect(body.oauthProvider).toBe("google");
    expect(body.oauthScopes).toBe("drive.readonly gmail.readonly");
  });

  it("non invia campi OAuth per connessioni static/none", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(row, 201));
    const { result } = renderHook(() => useCreateMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "Static",
        url: "https://mcp.example/sse",
        transportType: "sse",
        authType: "static",
        credential: "secret-value",
      });
    });

    const body = JSON.parse(String(calls()[0]?.[1].body));
    expect(body).not.toHaveProperty("oauthProvider");
    expect(body).not.toHaveProperty("oauthScopes");
  });

  it("aggiorna una connessione OAuth includendo solo i campi OAuth definiti", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(row));
    const { result } = renderHook(() => useUpdateMcpConnection(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "c1",
        name: "OAuth",
        url: "https://mcp.example/sse",
        transportType: "sse",
        authType: "oauth",
        oauthProvider: "microsoft",
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1");
    expect(init.method).toBe("PUT");
    const body = JSON.parse(String(init.body));
    expect(body.oauthProvider).toBe("microsoft");
    expect(body).not.toHaveProperty("oauthScopes");
  });
});

describe("MCP OAuth providers query and lifecycle mutations (CONN-03)", () => {
  it("useMcpOauthProviders non legge quando disabilitato", () => {
    const { wrapper } = setup(false);
    renderHook(() => useMcpOauthProviders(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("useMcpOauthProviders legge e normalizza providers e scopeOptions", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(
      ok({
        providers: [
          { id: "google", configured: true, secret: "leak" },
          { id: "microsoft", configured: false },
        ],
        scopeOptions: { google: ["a", "b"], microsoft: ["c"], bad: "nope" },
      }),
    );
    const { result } = renderHook(() => useMcpOauthProviders(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/mcp-connections/oauth/providers");
    expect(result.current.data).toEqual({
      providers: [
        { id: "google", configured: true, requiresSecret: true },
        { id: "microsoft", configured: false, requiresSecret: true },
      ],
      scopeOptions: { google: ["a", "b"], microsoft: ["c"] },
    });
  });

  it("useStartMcpOauth invalida queryKeys.mcp.all e ritorna authorizeUrl", async () => {
    const { client, wrapper } = setup();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce(
      ok({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=s" }),
    );
    const { result } = renderHook(() => useStartMcpOauth(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync("c1");
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1/oauth/start");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
    expect(outcome).toEqual({
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=s",
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.mcp.all });
  });

  it("useStartMcpOauth rifiuta una authorizeUrl non valida", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ authorizeUrl: "javascript:alert(1)" }));
    const { result } = renderHook(() => useStartMcpOauth(), { wrapper });

    let caught: unknown;
    await act(async () => {
      try {
        await result.current.mutateAsync("c1");
      } catch (err) {
        caught = err;
      }
    });
    expect(caught).toBeInstanceOf(Error);
  });

  it("useRevokeMcpOauth cancella /:id/oauth e invalida queryKeys.mcp.all", async () => {
    const { client, wrapper } = setup();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce(ok({ revoked: true }));
    const { result } = renderHook(() => useRevokeMcpOauth(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("c1");
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/mcp-connections/c1/oauth");
    expect(init.method).toBe("DELETE");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.mcp.all });
  });
});
