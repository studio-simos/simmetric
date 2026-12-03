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
import type { AuthUser } from "@/queries/use-auth";
import {
  useRemoveAvatar,
  useUpdateInstructions,
  useUpdateProfile,
  useUploadAvatar,
} from "@/queries/use-profile";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const user: AuthUser = {
  id: "u1",
  username: "anna",
  email: "a@b.it",
  firstName: "A",
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [],
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  client.setQueryData(queryKeys.auth.me, user);
  return { client, wrapper };
}

function lastCall(): [string, RequestInit] {
  return fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
}

describe("useUpdateProfile", () => {
  it("aggiorna il profilo con PATCH e aggiorna la cache di auth.me", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({
        id: "u1",
        email: "nuova@b.it",
        firstName: "Anna",
        lastName: null,
        customInstructions: null,
        avatar: null,
      }),
    );
    const { result } = renderHook(() => useUpdateProfile("u1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ firstName: "Anna", lastName: null, email: "nuova@b.it" });
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/users/u1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      firstName: "Anna",
      lastName: null,
      email: "nuova@b.it",
    });
    const cached = client.getQueryData<AuthUser>(queryKeys.auth.me);
    expect(cached?.email).toBe("nuova@b.it");
    expect(cached?.firstName).toBe("Anna");
  });

  it("rifiuta una risposta senza email", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "u1" }));
    const { result } = renderHook(() => useUpdateProfile("u1"), { wrapper });

    await expect(
      result.current.mutateAsync({ firstName: "Anna", lastName: null, email: "a@b.it" }),
    ).rejects.toThrow("Risposta inattesa dal server");
  });

  it("non azzera i campi che la risposta non riporta", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.auth.me, {
      ...user,
      firstName: "Anna",
      lastName: "Rossi",
      avatar: "/api/avatars/128/vecchia.webp",
    });
    // A partial PATCH payload: only the changed field comes back.
    fetchMock.mockResolvedValueOnce(ok({ id: "u1", email: "nuova@b.it" }));
    const { result } = renderHook(() => useUpdateProfile("u1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        firstName: "Anna",
        lastName: "Rossi",
        email: "nuova@b.it",
      });
    });

    const cached = client.getQueryData<AuthUser>(queryKeys.auth.me);
    expect(cached?.email).toBe("nuova@b.it");
    expect(cached?.firstName).toBe("Anna");
    expect(cached?.lastName).toBe("Rossi");
    expect(cached?.avatar).toBe("/api/avatars/128/vecchia.webp");
  });
});

describe("useUpdateInstructions", () => {
  it("salva le istruzioni testuali", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ id: "u1", email: "a@b.it", customInstructions: "Sii breve" }),
    );
    const { result } = renderHook(() => useUpdateInstructions("u1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("Sii breve");
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/users/u1");
    expect(JSON.parse(String(init.body))).toEqual({ customInstructions: "Sii breve" });
    expect(client.getQueryData<AuthUser>(queryKeys.auth.me)?.customInstructions).toBe("Sii breve");
  });

  it("salva le istruzioni anche quando la risposta non riporta il profilo", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "u1" }));
    const { result } = renderHook(() => useUpdateInstructions("u1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("Sii breve");
    });

    expect(client.getQueryData<AuthUser>(queryKeys.auth.me)?.customInstructions).toBe("Sii breve");
  });

  it("manda null quando le istruzioni vengono svuotate", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ id: "u1", email: "a@b.it", customInstructions: null }));
    const { result } = renderHook(() => useUpdateInstructions("u1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(null);
    });

    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ customInstructions: null });
  });
});

describe("useUploadAvatar", () => {
  it("carica il file come FormData nel campo avatar", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ avatar: "/api/avatars/128/y.webp" }));
    const { result } = renderHook(() => useUploadAvatar("u1"), { wrapper });
    const file = new File(["x"], "ritratto.png", { type: "image/png" });

    await act(async () => {
      await result.current.mutateAsync(file);
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/users/u1/avatar");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("avatar")).toBe(file);
    expect(client.getQueryData<AuthUser>(queryKeys.auth.me)?.avatar).toBe(
      "/api/avatars/128/y.webp",
    );
  });

  it("rifiuta una risposta senza percorso", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ message: "ok" }));
    const { result } = renderHook(() => useUploadAvatar("u1"), { wrapper });

    await expect(
      result.current.mutateAsync(new File(["x"], "a.png", { type: "image/png" })),
    ).rejects.toThrow("Risposta inattesa dal server");
  });
});

describe("useRemoveAvatar", () => {
  it("rimuove l'avatar e azzera la cache", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.auth.me, { ...user, avatar: "/api/avatars/128/y.webp" });
    fetchMock.mockResolvedValueOnce(ok({ message: "Avatar removed" }));
    const { result } = renderHook(() => useRemoveAvatar("u1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync();
    });

    const [url, init] = lastCall();
    expect(url).toBe("/api/users/u1/avatar");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryData<AuthUser>(queryKeys.auth.me)?.avatar).toBeNull();
  });
});
