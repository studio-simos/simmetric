// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspacesPage } from "@/components/knowledge/workspaces-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let projects: Array<Record<string, unknown>> = [];
let workspaces: Array<Record<string, unknown>> = [];

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
    useNavigate: () => () => undefined,
  };
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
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

function mockApi({ denyProjectDelete = false }: { denyProjectDelete?: boolean } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        ok({
          id: "u1",
          username: "admin",
          permissions: ["project:create", "workspace:create"],
          roles: [],
        }),
      );
    }
    if (url.endsWith("/api/projects") && method === "GET") return Promise.resolve(ok(projects));
    if (url.endsWith("/api/workspaces") && method === "GET") return Promise.resolve(ok(workspaces));
    if (url.endsWith("/api/projects/p1") && method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { name?: string };
      projects = projects.map((project) => ({ ...project, ...body }));
      return Promise.resolve(ok(projects[0]));
    }
    if (url.endsWith("/api/projects/p1") && method === "DELETE") {
      if (denyProjectDelete) {
        return Promise.resolve({
          ok: false,
          status: 403,
          statusText: "Forbidden",
          json: async () => ({ error: "Hai bisogno del ruolo amministratore" }),
        } as Response);
      }
      projects = projects.filter((project) => project["id"] !== "p1");
      return Promise.resolve(ok({ message: "ok" }));
    }
    if (url.endsWith("/api/workspaces/w1") && method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { name?: string };
      workspaces = workspaces.map((workspace) => ({ ...workspace, ...body }));
      return Promise.resolve(ok(workspaces[0]));
    }
    if (url.endsWith("/api/workspaces/w1") && method === "DELETE") {
      workspaces = [];
      return Promise.resolve(ok({ message: "ok" }));
    }
    if (url.endsWith("/api/workspaces/w1/access") && method === "GET") {
      return Promise.resolve(
        ok([
          {
            userId: "u1",
            username: "anna",
            role: "editor",
            grantedAt: "2026-11-03T10:00:00.000Z",
            grantedBy: "u0",
          },
        ]),
      );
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

describe("workspaces management", () => {
  it("renames a project", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Azienda");

    fireEvent.click(screen.getByRole("button", { name: "Rinomina progetto" }));
    const input = screen.getByLabelText("Nome");
    fireEvent.change(input, { target: { value: "Rinominato" } });
    fireEvent.click(screen.getByRole("button", { name: /salva/i }));

    expect(await screen.findByText("Rinominato")).toBeTruthy();
  });

  it("renames a workspace", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Ops");

    fireEvent.click(screen.getByRole("button", { name: "Rinomina workspace" }));
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Nuovo nome" } });
    fireEvent.click(screen.getByRole("button", { name: /salva/i }));

    expect(await screen.findByText("Nuovo nome")).toBeTruthy();
  });

  it("deletes a workspace after confirmation", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Ops");

    fireEvent.click(screen.getByRole("button", { name: "Elimina workspace" }));
    fireEvent.click(await screen.findByRole("button", { name: /elimina definitivamente/i }));

    await waitFor(() => expect(screen.queryByText("Ops")).toBeNull());
  });

  it("deletes a project after confirmation", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Azienda");

    fireEvent.click(screen.getByRole("button", { name: "Elimina progetto" }));
    fireEvent.click(await screen.findByRole("button", { name: /elimina definitivamente/i }));

    await waitFor(() => expect(screen.queryByText("Azienda")).toBeNull());
  });

  it("keeps the delete dialog open with the server message when denied", async () => {
    mockApi({ denyProjectDelete: true });
    renderPage();
    await screen.findByText("Azienda");

    fireEvent.click(screen.getByRole("button", { name: "Elimina progetto" }));
    fireEvent.click(await screen.findByRole("button", { name: /elimina definitivamente/i }));

    expect(await screen.findByText(/ruolo amministratore/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /elimina definitivamente/i })).toBeTruthy();
  });

  it("opens the access dialog from the workspace row", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Ops");

    fireEvent.click(screen.getByRole("button", { name: "Gestisci accessi" }));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(await screen.findByText("anna")).toBeTruthy();
  });
});
