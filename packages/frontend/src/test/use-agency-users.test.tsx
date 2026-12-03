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
  useAgencyCeiling,
  useAgencyUsers,
  useCreateSubUser,
  useDelegatablePermissions,
  useResetSubUserPassword,
  useSetSubUserDisabled,
  useUpdateSubUserPermissions,
} from "@/queries/use-agency-users";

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
  id: "s1",
  username: "mario",
  email: "m@b.it",
  disabledAt: null,
  mustChangePassword: true,
  createdAt: "2026-11-01T10:00:00.000Z",
  permissions: ["document:upload"],
};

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

describe("agency reads", () => {
  it("legge gli utenti dall'involucro users", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ users: [row] }));
    const { result } = renderHook(() => useAgencyUsers(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/agency/users");
    expect(result.current.data?.[0]?.username).toBe("mario");
    expect(result.current.data?.[0]?.permissions).toEqual(["document:upload"]);
  });

  it("non legge niente senza il permesso", () => {
    const { wrapper } = setup();
    renderHook(() => useAgencyUsers(false), { wrapper });
    renderHook(() => useAgencyCeiling(false), { wrapper });
    renderHook(() => useDelegatablePermissions(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("legge soffitto e permessi delegabili", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ maxSponsoredUsers: 5, active: 2, remaining: 3 }));
    const ceiling = renderHook(() => useAgencyCeiling(true), { wrapper });
    await vi.waitFor(() => expect(ceiling.result.current.isSuccess).toBe(true));
    expect(ceiling.result.current.data?.maxSponsoredUsers).toBe(5);

    fetchMock.mockResolvedValueOnce(ok({ permissions: ["document:upload"] }));
    const delegatable = renderHook(() => useDelegatablePermissions(true), { wrapper });
    await vi.waitFor(() => expect(delegatable.result.current.isSuccess).toBe(true));
    expect(delegatable.result.current.data).toEqual(["document:upload"]);
  });
});

describe("agency mutations", () => {
  it("crea un utente senza inviare una password vuota", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok(
        {
          user: { id: "s1", username: "mario", email: "m@b.it", mustChangePassword: true },
          generatedPassword: "pw1",
        },
        201,
      ),
    );
    const { result } = renderHook(() => useCreateSubUser(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        username: "mario",
        email: "m@b.it",
        password: "",
      });
    });

    const body = JSON.parse(String(calls()[0]?.[1].body));
    expect(body).toEqual({ username: "mario", email: "m@b.it" });
    expect(outcome).toMatchObject({ id: "s1", generatedPassword: "pw1" });
  });

  it("crea un utente con la password scelta e nessuna password generata", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ user: { id: "s1", username: "mario", email: "m@b.it", mustChangePassword: true } }, 201),
    );
    const { result } = renderHook(() => useCreateSubUser(), { wrapper });

    let outcome: { generatedPassword: string | null } | undefined;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        username: "mario",
        email: "m@b.it",
        password: "segretissima",
      });
    });

    expect(JSON.parse(String(calls()[0]?.[1].body)).password).toBe("segretissima");
    expect(outcome?.generatedPassword).toBeNull();
  });

  it("invalida il soffitto dopo una creazione", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.agency.ceiling, {
      maxSponsoredUsers: 5,
      active: 2,
      remaining: 3,
    });
    fetchMock.mockResolvedValueOnce(
      ok(
        {
          user: { id: "s1", username: "mario", email: "m@b.it", mustChangePassword: true },
          generatedPassword: "pw1",
        },
        201,
      ),
    );
    const { result } = renderHook(() => useCreateSubUser(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ username: "mario", email: "m@b.it" });
    });

    expect(client.getQueryState(queryKeys.agency.ceiling)?.isInvalidated).toBe(true);
  });

  it("sospende e riattiva sulla rotta giusta", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(ok({ id: "s1", disabledAt: "2026-11-04T09:00:00.000Z" }));
    const { result } = renderHook(() => useSetSubUserDisabled(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "s1", disabled: true });
    });
    await act(async () => {
      await result.current.mutateAsync({ id: "s1", disabled: false });
    });

    expect(calls()[0]?.[0]).toBe("/api/agency/users/s1/disable");
    expect(calls()[0]?.[1].method).toBe("POST");
    expect(calls()[1]?.[0]).toBe("/api/agency/users/s1/enable");
  });

  it("azzerra la password e la restituisce", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ tempPassword: "t1" }));
    const { result } = renderHook(() => useResetSubUserPassword(), { wrapper });

    let outcome: { tempPassword: string } | undefined;
    await act(async () => {
      outcome = await result.current.mutateAsync("s1");
    });

    expect(calls()[0]?.[0]).toBe("/api/agency/users/s1/reset-password");
    expect(outcome?.tempPassword).toBe("t1");
  });

  it("sostituisce i permessi con un PUT", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ count: 1 }));
    const { result } = renderHook(() => useUpdateSubUserPermissions(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ userId: "s1", permissions: ["document:upload"] });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/agency/users/s1/permissions");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ permissions: ["document:upload"] });
  });
});
