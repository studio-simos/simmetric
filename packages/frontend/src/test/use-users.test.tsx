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
  useAdminUsers,
  useCreateUser,
  useDeleteUser,
  useResetUserPassword,
  useUpdateUser,
  useUpdateUserRoles,
  UserRolesError,
} from "@/queries/use-users";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const anna = {
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  createdAt: "2026-01-05T10:00:00.000Z",
  roles: [{ id: "r1", name: "Amministratore", isDefault: true }],
  permissions: ["admin:settings"],
  maxSponsoredUsers: null,
};

function setup(seed = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  if (seed) {
    client.setQueryData(queryKeys.users.admin, []);
    client.setQueryData(queryKeys.users.all, []);
    client.setQueryData(queryKeys.auth.me, { id: "u1" });
    client.setQueryData(queryKeys.auth.menuSections, { menuSections: [] });
  }
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("useAdminUsers", () => {
  it("carica gli utenti da /auth/users", async () => {
    const { wrapper } = setup(false);
    fetchMock.mockResolvedValueOnce(ok([anna]));
    const { result } = renderHook(() => useAdminUsers(), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/auth/users");
    expect(result.current.data?.[0]?.username).toBe("anna");
  });
});

describe("user mutations", () => {
  it("crea un utente inviando il nome del ruolo", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ user: anna }, 201));
    const { result } = renderHook(() => useCreateUser(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        username: "anna",
        email: "anna@b.it",
        password: "segretissima",
        roleName: "Editor",
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/admin-register");
    expect(init.method).toBe("POST");
    // The server resolves the role by NAME; an id here would create a user
    // with no role at all.
    expect(JSON.parse(String(init.body))).toEqual({
      username: "anna",
      email: "anna@b.it",
      password: "segretissima",
      role: "Editor",
    });
  });

  it("aggiorna nome utente, email e tetto sottoutenti", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(anna));
    const { result } = renderHook(() => useUpdateUser(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "u1",
        username: "anna2",
        email: "a2@b.it",
        maxSponsoredUsers: 5,
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/users/u1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "anna2",
      email: "a2@b.it",
      maxSponsoredUsers: 5,
    });
  });

  it("invia null per cancellare il tetto", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(anna));
    const { result } = renderHook(() => useUpdateUser(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "u1",
        username: "anna",
        email: "anna@b.it",
        maxSponsoredUsers: null,
      });
    });

    const [, init] = calls()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      username: "anna",
      email: "anna@b.it",
      maxSponsoredUsers: null,
    });
  });

  it("invalida il profilo corrente quando si modifica sé stessi", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(anna));
    const { result } = renderHook(() => useUpdateUser(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "u1",
        username: "anna2",
        email: "a2@b.it",
        maxSponsoredUsers: null,
      });
    });

    // The same datum is shown by the sidebar and the profile panel, which both
    // read auth.me: editing it here must not leave the old value there.
    expect(client.getQueryState(queryKeys.auth.me)?.isInvalidated).toBe(true);
  });

  it("assegna i ruoli mancanti e revoca quelli tolti", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { result } = renderHook(() => useUpdateUserRoles(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ userId: "u1", assign: ["r2"], revoke: ["r1"] });
    });

    const paths = calls().map(([url]) => url);
    expect(paths).toEqual(["/api/roles/assign", "/api/roles/revoke"]);
    expect(JSON.parse(String(calls()[0]?.[1].body))).toEqual({ userId: "u1", roleId: "r2" });
    expect(JSON.parse(String(calls()[1]?.[1].body))).toEqual({ userId: "u1", roleId: "r1" });
  });

  it("assegna prima di revocare", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { result } = renderHook(() => useUpdateUserRoles(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ userId: "u1", assign: ["r2"], revoke: ["r1"] });
    });

    // Assigning first means a failure leaves the old role in place instead of
    // leaving the person with nothing.
    expect(calls()[0]?.[0]).toBe("/api/roles/assign");
    expect(calls()[1]?.[0]).toBe("/api/roles/revoke");
  });

  it("dice quando i dati sono salvati ma i ruoli no", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Error",
      json: async () => ({ error: "boom" }),
    } as Response);
    const { result } = renderHook(() => useUpdateUserRoles(), { wrapper });

    await expect(
      act(async () => {
        await result.current.mutateAsync({ userId: "u1", assign: ["r2"], revoke: [] });
      }),
    ).rejects.toBeInstanceOf(UserRolesError);
  });

  it("segnala quale metà del cambio di ruoli è fallita", async () => {
    const { wrapper } = setup();
    // Assign succeeds, revoke does not: the user now holds BOTH roles. The
    // caller must be able to say that, not "the role was not saved".
    fetchMock.mockResolvedValueOnce(ok({ message: "Role assigned" })).mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Error",
      json: async () => ({ error: "boom" }),
    } as Response);
    const { result } = renderHook(() => useUpdateUserRoles(), { wrapper });

    await expect(
      act(async () => {
        await result.current.mutateAsync({ userId: "u1", assign: ["r2"], revoke: ["r1"] });
      }),
    ).rejects.toMatchObject({ stage: "revoke" });
  });

  it("invalida il profilo corrente dopo un cambio di ruoli", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { result } = renderHook(() => useUpdateUserRoles(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ userId: "u1", assign: ["r2"], revoke: [] });
    });

    expect(client.getQueryState(queryKeys.auth.me)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.auth.menuSections)?.isInvalidated).toBe(true);
  });

  it("reimposta la password di un utente", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "ok" }));
    const { result } = renderHook(() => useResetUserPassword(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ userId: "u1", newPassword: "nuovissima" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/admin-reset-password");
    expect(JSON.parse(String(init.body))).toEqual({ userId: "u1", newPassword: "nuovissima" });
  });

  it("elimina un utente", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "User deleted" }));
    const { result } = renderHook(() => useDeleteUser(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("u2");
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/users/u2");
    expect(init.method).toBe("DELETE");
    // The workspace-access picker reads users.all: a deleted person must stop
    // being offerable, not linger for a minute.
    expect(client.getQueryState(queryKeys.users.all)?.isInvalidated).toBe(true);
  });
});
