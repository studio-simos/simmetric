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
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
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

// jsdom non calcola il layout Tailwind: questo blocco fissa il contratto di
// classi dell'header compatto. Il controllo a 320px in un browser reale su
// /archives (nessuno scroll orizzontale, breadcrumb leggibile, PageActions
// visibile) resta la verifica manuale della fase (vedi 289-VALIDATION.md,
// Manual-Only Verifications).
describe("ArchivesPage header a 320px (contratto classi)", () => {
  it("compatta il bottone Nuovo archivio mantenendo PageActions visibili", async () => {
    mockApi();
    renderPage();

    await screen.findByText("Manuale");
    const header = document.querySelector("header");
    if (header === null) throw new Error("PageHeader did not render a <header>");
    const actions = header.children[header.children.length - 1] as HTMLElement;
    expect(actions).toHaveClass("shrink-0", "ml-auto");

    const createButton = within(header).getByRole("button", { name: "Nuovo archivio" });
    const createIcon = createButton.querySelector("svg");
    expect(createIcon).toHaveClass("sm:hidden");
    expect(createIcon).not.toHaveClass("mr-2");
    const createLabel = createButton.querySelector("span");
    expect(createLabel).toHaveClass("sr-only", "sm:not-sr-only");
    expect(createLabel).toHaveTextContent("Nuovo archivio");

    const languagePrefix = `${i18n.t("common.language")}: `;
    const themePrefix = i18n.t("common.themeCurrent").split("{{name}}")[0] ?? "";
    expect(
      within(actions).getByRole("button", {
        name: (accessibleName) => accessibleName.startsWith(languagePrefix),
      }),
    ).toBeInTheDocument();
    expect(
      within(actions).getByRole("button", {
        name: (accessibleName) => accessibleName.startsWith(themePrefix),
      }),
    ).toBeInTheDocument();

    const breadcrumbNav = within(header).getByRole("navigation");
    expect(breadcrumbNav).toHaveClass("min-w-0");
    expect(
      within(breadcrumbNav).getByRole("heading", { name: "Archivi" }),
    ).toHaveClass("min-w-0", "truncate");
  });
});
