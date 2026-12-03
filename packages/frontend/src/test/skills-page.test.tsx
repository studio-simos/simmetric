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
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { SkillsPage } from "@/components/skills/skills-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const ME = {
  id: "u1",
  username: "anna",
  email: "a@b.it",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: ["skill:read", "skill:create", "skill:write", "skill:delete"],
};

const SKILL = {
  id: "s1",
  slug: "riassumi",
  name: "Riassumi",
  description: "Riassume un documento",
  scope: "personal",
  isEnabled: true,
  workspaceId: null,
  userId: "u1",
  createdBy: "u1",
  config: { template: "Riassumi {{titolo}}", defaultParams: { titolo: "contratto" } },
  inputSchema: { properties: {}, required: [] },
};

function respond() {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) return Promise.resolve(json(ME));
    if (target.endsWith("/skills") && (!init?.method || init.method === "GET")) {
      return Promise.resolve(
        json({
          builtin: [
            {
              name: "rag_search",
              displayName: "Ricerca RAG",
              description: "Cerca",
              type: "builtin",
            },
          ],
          custom: [SKILL],
          accessible: [],
        }),
      );
    }
    if (target.endsWith("/workspaces")) return Promise.resolve(json([]));
    if (target.endsWith("/skills") && init?.method === "POST")
      return Promise.resolve(json({}, 201));
    if (target.includes("/skills/") && init?.method === "DELETE")
      return Promise.resolve(json({ ok: true }));
    return Promise.resolve(json({}));
  });
}

/**
 * The list navigates to real routes, so the tests mount it on a router rather
 * than a bare component: `useNavigate` needs a history to move.
 */
function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const routes = [
    { path: "/skills", element: <SkillsPage /> },
    { path: "/skills/new", element: <p>nuova skill</p> },
    { path: "/skills/$skillId/edit", element: <p>modifica skill</p> },
  ].map((route) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: route.path,
      component: () => <SidebarProvider>{route.element}</SidebarProvider>,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/skills"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  respond();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("elenca le skill dell'utente e il catalogo integrato", async () => {
  renderList();
  expect(await screen.findByText("Riassumi")).toBeInTheDocument();
  expect(screen.getByText("Ricerca RAG")).toBeInTheDocument();
});

it("navigates to the create page", async () => {
  const router = renderList();
  fireEvent.click(await screen.findByRole("button", { name: "Nuova skill" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/skills/new"));
});

it("navigates to the edit page of an own skill", async () => {
  const router = renderList();
  fireEvent.click(await screen.findByRole("button", { name: "Modifica" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/skills/s1/edit"));
});

it("l'eliminazione chiede conferma prima di cancellare", async () => {
  renderList();
  fireEvent.click(await screen.findByRole("button", { name: "Elimina" }));
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Conferma" }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true),
  );
});
