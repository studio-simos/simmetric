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
import { MarketplaceDetailPage } from "@/components/marketplace/marketplace-detail-page";
import { SidebarProvider } from "@/components/ui/sidebar";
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
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const meFixture = {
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
  permissions: ["admin:settings"],
};

function entryFixture(
  isInstalled: boolean,
  staticAuth = false,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "e1",
    name: "Esempio MCP",
    url: "https://mcp.example.com/mcp",
    transportType: "streamable-http",
    description: "Server di esempio",
    category: "Utility",
    version: "1.0.0",
    author: "Test",
    authType: staticAuth ? "static" : "none",
    oauthProvider: null,
    authHeaderName: staticAuth ? "X-Api-Key" : "Authorization",
    authValuePrefix: staticAuth ? "" : "Bearer ",
    verificationTier: "official",
    healthStatus: "unknown",
    lastHealthError: null,
    availabilityStatus: "available",
    availabilityNote: null,
    isInstalled,
    ...overrides,
  };
}

interface MockOptions {
  installed?: boolean;
  staticEntry?: boolean;
  testResponse?: () => Promise<Response>;
  availabilityStatus?: string;
  availabilityNote?: string | null;
  category?: string;
  installResponse?: () => Promise<Response>;
}

function mockApi({
  installed = false,
  staticEntry = false,
  testResponse,
  availabilityStatus,
  availabilityNote,
  category,
  installResponse,
}: MockOptions = {}) {
  const overrides: Record<string, unknown> = {};
  if (availabilityStatus !== undefined) overrides["availabilityStatus"] = availabilityStatus;
  if (availabilityNote !== undefined) overrides["availabilityNote"] = availabilityNote;
  if (category !== undefined) overrides["category"] = category;
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) return Promise.resolve(ok(meFixture));
    if (url.endsWith("/api/workspaces")) return Promise.resolve(ok([{ id: "w1", name: "Team" }]));
    if (url.endsWith("/test")) {
      return testResponse ? testResponse() : Promise.resolve(ok({ success: true, toolCount: 4 }));
    }
    if (url.endsWith("/uninstall")) {
      return Promise.resolve(ok({ message: "MCP server uninstalled" }));
    }
    if (url.endsWith("/install") && installResponse) return installResponse();
    if (url.endsWith("/install")) return Promise.resolve(ok({}));
    if (url.startsWith("/api/mcp-marketplace/e1")) {
      return Promise.resolve(ok(entryFixture(installed, staticEntry, overrides)));
    }
    return Promise.resolve(ok({}));
  });
}

function renderDetail() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/mcp-marketplace/$entryId",
    component: () => (
      <SidebarProvider>
        <MarketplaceDetailPage />
      </SidebarProvider>
    ),
  });
  const catalogRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/mcp-marketplace",
    component: () => <p>catalogo</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute, catalogRoute]),
    history: createMemoryHistory({ initialEntries: ["/mcp-marketplace/e1"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, client };
}

describe("MarketplaceDetailPage", () => {
  it("offers Disinstalla for an installed entry and posts the workspace to uninstall", async () => {
    mockApi({ installed: true });
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Disinstalla" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/mcp-marketplace/e1/uninstall",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ workspaceId: "w1" }),
        }),
      ),
    );
  });

  it("offers Installa when the entry is not installed", async () => {
    mockApi({ installed: false });
    renderDetail();

    expect(await screen.findByRole("button", { name: "Installa" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Disinstalla" })).toBeNull();
  });

  it("links the MCP Marketplace intermediate crumb to the catalog", async () => {
    mockApi({ installed: false });
    renderDetail();

    expect(await screen.findByRole("link", { name: "MCP Marketplace" })).toHaveAttribute(
      "href",
      "/mcp-marketplace",
    );
  });

  it("carries the active workspace in the detail request", async () => {
    mockApi();
    renderDetail();

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input]) => String(input) === "/api/mcp-marketplace/e1?workspaceId=w1",
        ),
      ).toBe(true),
    );
  });

  it("probes the entry and toasts the tool count, then re-reads it", async () => {
    mockApi({ testResponse: () => Promise.resolve(ok({ success: true, toolCount: 4 })) });
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Prova" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("4 strumenti disponibili"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/mcp-marketplace/e1/test",
      expect.objectContaining({ method: "POST" }),
    );
    await waitFor(() => {
      const detailCalls = fetchMock.mock.calls.filter(
        ([input]) => String(input) === "/api/mcp-marketplace/e1?workspaceId=w1",
      );
      expect(detailCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("toasts the server message when the probe fails", async () => {
    mockApi({
      testResponse: () => Promise.resolve(ok({ success: false, error: "Connection timed out" })),
    });
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Prova" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Connection timed out"));
  });

  it("disables the button while the probe runs", async () => {
    let resolveProbe: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      resolveProbe = resolve;
    });
    mockApi({ testResponse: () => pending });
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Prova" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Verifica in corso…" })).toBeDisabled(),
    );

    await act(async () => {
      resolveProbe(ok({ success: true, toolCount: 0 }));
    });

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("0 strumenti disponibili"));
  });
});

