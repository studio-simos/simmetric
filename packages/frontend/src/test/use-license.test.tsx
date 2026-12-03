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
  useClearInstanceLicense,
  useInstanceLicense,
  useSetInstanceLicense,
} from "@/queries/use-license";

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

describe("useInstanceLicense", () => {
  it("legge lo stato da /license/instance", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({
        source: "slot",
        tier: "enterprise",
        licensee: "ACME",
        expiresAt: "2027-01-31T00:00:00.000Z",
        reason: "ok",
        envLicenseKeyPresent: false,
      }),
    );
    const { result } = renderHook(() => useInstanceLicense(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/license/instance");
    expect(result.current.data?.source).toBe("slot");
  });

  it("non legge senza il permesso", () => {
    const { wrapper } = setup();
    renderHook(() => useInstanceLicense(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("license mutations", () => {
  it("salva la chiave con una PUT e restituisce l'esito", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({
        licenseStatus: "verified",
        tier: "enterprise",
        licensee: "ACME",
        expiresAt: "2027-01-31T00:00:00.000Z",
      }),
    );
    const { result } = renderHook(() => useSetInstanceLicense(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ licenseKey: "jwt-key" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/license/instance");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ licenseKey: "jwt-key" });
    expect(outcome).toMatchObject({ tier: "enterprise", licensee: "ACME" });
  });

  it("rimuove la chiave con una DELETE", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ licenseStatus: "cleared", tier: "community" }));
    const { result } = renderHook(() => useClearInstanceLicense(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync();
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/license/instance");
    expect(init.method).toBe("DELETE");
  });

  it("invalida lo stato dopo aver salvato e dopo aver rimosso", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.license.instance, { source: "community" });

    fetchMock.mockResolvedValueOnce(ok({ tier: "enterprise" }));
    const save = renderHook(() => useSetInstanceLicense(), { wrapper });
    await act(async () => {
      await save.result.current.mutateAsync({ licenseKey: "jwt-key" });
    });
    expect(client.getQueryState(queryKeys.license.instance)?.isInvalidated).toBe(true);

    client.setQueryData(queryKeys.license.instance, { source: "slot" });
    fetchMock.mockResolvedValueOnce(ok({ licenseStatus: "cleared", tier: "community" }));
    const clear = renderHook(() => useClearInstanceLicense(), { wrapper });
    await act(async () => {
      await clear.result.current.mutateAsync();
    });
    expect(client.getQueryState(queryKeys.license.instance)?.isInvalidated).toBe(true);
  });
});
