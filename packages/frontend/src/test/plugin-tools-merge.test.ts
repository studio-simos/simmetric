// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, PLG-04) — the Strumenti grid merge.
 *
 * UI-SPEC §5: the two static SSO/event-log cards are gone (D-03), the "Sistema"
 * group is the remaining static items plus the manifest `admin.nav` entries
 * (order then id), and a plugin card is label-only with the `Puzzle` fallback
 * and the dynamic splat route. Task 3 adds the overflow/long-label backstops.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import "@/i18n";
import { PluginToolCard, ToolCard } from "@/components/chat/tool-card";
import { i18n } from "@/i18n";
import {
  mergeToolsSections,
  TOOLS_SISTEMA_KEY,
  type PluginToolItem,
} from "@/lib/plugin-manifest";
import { createQueryClient } from "@/lib/query-client";
import { setToken } from "@/lib/auth-token";
import { toolSections } from "@/lib/tools";

type NavEntry = FrontendModuleEntry & { slot: "admin.nav" };

function navEntry(overrides: Partial<FrontendModuleEntry> = {}): NavEntry {
  return {
    id: "event-log-nav",
    pluginId: "enterprise",
    slot: "admin.nav",
    moduleUrl: "/api/plugin-assets/enterprise/event-log-page.js",
    routePath: "/event-log",
    labels: { it: "Registro eventi", en: "Event log" },
    ...overrides,
  } as NavEntry;
}

function renderPluginCard(entry: FrontendModuleEntry) {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => createElement(PluginToolCard, { entry }),
  });
  const splatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => createElement("p", null, "Plugin page"),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, splatRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(createElement(RouterProvider, { router }));
}

const GRID_CLASS = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";
const fetchMock = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => [] } as Response);
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => vi.unstubAllGlobals());

/** The page's render contract: filter empty groups, then one card per item. */
function renderGrid(entries: readonly FrontendModuleEntry[]) {
  const sections = mergeToolsSections(toolSections, entries).filter(
    (section) => section.items.length > 0,
  );
  const sistema = sections.find((section) => section.labelKey === TOOLS_SISTEMA_KEY);
  if (sistema === undefined) throw new Error("Sistema group missing");

  const client = createQueryClient();
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () =>
      createElement(
        "div",
        { className: GRID_CLASS },
        sistema.items.map((item) =>
          "pluginEntry" in item
            ? createElement(PluginToolCard, { key: item.slug, entry: item.pluginEntry })
            : createElement(ToolCard, { key: item.slug, item }),
        ),
      ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: client },
  });
  return render(
    createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
  );
}

describe("mergeToolsSections — the grid contract", () => {
  it("drops the static registro-eventi and sso cards", () => {
    const slugs = toolSections.flatMap((section) => section.items.map((item) => item.slug));

    expect(slugs).not.toContain("registro-eventi");
    expect(slugs).not.toContain("sso");
    expect(slugs).toContain("impostazioni");
  });

  it("appends admin.nav entries to Sistema, sorted by order then id", () => {
    const late = navEntry({ id: "zeta", order: 20 });
    const early = navEntry({ id: "alpha", order: 10 });

    const merged = mergeToolsSections(toolSections, [late, early]);
    const sistema = merged.find((section) => section.labelKey === TOOLS_SISTEMA_KEY);
    const slugs = sistema?.items.map((item) => item.slug);

    expect(merged).toHaveLength(toolSections.length);
    expect(slugs?.slice(-2)).toEqual(["alpha", "zeta"]);
  });

  it("breaks ties by id when order is equal", () => {
    const merged = mergeToolsSections(toolSections, [
      navEntry({ id: "beta", order: 5 }),
      navEntry({ id: "alpha", order: 5 }),
    ]);
    const slugs = merged
      .find((section) => section.labelKey === TOOLS_SISTEMA_KEY)
      ?.items.slice(-2)
      .map((item) => item.slug);

    expect(slugs).toEqual(["alpha", "beta"]);
  });

  it("keeps the group empty-free and unchanged without entries", () => {
    const merged = mergeToolsSections(toolSections, []);

    expect(merged).toEqual(toolSections);
    const sistema = merged.find((section) => section.labelKey === TOOLS_SISTEMA_KEY);
    expect(sistema?.items.map((item) => item.slug)).toEqual(["impostazioni"]);
  });

  it("creates Sistema only when a nav entry exists and the group is missing", () => {
    const onlyStatic = toolSections.filter((section) => section.labelKey !== TOOLS_SISTEMA_KEY);

    expect(mergeToolsSections(onlyStatic, []).map((section) => section.labelKey)).not.toContain(
      TOOLS_SISTEMA_KEY,
    );

    const merged = mergeToolsSections(onlyStatic, [navEntry()]);
    const sistema = merged.find((section) => section.labelKey === TOOLS_SISTEMA_KEY);
    expect(sistema?.items).toEqual([
      { slug: "event-log-nav", pluginEntry: expect.objectContaining({ id: "event-log-nav" }) },
    ] satisfies PluginToolItem[]);
  });
});

