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
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchivePageView } from "@/components/knowledge/archive-page-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const notFound = () =>
  ({
    ok: false,
    status: 404,
    statusText: "Not Found",
    json: async () => ({ error: "Page not found" }),
  }) as Response;

const page = {
  id: "p1",
  archiveId: "a1",
  slug: "intro",
  title: "Introduzione",
  category: "concepts",
  bodyText: "# Benvenuto\n\nVedi [[clienti]] e [[boh]].",
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

const pages = [
  {
    id: "p2",
    archiveId: "a1",
    slug: "clienti",
    title: "Clienti",
    category: "entities",
    bodyText: "x",
  },
];

function mockApi({
  missing = false,
  body = page.bodyText,
  permissions = [],
}: { missing?: boolean; body?: string; permissions?: string[] } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions, roles: [] }));
    }
    if (url.endsWith("/api/archives/a1/pages/intro")) {
      return Promise.resolve(missing ? notFound() : ok({ ...page, bodyText: body }));
    }
    if (url.endsWith("/api/archives/a1/pages")) return Promise.resolve(ok(pages));
    return Promise.resolve(ok([]));
  });
}

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const viewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/archives/$archiveId/pages/$slug",
    component: () => (
      <SidebarProvider>
        <ArchivePageView archiveId="a1" slug="intro" />
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([viewRoute]),
    history: createMemoryHistory({ initialEntries: ["/archives/a1/pages/intro"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("ArchivePageView", () => {
  it("renders the page and its known wikilinks as internal links", async () => {
    mockApi();
    renderView();
    expect(await screen.findByRole("heading", { name: "Introduzione" })).toBeTruthy();
    const link = await screen.findByRole("link", { name: /clienti/i });
    expect(link.getAttribute("href")).toBe("/archives/a1/pages/clienti");
  });

  it("leaves an unknown wikilink as plain text", async () => {
    mockApi();
    renderView();
    expect(await screen.findByText(/\[\[boh\]\]/)).toBeTruthy();
    expect(screen.getByTitle("Pagina non ancora creata")).toBeTruthy();
  });

  it("shows the empty body state", async () => {
    mockApi({ body: "" });
    renderView();
    expect(await screen.findByText(/questa pagina non ha contenuto/i)).toBeTruthy();
  });

  it("opens the editor for users who can write", async () => {
    mockApi({ permissions: ["archive:write"] });
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /modifica pagina/i }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Salva" })).toBeTruthy();
  });

  it("shows the not-found state", async () => {
    mockApi({ missing: true });
    renderView();
    expect(await screen.findByText(/pagina non trovata/i)).toBeTruthy();
  });
});
