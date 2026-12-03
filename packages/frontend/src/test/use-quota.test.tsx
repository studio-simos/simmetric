// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { useMyQuota } from "@/queries/use-quota";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

const payload = {
  userId: "u1",
  cost: {
    limitCents: 5000,
    limitEur: 50,
    usedCents: 1250,
    nextResetAt: "2026-12-01T00:00:00.000Z",
    source: "tier",
  },
  storage: null,
};

describe("useMyQuota", () => {
  it("legge la propria quota da /quota/me", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(payload));
    const { result } = renderHook(() => useMyQuota(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/quota/me");
    expect(result.current.data?.cost.usedCents).toBe(1250);
    expect(result.current.data?.storage).toBeNull();
  });

  it("non legge senza sessione", () => {
    const { wrapper } = setup();
    renderHook(() => useMyQuota(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("un corpo illeggibile non è un errore", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ nope: true }));
    const { result } = renderHook(() => useMyQuota(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });
});
