// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import "@/i18n";
import { clearToken, getToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import {
  useAuthConfig,
  useConfirmPasswordReset,
  useForgotPassword,
  useInitialize,
  useProbeLlm,
  useProbeVector,
  useSelfRegister,
  useSystemIsInitialized,
} from "@/queries/use-auth-lifecycle";

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const fetchMock = vi.fn();

function mockUrl(table: Record<string, unknown>) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.keys(table).find((suffix) => url.endsWith(suffix));
    return Promise.resolve(response(match === undefined ? {} : table[match]));
  });
}

const calledUrls = () => fetchMock.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

function wrapper({ children }: { children: ReactNode }) {
  const client = createQueryClient();
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("use-auth-lifecycle queries", () => {
  it("reads /system/is-initialized without a token", async () => {
    mockUrl({ "/system/is-initialized": { initialized: false, setupWizardMode: "active" } });
    const { result } = renderHook(() => useSystemIsInitialized(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({ initialized: false, setupWizardMode: "active" });
    expect(calledUrls()).toContain("/api/system/is-initialized");
  });

  it("reads /auth/auth-config without a token", async () => {
    mockUrl({
      "/auth/auth-config": {
        resetViaEmail: true,
        allowSelfRegistration: true,
        maxUploadBytes: 10485760,
      },
    });
    const { result } = renderHook(() => useAuthConfig(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.allowSelfRegistration).toBe(true);
    expect(calledUrls()).toContain("/api/auth/auth-config");
  });

  // todo 2026-11-29 (256 WR-01): the anti-loop default was GLOBAL, so the login
  // and register forms never recovered from a transient failure until a
  // focus/reconnect refetch. The default is now a per-consumer decision.
  describe("retryOnMount scoping", () => {
    const authConfigCalls = () =>
      fetchMock.mock.calls.filter((call) => String(call[0]).endsWith("/auth/auth-config")).length;

    function sharedWrapper() {
      const client = createQueryClient();
      return ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
    }

    it("default: a failed auth-config is fetched again when a new consumer mounts", async () => {
      fetchMock
        .mockResolvedValueOnce(response({}, { ok: false, status: 500 }))
        .mockResolvedValue(response({ allowSelfRegistration: true }));
      const wrap = sharedWrapper();

      const first = renderHook(() => useAuthConfig(), { wrapper: wrap });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      first.unmount();
      expect(authConfigCalls()).toBe(1);

      const second = renderHook(() => useAuthConfig(), { wrapper: wrap });
      await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
      expect(authConfigCalls()).toBe(2);
    });

    it("header: retryOnMount:false keeps a failed auth-config from restarting the fetch", async () => {
      fetchMock.mockResolvedValue(response({}, { ok: false, status: 500 }));
      const wrap = sharedWrapper();

      const first = renderHook(() => useAuthConfig({ retryOnMount: false }), { wrapper: wrap });
      await waitFor(() => expect(first.result.current.isError).toBe(true));
      first.unmount();
      expect(authConfigCalls()).toBe(1);

      const second = renderHook(() => useAuthConfig({ retryOnMount: false }), { wrapper: wrap });
      await waitFor(() => expect(second.result.current.isError).toBe(true));
      expect(authConfigCalls()).toBe(1);
    });
  });
});

describe("use-auth-lifecycle mutations", () => {
  it("useInitialize logs the new admin in", async () => {
    mockUrl({ "/system/initialize": { user: { id: "u1" }, token: "jwt-init" } });
    const { result } = renderHook(() => useInitialize(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ username: "admin", email: "a@b.co", password: "password1" });
    });

    expect(getToken()).toBe("jwt-init");
    const initCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).endsWith("/system/initialize"),
    );
    expect((initCall?.[1] as RequestInit | undefined)?.method).toBe("POST");
  });

  it("useSelfRegister never writes the returned token", async () => {
    mockUrl({ "/auth/register": { user: { id: "u2" }, token: "jwt-should-be-ignored" } });
    const { result } = renderHook(() => useSelfRegister(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        username: "reader",
        email: "r@b.co",
        password: "password1",
        confirmPassword: "password1",
      });
    });

    expect(getToken()).toBeNull();
  });

  it("useForgotPassword posts the identifier", async () => {
    mockUrl({ "/auth/forgot-password": { message: "sent" } });
    const { result } = renderHook(() => useForgotPassword(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ identifier: "admin@example.com" });
    });

    const call = fetchMock.mock.calls.find((entry) =>
      String(entry[0]).endsWith("/auth/forgot-password"),
    );
    expect((call?.[1] as RequestInit | undefined)?.body).toBe(
      JSON.stringify({ identifier: "admin@example.com" }),
    );
    expect(getToken()).toBeNull();
  });

  it("useConfirmPasswordReset posts the token and never stores it", async () => {
    mockUrl({ "/auth/reset-password": { message: "updated" } });
    const token = "a".repeat(40);
    const { result } = renderHook(() => useConfirmPasswordReset(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        token,
        password: "password1",
        confirmPassword: "password1",
      });
    });

    const call = fetchMock.mock.calls.find((entry) =>
      String(entry[0]).endsWith("/auth/reset-password"),
    );
    expect((call?.[1] as RequestInit | undefined)?.body).toBe(
      JSON.stringify({ token, password: "password1", confirmPassword: "password1" }),
    );
    expect(getToken()).toBeNull();
  });

  it("probes the LLM and vector endpoints", async () => {
    mockUrl({
      "/system/probe-llm": { ok: true, models: ["llama3"] },
      "/system/probe-vector": { ok: true },
    });
    const llm = renderHook(() => useProbeLlm(), { wrapper });
    const vector = renderHook(() => useProbeVector(), { wrapper });

    let llmResult: { models?: string[] } | undefined;
    let vectorResult: { ok: boolean } | undefined;
    await act(async () => {
      llmResult = await llm.result.current.mutateAsync({
        provider: "ollama",
        baseUrl: "http://localhost:11434",
      });
      vectorResult = await vector.result.current.mutateAsync({ provider: "lancedb" });
    });

    expect(llmResult?.models).toEqual(["llama3"]);
    expect(vectorResult?.ok).toBe(true);
    expect(calledUrls()).toContain("/api/system/probe-llm");
    expect(calledUrls()).toContain("/api/system/probe-vector");
  });
});
