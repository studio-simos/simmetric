// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import {
  useBulkGrantWorkspaceAccess,
  useGrantWorkspaceAccess,
  useRevokeWorkspaceAccess,
  useWorkspaceAccess,
  useWorkspaceUsers,
} from "@/queries/use-workspace-access";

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

function lastCall(): [string, RequestInit] {
  return fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
}

describe("useWorkspaceAccess", () => {
  it("loads the grants of a workspace and normalizes them", async () => {
    fetchMock.mockResolvedValue(
      ok([
        { userId: "u1", username: "anna", role: "editor" },
        { userId: "u2", role: "superuser" },
      ]),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useWorkspaceAccess("w1"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/workspaces/w1/access");
    expect(result.current.data).toHaveLength(2);
    expect(result.current.data?.[0]?.username).toBe("anna");
    expect(result.current.data?.[1]?.role).toBeNull();
  });

  it("stays idle while no workspace is selected", () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useWorkspaceAccess(null), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces the server message when the caller may not manage access", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      json: async () => ({ error: "Access denied to this workspace" }),
    } as Response);
    const { wrapper } = setup();
    const { result } = renderHook(() => useWorkspaceAccess("w1"), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("Access denied to this workspace");
    expect(result.current.error?.status).toBe(403);
  });
});

describe("useWorkspaceUsers", () => {
  it("loads the selectable users", async () => {
    fetchMock.mockResolvedValue(
      ok([{ id: "u2", username: "bruno", firstName: "Bruno", lastName: "Verdi" }]),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useWorkspaceUsers(true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/users");
    expect(result.current.data?.[0]).toEqual({
      id: "u2",
      username: "bruno",
      displayName: "Bruno Verdi",
    });
  });

  it("does not fetch until it is enabled", () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useWorkspaceUsers(false), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("access mutations", () => {
  it("grants access with a role and invalidates the grant list", async () => {
    fetchMock.mockResolvedValue(ok({ message: "Access granted", role: "editor" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.workspaces.access("w1"), []);
    const { result } = renderHook(() => useGrantWorkspaceAccess("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ userId: "u2", role: "editor" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/workspaces/w1/access");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ userId: "u2", role: "editor" });
    expect(client.getQueryState(queryKeys.workspaces.access("w1"))?.isInvalidated).toBe(true);
  });

  it("revokes a grant by user id", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.workspaces.access("w1"), []);
    const { result } = renderHook(() => useRevokeWorkspaceAccess("w1"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("u1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/workspaces/w1/access/u1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.workspaces.access("w1"))?.isInvalidated).toBe(true);
  });

  it("returns the granted and failed lists of a bulk grant", async () => {
    fetchMock.mockResolvedValue(
      ok({ granted: 1, failed: [{ userId: "u9", error: "User not found" }] }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useBulkGrantWorkspaceAccess("w1"), { wrapper });

    let response: { granted: number; failed: { userId: string; error: string }[] } | undefined;
    await act(async () => {
      response = await result.current.mutateAsync({ userIds: ["u2", "u9"], role: "viewer" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/workspaces/w1/access/bulk");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ userIds: ["u2", "u9"], role: "viewer" });
    expect(response?.granted).toBe(1);
    expect(response?.failed).toEqual([{ userId: "u9", error: "User not found" }]);
  });

  it("rejects a bulk response it cannot trust instead of reporting success", async () => {
    fetchMock.mockResolvedValue(ok({ granted: "one" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useBulkGrantWorkspaceAccess("w1"), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ userIds: ["u2"], role: "viewer" })).rejects.toThrow(
        /risposta/i,
      );
    });
  });

  it("rejects a bulk response that accounts for neither success nor failure", async () => {
    // Two users in, zero granted and zero failed: the server confirmed nothing.
    fetchMock.mockResolvedValue(ok({ granted: 0, failed: [] }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useBulkGrantWorkspaceAccess("w1"), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ userIds: ["u2", "u3"], role: "viewer" }),
      ).rejects.toThrow(/risposta/i);
    });
  });
});
