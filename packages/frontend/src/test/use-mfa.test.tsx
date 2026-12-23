// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { clearToken, getToken, setToken } from "@/lib/auth-token";
import type { MfaStatus } from "@/lib/mfa-normalize";
import { queryKeys } from "@/lib/query-keys";
import type { AuthUser } from "@/queries/use-auth";
import {
  useConfirmMfaEnrollment,
  useDisableMfa,
  useMfaStatus,
  useMfaVerify,
  useRegenerateRecoveryCodes,
  useStartMfaEnrollment,
} from "@/queries/use-mfa";

const GATE_URL = "/api/plugin-assets/saas/saas-login-gate.js";
const EXPIRES_AT = "2026-12-23T18:05:00.000Z";

const RECOVERY_CODES = [
  "AAAAA-BBBBB",
  "CCCCC-DDDDD",
  "EEEEE-FFFFF",
  "GGGGG-HHHHH",
  "IIIII-JJJJJ",
  "KKKKK-LLLLL",
  "MMMMM-NNNNN",
  "OOOOO-PPPPP",
  "QQQQQ-RRRRR",
  "SSSSS-TTTTT",
];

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

const STATUS: MfaStatus = {
  enabled: true,
  enabledAt: "2026-12-23T17:00:00.000Z",
  pendingEnrollment: false,
  recoveryCodesRemaining: 10,
  lockedUntil: null,
};

const fetchMock = vi.fn();
let setItemSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
  setItemSpy = vi.spyOn(Storage.prototype, "setItem");
});

afterEach(() => {
  setItemSpy.mockRestore();
  vi.unstubAllGlobals();
});

const ok = (body: unknown, status = 200): Response =>
  ({
    ok: true,
    status,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const fail = (body: unknown, status: number, statusText = "Error"): Response =>
  ({
    ok: false,
    status,
    statusText,
    json: async () => body,
  }) as Response;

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

describe("useMfaVerify", () => {
  it("posts the strict body and resolves a session payload without storing it", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ user, token: "jwt-1" }));
    const { result } = renderHook(() => useMfaVerify(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-1", code: "123456" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/mfa/verify");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ challengeId: "ch-1", code: "123456" });
    expect(outcome).toEqual({ kind: "success", payload: { user, token: "jwt-1" } });
    // The hook must not complete the login itself.
    expect(getToken()).toBeNull();
    expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves a plugin challenge envelope after core success", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ mfaRequired: true, challengeId: "ch-plugin", expiresAt: EXPIRES_AT, uiUrl: GATE_URL }),
    );
    const { result } = renderHook(() => useMfaVerify(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-1", code: "123456" });
    });

    expect(outcome).toEqual({
      kind: "mfa",
      challengeId: "ch-plugin",
      expiresAt: EXPIRES_AT,
      uiUrl: GATE_URL,
    });
  });

  it.each([
    ["invalid_challenge", 400],
    ["challenge_used", 400],
    ["challenge_expired", 400],
    ["invalid_code", 400],
    ["invalid_recovery", 400],
    ["mfa_unavailable", 503],
  ])("maps the flat %s refusal", async (code, status) => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(fail({ code }, status));
    const { result } = renderHook(() => useMfaVerify(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-1", code: "123456" });
    });

    expect(outcome).toEqual({ kind: "refused", code });
  });

  it("maps mfa_locked with its retry window", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(fail({ code: "mfa_locked", retryAfterSeconds: 75 }, 403));
    const { result } = renderHook(() => useMfaVerify(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-1", code: "123456" });
    });

    expect(outcome).toEqual({ kind: "refused", code: "mfa_locked", retryAfterSeconds: 75 });
  });

  it("maps 429 to rate_limited", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(fail({ error: "Too many requests" }, 429));
    const { result } = renderHook(() => useMfaVerify(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-1", code: "123456" });
    });

    expect(outcome).toEqual({ kind: "refused", code: "rate_limited" });
  });

  it("resolves network errors and malformed 200 bodies to refused unknown without rejecting", async () => {
    const { wrapper } = setup();
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const { result } = renderHook(() => useMfaVerify(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-1", code: "123456" });
    });
    expect(outcome).toEqual({ kind: "refused", code: "unknown" });

    fetchMock.mockResolvedValueOnce(ok({}));
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-2", code: "123456" });
    });
    expect(outcome).toEqual({ kind: "refused", code: "unknown" });

    fetchMock.mockResolvedValueOnce(
      ok({ mfaRequired: true, challengeId: "ch-3", expiresAt: EXPIRES_AT }),
    );
    await act(async () => {
      outcome = await result.current.mutateAsync({ challengeId: "ch-3", code: "123456" });
    });
    expect(outcome).toEqual({ kind: "refused", code: "unknown" });
  });
});

