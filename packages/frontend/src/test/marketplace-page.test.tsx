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
import { MarketplacePage } from "@/components/marketplace/marketplace-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const fail = () =>
  ({
    ok: false,
    status: 500,
    statusText: "Server Error",
    json: async () => ({ error: "boom" }),
  }) as Response;

const meFixture = (permissions: string[]) => ({
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions,
});

const catalogRow = {
  id: "e1",
  name: "Esempio MCP",
  url: "https://mcp.example.com/mcp",
  transportType: "streamable-http",
  description: "Server di esempio",
  category: "Utility",
  version: "1.0.0",
  author: "Test",
  authType: "none",
  oauthProvider: null,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
  verificationTier: "official",
  healthStatus: "unknown",
  lastHealthError: null,
  isInstalled: false,
};

type MeArm = "admin" | "non-admin" | "loading" | "error";

function mockApi(arm: MeArm) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      if (arm === "loading") return new Promise(() => {});
      if (arm === "error") return Promise.resolve(fail());
      return Promise.resolve(ok(meFixture(arm === "admin" ? ["admin:settings"] : [])));
    }
    if (url.endsWith("/workspaces")) return Promise.resolve(ok([{ id: "w1", name: "W" }]));
    if (url.includes("/mcp-marketplace?")) return Promise.resolve(ok([catalogRow]));
    if (url.endsWith("/auth/auth-config")) return Promise.resolve(ok({}));
    if (url.includes("/roles/me/menu-sections")) {
      return Promise.resolve(ok({ menuSections: [], settingsSections: [] }));
    }
    return Promise.resolve(ok({}));
  });
}

async function renderPage(arm: MeArm) {
  await i18n.changeLanguage("it");
  mockApi(arm);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <MarketplacePage />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/next/"] }),
    basepath: "/next",
  });
  await router.load();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client };
}

describe("MarketplacePage cross-links", () => {
  it("offers an admin the connections link under the /next base path and keeps New entry unchanged", async () => {
    await renderPage("admin");

    const connections = await screen.findByRole("link", {
      name: "Gestisci le connessioni MCP",
    });
    expect(connections).toHaveAttribute("href", "/next/mcp-connections");
    expect(connections).toHaveAttribute("data-testid", "marketplace-connections-cta");

    const create = screen.getByRole("link", { name: "Nuova voce" });
    expect(create).toHaveAttribute("href", "/next/mcp-marketplace/new");
  });

  it("hides the connections link from a non-admin after the catalog loads", async () => {
    await renderPage("non-admin");

    expect(await screen.findByText("Esempio MCP")).toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-connections-cta")).toBeNull();
    expect(screen.queryByRole("link", { name: "Nuova voce" })).toBeNull();
  });

  it("hides the connections link while the profile is loading", async () => {
    await renderPage("loading");

    expect(await screen.findByRole("status")).toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-connections-cta")).toBeNull();
  });

  it("hides the connections link when the profile request fails", async () => {
    await renderPage("error");

    expect(
      await screen.findByText("Non è stato possibile leggere il tuo profilo."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("marketplace-connections-cta")).toBeNull();
  });
});
