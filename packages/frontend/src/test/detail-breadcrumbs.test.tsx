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
  type AnyRoute,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchiveDetailPage } from "@/components/knowledge/archive-detail-page";
import { ArchivePageView } from "@/components/knowledge/archive-page-view";
import { SynthesisRunDetail } from "@/components/knowledge/synthesis-run-detail";
import { MarketplaceDetailPage } from "@/components/marketplace/marketplace-detail-page";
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

const archive = {
  id: "a1",
  name: "Manuale",
  slug: "manuale",
  description: "Il manuale del prodotto",
  _count: { pages: 1 },
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

const page = {
  id: "p1",
  archiveId: "a1",
  slug: "intro",
  title: "Introduzione",
  category: "concepts",
  bodyText: "# Benvenuto",
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

const run = {
  id: "r1",
  archiveId: "a1",
  name: "Prima sintesi",
  status: "COMPLETED",
  pagesRead: 4,
  pagesWritten: 2,
  tokensUsed: 1200,
  llmCallsUsed: 3,
  contradictionsFound: 0,
  createdAt: "2026-11-03T10:00:00Z",
  archive: { slug: "manuale", name: "Manuale" },
  previewJson: { changes: [], contradictions: [] },
};

const entry = {
  id: "e1",
  name: "Calendar Scheduler",
  url: "https://calendar.example/sse",
  transportType: "sse",
  description: "Gestisci eventi.",
  category: "Productivity",
  version: "0.5.0",
  author: "TimeWizard",
  authType: "none",
  oauthProvider: null,
  verificationTier: "unverified",
  healthStatus: "healthy",
  lastHealthError: null,
  isInstalled: false,
};

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions: [], roles: [] }));
    }
    if (url.endsWith("/api/archives/a1")) return Promise.resolve(ok(archive));
    if (url.endsWith("/api/archives/a1/pages/intro")) return Promise.resolve(ok(page));
    if (url.endsWith("/api/archives/a1/pages")) return Promise.resolve(ok([page]));
    if (url.endsWith("/api/synthesis/r1")) return Promise.resolve(ok(run));
    if (url.endsWith("/api/mcp-marketplace/e1")) return Promise.resolve(ok(entry));
    return Promise.resolve(ok([]));
  });
}

/**
 * Mounts `element` on the route `path` (matched at `url`, so route params get
 * real values); `extraPaths` are the other routes the trail links to.
 */
function renderRoute(path: string, url: string, extraPaths: string[], element: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const extras: AnyRoute[] = extraPaths.map((extra) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: extra,
      component: () => <p>altra pagina</p>,
    }),
  );
  const current = createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: () => <SidebarProvider>{element}</SidebarProvider>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([...extras, current]),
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

describe("detail breadcrumbs", () => {
  it("shows Strumenti / Archivi / <archivio> on an archive", async () => {
    mockApi();
    renderRoute(
      "/archives/$archiveId",
      "/archives/a1",
      ["/archives"],
      <ArchiveDetailPage archiveId="a1" />,
    );

    expect(await screen.findByRole("link", { name: "Archivi" })).toHaveAttribute(
      "href",
      "/archives",
    );
    expect(screen.getByRole("link", { name: "Strumenti" })).toHaveAttribute("href", "/strumenti");
    expect(screen.getByRole("link", { name: "Wiki" })).toHaveAttribute("href", "/knowledge-base");
    expect(screen.getByRole("heading", { name: "Manuale" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("link", { name: /torna agli archivi/i })).toBeNull();
  });

  it("shows Strumenti / Archivi / <archivio> / <pagina> on a wiki page", async () => {
    mockApi();
    renderRoute(
      "/archives/$archiveId/pages/$slug",
      "/archives/a1/pages/intro",
      ["/archives", "/archives/$archiveId"],
      <ArchivePageView archiveId="a1" slug="intro" />,
    );

    expect(await screen.findByRole("link", { name: "Archivi" })).toHaveAttribute(
      "href",
      "/archives",
    );
    expect(screen.getByRole("link", { name: "Wiki" })).toHaveAttribute("href", "/knowledge-base");
    expect(await screen.findByRole("link", { name: "Manuale" })).toHaveAttribute(
      "href",
      "/archives/a1",
    );
    expect(screen.getByRole("heading", { name: "Introduzione" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("link", { name: /torna all'archivio/i })).toBeNull();
  });

  it("shows Strumenti / Sintesi / <esecuzione> on a run", async () => {
    mockApi();
    renderRoute(
      "/synthesis/$runId",
      "/synthesis/r1",
      ["/synthesis"],
      <SynthesisRunDetail runId="r1" />,
    );

    expect(await screen.findByRole("link", { name: "Sintesi" })).toHaveAttribute(
      "href",
      "/synthesis",
    );
    expect(screen.getByRole("link", { name: "Wiki" })).toHaveAttribute("href", "/knowledge-base");
    expect(screen.getByRole("heading", { name: "Prima sintesi" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("link", { name: /torna alla sintesi/i })).toBeNull();
  });

  it("shows Strumenti / MCP Marketplace / <voce> on an entry", async () => {
    mockApi();
    renderRoute(
      "/mcp-marketplace/$entryId",
      "/mcp-marketplace/e1",
      ["/mcp-marketplace"],
      <MarketplaceDetailPage />,
    );

    expect(await screen.findByRole("link", { name: "MCP Marketplace" })).toHaveAttribute(
      "href",
      "/mcp-marketplace",
    );
    expect(await screen.findByRole("heading", { name: "Calendar Scheduler" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The return link inside the content is not a duplicated header arrow.
    expect(screen.getByRole("link", { name: /torna al catalogo/i })).toBeTruthy();
  });
});
