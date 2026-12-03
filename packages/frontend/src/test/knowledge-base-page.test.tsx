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
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { KnowledgeBasePage } from "@/components/knowledge/knowledge-base-page";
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

const archive = (index: number) => ({
  id: `a${index}`,
  name: `Archivio ${index}`,
  slug: `archivio-${index}`,
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
});

interface RenderOptions {
  body?: unknown;
  pending?: boolean;
  error?: boolean;
}

function renderHub({ body = [archive(1)], pending = false, error = false }: RenderOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/synthesis/pending/count")) return Promise.resolve(ok({ count: 3 }));
    if (url.endsWith("/api/archives")) {
      if (pending) return new Promise(() => {});
      if (error) {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok(body));
    }
    return Promise.resolve(ok([]));
  });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const hubRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/knowledge-base",
    component: () => (
      <SidebarProvider>
        <KnowledgeBasePage />
      </SidebarProvider>
    ),
  });
  const archivesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/archives",
    component: () => <p>elenco archivi</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([hubRoute, archivesRoute]),
    history: createMemoryHistory({ initialEntries: ["/knowledge-base"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("KnowledgeBasePage", () => {
  it("lists at most six recent archives", async () => {
    renderHub({ body: Array.from({ length: 8 }, (_, index) => archive(index + 1)) });
    expect(await screen.findAllByTestId("archive-recent")).toHaveLength(6);
    expect(screen.getByText("Archivio 1")).toBeTruthy();
  });

  it("links the synthesis card and shows the pending count", async () => {
    renderHub();
    const link = await screen.findByTestId("synthesis-hub");
    expect(link.getAttribute("href")).toBe("/synthesis");
    expect(await screen.findByText("3 in attesa")).toBeTruthy();
  });

  it("links the archives card to the full list", async () => {
    renderHub();
    const link = await screen.findByTestId("archives-hub");
    expect(link.getAttribute("href")).toBe("/archives");
  });

  it("shows the empty state with a call to action", async () => {
    renderHub({ body: [] });
    expect(await screen.findByText(/nessun archivio/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /crea il primo archivio/i })).toBeTruthy();
  });

  it("shows a loading state while the archives are in flight", async () => {
    renderHub({ pending: true });
    expect(await screen.findByRole("status")).toBeTruthy();
  });

  it("offers a retry when the list fails", async () => {
    renderHub({ error: true });
    expect(await screen.findByRole("button", { name: /riprova/i })).toBeTruthy();
  });
});
