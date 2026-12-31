// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, PLG-06) — the five catch-all states.
 *
 * The router is hand-built (root + the real `/$` route module) so the generated
 * tree is not needed. The registry is driven through its public seam: a spied
 * `apiGet` plus `ensureManifestFetched()` with a token, never a back door into
 * the store.
 */

import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { Route as CatchAllRouteImport } from "@/routes/$";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import * as api from "@/lib/api";
import {
  ensureManifestFetched,
  getManifestSnapshot,
  markPluginEntryFailed,
  resetManifest,
} from "@/lib/plugin-manifest";
import { createQueryClient } from "@/lib/query-client";

// The chunk never runs: the marker proves the route mounted the entry.
vi.mock("@/components/plugin/plugin-frontend-entry", () => ({
  default: ({ entry }: { entry: { id: string } }) => (
    <div data-testid="plugin-entry" data-entry-id={entry.id} />
  ),
}));

const ASSETS_BASE = "/api/plugin-assets/enterprise";
const LABEL = "SSO Configuration";

/** Every shipped locale names the page the same way: the crumb is deterministic. */
const LABELS = {
  it: LABEL,
  en: LABEL,
  es: LABEL,
  fr: LABEL,
  de: LABEL,
  pt: LABEL,
  ru: LABEL,
  zh: LABEL,
};

const SSO_ENTRY = {
  id: "sso-settings-panel",
  pluginId: "enterprise",
  slot: "app.route",
  moduleUrl: `${ASSETS_BASE}/sso-settings-panel.js`,
  routePath: "/sso",
  order: 10,
  labels: LABELS,
};

// D-06/D-07 fixtures: the parent dashboard and a child page that names it.
const PARENT_LABELS = { it: "Dash amministrazione", en: "Admin Dashboard" };
const CHILD_LABELS = { it: "Organizzazioni", en: "Organizations" };

const SAAS_PARENT_ENTRY = {
  id: "saas-admin-dashboard",
  pluginId: "saas",
  slot: "app.route",
  moduleUrl: `${ASSETS_BASE}/saas-admin-dashboard.js`,
  routePath: "/saas-admin",
  order: 10,
  labels: PARENT_LABELS,
};

const SAAS_CHILD_ENTRY = {
  id: "saas-organizations",
  pluginId: "saas",
  slot: "app.route",
  moduleUrl: `${ASSETS_BASE}/saas-organizations.js`,
  routePath: "/saas-organizations",
  order: 20,
  labels: CHILD_LABELS,
  breadcrumbParent: { routePath: "/saas-admin", labels: PARENT_LABELS },
};

async function seedReady(modules: unknown[]): Promise<void> {
  localStorage.setItem("token", "test-token");
  vi.spyOn(api, "apiGet").mockResolvedValue({
    frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules },
  });
  await ensureManifestFetched();
}

async function seedAbsent(): Promise<void> {
  localStorage.setItem("token", "test-token");
  vi.spyOn(api, "apiGet").mockRejectedValue(new api.ApiError(404, "Not Found"));
  await ensureManifestFetched();
}

