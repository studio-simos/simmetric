// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspacesPage } from "@/components/knowledge/workspaces-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let projects: Array<Record<string, unknown>> = [];
let workspaces: Array<Record<string, unknown>> = [];
const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
    useNavigate: () => navigateMock,
  };
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  navigateMock.mockClear();
  setToken("jwt");
  projects = [{ id: "p1", name: "Azienda", description: "Il gruppo", createdAt: "2026-11-03" }];
  workspaces = [
    {
      id: "w1",
      name: "Ops",
      projectId: "p1",
      project: { name: "Azienda" },
      _count: { chats: 2, documents: 3 },
      createdAt: "2026-11-03",
    },
  ];
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function mockApi({
  permissions = ["project:create", "workspace:create"],
  failProjects = false,
}: { permissions?: string[]; failProjects?: boolean } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions, roles: [] }));
    }
    if (url.endsWith("/api/projects") && method === "GET") {
      if (failProjects) {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok(projects));
    }
    if (url.endsWith("/api/projects") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { name: string };
      const created = { id: "p9", name: body.name, createdAt: "2026-11-03" };
      projects = [...projects, created];
      return Promise.resolve(ok(created, 201));
    }
    if (url.endsWith("/api/workspaces") && method === "GET") return Promise.resolve(ok(workspaces));
    if (url.endsWith("/api/workspaces") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { name: string; projectId: string };
      const created = {
        id: "w9",
        name: body.name,
        projectId: body.projectId,
        project: { name: "Azienda" },
        _count: { chats: 0, documents: 0 },
        createdAt: "2026-11-03",
      };
      workspaces = [...workspaces, created];
      return Promise.resolve(ok(created, 201));
    }
    return Promise.resolve(ok([]));
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SidebarProvider>
        <WorkspacesPage />
      </SidebarProvider>
    </QueryClientProvider>,
  );
}

describe("WorkspacesPage", () => {
  it("lists projects with their workspace count and workspaces with their counters", async () => {
    mockApi();
    renderPage();
    expect((await screen.findAllByText("Azienda")).length).toBeGreaterThan(0);
    expect(screen.getByText("1 workspace")).toBeTruthy();
    expect(screen.getByText("Ops")).toBeTruthy();
    expect(screen.getByText(/2 chat/)).toBeTruthy();
    expect(screen.getByText(/3 documenti/)).toBeTruthy();
  });

  it("opens the create project page", async () => {
    mockApi();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /nuovo progetto/i }));

    expect(navigateMock).toHaveBeenCalledWith({ to: "/workspaces/projects/new" });
  });

  it("opens the create workspace page", async () => {
    mockApi();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /nuovo workspace/i }));

    expect(navigateMock).toHaveBeenCalledWith({ to: "/workspaces/new" });
  });

  it("asks for a project first when there are none", async () => {
    projects = [];
    mockApi();
    renderPage();
    expect(await screen.findByText(/crea prima un progetto/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /nuovo workspace/i })).toBeNull();
    expect(screen.getByRole("button", { name: /nuovo progetto/i })).toBeTruthy();
  });

  it("hides the create buttons without the permissions", async () => {
    mockApi({ permissions: [] });
    renderPage();
    await screen.findAllByText("Azienda");
    expect(screen.queryByRole("button", { name: /nuovo progetto/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /nuovo workspace/i })).toBeNull();
  });

  it("offers a retry when the projects fail", async () => {
    mockApi({ failProjects: true });
    renderPage();
    expect(await screen.findByRole("button", { name: /riprova/i })).toBeTruthy();
  });
});
