// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchivesPage } from "@/components/knowledge/archives-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let archives: Array<Record<string, unknown>> = [];

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  archives = [
    {
      id: "a1",
      name: "Manuale",
      slug: "manuale",
      description: "Il manuale",
      _count: { pages: 2 },
      createdAt: "2026-11-03T10:00:00Z",
      updatedAt: "2026-11-03T10:00:00Z",
    },
  ];
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function mockApi(permissions: string[] = ["archive:write", "archive:delete"]) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions, roles: [] }));
    }
    if (url.endsWith("/api/archives") && method === "GET") return Promise.resolve(ok(archives));
    if (url.endsWith("/api/archives") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { name: string; description?: string };
      const created = {
        id: "a9",
        slug: "nuovo",
        description: null,
        createdAt: "2026-11-03T10:00:00Z",
        updatedAt: "2026-11-03T10:00:00Z",
        ...body,
      };
      archives = [...archives, created];
      return Promise.resolve(ok(created, 201));
    }
    if (url.endsWith("/api/archives/a1") && method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { name?: string };
      archives = archives.map((archive) =>
        archive["id"] === "a1" ? { ...archive, ...body } : archive,
      );
      return Promise.resolve(ok(archives[0]));
    }
    if (url.endsWith("/api/archives/a1") && method === "DELETE") {
      archives = archives.filter((archive) => archive["id"] !== "a1");
      return Promise.resolve(ok({ message: "ok" }));
    }
    return Promise.resolve(ok([]));
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/archives",
    component: () => (
      <SidebarProvider>
        <ArchivesPage />
      </SidebarProvider>
    ),
  });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/archives/$archiveId",
    component: () => <p>dettaglio archivio</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ["/archives"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("ArchivesPage", () => {
  it("shows the page count of each archive", async () => {
    mockApi();
    renderPage();
    expect(await screen.findByText("Manuale")).toBeTruthy();
    expect(screen.getByText("2 pagine")).toBeTruthy();
  });

  it("opens an archive card", async () => {
    mockApi();
    const router = renderPage();
    fireEvent.click(await screen.findByRole("link", { name: /manuale/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/archives/a1"));
  });

  it("creates an archive from the empty state", async () => {
    archives = [];
    mockApi();
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /nuovo archivio/i }));
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Nuovo" } });
    fireEvent.click(screen.getByRole("button", { name: /^crea$/i }));

    expect(await screen.findByText("Nuovo")).toBeTruthy();
    const post = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/api/archives") && init?.method === "POST",
    );
    expect(post).toBeTruthy();
  });

  it("renames an archive", async () => {
    mockApi();
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /rinomina/i }));
    const input = await screen.findByLabelText("Nome");
    fireEvent.change(input, { target: { value: "Rinominato" } });
    fireEvent.click(screen.getByRole("button", { name: /^salva$/i }));

    expect(await screen.findByText("Rinominato")).toBeTruthy();
    const put = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/api/archives/a1") && init?.method === "PUT",
    );
    expect(put).toBeTruthy();
  });

  it("deletes an archive after confirmation", async () => {
    mockApi();
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /elimina/i }));
    fireEvent.click(await screen.findByRole("button", { name: /elimina archivio/i }));

    await waitFor(() => expect(screen.queryByText("Manuale")).toBeNull());
    const del = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/api/archives/a1") && init?.method === "DELETE",
    );
    expect(del).toBeTruthy();
  });

  it("hides the owner actions without the archive permissions", async () => {
    mockApi([]);
    renderPage();

    await screen.findByText("Manuale");
    expect(screen.queryByRole("button", { name: /rinomina/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /elimina/i })).toBeNull();
  });
});