async function renderCatchAll(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The file route carries its options, not its path/id: the generator injects
  // those, so the hand-built tree does the same thing the generated tree does.
  const splatRoute = CatchAllRouteImport.update({
    id: "/$",
    path: "/$",
    getParentRoute: () => rootRoute,
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([splatRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetManifest();
});

afterEach(() => {
  localStorage.clear();
  resetManifest();
  vi.restoreAllMocks();
});

describe("catch-all route /$", () => {
  it("renders nothing at all while the registry is unknown", async () => {
    const { container } = await renderCatchAll("/sso");
    await act(async () => {});

    // No chrome, no skeleton, no 404: absence is the only waiting state (D-09).
    // The provider wrapper the harness adds is the only node — the catch-all
    // itself contributes no text and no element.
    expect(container.textContent).toBe("");
    expect(container.querySelector("header")).toBeNull();
    expect(container.querySelector("main")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(i18n.t("common.notFound.title"))).toBeNull();
    expect(getManifestSnapshot().status).toBe("unknown");
  });

  it("mounts the matching app.route entry inside the host chrome", async () => {
    await seedReady([SSO_ENTRY]);

    const snapshot = getManifestSnapshot();
    expect(snapshot.status).toBe("ready");
    if (snapshot.status !== "ready") throw new Error("manifest did not become ready");
    // Anti-vacuity: the fixture really declares one module.
    expect(snapshot.manifest.modules).toHaveLength(1);

    const { container } = await renderCatchAll("/sso");

    const marker = await screen.findByTestId("plugin-entry");
    expect(marker).toHaveAttribute("data-entry-id", "sso-settings-panel");
    expect(container.querySelector("header")).not.toBeNull();
    expect(screen.getByRole("heading", { name: LABEL })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // No-field SSO entry: the trail stays Strumenti / page (direct child).
    const nav = screen.getByRole("navigation", { name: i18n.t("common.breadcrumb") });
    expect(within(nav).getByRole("link", { name: i18n.t("strumenti.breadcrumb.root") })).toHaveAttribute(
      "href",
      "/strumenti",
    );
    expect(within(nav).queryByRole("link", { name: LABEL })).toBeNull();
  });

  it("renders the shared 404 when no entry matches the pathname", async () => {
    await seedReady([{ ...SSO_ENTRY, id: "other-page", routePath: "/elsewhere" }]);

    await renderCatchAll("/sso");

    expect(await screen.findByText(i18n.t("common.notFound.title"))).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-entry")).toBeNull();
  });

  it("renders the shared 404 when the endpoint answers with no manifest", async () => {
    await seedAbsent();
    expect(getManifestSnapshot().status).toBe("absent");

    await renderCatchAll("/sso");

    expect(await screen.findByText(i18n.t("common.notFound.title"))).toBeInTheDocument();
  });

  it("falls into the shared 404 once the entry failed", async () => {
    await seedReady([SSO_ENTRY]);
    await renderCatchAll("/sso");
    expect(await screen.findByTestId("plugin-entry")).toBeInTheDocument();

    act(() => {
      markPluginEntryFailed("sso-settings-panel");
    });

    expect(await screen.findByText(i18n.t("common.notFound.title"))).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-entry")).toBeNull();
  });

  it("matches the same entry with one trailing slash", async () => {
    await seedReady([SSO_ENTRY]);

    await renderCatchAll("/sso/");

    expect(await screen.findByTestId("plugin-entry")).toHaveAttribute(
      "data-entry-id",
      "sso-settings-panel",
    );
  });

  it("links the plugin breadcrumb parent when the filtered manifest keeps it", async () => {
    await i18n.changeLanguage("it");
    await seedReady([SAAS_PARENT_ENTRY, SAAS_CHILD_ENTRY]);

    await renderCatchAll("/saas-organizations");

    expect(await screen.findByTestId("plugin-entry")).toHaveAttribute(
      "data-entry-id",
      "saas-organizations",
    );
    expect(screen.getByRole("link", { name: "Dash amministrazione" })).toHaveAttribute(
      "href",
      "/saas-admin",
    );
    expect(screen.getByRole("heading", { name: "Organizzazioni" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("renders the parent label as plain text when the parent entry is filtered out", async () => {
    await i18n.changeLanguage("it");
    await seedReady([SAAS_CHILD_ENTRY]);

    await renderCatchAll("/saas-organizations");

    expect(await screen.findByTestId("plugin-entry")).toBeInTheDocument();
    expect(screen.getByText("Dash amministrazione")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Dash amministrazione" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Organizzazioni" })).toBeInTheDocument();
  });

  it("omits the parent crumb when no parent entry exists and no label resolves", async () => {
    await i18n.changeLanguage("it");
    await seedReady([{ ...SAAS_CHILD_ENTRY, breadcrumbParent: { routePath: "/saas-admin" } }]);

    await renderCatchAll("/saas-organizations");

    expect(await screen.findByTestId("plugin-entry")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Percorso di navigazione" });
    expect(nav).toHaveTextContent("Organizzazioni");
    expect(nav).not.toHaveTextContent("/saas-admin");
    expect(within(nav).getByRole("link", { name: "Strumenti" })).toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: "Organizzazioni" })).toBeNull();
  });
});