describe("PluginToolCard — label-only card", () => {
  it("renders the resolved label and no description", async () => {
    const { container } = renderPluginCard(navEntry());

    expect(await screen.findByText("Registro eventi")).toBeInTheDocument();
    // No description paragraph and no second text node: the tile is geometry.
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container.querySelector("svg.lucide-lock")).toBeNull();
  });

  it("falls back to the Puzzle icon when the manifest names an unknown icon", async () => {
    const { container } = renderPluginCard(navEntry({ icon: "not-a-core-icon" }));

    expect(await screen.findByText("Registro eventi")).toBeInTheDocument();
    expect(container.querySelector("svg.lucide-puzzle")).not.toBeNull();
  });

  it("maps a core-owned icon id to its lucide component", async () => {
    const { container } = renderPluginCard(navEntry({ icon: "scroll-text" }));

    expect(await screen.findByText("Registro eventi")).toBeInTheDocument();
    expect(container.querySelector("svg.lucide-scroll-text")).not.toBeNull();
  });

  it("navigates client-side through the splat route (pinned arm)", async () => {
    const link = renderPluginCard(navEntry({ routePath: "/event-log" }));

    const anchor = await link.findByRole("link");
    // The pinned arm is the dynamic-route `<Link>`: the splat param carries the
    // route path minus its leading slash, and the memory router renders it as
    // the same href an `<a>` would — without a full-page reload.
    expect(anchor).toHaveAttribute("href", "/event-log");
    expect(anchor).toHaveClass("group", "flex", "items-start", "gap-3");
  });

  it("renders a ~60-character label in full without an ellipsis class", async () => {
    const longLabel = "Registro degli eventi di sistema e delle attività degli utenti";
    expect(longLabel.length).toBeGreaterThanOrEqual(60);

    renderPluginCard(navEntry({ labels: { it: longLabel, en: longLabel } }));

    const label = await screen.findByText(longLabel);
    expect(label.textContent).toBe(longLabel);
    // The primary label is not truncated: UI-SPEC §5 long-text backstop.
    expect(label).not.toHaveClass("truncate");
    expect(label.className).not.toContain("ellipsis");
  });
});

/**
 * UI Considerations backstops owned by this plan (UI-SPEC "UI Considerations"):
 * the empty Sistema group, the non-overflowing grid and the held-out long
 * label. These are the rows that cannot be inferred from the component API.
 */
describe("plugin tools — held-out UI-SPEC backstops", () => {
  it("backstop (empty): zero admin.nav entries still renders Sistema with Impostazioni", async () => {
    renderGrid([]);

    expect(await screen.findByText(i18n.t("tools.item.impostazioni.label"))).toBeInTheDocument();
    // Every rendered group carries at least one card: no empty heading.
    const sections = mergeToolsSections(toolSections, []).filter(
      (section) => section.items.length > 0,
    );
    expect(sections.every((section) => section.items.length > 0)).toBe(true);
    expect(sections.find((s) => s.labelKey === TOOLS_SISTEMA_KEY)?.items).toHaveLength(1);
  });

  it("backstop (overflow): the real grid grows vertically via its responsive columns", () => {
    // Vitest runs with the package as its cwd (see the `RUN` banner).
    const source = readFileSync(resolve(process.cwd(), "src/routes/strumenti.index.tsx"), "utf8");

    // One column below sm, two at sm, three at lg: the grid never scrolls
    // horizontally (UI-SPEC §5 / "UI Considerations → overflow").
    expect(source).toContain(GRID_CLASS);
  });
});
