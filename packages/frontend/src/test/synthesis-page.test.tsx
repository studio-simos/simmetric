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
import { SynthesisPage } from "@/components/knowledge/synthesis-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let runs: Array<Record<string, unknown>> = [];

const run = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  archiveId: `a-${id}`,
  name: `Esecuzione ${id}`,
  status: "COMPLETED",
  pagesRead: 3,
  pagesWritten: 2,
  tokensUsed: 900,
  llmCallsUsed: 2,
  contradictionsFound: 0,
  previewJson: null,
  createdAt: "2026-11-03T10:00:00Z",
  archive: { slug: "manuale", name: "Manuale" },
  ...overrides,
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  runs = [run("r1"), run("r2", { archiveId: "a-2", archive: { slug: "altro", name: "Altro" } })];
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function mockApi(permissions: string[] = ["archive:write"]) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions, roles: [] }));
    }
    if (url.includes("/api/synthesis/status") && method === "GET") {
      return Promise.resolve(ok(runs));
    }
    if (url.endsWith("/api/synthesis/pending/count")) return Promise.resolve(ok({ count: 1 }));
    if (url.match(/\/api\/synthesis\/r\d+$/) && method === "DELETE") {
      const id = url.split("/").at(-1);
      runs = runs.filter((item) => item["id"] !== id);
      return Promise.resolve(ok({ message: "ok" }));
    }
    if (url.endsWith("/rename") && method === "PATCH") {
      const id = url.split("/").at(-2);
      const body = JSON.parse(String(init?.body)) as { name: string };
      runs = runs.map((item) => (item["id"] === id ? { ...item, name: body.name } : item));
      return Promise.resolve(ok({}));
    }
    return Promise.resolve(ok([]));
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/synthesis",
    component: () => (
      <SidebarProvider>
        <SynthesisPage />
      </SidebarProvider>
    ),
  });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/synthesis/$runId",
    component: () => <p>dettaglio esecuzione</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ["/synthesis"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, client };
}

describe("SynthesisPage", () => {
  it("lists the runs with status, archive and counters", async () => {
    mockApi();
    renderPage();
    expect(await screen.findByText("Esecuzione r1")).toBeTruthy();
    expect(screen.getAllByText("Completata").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Manuale").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2 pagine scritte/).length).toBe(2);
  });

  it("filters by archive and by status", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Esecuzione r1");

    fireEvent.change(screen.getByLabelText("Archivio"), { target: { value: "Altro" } });
    expect(screen.queryByText("Esecuzione r1")).toBeNull();
    expect(screen.getByText("Esecuzione r2")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Archivio"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("Stato"), { target: { value: "PENDING" } });
    expect(screen.getByText(/nessuna esecuzione/i)).toBeTruthy();
  });

  it("opens a run", async () => {
    mockApi();
    const { router } = renderPage();
    fireEvent.click(await screen.findByRole("link", { name: /esecuzione r1/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/synthesis/r1"));
  });

  it("renames a run inline", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Esecuzione r1");

    fireEvent.click(screen.getAllByRole("button", { name: /rinomina esecuzione/i })[0]!);
    const input = screen.getByLabelText("Nome esecuzione");
    fireEvent.change(input, { target: { value: "Rinominata" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("Rinominata")).toBeTruthy();
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(patch).toBeTruthy();
  });

  it("deletes a run after confirmation", async () => {
    mockApi();
    renderPage();
    await screen.findByText("Esecuzione r1");

    fireEvent.click(screen.getAllByRole("button", { name: /elimina esecuzione/i })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: /elimina definitivamente/i }));
    await waitFor(() => expect(screen.queryByText("Esecuzione r1")).toBeNull());
  });

  it("shows the empty state", async () => {
    runs = [];
    mockApi();
    renderPage();
    expect(await screen.findByText(/nessuna esecuzione/i)).toBeTruthy();
  });

  it("hides the owner actions without archive:write", async () => {
    mockApi([]);
    renderPage();
    await screen.findByText("Esecuzione r1");
    expect(screen.queryByRole("button", { name: /rinomina esecuzione/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /elimina esecuzione/i })).toBeNull();
  });
});