describe("useMfaStatus", () => {
  it("fetches and normalizes the caller's status when a token exists", async () => {
    setToken("jwt-1");
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(STATUS));
    const { result } = renderHook(() => useMfaStatus(), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/auth/mfa/status");
    expect(result.current.data).toEqual(STATUS);
  });

  it("does not fetch without a token", () => {
    const { wrapper } = setup();
    renderHook(() => useMfaStatus(), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an unreadable payload with invalid_response", async () => {
    setToken("jwt-1");
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ enabled: "yes" }));
    const { result } = renderHook(() => useMfaStatus(), { wrapper });

    await vi.waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as ApiError | null)?.code).toBe("invalid_response");
  });
});

describe("useStartMfaEnrollment", () => {
  const startBody = {
    otpauthUri:
      "otpauth://totp/Simmetric%20Chat:admin?secret=JBSWY3DPEHPK3PXP&issuer=Simmetric%20Chat",
    manualKey: "JBSWY3DPEHPK3PXP",
    expiresAt: EXPIRES_AT,
  };

  it("posts only the password on first enrollment and returns the secret without caching", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(startBody));
    const { result } = renderHook(() => useStartMfaEnrollment(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ password: "pw" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/mfa/enroll/start");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ password: "pw" });
    expect(outcome).toEqual(startBody);
    expect(client.getQueryData(queryKeys.mfa.status)).toBeUndefined();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("forwards the optional re-enrollment code and enrollmentToken", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(startBody));
    const { result } = renderHook(() => useStartMfaEnrollment(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        password: "pw",
        code: "123456",
        enrollmentToken: "enroll-token-1",
      });
    });

    const [, init] = calls()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      password: "pw",
      code: "123456",
      enrollmentToken: "enroll-token-1",
    });
  });

  it("throws invalid_response for a malformed start echo", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ otpauthUri: "https://example.com", manualKey: "X", expiresAt: EXPIRES_AT }));
    const { result } = renderHook(() => useStartMfaEnrollment(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ password: "pw" })).rejects.toThrow(
        "invalid_response",
      );
    });
  });
});

