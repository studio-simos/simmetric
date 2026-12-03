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
import { AnalyticsGate } from "@/components/analytics/analytics-gate";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";
import { useAnalyticsTokens } from "@/queries/use-analytics";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const serverError = () =>
  ({
    ok: false,
    status: 500,
    statusText: "Server Error",
    json: async () => ({ error: "boom" }),
  }) as Response;

const me = (permissions: string[]) => ({
  id: "u1",
  username: "user",
  email: "user@example.com",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions,
});

/** A stand-in for Task 5's page: it is the component that issues the reads. */
function Probe() {
  useAnalyticsTokens(7);
  return <p>Contenuto analytics</p>;
}

interface RenderOptions {
  sections?: string[];
  permissions?: string[];
  sectionsPending?: boolean;
  sectionsError?: boolean;
  meError?: boolean;
  /** A 200 body this client cannot read; overrides the default sections body. */
  sectionsBody?: unknown;
  /** A 200 body this client cannot read; overrides the default profile body. */
  meBody?: unknown;
  noRetry?: boolean;
}

function renderGate({
  sections = ["analytics"],
  permissions = ["analytics:read"],
  sectionsPending = false,
  sectionsError = false,
  meError = false,
  sectionsBody,
  meBody,
  noRetry = false,
}: RenderOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/roles/me/menu-sections")) {
      if (sectionsPending) return new Promise(() => {});
      if (sectionsError) return Promise.resolve(serverError());
      return Promise.resolve(
        ok(
          sectionsBody !== undefined
            ? sectionsBody
            : { menuSections: sections, settingsSections: [] },
        ),
      );
    }
    if (url.endsWith("/auth/me")) {
      if (meError) return Promise.resolve(serverError());
      return Promise.resolve(ok(meBody !== undefined ? meBody : me(permissions)));
    }
    if (url.includes("/system/analytics/") || url.includes("/widgets/analytics/")) {
      return Promise.resolve(ok([]));
    }
    return Promise.resolve(ok({}));
  });

  const client = noRetry
    ? new QueryClient({ defaultOptions: { queries: { retry: false } } })
    : createQueryClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>Home</p>,
  });
  const analyticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/analytics",
    component: () => (
      <AnalyticsGate>
        <Probe />
      </AnalyticsGate>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, analyticsRoute]),
    history: createMemoryHistory({ initialEntries: ["/analytics"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const analyticsCalls = () =>
  fetchMock.mock.calls.filter(([input]) => {
    const url = String(input);
    return url.includes("/system/analytics/") || url.includes("/widgets/analytics/");
  });

describe("AnalyticsGate", () => {
  it("shows a skeleton and never redirects while the gate loads", async () => {
    renderGate({ sectionsPending: true });
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("shows a retry when the section request fails and does not redirect", async () => {
    renderGate({ sectionsError: true, noRetry: true });
    expect(await screen.findByText(/Impossibile caricare le statistiche/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
    expect(analyticsCalls()).toHaveLength(0);
  });

  it("shows a retry when the profile request fails and never mounts the page", async () => {
    renderGate({ meError: true, noRetry: true });
    expect(await screen.findByText(/Impossibile caricare le statistiche/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
    expect(analyticsCalls()).toHaveLength(0);
  });

  it("redirects home when the section is missing", async () => {
    renderGate({ sections: ["chat"] });
    await waitFor(() => expect(screen.getByText("Home")).toBeTruthy());
    expect(analyticsCalls()).toHaveLength(0);
  });

  it("shows the forbidden panel without the permission and issues no analytics request", async () => {
    renderGate({ permissions: [] });
    expect(await screen.findByText(/Non hai il permesso per consultare/)).toBeTruthy();
    expect(screen.queryByText("Contenuto analytics")).toBeNull();
    expect(analyticsCalls()).toHaveLength(0);
  });

  it("renders the children when section and permission are granted", async () => {
    renderGate();
    expect(await screen.findByText("Contenuto analytics")).toBeTruthy();
    // The probe really does read, so the "no request" assertions above are
    // about the missing permission, not about a child that never fetches.
    await waitFor(() => expect(analyticsCalls().length).toBeGreaterThan(0));
  });

  it("regards an unreadable sections body as unknown, not as a missing section", async () => {
    renderGate({ sectionsBody: { menuSections: undefined } });
    expect(await screen.findByText("Contenuto analytics")).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("regards a null sections body as unknown, not as a missing section", async () => {
    renderGate({ sectionsBody: null });
    expect(await screen.findByText("Contenuto analytics")).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("regards an unreadable profile body as unknown, not as a denial", async () => {
    renderGate({ meBody: {} });
    expect(await screen.findByText("Contenuto analytics")).toBeTruthy();
    expect(screen.queryByText(/Non hai il permesso/)).toBeNull();
  });

  it("regards a null profile body as unknown, not as a denial", async () => {
    renderGate({ meBody: null });
    expect(await screen.findByText("Contenuto analytics")).toBeTruthy();
    expect(screen.queryByText(/Non hai il permesso/)).toBeNull();
  });
});
