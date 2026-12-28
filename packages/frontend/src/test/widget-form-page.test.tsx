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
import { WidgetFormPage } from "@/components/widgets/widget-form-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const WIDGET = { id: "w1", name: "Widget sito", isActive: true, position: "bottom-right" };

interface Fixture {
  permissions?: string[];
  detail?: unknown;
  detailStatus?: number;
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
          permissions: fixture.permissions ?? ["widget:manage"],
          roles: [],
        }),
      );
    }
    if (target.endsWith("/widgets/w1") && method === "GET") {
      return Promise.resolve(
        json(fixture.detail === undefined ? WIDGET : fixture.detail, fixture.detailStatus ?? 200),
      );
    }
    if (target.endsWith("/widgets/w2") && method === "GET") {
      return Promise.resolve(json({ error: { message: "missing" } }, 404));
    }
    if (target.endsWith("/widgets") && method === "POST") {
      return Promise.resolve(json({}, 201));
    }
    if (target.includes("/widgets/") && method === "PUT") {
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

const LIST_ROUTE = { path: "/widgets", element: <p>lista widget</p> };

function renderCreatePage() {
  return renderAt("/widgets/new", [
    LIST_ROUTE,
    { path: "/widgets/new", element: <WidgetFormPage /> },
  ]);
}

function renderEditPage(widgetId = "w1") {
  return renderAt(`/widgets/${widgetId}/edit`, [
    LIST_ROUTE,
    { path: "/widgets/$widgetId/edit", element: <WidgetFormPage widgetId={widgetId} /> },
  ]);
}

function bodyOf(method: string) {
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

it("renders the create form with a Widget breadcrumb", async () => {
  renderCreatePage();

  expect(await screen.findByRole("heading", { name: "Nuovo widget" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Widget" })).toHaveAttribute("href", "/widgets");
  expect(await screen.findByLabelText("Nome")).toBeInTheDocument();
});

it("shows widgets.manageHint without widget:manage", async () => {
  respond({ permissions: ["widget:read"] });
  renderCreatePage();

  expect(
    await screen.findByText(
      "Puoi consultare e incorporare i widget; modificarli è riservato a chi ha il permesso widget:manage.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Nome")).not.toBeInTheDocument();
});

it("loads the detail for edit and shows the widget name in the trail", async () => {
  renderEditPage();

  expect(await screen.findByRole("heading", { name: "Widget sito" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Widget" })).toHaveAttribute("href", "/widgets");
  expect(await screen.findByDisplayValue("Widget sito")).toBeInTheDocument();
});

it("shows not-found for a missing widget", async () => {
  renderEditPage("w2");

  expect(await screen.findByText("Questo widget non esiste più.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Torna ai widget" })).toHaveAttribute("href", "/widgets");
});

it("keeps the credits tab admin-only", async () => {
  renderEditPage();

  expect(await screen.findByRole("tab", { name: "Generali" })).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Crediti" })).not.toBeInTheDocument();
});

it("shows the credits tab to an administrator", async () => {
  respond({ permissions: ["widget:manage", "admin:settings"] });
  renderEditPage();

  expect(await screen.findByRole("tab", { name: "Crediti" })).toBeInTheDocument();
});

it("shows the retry state when the detail request fails", async () => {
  respond({ detail: { error: { message: "boom" } }, detailStatus: 500 });
  renderEditPage();

  expect(
    await screen.findByText("Non è stato possibile leggere il widget da modificare."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("keeps an unreadable detail distinct from a missing one", async () => {
  respond({ detail: null });
  renderEditPage();

  expect(
    await screen.findByText("Il server ha restituito il widget in una forma che non so leggere."),
  ).toBeInTheDocument();
});

it("reports a failed request without calling the payload unreadable", async () => {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(
        json({ id: "u1", username: "anna", permissions: ["widget:manage"], roles: [] }),
      );
    }
    if (target.endsWith("/widgets/w1") && (init?.method ?? "GET") === "GET") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error("not json");
        },
      } as unknown as Response);
    }
    return Promise.resolve(json({}));
  });
  renderEditPage();

  expect(
    await screen.findByText("Non è stato possibile leggere il widget da modificare."),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Il server ha restituito il widget in una forma che non so leggere."),
  ).toBeNull();
});

it("creates a widget and returns to the list", async () => {
  const router = renderCreatePage();
  fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Nuovo" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
  );
  expect(bodyOf("POST")).toMatchObject({ name: "Nuovo", position: "bottom-right" });
  await waitFor(() => expect(router.state.location.pathname).toBe("/widgets"));
});

it("saves an edit and returns to the list", async () => {
  const router = renderEditPage();
  fireEvent.change(await screen.findByLabelText("Nome"), {
    target: { value: "Rinominato" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  expect(bodyOf("PUT")).toMatchObject({ name: "Rinominato", isActive: true });
  await waitFor(() => expect(router.state.location.pathname).toBe("/widgets"));
});

// ─── Quick 261116-prz — the chat-memory control on the Limiti tab ───────────
it("shows the four chat-memory choices on the Limiti tab, defaulting to days/1", async () => {
  renderEditPage();
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Limiti" }));
  expect(await screen.findByText("Memoria della chat")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Mai" })).not.toBeChecked();
  expect(screen.getByRole("radio", { name: "Ore" })).not.toBeChecked();
  expect(screen.getByRole("radio", { name: "Giorni" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Fine sessione" })).not.toBeChecked();
  expect(screen.getByLabelText("Memoria della chat")).toHaveValue("1");
});

it("sends the chosen hours/12 pair in the PUT body", async () => {
  renderEditPage();
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Limiti" }));
  fireEvent.click(await screen.findByRole("radio", { name: "Ore" }));
  fireEvent.change(screen.getByLabelText("Memoria della chat"), { target: { value: "12" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
  expect(bodyOf("PUT")).toMatchObject({ chatMemoryMode: "hours", chatMemoryValue: 12 });
});
