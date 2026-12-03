// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { useAdminWorkspaceList } from "@/queries/use-workspaces";

const fetchMock = vi.fn();
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

it("legge GET /workspaces e restituisce righe e scarti", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => [{ id: "w1", name: "Ops", projectId: "p1" }, { name: "rotto" }],
  } as Response);
  const { result } = renderHook(() => useAdminWorkspaceList(), { wrapper: wrapper() });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.workspaces).toHaveLength(1);
  expect(result.current.data?.skipped).toBe(1);
  expect(fetchMock.mock.calls[0]?.[0]).toContain("/workspaces");
});

it("una risposta non array è illeggibile, non una lista vuota", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  const { result } = renderHook(() => useAdminWorkspaceList(), { wrapper: wrapper() });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toBeNull();
});

it("disabilitato non chiama il server", () => {
  renderHook(() => useAdminWorkspaceList(false), { wrapper: wrapper() });
  expect(fetchMock).not.toHaveBeenCalled();
});
