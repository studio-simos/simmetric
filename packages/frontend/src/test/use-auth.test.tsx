// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, getToken, setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useLogin, useLogout, useMe, LOGOUT_REQUEST_TIMEOUT_MS, type AuthUser } from "@/queries/use-auth";

const user: AuthUser = {
  id: "u1",
  username: "admin",
  email: "admin@example.com",
  firstName: "Ada",
  lastName: "Lovelace",
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [],
};

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

function wrapperFor(client: ReturnType<typeof createQueryClient>) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("auth queries", () => {
  it("does not fetch /auth/me without a token", () => {
    const client = createQueryClient();
    const { result } = renderHook(() => useMe(), { wrapper: wrapperFor(client) });

    expect(result.current.isFetching).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores the token and the user after login", async () => {
    const client = createQueryClient();
    fetchMock.mockResolvedValue(response({ user, token: "jwt-1" }));
    const { result } = renderHook(() => useLogin(), { wrapper: wrapperFor(client) });

    await act(async () => {
      await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(getToken()).toBe("jwt-1");
    expect(client.getQueryData(queryKeys.auth.me)).toEqual(user);
  });

  it("resolves the core factor totp challenge without storing a token", async () => {
    const client = createQueryClient();
    fetchMock.mockResolvedValue(
      response({
        mfaRequired: true,
        factor: "totp",
        challengeId: "core-ch-1",
        expiresAt: "2026-12-23T18:05:00.000Z",
      }),
    );
    const { result } = renderHook(() => useLogin(), { wrapper: wrapperFor(client) });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({
      kind: "totp",
      challengeId: "core-ch-1",
      expiresAt: "2026-12-23T18:05:00.000Z",
    });
    expect(getToken()).toBeNull();
    expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
  });

  it("resolves the core factor enroll challenge without storing a token", async () => {
    const client = createQueryClient();
    fetchMock.mockResolvedValue(
      response({
        mfaRequired: true,
        factor: "enroll",
        enrollmentToken: "enroll-token-1",
        expiresAt: "2026-12-23T18:05:00.000Z",
      }),
    );
    const { result } = renderHook(() => useLogin(), { wrapper: wrapperFor(client) });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({
      kind: "enroll",
      enrollmentToken: "enroll-token-1",
      expiresAt: "2026-12-23T18:05:00.000Z",
    });
    expect(getToken()).toBeNull();
    expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
  });

  it("resolves the core lockout arm for mfa_locked without uiUrl", async () => {
    const client = createQueryClient();
    fetchMock.mockResolvedValue(
      response(
        { code: "mfa_locked", retryAfterSeconds: 120 },
        { ok: false, status: 403 },
      ),
    );
    const { result } = renderHook(() => useLogin(), { wrapper: wrapperFor(client) });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "lockedCore", retryAfterSeconds: 120 });
    expect(getToken()).toBeNull();
  });

  it("clears token and cache on logout", async () => {
    const client = createQueryClient();
    setToken("jwt-1");
    client.setQueryData(queryKeys.auth.me, user);
    fetchMock.mockResolvedValue(response({ revoked: true }));
    const { result } = renderHook(() => useLogout(), { wrapper: wrapperFor(client) });

    await act(async () => {
      await result.current.mutateAsync();
    });

    expect(getToken()).toBeNull();
    expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
  });

  it("posts /auth/logout while the local token is still present, then clears it (I61)", async () => {
    const client = createQueryClient();
    setToken("jwt-1");
    let tokenAtCall: string | null = null;
    fetchMock.mockImplementation(async () => {
      tokenAtCall = getToken();
      return response({ revoked: true });
    });
    const { result } = renderHook(() => useLogout(), { wrapper: wrapperFor(client) });

    await act(async () => {
      await result.current.mutateAsync();
    });

    // The request was issued before the local token disappeared.
    expect(tokenAtCall).toBe("jwt-1");
    expect(getToken()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/auth/logout");
    expect(init.method).toBe("POST");
    // The token never travels in the body — only the Authorization header.
    expect(init.body).toBe("{}");
  });

  it("still clears the token and cache when the logout request rejects (I61)", async () => {
    const client = createQueryClient();
    setToken("jwt-1");
    client.setQueryData(queryKeys.auth.me, user);
    fetchMock.mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useLogout(), { wrapper: wrapperFor(client) });

    await act(async () => {
      await expect(result.current.mutateAsync()).resolves.toBeUndefined();
    });

    expect(getToken()).toBeNull();
    expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
  });

  it("still clears the token when the logout request never resolves (bounded timeout, I61)", async () => {
    vi.useFakeTimers();
    try {
      const client = createQueryClient();
      setToken("jwt-1");
      fetchMock.mockReturnValue(new Promise<Response>(() => {}));
      const { result } = renderHook(() => useLogout(), { wrapper: wrapperFor(client) });

      let pending: Promise<unknown> | undefined;
      act(() => {
        pending = result.current.mutateAsync();
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(LOGOUT_REQUEST_TIMEOUT_MS);
      });
      await act(async () => {
        await pending;
      });

      expect(getToken()).toBeNull();
      expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
