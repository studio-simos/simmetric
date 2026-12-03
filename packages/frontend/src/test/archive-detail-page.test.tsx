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
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchiveDetailPage } from "@/components/knowledge/archive-detail-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  // jsdom has no object URLs; the dialog test downloads through them.
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: () => "blob:export",
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: () => {},
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const notFound = () =>
  ({
    ok: false,
    status: 404,
    statusText: "Not Found",
    json: async () => ({ error: "Archive not found" }),
  }) as Response;

const archive = {
  id: "a1",
  name: "Manuale",
  slug: "manuale",
  description: "Il manuale del prodotto",
  _count: { pages: 2 },
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

const pages = [
  {
    id: "p1",
    archiveId: "a1",
    slug: "intro",
    title: "Introduzione",
    category: "concepts",
    bodyText: "# Intro",
    createdAt: "2026-11-03T10:00:00Z",
    updatedAt: "2026-11-03T10:00:00Z",
  },
  {
    id: "p2",
    archiveId: "a1",
    slug: "clienti",
    title: "Clienti",
    category: "entities",
    bodyText: "# Clienti",
    createdAt: "2026-11-03T10:00:00Z",
    updatedAt: "2026-11-03T10:00:00Z",
  },
];

function mockApi({
  missing = false,
  permissions = [],
}: {
  missing?: boolean;
  permissions?: string[];
} = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions, roles: [] }));
    }
    if (url.endsWith("/api/archives/a1")) {
      return Promise.resolve(missing ? notFound() : ok(archive));
    }
    if (url.endsWith("/api/archives/a1/pages")) return Promise.resolve(ok(pages));
    if (url.includes("/api/archives/a1/export?format=")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        blob: async () => new Blob(["archive-bytes"], { type: "application/pdf" }),
      } as Response);
    }
    if (url.endsWith("/api/archives/a1/config")) {
      return Promise.resolve(
        ok({
          agentPersona: "balanced",
          purpose: "Documentare",
          scope: "Solo clienti",
          schemaPrompt: "Regole",
          linkingDensity: { min: 0.005, max: 0.15 },
        }),
      );
    }
    return Promise.resolve(ok([]));
  });
}

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/archives/$archiveId",
    component: () => (
      <SidebarProvider>
        <ArchiveDetailPage archiveId="a1" />
      </SidebarProvider>
    ),
  });
  const pageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/archives/$archiveId/pages/$slug",
    component: () => <p>lettura pagina</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute, pageRoute]),
    history: createMemoryHistory({ initialEntries: ["/archives/a1"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, client };
}

describe("ArchiveDetailPage", () => {
  it("shows the archive header and its pages", async () => {
    mockApi();
    renderDetail();
    expect(await screen.findByRole("heading", { name: "Manuale" })).toBeTruthy();
    expect(screen.getByText("2 pagine")).toBeTruthy();
    expect(screen.getByText("Introduzione")).toBeTruthy();
  });

  it("opens the ingestion dialog with the permissions both endpoints need", async () => {
    mockApi({ permissions: ["archive:write", "document:write"] });
    renderDetail();
    await screen.findByText("Introduzione");

    fireEvent.click(screen.getByRole("button", { name: /aggiungi all'archivio/i }));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/carica un documento o importa un indirizzo/i)).toBeTruthy();
  });

  it("hides the ingestion action without document:write", async () => {
    mockApi({ permissions: ["archive:write"] });
    renderDetail();
    await screen.findByText("Introduzione");

    expect(screen.queryByRole("button", { name: /aggiungi all'archivio/i })).toBeNull();
    expect(screen.getByRole("button", { name: /nuova pagina/i })).toBeTruthy();
  });

  it("hides the ingestion action without archive:write", async () => {
    mockApi();
    renderDetail();
    await screen.findByText("Introduzione");

    expect(screen.queryByRole("button", { name: /aggiungi all'archivio/i })).toBeNull();
  });

  it("shows the four archive tabs", async () => {
    mockApi();
    renderDetail();
    await screen.findByText("Introduzione");

    for (const name of ["Pagine", "Job", "Grafo", "Configurazione"]) {
      expect(screen.getByRole("tab", { name })).toBeTruthy();
    }
  });

  it("opens the export dialog from the header", async () => {
    mockApi();
    renderDetail();
    await screen.findByText("Introduzione");

    fireEvent.click(screen.getByRole("button", { name: /esporta archivio/i }));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/scegli il formato/i)).toBeTruthy();
  });

  it("chooses the PDF format and downloads it from the dialog", async () => {
    mockApi();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderDetail();
    await screen.findByText("Introduzione");

    fireEvent.click(screen.getByRole("button", { name: /esporta archivio/i }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "PDF" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /scarica/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/archives/a1/export?format=pdf",
        expect.objectContaining({ headers: { Authorization: "Bearer jwt" } }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the OCR queue of the archive", async () => {
    mockApi();
    renderDetail();
    await screen.findByText("Introduzione");

    // Radix activates tabs on mousedown, not on a bare click.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Job" }));

    expect(await screen.findByRole("heading", { name: "Elaborazioni OCR" })).toBeTruthy();
    expect(await screen.findByText("Nessuna elaborazione")).toBeTruthy();
  });

  it("filters the pages by category", async () => {
    mockApi();
    renderDetail();
    await screen.findByText("Introduzione");

    fireEvent.click(screen.getByRole("button", { name: "Concetti" }));
    expect(screen.queryByText("Clienti")).toBeNull();
    expect(screen.getByText("Introduzione")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tutte" }));
    expect(screen.getByText("Clienti")).toBeTruthy();
  });

  it("opens a page", async () => {
    mockApi();
    const { router } = renderDetail();
    fireEvent.click(await screen.findByRole("link", { name: /introduzione/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/archives/a1/pages/intro"));
  });

  it("drops a cached archive that disappeared on refetch", async () => {
    let missing = false;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(ok({ id: "u1", username: "admin", permissions: [], roles: [] }));
      }
      if (url.endsWith("/api/archives/a1"))
        return Promise.resolve(missing ? notFound() : ok(archive));
      return Promise.resolve(ok(pages));
    });
    const { client } = renderDetail();
    expect(await screen.findByRole("heading", { name: "Manuale" })).toBeTruthy();

    missing = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: queryKeys.archives.detail("a1") });
    });

    expect(await screen.findByText(/archivio non trovato/i)).toBeTruthy();
  });

  it("shows the not-found state for a missing archive", async () => {
    mockApi({ missing: true });
    renderDetail();
    expect(await screen.findByText(/archivio non trovato/i)).toBeTruthy();
  });

  it("shows the empty state for an archive without pages", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(ok({ id: "u1", username: "admin", permissions: [], roles: [] }));
      }
      if (url.endsWith("/api/archives/a1"))
        return Promise.resolve(ok({ ...archive, _count: { pages: 0 } }));
      return Promise.resolve(ok([]));
    });
    renderDetail();
    expect(await screen.findByText(/nessuna pagina/i)).toBeTruthy();
  });
});
