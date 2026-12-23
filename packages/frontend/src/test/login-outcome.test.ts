// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 12 plan 10 (AUTH-04, D-10) — the `useLogin` outcome contract.
 *
 * A 2xx may carry a challenge instead of a token. `mutationFn` resolves the
 * discriminated union itself and stores NOTHING unless a token is present
 * (Pitfall 2: storing the string "undefined" breaks every later request).
 * The typed lockout/unavailable codes arrive FLAT in the body (not inside
 * `error`), so they are read from `err.details.code` (Pitfall 3).
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { clearToken, getToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useLogin, type AuthUser } from "@/queries/use-auth";

const { apiPostMock } = vi.hoisted(() => ({ apiPostMock: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiPost: apiPostMock };
});

const GATE_URL = "/api/plugin-assets/saas/saas-login-gate.js";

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

const challengeBody = {
  mfaRequired: true,
  challengeId: "ch-1",
  expiresAt: "2026-11-19T16:00:00.000Z",
  uiUrl: GATE_URL,
};

function setup() {
  const client = createQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const { result } = renderHook(() => useLogin(), { wrapper });
  return { client, invalidate, result };
}

let setItemSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  apiPostMock.mockReset();
  clearToken();
  setItemSpy = vi.spyOn(Storage.prototype, "setItem");
});

afterEach(() => {
  setItemSpy.mockRestore();
  vi.restoreAllMocks();
});