// ─── quick 261117-stu: static entry install prompt ──────────────────

describe("MarketplaceDetailPage — static credential install (quick 261117-stu)", () => {
  it("requires the credential before installing a static entry, then posts it", async () => {
    mockApi({ staticEntry: true });
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Installa" }));
    const dialog = await screen.findByRole("dialog");

    // Empty field: inline error, nothing is sent.
    fireEvent.click(within(dialog).getByRole("button", { name: "Installa" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/richiede una credenziale/i);
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith("/install")),
    ).toBe(false);

    fireEvent.change(within(dialog).getByLabelText("Chiave API o token"), {
      target: { value: "s3cr3t" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/mcp-marketplace/e1/install",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ workspaceId: "w1", credential: "s3cr3t" }),
        }),
      ),
    );
  });
});

// ─── phase 293 (MCP-03/MCP-04): availability and canonical category ──

describe("MarketplaceDetailPage — availability and canonical category", () => {
  it("shows the Availability field for an available entry with no badge or note", async () => {
    mockApi();
    renderDetail();

    expect(await screen.findByText("Disponibilità")).toBeInTheDocument();
    expect(screen.getByText("Disponibile")).toBeInTheDocument();
    expect(screen.queryByText("Non disponibile")).toBeNull();
    expect(screen.queryByText("Needs a partner agreement.")).toBeNull();
  });

  it("renders the availability badge, note, field and a disabled Install for a non-available entry", async () => {
    mockApi({
      availabilityStatus: "unavailable",
      availabilityNote: "Needs a partner agreement.",
    });
    renderDetail();

    expect(await screen.findAllByText("Non disponibile")).toHaveLength(2);
    const note = screen.getByText("Needs a partner agreement.");
    expect(note).toHaveAttribute("id", "marketplace-detail-availability-note");
    expect(screen.getByText("Disponibilità")).toBeInTheDocument();

    const install = screen.getByRole("button", { name: "Installa" });
    expect(install).toBeDisabled();
    expect(install).toHaveAttribute("aria-describedby", "marketplace-detail-availability-note");

    fireEvent.click(install);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the badge and field without a note for a non-available entry with no note", async () => {
    mockApi({ availabilityStatus: "partner_gated" });
    renderDetail();

    expect(await screen.findAllByText("Solo partner")).toHaveLength(2);
    expect(screen.getByText("Disponibilità")).toBeInTheDocument();
    const install = screen.getByRole("button", { name: "Installa" });
    expect(install).toBeDisabled();
    expect(install).not.toHaveAttribute("aria-describedby");
  });

  it("renders the stored note on an available entry without disabling Install", async () => {
    mockApi({ availabilityStatus: "available", availabilityNote: "Works with the free plan." });
    renderDetail();

    expect(await screen.findByText("Works with the free plan.")).toBeInTheDocument();
    expect(screen.queryByText("Non disponibile")).toBeNull();
    expect(screen.getByRole("button", { name: "Installa" })).toBeEnabled();
  });

  it("localizes the category field and appends the raw legacy label as plain text", async () => {
    mockApi({ category: "Utility" });
    renderDetail();

    const dt = await screen.findByText("Categoria");
    expect(dt.nextElementSibling?.textContent).toBe("Altro · Utility");
  });

  it("shows only the localized label for a canonical category", async () => {
    mockApi({ category: "design" });
    renderDetail();

    const dt = await screen.findByText("Categoria");
    expect(dt.nextElementSibling?.textContent).toBe("Design");
  });

  it("maps a provider_unavailable 409 to the unavailable toast before the conflict arm", async () => {
    mockApi({
      installResponse: () =>
        Promise.resolve({
          ok: false,
          status: 409,
          statusText: "Conflict",
          json: async () => ({ error: "not available", code: "provider_unavailable" }),
        } as Response),
    });
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Installa" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Questo server non è ancora disponibile per l'installazione.",
      ),
    );
  });

  it("keeps the 320px layout contract classes on the dl, note and category dd", async () => {
    mockApi({
      availabilityStatus: "unavailable",
      availabilityNote: "A very long availability note that must wrap inside the detail page.",
      category: "Utility",
    });
    renderDetail();

    const note = await screen.findByText(
      "A very long availability note that must wrap inside the detail page.",
    );
    expect(note).toHaveClass("break-words");
    expect(note).not.toHaveClass("whitespace-nowrap");

    const dl = screen.getByText("Disponibilità").closest("dl") as HTMLElement;
    expect(dl).toHaveClass("sm:grid-cols-2");

    const categoryDd = screen.getByText("Categoria").nextElementSibling as HTMLElement;
    expect(categoryDd).toHaveClass("break-words");
  });
});
