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
import { SynthesisRunDetail } from "@/components/knowledge/synthesis-run-detail";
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
    json: async () => ({ error: "Synthesis run not found" }),
  }) as Response;

const baseRun = {
  id: "r1",
  archiveId: "a1",
  name: "Prima sintesi",
  status: "COMPLETED",
  pagesRead: 4,
  pagesWritten: 2,
  tokensUsed: 1200,
  llmCallsUsed: 3,
  contradictionsFound: 1,
  createdAt: "2026-11-03T10:00:00Z",
  archive: { slug: "manuale", name: "Manuale" },
  previewJson: {
    changes: [
      {
        pageSlug: "intro",
        action: "create",
        category: "concepts",
        title: "Introduzione",
        proposedContent: "# Ciao",
        confidence: "HIGH",
        sources: [{ fileName: "doc.pdf", ingestDate: "2026-11-01" }],
        approved: false,
      },
    ],
    contradictions: [
      {
        pageSlug: "intro",
        claimA: { text: "Il prezzo è 10", source: "listino.pdf", date: "2026-11-01" },
        claimB: { text: "Il prezzo è 12", source: "offerta.pdf", date: "2026-11-02" },
        confidence: "HIGH",
      },
    ],
    budgetUsed: { pagesRead: 4, pagesWritten: 2, tokensUsed: 1200, llmCallsUsed: 3 },
  },
};

function mockApi({ missing = false, run = baseRun }: { missing?: boolean; run?: unknown } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions: [], roles: [] }));
    }
    if (url.endsWith("/api/synthesis/r1")) {
      return Promise.resolve(missing ? notFound() : ok(run));
    }
    return Promise.resolve(ok([]));
  });
}

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/synthesis/$runId",
    component: () => (
      <SidebarProvider>
        <SynthesisRunDetail runId="r1" />
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute]),
    history: createMemoryHistory({ initialEntries: ["/synthesis/r1"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("SynthesisRunDetail", () => {
  it("shows the header, the budget and the contradictions", async () => {
    mockApi();
    renderDetail();

    expect(await screen.findByRole("heading", { name: "Prima sintesi" })).toBeTruthy();
    expect(screen.getByText(/Manuale/)).toBeTruthy();
    expect(screen.getByText("Completata")).toBeTruthy();
    expect(screen.getByText("1200")).toBeTruthy();
    expect(screen.getByText("Il prezzo è 10")).toBeTruthy();
    expect(screen.getByText("Il prezzo è 12")).toBeTruthy();
    expect(screen.getByText(/listino\.pdf/)).toBeTruthy();
    expect(screen.getAllByText("Alta").length).toBeGreaterThanOrEqual(1);
  });

  it("explains why a pending run cannot be reviewed", async () => {
    mockApi({ run: { ...baseRun, status: "PENDING", previewJson: null } });
    renderDetail();
    expect(await screen.findByText(/in attesa e non ha ancora proposte/i)).toBeTruthy();
  });

  it("shows the not-found state for a missing run", async () => {
    mockApi({ missing: true });
    renderDetail();
    expect(await screen.findByText(/esecuzione non trovata/i)).toBeTruthy();
  });

  it("renders even when the preview is malformed", async () => {
    mockApi({ run: { ...baseRun, previewJson: "{rotto" } });
    renderDetail();
    expect(await screen.findByRole("heading", { name: "Prima sintesi" })).toBeTruthy();
    expect(screen.getByText(/nessuna contraddizione/i)).toBeTruthy();
  });
});
