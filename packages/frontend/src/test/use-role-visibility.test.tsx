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
import { useRoleVisibility, useSaveRoleVisibility } from "@/queries/use-role-visibility";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const payload = {
  sections: [
    { sectionKey: "chat", visible: true, source: "default", canModify: false },
    { sectionKey: "security", visible: false, source: "override", canModify: false },
  ],
};

function setup(seed = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  if (seed) {
    client.setQueryData(queryKeys.roles.visibility("r1"), []);
    client.setQueryData(queryKeys.auth.menuSections, { menuSections: [] });
  }
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("useRoleVisibility", () => {
  it("carica la visibilità di un ruolo", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok(payload));
    const { result } = renderHook(() => useRoleVisibility("r1"), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/roles/r1/visibility");
    expect(result.current.data?.[0]?.sectionKey).toBe("chat");
  });

  it("non legge nulla senza un ruolo scelto", () => {
    const { wrapper } = setup(false);
    renderHook(() => useRoleVisibility(null), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fallisce invece di mostrare un elenco vuoto quando il payload è illeggibile", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok({ unexpected: true }));
    const { result } = renderHook(() => useRoleVisibility("r1"), { wrapper });

    await vi.waitFor(() => expect(result.current.isError).toBe(true));
  });
});

describe("useSaveRoleVisibility", () => {
  it("salva le sezioni e invalida la lettura", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "ok" }));
    const { result } = renderHook(() => useSaveRoleVisibility(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        roleId: "r1",
        sections: [{ sectionKey: "chat", visible: false }],
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/roles/r1/visibility");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      sections: [{ sectionKey: "chat", visible: false }],
    });
    expect(client.getQueryState(queryKeys.roles.visibility("r1"))?.isInvalidated).toBe(true);
    // The editor may hold the role being edited: their own resolution moved.
    expect(client.getQueryState(queryKeys.auth.menuSections)?.isInvalidated).toBe(true);
  });
});
