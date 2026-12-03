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
import { useCreateProject, useDeleteProject, useUpdateProject } from "@/queries/use-projects";
import {
  useCreateWorkspace,
  useDeleteWorkspace,
  useUpdateWorkspace,
} from "@/queries/use-workspaces";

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

describe("project mutations", () => {
  it("creates a project and invalidates the list", async () => {
    fetchMock.mockResolvedValue(ok({ id: "p1", name: "Nuovo" }, 201));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.projects.all, []);
    const { result } = renderHook(() => useCreateProject(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "Nuovo", description: "d" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/projects");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Nuovo", description: "d" });
    expect(client.getQueryState(queryKeys.projects.all)?.isInvalidated).toBe(true);
  });

  it("renames a project and refreshes the workspace project names", async () => {
    fetchMock.mockResolvedValue(ok({ id: "p1", name: "Rinominato" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.workspaces.all, []);
    const { result } = renderHook(() => useUpdateProject(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "p1", name: "Rinominato" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/projects/p1");
    expect(init.method).toBe("PUT");
    // The workspace rows render `project.name`: a stale cache shows the old name.
    expect(client.getQueryState(queryKeys.workspaces.all)?.isInvalidated).toBe(true);
  });

  it("deletes a project and refreshes the workspaces", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.workspaces.all, []);
    const { result } = renderHook(() => useDeleteProject(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("p1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/projects/p1");
    expect(init.method).toBe("DELETE");
    expect(client.getQueryState(queryKeys.workspaces.all)?.isInvalidated).toBe(true);
  });
});

describe("workspace mutations", () => {
  it("creates a workspace with its project", async () => {
    fetchMock.mockResolvedValue(ok({ id: "w1", name: "Ops" }, 201));
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.workspaces.all, []);
    const { result } = renderHook(() => useCreateWorkspace(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ projectId: "p1", name: "Ops", instructions: "x" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/workspaces");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      projectId: "p1",
      name: "Ops",
      instructions: "x",
    });
    expect(client.getQueryState(queryKeys.workspaces.all)?.isInvalidated).toBe(true);
  });

  it("renames a workspace", async () => {
    fetchMock.mockResolvedValue(ok({ id: "w1" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useUpdateWorkspace(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ id: "w1", name: "Nuovo nome" });
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/workspaces/w1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Nuovo nome" });
  });

  it("creates a workspace with its full configuration", async () => {
    fetchMock.mockResolvedValue(ok({ id: "w1", name: "Ops" }, 201));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCreateWorkspace(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        projectId: "p1",
        name: "Ops",
        instructions: "x",
        icon: "📋",
        templateId: "t1",
        embeddingModel: "m1",
        systemPrompt: "sp",
        skills: ["rag_search"],
        constraints: { localLLMOnly: true, hybridSearchForced: false, citationRequired: true, allowGeneralKnowledge: false },
        parsingConfig: { ocrRequired: true },
      });
    });

    const [, init] = lastCall();
    expect(JSON.parse(String(init.body))).toEqual({
      projectId: "p1",
      name: "Ops",
      instructions: "x",
      icon: "📋",
      templateId: "t1",
      embeddingModel: "m1",
      systemPrompt: "sp",
      skills: ["rag_search"],
      constraints: { localLLMOnly: true, hybridSearchForced: false, citationRequired: true, allowGeneralKnowledge: false },
      parsingConfig: { ocrRequired: true },
    });
  });

  it("updates only the fields it was given", async () => {
    fetchMock.mockResolvedValue(ok({ id: "w1" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useUpdateWorkspace(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        id: "w1",
        skills: ["ws_list_files"],
        constraints: { localLLMOnly: false, hybridSearchForced: true, citationRequired: false, allowGeneralKnowledge: false },
      });
    });

    const [, init] = lastCall();
    expect(JSON.parse(String(init.body))).toEqual({
      skills: ["ws_list_files"],
      constraints: { localLLMOnly: false, hybridSearchForced: true, citationRequired: false, allowGeneralKnowledge: false },
    });
  });

  it("deletes a workspace", async () => {
    fetchMock.mockResolvedValue(ok({ message: "ok" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDeleteWorkspace(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync("w1");
    });

    const [url, init] = lastCall();
    expect(url).toContain("/api/workspaces/w1");
    expect(init.method).toBe("DELETE");
  });
});
