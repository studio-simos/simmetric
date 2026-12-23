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
import { useCreateRole, useDeleteRole, useRoles, useUpdateRole } from "@/queries/use-roles";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const role = {
  id: "r1",
  name: "Editor",
  description: "Può scrivere",
  isDefault: false,
  permissions: ["chat:read"],
  menuSections: ["chat"],
};

function setup(seed = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  if (seed) client.setQueryData(queryKeys.roles.all, []);
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("useRoles", () => {
  it("carica i ruoli da /roles", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok([role]));
    const { result } = renderHook(() => useRoles(), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/roles");
    expect(result.current.data?.[0]?.name).toBe("Editor");
  });

  it("non chiama /roles quando enabled è false", () => {
    const { wrapper } = setup(false);
    const { result } = renderHook(() => useRoles(false), { wrapper });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe("idle");
  });

  it("carica i ruoli quando enabled è true", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok([role]));
    const { result } = renderHook(() => useRoles(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/roles");
  });
});

describe("role mutations", () => {
  it("crea un ruolo con permessi e invalida la lista", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(role, 201));
    const { result } = renderHook(() => useCreateRole(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        name: "Editor",
        description: "Può scrivere",
        permissionNames: ["chat:read"],
        menuSections: [],
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/roles");
    expect(init.method).toBe("POST");
    // The create endpoint has no menuSections field: it must not travel.
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Editor",
      description: "Può scrivere",
      permissionNames: ["chat:read"],
    });
    expect(client.getQueryState(queryKeys.roles.all)?.isInvalidated).toBe(true);
  });

  it("aggiorna nome, permessi e voci di menu con due richieste", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(ok(role));
    const { result } = renderHook(() => useUpdateRole(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "r1",
        patch: { name: "Editor", permissionNames: ["chat:read", "chat:write"] },
        menuSections: ["chat", "documents"],
      });
    });

    expect(calls()).toHaveLength(2);
    expect(calls()[0]?.[0]).toBe("/api/roles/r1");
    expect(JSON.parse(String(calls()[0]?.[1].body))).toEqual({
      name: "Editor",
      permissionNames: ["chat:read", "chat:write"],
    });
    expect(calls()[1]?.[0]).toBe("/api/roles/r1/menu-sections");
    expect(calls()[1]?.[1].method).toBe("PUT");
    expect(JSON.parse(String(calls()[1]?.[1].body))).toEqual({
      menuSections: ["chat", "documents"],
    });
  });

  it("non chiama /menu-sections quando le voci non cambiano", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(role));
    const { result } = renderHook(() => useUpdateRole(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "r1",
        patch: { permissionNames: ["chat:read"] },
        menuSections: null,
      });
    });

    expect(calls()).toHaveLength(1);
    expect(calls()[0]?.[0]).toBe("/api/roles/r1");
  });

  it("segnala il fallimento della seconda richiesta", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(role)).mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: "boom" }),
    } as Response);
    const { result } = renderHook(() => useUpdateRole(), { wrapper });

    await expect(
      result.current.mutateAsync({
        id: "r1",
        patch: { name: "Editor" },
        menuSections: ["chat"],
      }),
    ).rejects.toThrow();
  });

  it("elimina un ruolo", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "Role deleted" }));
    const { result } = renderHook(() => useDeleteRole(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("r1");
    });

    expect(calls()[0]?.[0]).toBe("/api/roles/r1");
    expect(calls()[0]?.[1].method).toBe("DELETE");
  });
});
