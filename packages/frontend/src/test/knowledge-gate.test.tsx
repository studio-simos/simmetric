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
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function renderGate(sections?: string[], pending = false) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/roles/me/menu-sections")) {
      return pending
        ? new Promise(() => {})
        : Promise.resolve(ok({ menuSections: sections ?? [], settingsSections: [] }));
    }
    return Promise.resolve(ok({}));
  });
  const client = createQueryClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>Home</p>,
  });
  const documentsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/documents",
    component: () => (
      <KnowledgeGate section="documents">
        <p>Contenuto</p>
      </KnowledgeGate>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, documentsRoute]),
    history: createMemoryHistory({ initialEntries: ["/documents"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("KnowledgeGate", () => {
  it("shows a skeleton and never redirects while sections load", async () => {
    renderGate(undefined, true);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("shows an error with retry and does not redirect when sections fail", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/roles/me/menu-sections")) {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok({}));
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const documentsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/documents",
      component: () => (
        <KnowledgeGate section="documents">
          <p>Contenuto</p>
        </KnowledgeGate>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <p>Home</p> }),
        documentsRoute,
      ]),
      history: createMemoryHistory({ initialEntries: ["/documents"] }),
      context: { queryClient: client },
    });
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Impossibile caricare la conoscenza/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("redirects home when the section is missing", async () => {
    renderGate(["uploads"]);
    await waitFor(() => expect(screen.getByText("Home")).toBeTruthy());
  });

  it("renders the content when the section is present", async () => {
    renderGate(["documents"]);
    expect(await screen.findByText("Contenuto")).toBeTruthy();
  });
});
