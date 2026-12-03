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
import { SynthesisRunDetail } from "@/components/knowledge/synthesis-run-detail";
import { SidebarProvider } from "@/components/ui/sidebar";
import { toast } from "sonner";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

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
  previewJson: {
    changes: [
      {
        pageSlug: "intro",
        action: "create",
        category: "concepts",
        title: "Introduzione",
        proposedContent: "# Proposto intro",
        confidence: "HIGH",
        sources: [{ fileName: "doc.pdf", ingestDate: "2026-11-01" }],
        approved: false,
      },
      {
        pageSlug: "clienti",
        action: "update",
        category: "entities",
        title: "Clienti",
        currentContent: "# Attuale clienti",
        proposedContent: "# Proposto clienti",
        confidence: "MEDIUM",
        sources: [],
        approved: false,
      },
    ],
    contradictions: [],
    budgetUsed: { pagesRead: 4, pagesWritten: 2, tokensUsed: 1200, llmCallsUsed: 3 },
  },
};

interface MockOptions {
  status?: string;
  permissions?: string[];
  approvePending?: boolean;
  approveError?: { status: number; message: string };
}

function mockApi({
  status = "COMPLETED",
  permissions = ["archive:write"],
  approvePending = false,
  approveError,
}: MockOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions, roles: [] }));
    }
    if (url.endsWith("/api/synthesis/r1") && method === "GET") {
      return Promise.resolve(ok({ ...run, status }));
    }
    if (url.endsWith("/approve") && method === "POST") {
      if (approvePending) return new Promise(() => {});
      if (approveError) {
        return Promise.resolve({
          ok: false,
          status: approveError.status,
          statusText: "Error",
          json: async () => ({ error: approveError.message }),
        } as Response);
      }
      return Promise.resolve(ok({}));
    }
    if (url.endsWith("/reject") && method === "POST") return Promise.resolve(ok({}));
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

function actionCalls(suffix: string): Array<[string, RequestInit]> {
  return fetchMock.mock.calls.filter(
    ([url, init]) => String(url).endsWith(suffix) && init?.method === "POST",
  ) as unknown as Array<[string, RequestInit]>;
}

describe("synthesis review", () => {
  it("keeps the content collapsed, then toggles current and proposed", async () => {
    mockApi();
    renderDetail();
    const intro = await screen.findByTestId("change-intro");
    const clienti = screen.getByTestId("change-clienti");
    // Collapsed by default: a large preview must not render every body.
    expect(within(intro).queryByText("Proposto intro")).toBeNull();

    fireEvent.click(within(intro).getByRole("button", { name: /mostra contenuto/i }));
    expect(within(intro).getByText("Proposto intro")).toBeTruthy();

    fireEvent.click(within(intro).getByRole("button", { name: "Attuale" }));
    expect(within(intro).getByText(/nessun contenuto attuale/i)).toBeTruthy();

    fireEvent.click(within(clienti).getByRole("button", { name: /mostra contenuto/i }));
    fireEvent.click(within(clienti).getByRole("button", { name: "Attuale" }));
    expect(within(clienti).getByText("Attuale clienti")).toBeTruthy();

    fireEvent.click(within(clienti).getByRole("button", { name: "Proposto" }));
    expect(within(clienti).getByText("Proposto clienti")).toBeTruthy();
  });

  it("approves exactly the selected pages", async () => {
    mockApi();
    renderDetail();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Seleziona Introduzione" }));
    fireEvent.click(screen.getByRole("button", { name: /approva selezionati/i }));

    await waitFor(() => expect(actionCalls("/approve")).toHaveLength(1));
    const [, init] = actionCalls("/approve")[0]!;
    expect(JSON.parse(String(init.body))).toEqual({ pageSlugs: ["intro"] });
  });

  it("approves everything with an empty body", async () => {
    mockApi();
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: /approva tutto/i }));

    await waitFor(() => expect(actionCalls("/approve")).toHaveLength(1));
    const [, init] = actionCalls("/approve")[0]!;
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("rejects the selected pages after confirmation", async () => {
    mockApi();
    renderDetail();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Seleziona Introduzione" }));
    fireEvent.click(screen.getByRole("button", { name: /rifiuta selezionati/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^rifiuta$/i }));

    await waitFor(() => expect(actionCalls("/reject")).toHaveLength(1));
    const [, init] = actionCalls("/reject")[0]!;
    expect(JSON.parse(String(init.body))).toEqual({ pageSlugs: ["intro"] });
  });

  it("keeps the actions disabled while the run is not actionable", async () => {
    mockApi({ status: "PENDING" });
    renderDetail();
    await screen.findByText(/in attesa e non ha ancora proposte/i);
    expect(screen.getByRole("button", { name: /approva tutto/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /rifiuta tutto/i })).toBeDisabled();
  });

  it("does not send a second approval while one is in flight", async () => {
    mockApi({ approvePending: true });
    renderDetail();
    const approveAll = await screen.findByRole("button", { name: /approva tutto/i });
    fireEvent.click(approveAll);
    fireEvent.click(approveAll);
    await waitFor(() => expect(actionCalls("/approve")).toHaveLength(1));
  });

  it("surfaces the server message when the run belongs to someone else and keeps the UI", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "id");
    mockApi({ approveError: { status: 404, message: "Synthesis run not found" } });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: /approva tutto/i }));

    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Synthesis run not found"));
    expect(screen.getByRole("button", { name: /approva tutto/i })).toBeEnabled();
    errorSpy.mockRestore();
  });

  it("hides the review controls without archive:write", async () => {
    mockApi({ permissions: [] });
    renderDetail();
    await screen.findByTestId("change-intro");
    expect(screen.queryByRole("button", { name: /approva tutto/i })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Seleziona Introduzione" })).toBeNull();
  });
});