describe("useConfirmMfaEnrollment", () => {
  it("resolves the settings outcome and invalidates the status query", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.mfa.status, STATUS);
    fetchMock.mockResolvedValueOnce(ok({ recoveryCodes: RECOVERY_CODES }));
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({ code: "123456" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/mfa/enroll/confirm");
    expect(JSON.parse(String(init.body))).toEqual({ code: "123456" });
    expect(outcome).toEqual({ kind: "settings", recoveryCodes: RECOVERY_CODES });
    expect(client.getQueryState(queryKeys.mfa.status)?.isInvalidated).toBe(true);
    // The one-time codes never replace the normalized status in the cache.
    expect(client.getQueryData(queryKeys.mfa.status)).toEqual(STATUS);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves the session outcome with recovery codes and never completes login itself", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ recoveryCodes: RECOVERY_CODES, user, token: "jwt-1" }),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        code: "123456",
        enrollmentToken: "enroll-token-1",
      });
    });

    const [, init] = calls()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      code: "123456",
      enrollmentToken: "enroll-token-1",
    });
    expect(outcome).toEqual({
      kind: "session",
      recoveryCodes: RECOVERY_CODES,
      user,
      token: "jwt-1",
    });
    expect(getToken()).toBeNull();
    expect(client.getQueryData(queryKeys.auth.me)).toBeUndefined();
    expect(client.getQueryState(queryKeys.mfa.status)?.isInvalidated).not.toBe(true);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("resolves the plugin challenge outcome carrying recovery codes", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({
        mfaRequired: true,
        challengeId: "ch-plugin",
        expiresAt: EXPIRES_AT,
        uiUrl: GATE_URL,
        recoveryCodes: RECOVERY_CODES,
      }),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        code: "123456",
        enrollmentToken: "enroll-token-1",
      });
    });

    expect(outcome).toEqual({
      kind: "pluginChallenge",
      recoveryCodes: RECOVERY_CODES,
      challengeId: "ch-plugin",
      expiresAt: EXPIRES_AT,
      uiUrl: GATE_URL,
    });
    expect(getToken()).toBeNull();
  });

  it("resolves the gated mfa_locked outcome with recovery codes and retry window", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      fail(
        {
          code: "mfa_locked",
          retryAfterSeconds: 90,
          uiUrl: GATE_URL,
          recoveryCodes: RECOVERY_CODES,
        },
        403,
      ),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        code: "123456",
        enrollmentToken: "enroll-token-1",
      });
    });

    expect(outcome).toEqual({
      kind: "gated",
      recoveryCodes: RECOVERY_CODES,
      code: "mfa_locked",
      retryAfterSeconds: 90,
    });
  });

  it("resolves the gated mfa_unavailable outcome with recovery codes", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      fail(
        { code: "mfa_unavailable", uiUrl: GATE_URL, recoveryCodes: RECOVERY_CODES },
        503,
      ),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        code: "123456",
        enrollmentToken: "enroll-token-1",
      });
    });

    expect(outcome).toEqual({
      kind: "gated",
      recoveryCodes: RECOVERY_CODES,
      code: "mfa_unavailable",
    });
  });

  it("throws invalid_response for a malformed plugin envelope", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({
        mfaRequired: true,
        challengeId: "ch-plugin",
        expiresAt: EXPIRES_AT,
        recoveryCodes: RECOVERY_CODES,
      }),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ code: "123456", enrollmentToken: "enroll-token-1" }),
      ).rejects.toThrow("invalid_response");
    });
  });

  it.each([
    ["missing recoveryCodes", {}],
    ["9 recovery codes", { recoveryCodes: RECOVERY_CODES.slice(0, 9) }],
    ["11 recovery codes", { recoveryCodes: [...RECOVERY_CODES, "UUUUU-VVVVV"] }],
    ["empty recovery code", { recoveryCodes: [...RECOVERY_CODES.slice(0, 9), ""] }],
    ["non-string recovery code", { recoveryCodes: [...RECOVERY_CODES.slice(0, 9), 7] }],
  ])("throws invalid_response for %s on a 200", async (_label, body) => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(body));
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ code: "123456" })).rejects.toThrow(
        "invalid_response",
      );
    });
  });

  it("rejects a token-path settings-only body without a session outcome", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ recoveryCodes: RECOVERY_CODES }));
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ code: "123456", enrollmentToken: "enroll-token-1" }),
      ).rejects.toThrow("invalid_response");
    });
  });

  it("rethrows a gated refusal that does not carry a valid 10-code set", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      fail({ code: "mfa_locked", retryAfterSeconds: 30, recoveryCodes: RECOVERY_CODES.slice(0, 9) }, 403),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ code: "123456", enrollmentToken: "enroll-token-1" }),
      ).rejects.toBeInstanceOf(ApiError);
    });
  });

  it("keeps isPending until the settings status invalidation resolves", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ recoveryCodes: RECOVERY_CODES }));
    let resolveInvalidation: (() => void) | undefined;
    const invalidateSpy = vi.spyOn(client, "invalidateQueries").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInvalidation = resolve;
        }),
    );
    const { result } = renderHook(() => useConfirmMfaEnrollment(), { wrapper });

    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = result.current.mutateAsync({ code: "123456" });
    });

    await vi.waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.mfa.status }));
    expect(result.current.isPending).toBe(true);

    await act(async () => {
      resolveInvalidation?.();
      await pending;
    });
    await vi.waitFor(() => expect(result.current.isPending).toBe(false));
  });
});

describe("useDisableMfa", () => {
  it("posts password and code and invalidates the status query", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.mfa.status, STATUS);
    fetchMock.mockResolvedValueOnce(ok({ message: "disabled" }));
    const { result } = renderHook(() => useDisableMfa(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ password: "pw", code: "123456" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/mfa/disable");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ password: "pw", code: "123456" });
    expect(client.getQueryState(queryKeys.mfa.status)?.isInvalidated).toBe(true);
  });
});

describe("useRegenerateRecoveryCodes", () => {
  it("returns the replacement 10 codes and invalidates the status query", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.mfa.status, STATUS);
    fetchMock.mockResolvedValueOnce(ok({ recoveryCodes: RECOVERY_CODES }));
    const { result } = renderHook(() => useRegenerateRecoveryCodes(), { wrapper });

    let codes: string[] | undefined;
    await act(async () => {
      codes = await result.current.mutateAsync({ password: "pw", code: "123456" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/mfa/recovery-codes/regenerate");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ password: "pw", code: "123456" });
    expect(codes).toEqual(RECOVERY_CODES);
    expect(client.getQueryState(queryKeys.mfa.status)?.isInvalidated).toBe(true);
    expect(client.getQueryData(queryKeys.mfa.status)).toEqual(STATUS);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("throws invalid_response for a partial recovery-code set", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ recoveryCodes: RECOVERY_CODES.slice(0, 9) }));
    const { result } = renderHook(() => useRegenerateRecoveryCodes(), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ password: "pw", code: "123456" }),
      ).rejects.toThrow("invalid_response");
    });
  });
});
