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
import { MarketplacePage } from "@/components/marketplace/marketplace-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: (message: string) => toastError(message),
  },
}));

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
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
  category: "productivity",
  version: "1.0.0",
  author: "Test",
  authType: "none",
  oauthProvider: null,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
  verificationTier: "official",
  healthStatus: "unknown",
  lastHealthError: null,
  availabilityStatus: "available",
  availabilityNote: null,
  isInstalled: false,
};

type MeArm = "admin" | "non-admin" | "loading" | "error";

interface MockOptions {
  catalog?: unknown[];
  installResponse?: () => Promise<Response>;
}

function mockApi(arm: MeArm, options: MockOptions = {}) {
  const catalog = options.catalog ?? [catalogRow];
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      if (arm === "loading") return new Promise(() => {});
      if (arm === "error") return Promise.resolve(fail());
      return Promise.resolve(ok(meFixture(arm === "admin" ? ["admin:settings"] : [])));
    }
    if (url.endsWith("/workspaces")) return Promise.resolve(ok([{ id: "w1", name: "W" }]));
    if (url.includes("/mcp-marketplace?")) return Promise.resolve(ok(catalog));
    if (url.endsWith("/install") && options.installResponse) return options.installResponse();
    if (url.endsWith("/auth/auth-config")) return Promise.resolve(ok({}));
    if (url.includes("/roles/me/menu-sections")) {
      return Promise.resolve(ok({ menuSections: [], settingsSections: [] }));
    }
    return Promise.resolve(ok({}));
  });
}

async function renderPage(arm: MeArm, options: MockOptions = {}) {
  await i18n.changeLanguage("it");
  mockApi(arm, options);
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

describe("MarketplacePage canonical sections and availability", () => {
  const rows = [
    {
      ...catalogRow,
      id: "e-design",
      name: "Canva MCP",
      category: "design",
      availabilityStatus: "available",
    },
    {
      ...catalogRow,
      id: "e-prod",
      name: "Notion MCP",
      category: "productivity",
      availabilityStatus: "available",
    },
    {
      ...catalogRow,
      id: "e-legacy",
      name: "Legacy MCP",
      category: "Utility Tools",
      availabilityStatus: "available",
    },
  ];

  it("renders sections in canonical order with localized headings and omits empty sections", async () => {
    await renderPage("admin", { catalog: rows });

    const headings = await screen.findAllByRole("heading", { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Produttività",
      "Design",
      "Altro",
    ]);
    expect(screen.getByRole("heading", { name: "Produttività" })).toHaveAttribute(
      "id",
      "marketplace-category-productivity",
    );

    const productivity = screen.getByRole("region", { name: "Produttività" });
    expect(within(productivity).getByText("Notion MCP")).toBeInTheDocument();
    expect(within(productivity).queryByText("Canva MCP")).toBeNull();

    expect(screen.queryByRole("heading", { name: "Comunicazione" })).toBeNull();
  });

  it("renders localized category chips in a labelled group and keeps single selection", async () => {
    await renderPage("admin", { catalog: rows });
    await screen.findByText("Canva MCP");

    const group = screen.getByRole("group", { name: "Filtra per categoria" });
    expect(within(group).getByRole("button", { name: "Tutte" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "Produttività" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "Design" })).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "Altro" })).toBeInTheDocument();

    fireEvent.click(within(group).getByRole("button", { name: "Design" }));
    await waitFor(() => expect(screen.queryByText("Notion MCP")).toBeNull());
    expect(screen.getByText("Canva MCP")).toBeInTheDocument();
  });

  it("shows the localized Other badge with the raw legacy category as plain text", async () => {
    await renderPage("admin", { catalog: rows });

    const card = (await screen.findByText("Legacy MCP")).closest("li") as HTMLElement;
    expect(within(card).getByText("Altro")).toBeInTheDocument();
    expect(within(card).getByText("Utility Tools")).toBeInTheDocument();
  });

  it("shows the availability badge and note, disables Install with aria-describedby and never opens the dialog", async () => {
    const unavailable = {
      ...catalogRow,
      id: "e-unavail",
      name: "Figma MCP",
      category: "design",
      availabilityStatus: "unavailable",
      availabilityNote: "Needs a partner agreement.",
    };
    await renderPage("admin", { catalog: [unavailable] });

    const card = (await screen.findByText("Figma MCP")).closest("li") as HTMLElement;
    expect(within(card).getByText("Non disponibile")).toBeInTheDocument();
    const note = within(card).getByText("Needs a partner agreement.");
    expect(note).toHaveAttribute("id", "marketplace-availability-e-unavail");

    const install = within(card).getByRole("button", { name: "Installa" });
    expect(install).toBeDisabled();
    expect(install).toHaveAttribute("aria-describedby", "marketplace-availability-e-unavail");

    fireEvent.click(install);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps Install enabled for an available entry and opens the install dialog", async () => {
    await renderPage("admin");

    const card = (await screen.findByText("Esempio MCP")).closest("li") as HTMLElement;
    const install = within(card).getByRole("button", { name: "Installa" });
    expect(install).toBeEnabled();

    fireEvent.click(install);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("maps a provider_unavailable 409 to the unavailable toast before the conflict arm", async () => {
    await renderPage("admin", {
      installResponse: () =>
        Promise.resolve({
          ok: false,
          status: 409,
          statusText: "Conflict",
          json: async () => ({ error: "not available", code: "provider_unavailable" }),
        } as Response),
    });

    const card = (await screen.findByText("Esempio MCP")).closest("li") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: "Installa" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Questo server non è ancora disponibile per l'installazione.",
      ),
    );
  });

  it("keeps the 320px layout contract classes on sections, chips, badges and notes", async () => {
    const unavailable = {
      ...catalogRow,
      id: "e-unavail",
      availabilityStatus: "unavailable",
      availabilityNote: "A very long availability note that must wrap inside the card.",
    };
    await renderPage("admin", { catalog: [unavailable] });
    await screen.findByText("Esempio MCP");

    const group = screen.getByRole("group", { name: "Filtra per categoria" });
    expect(group).toHaveClass("flex-wrap");
    expect(screen.getByRole("heading", { level: 2 })).toHaveClass("break-words");

    const card = screen.getByText("Esempio MCP").closest("li") as HTMLElement;
    expect(card).toHaveClass("min-w-0");
    const note = screen.getByText("A very long availability note that must wrap inside the card.");
    expect(note).toHaveClass("break-words");
    expect(note).not.toHaveClass("whitespace-nowrap");
    expect(within(card).getByText("Non disponibile").parentElement).toHaveClass("flex-wrap");
  });
});