describe("useLogin outcome union", () => {
  it("resolves a success and stores the token through completeLogin exactly once", async () => {
    apiPostMock.mockResolvedValue({ user, token: "jwt-1" });
    const { client, invalidate, result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "success", payload: { user, token: "jwt-1" } });
    expect(getToken()).toBe("jwt-1");
    expect(client.getQueryData(queryKeys.auth.me)).toEqual(user);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(setItemSpy).toHaveBeenCalledWith("token", "jwt-1");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.auth.menuSections });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.workspaces.all });
  });

  it("resolves the mfa challenge arm and touches no storage", async () => {
    apiPostMock.mockResolvedValue(challengeBody);
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({
      kind: "mfa",
      challengeId: "ch-1",
      expiresAt: "2026-11-19T16:00:00.000Z",
      uiUrl: GATE_URL,
    });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("never stores the string undefined for a 2xx without a token", async () => {
    apiPostMock.mockResolvedValue({ user });
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });

    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves mfa_locked from err.details.code with its retry window", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(403, "Forbidden", { code: "mfa_locked", retryAfterSeconds: 60, uiUrl: GATE_URL }),
    );
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "locked", retryAfterSeconds: 60, uiUrl: GATE_URL });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("defaults a malformed lockout to 900 seconds and keeps the server's uiUrl", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(403, "Forbidden", { code: "mfa_locked", retryAfterSeconds: -1, uiUrl: GATE_URL }),
    );
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "locked", retryAfterSeconds: 900, uiUrl: GATE_URL });
  });

  it("resolves mfa_unavailable from err.details.code with the server's uiUrl", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(503, "Service Unavailable", { code: "mfa_unavailable", uiUrl: GATE_URL }),
    );
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "unavailable", uiUrl: GATE_URL });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves mfa_unavailable without a uiUrl as the core unavailable arm", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(503, "Service Unavailable", { code: "mfa_unavailable" }),
    );
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "unavailableCore" });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("rejects mfa_unavailable with an unusable uiUrl — malformed plugin envelope", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(503, "Service Unavailable", { code: "mfa_unavailable", uiUrl: "" }),
    );
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });

    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves mfa_locked without a uiUrl as the core lockout arm", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(403, "Forbidden", { code: "mfa_locked", retryAfterSeconds: 60 }),
    );
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "lockedCore", retryAfterSeconds: 60 });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("defaults a malformed core lockout window to 900 seconds", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(403, "Forbidden", { code: "mfa_locked", retryAfterSeconds: -1 }),
    );
    const { result } = setup();

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ username: "admin", password: "pw" });
    });

    expect(outcome).toEqual({ kind: "lockedCore", retryAfterSeconds: 900 });
  });

  it("rejects mfa_locked with an unusable uiUrl — malformed plugin envelope", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(403, "Forbidden", { code: "mfa_locked", retryAfterSeconds: 60, uiUrl: 42 }),
    );
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });
  });

  it("resolves a factor totp challenge without uiUrl or storage", async () => {
    apiPostMock.mockResolvedValue({
      mfaRequired: true,
      factor: "totp",
      challengeId: "core-ch-1",
      expiresAt: "2026-12-23T18:05:00.000Z",
    });
    const { result } = setup();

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
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves a factor enroll challenge without uiUrl or storage", async () => {
    apiPostMock.mockResolvedValue({
      mfaRequired: true,
      factor: "enroll",
      enrollmentToken: "enroll-token-1",
      expiresAt: "2026-12-23T18:05:00.000Z",
    });
    const { result } = setup();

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
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("rejects an unknown factor instead of guessing an arm", async () => {
    apiPostMock.mockResolvedValue({
      mfaRequired: true,
      factor: "sms",
      challengeId: "ch-1",
      expiresAt: "2026-12-23T18:05:00.000Z",
    });
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["missing challengeId", { mfaRequired: true, factor: "totp", expiresAt: "x" }],
    ["empty challengeId", { mfaRequired: true, factor: "totp", challengeId: "", expiresAt: "x" }],
    ["missing expiresAt", { mfaRequired: true, factor: "totp", challengeId: "ch-1" }],
    ["non-string expiresAt", { mfaRequired: true, factor: "totp", challengeId: "ch-1", expiresAt: 5 }],
  ])("rejects a factor totp body with %s", async (_label, body) => {
    apiPostMock.mockResolvedValue(body);
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });
    expect(getToken()).toBeNull();
  });

  it.each([
    ["missing enrollmentToken", { mfaRequired: true, factor: "enroll", expiresAt: "x" }],
    ["empty enrollmentToken", { mfaRequired: true, factor: "enroll", enrollmentToken: "", expiresAt: "x" }],
    ["missing expiresAt", { mfaRequired: true, factor: "enroll", enrollmentToken: "tok-1" }],
    ["non-string expiresAt", { mfaRequired: true, factor: "enroll", enrollmentToken: "tok-1", expiresAt: null }],
  ])("rejects a factor enroll body with %s", async (_label, body) => {
    apiPostMock.mockResolvedValue(body);
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });
    expect(getToken()).toBeNull();
  });

  it("still rejects a plugin mfa envelope without a usable uiUrl", async () => {
    apiPostMock.mockResolvedValue({
      mfaRequired: true,
      challengeId: "ch-1",
      expiresAt: "2026-12-23T18:05:00.000Z",
    });
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Unrecognized login response");
    });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("still rejects a plain 401 with the existing ApiError", async () => {
    apiPostMock.mockRejectedValue(new ApiError(401, "Credenziali non valide"));
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("Credenziali non valide");
    });

    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("rejects mfa_sso_deferred — never a gate-completable challenge", async () => {
    apiPostMock.mockRejectedValue(
      new ApiError(403, "Forbidden", { code: "mfa_sso_deferred" }),
    );
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toBeInstanceOf(ApiError);
    });

    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("rejects a network error and touches no storage", async () => {
    apiPostMock.mockRejectedValue(new Error("network down"));
    const { result } = setup();

    await act(async () => {
      await expect(
        result.current.mutateAsync({ username: "admin", password: "pw" }),
      ).rejects.toThrow("network down");
    });

    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("completeLogin stores the token once and invalidates both queries once", () => {
    const { client, invalidate, result } = setup();

    act(() => {
      result.current.completeLogin({ user, token: "jwt-9" });
    });

    expect(getToken()).toBe("jwt-9");
    expect(client.getQueryData(queryKeys.auth.me)).toEqual(user);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.auth.menuSections });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.workspaces.all });
  });
});
