// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import { useProjects } from "@/queries/use-projects";
import { useWorkspaces } from "@/queries/use-workspaces";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("workspace area queries", () => {
  it("loads and normalizes the projects", async () => {
    fetchMock.mockResolvedValue(ok([{ id: "p1", name: "Azienda" }, { id: "p2" }]));
    const { result } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data?.[0]?.name).toBe("Azienda");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/projects");
  });

  it("normalizes the workspace list with its project name", async () => {
    fetchMock.mockResolvedValue(
      ok([
        {
          id: "w1",
          name: "Ops",
          projectId: "p1",
          project: { name: "Azienda" },
          _count: { chats: 4, documents: 1 },
        },
      ]),
    );
    const { result } = renderHook(() => useWorkspaces(), { wrapper });
    await waitFor(() => expect(result.current.data?.[0]?.id).toBe("w1"));
    expect(result.current.data?.[0]?.projectName).toBe("Azienda");
    expect(result.current.data?.[0]?.chatsCount).toBe(4);
  });

  it("stays idle without a token", () => {
    localStorage.removeItem("token");
    const { result } = renderHook(() => useProjects(), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
  });
});
