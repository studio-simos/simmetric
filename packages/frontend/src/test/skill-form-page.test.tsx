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
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { SkillFormPage } from "@/components/skills/skill-form-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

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

/** A row the user can see in `accessible` but does not own. */
const ACCESSIBLE = {
  ...SKILL,
  id: "s2",
  slug: "condivisa",
  name: "Condivisa",
  userId: "u2",
  createdBy: "u2",
};

interface Fixture {
  permissions?: string[];
  custom?: unknown[];
  accessible?: unknown[];
  catalog?: unknown;
}

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const target = String(url);
    const method = init?.method ?? "GET";
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
          id: "u1",
          username: "anna",
          permissions: fixture.permissions ?? [
            "skill:read",
            "skill:create",
            "skill:write",
            "skill:delete",
          ],
          roles: [],
        }),
      );
    }
    if (target.endsWith("/workspaces") && method === "GET") {
      return Promise.resolve(json([]));
    }
    if (target.endsWith("/skills") && method === "GET") {
      return Promise.resolve(
        json(
          fixture.catalog ?? {
            builtin: [],
            custom: fixture.custom ?? [SKILL],
            accessible: fixture.accessible ?? [ACCESSIBLE],
          },
        ),
      );
    }
    if (target.endsWith("/skills") && method === "POST") {
      return Promise.resolve(json({}, 201));
    }
    if (target.includes("/skills/") && method === "PUT") {
      return Promise.resolve(json({}));
    }
    return Promise.resolve(json({}));
  });
}

function wrapperClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/**
 * Mounts the page on real routes so `useNavigate` has a history to move and the
 * breadcrumb links resolve like they do in the app.
 */
function renderAt(url: string, routes: Array<{ path: string; element: ReactNode }>) {
  const client = wrapperClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const children = routes.map((route) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: route.path,
      component: () => <SidebarProvider>{route.element}</SidebarProvider>,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: [url] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const LIST_ROUTE = { path: "/skills", element: <p>lista skill</p> };

function renderCreatePage() {
  return renderAt("/skills/new", [LIST_ROUTE, { path: "/skills/new", element: <SkillFormPage /> }]);
}

function renderEditPage(skillId = "s1") {
  return renderAt(`/skills/${skillId}/edit`, [
    LIST_ROUTE,
    { path: "/skills/$skillId/edit", element: <SkillFormPage skillId={skillId} /> },
  ]);
}

function lastBody(method: string) {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === method);
  return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  respond();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("renders the create form with a Skills breadcrumb", async () => {
  renderCreatePage();

  expect(await screen.findByRole("heading", { name: "Nuova skill" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Skills" })).toHaveAttribute("href", "/skills");
  expect(await screen.findByLabelText("Slug")).toBeInTheDocument();
});

it("shows the forbidden state without skill:create", async () => {
  respond({ permissions: ["skill:read"] });
  renderCreatePage();

  expect(await screen.findByText("Non hai il permesso per questa azione.")).toBeInTheDocument();
});

it("crea una skill con template, parametri e schema", async () => {
  const router = renderCreatePage();
  fireEvent.change(await screen.findByLabelText("Slug"), { target: { value: "traduci" } });
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Traduci" } });
  fireEvent.change(screen.getByLabelText("Descrizione"), { target: { value: "Traduce" } });
  fireEvent.change(screen.getByLabelText("Prompt"), {
    target: { value: "Traduci {{testo}} in italiano" },
  });
  fireEvent.change(await screen.findByLabelText("testo"), { target: { value: "ciao" } });
  fireEvent.click(screen.getByRole("button", { name: "Crea skill" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
  );
  expect(lastBody("POST")).toMatchObject({
    slug: "traduci",
    name: "Traduci",
    description: "Traduce",
    skillMode: "prompt",
    scope: "personal",
    config: {
      template: "Traduci {{testo}} in italiano",
      defaultParams: { testo: "ciao" },
      injectAs: "user",
    },
  });
  await waitFor(() => expect(router.state.location.pathname).toBe("/skills"));
});

it("edits an own custom skill and shows its name in the breadcrumb", async () => {
  renderEditPage();

  expect(await screen.findByRole("heading", { name: "Riassumi" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Skills" })).toHaveAttribute("href", "/skills");
  expect(await screen.findByDisplayValue("Riassumi {{titolo}}")).toBeInTheDocument();
});

it("saves an edit without sending the immutable slug", async () => {
  const router = renderEditPage();
  fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Riassunto" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  const body = lastBody("PUT");
  expect(body).not.toHaveProperty("slug");
  expect(body).toMatchObject({ name: "Riassunto" });
  await waitFor(() => expect(router.state.location.pathname).toBe("/skills"));
});

it("shows not-found for a skill outside the custom list", async () => {
  renderEditPage("s2");

  expect(await screen.findByText("Skill non trovata o non modificabile.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Torna alle skill" })).toHaveAttribute("href", "/skills");
});

it("shows not-found without skill:write", async () => {
  respond({ permissions: ["skill:read"] });
  renderEditPage();

  expect(await screen.findByText("Skill non trovata o non modificabile.")).toBeInTheDocument();
});

it("keeps slug immutable in edit", async () => {
  renderEditPage();

  const slug = await screen.findByLabelText("Slug");
  expect(slug).toBeDisabled();
  expect(slug).toHaveValue("riassumi");
});
