// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import {
  SKILLS_PALETTE_MAX_ROWS,
  SkillsPalette,
  type SkillsPaletteItem,
  type SkillsPaletteProps,
} from "@/components/chat/skills-palette";

// cmdk measures its list in the browser; jsdom has neither API.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => vi.unstubAllGlobals());

function skill(overrides: Partial<SkillsPaletteItem> = {}): SkillsPaletteItem {
  return { slug: "riassumi", name: "Riassumi", description: "Riassume un documento", ...overrides };
}

/**
 * The palette links to /skills, so it must render under a router. The `/skills`
 * route exists (as a no-op) so `<Link>` resolves against a real route tree.
 */
async function renderPalette(overrides: Partial<SkillsPaletteProps> = {}) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const onHighlightChange = vi.fn();
  const onRetry = vi.fn();
  const props: SkillsPaletteProps = {
    open: true,
    query: "/",
    items: [skill()],
    loading: false,
    error: false,
    onRetry,
    highlightIndex: 0,
    onHighlightChange,
    onSelect,
    onClose,
    listId: "skills-palette-listbox",
    optionIdPrefix: "skills-palette-option-",
    ...overrides,
  };

  const rootRoute = createRootRoute({
    component: () => (
      <>
        <SkillsPalette {...props} />
        <Outlet />
      </>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const skillsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/skills",
    component: () => null,
  });
  const mcpConnectionsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/mcp-connections",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, skillsRoute, mcpConnectionsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);

  // The footer's manage link is the one node present in every state, so it is
  // the reliable "the palette mounted" signal for the loading/error arms too.
  await screen.findAllByRole("link", { name: i18n.t("chat.skillsPalette.manageLink") });
  return { onSelect, onClose, onHighlightChange, onRetry };
}

describe("SkillsPalette", () => {
  it("filtra per slug", async () => {
    await renderPalette({
      query: "/traduci",
      items: [
        skill({ slug: "traduci", name: "Alfa", description: "Beta" }),
        skill({ slug: "riassumi", name: "Riassumi", description: "Gamma" }),
      ],
    });

    expect(screen.getByTestId("skills-palette-item-traduci")).toBeInTheDocument();
    expect(screen.queryByTestId("skills-palette-item-riassumi")).toBeNull();
  });

  it("filtra per nome", async () => {
    await renderPalette({
      query: "/riassumi",
      items: [
        skill({ slug: "alfa", name: "Riassumi", description: "Gamma" }),
        skill({ slug: "beta", name: "Traduci", description: "Delta" }),
      ],
    });

    expect(screen.getByTestId("skills-palette-item-alfa")).toBeInTheDocument();
    expect(screen.queryByTestId("skills-palette-item-beta")).toBeNull();
  });

  it("filtra per descrizione", async () => {
    await renderPalette({
      query: "/riassume",
      items: [
        skill({ slug: "alfa", name: "Beta", description: "Riassume un documento" }),
        skill({ slug: "beta", name: "Gamma", description: "Traduce un testo" }),
      ],
    });

    expect(screen.getByTestId("skills-palette-item-alfa")).toBeInTheDocument();
    expect(screen.queryByTestId("skills-palette-item-beta")).toBeNull();
  });

  it("mostra al massimo dieci righe quando ce ne sono dodici", async () => {
    const items = Array.from({ length: 12 }, (_, index) =>
      skill({ slug: `skill-${index}`, name: `Skill ${index}`, description: `Descrizione ${index}` }),
    );
    await renderPalette({ query: "/", items });

    expect(screen.getAllByRole("option")).toHaveLength(SKILLS_PALETTE_MAX_ROWS);
    expect(screen.queryByTestId("skills-palette-item-skill-10")).toBeNull();
    expect(screen.queryByTestId("skills-palette-item-skill-11")).toBeNull();
  });

  it("seleziona una riga e chiude, senza inviare", async () => {
    const { onSelect, onClose } = await renderPalette({
      query: "/",
      items: [skill({ slug: "riassumi" })],
    });

    fireEvent.click(screen.getByTestId("skills-palette-item-riassumi"));

    expect(onSelect).toHaveBeenCalledWith("riassumi");
    expect(onClose).toHaveBeenCalled();
  });

  it("chiude con Escape", async () => {
    const { onClose } = await renderPalette({ query: "/", items: [skill()] });

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).toHaveBeenCalled();
  });

  it("mostra il caricamento", async () => {
    await renderPalette({ loading: true, items: [] });

    expect(screen.getByRole("status")).toHaveTextContent(i18n.t("chat.skillsPalette.loading"));
  });

  it("mostra l'errore e permette di riprovare", async () => {
    const { onRetry } = await renderPalette({ error: true, items: [] });

    expect(screen.getByRole("status")).toHaveTextContent(i18n.t("chat.skillsPalette.loadError"));

    fireEvent.click(screen.getByRole("button", { name: i18n.t("common.retry") }));

    expect(onRetry).toHaveBeenCalled();
  });

  it("mostra lo stato vuoto con il link alla gestione delle skill", async () => {
    await renderPalette({ query: "/nessuna", items: [skill()] });

    const empty = screen.getByTestId("skills-palette-empty");
    expect(empty).toHaveTextContent(i18n.t("chat.skillsPalette.empty"));
    expect(
      within(empty).getByRole("link", { name: i18n.t("chat.skillsPalette.manageLink") }),
    ).toBeInTheDocument();
  });

  it("non lascia uno spazio vuoto quando la descrizione manca", async () => {
    await renderPalette({
      query: "/",
      items: [skill({ slug: "vuota", name: "Vuota", description: "" })],
    });

    const row = screen.getByTestId("skills-palette-item-vuota");
    expect(row).toHaveTextContent("/vuota");
    expect(row).toHaveTextContent("Vuota");
    expect(row.children).toHaveLength(2);
  });

  it("espone il listbox etichettato e le righe come opzioni", async () => {
    const label = i18n.t("chat.skillsPalette.listLabel");
    const { onHighlightChange } = await renderPalette({
      query: "/",
      highlightIndex: 0,
      items: [skill({ slug: "riassumi", name: "Riassumi" }), skill({ slug: "traduci", name: "Traduci" })],
    });

    const list = screen.getByRole("listbox", { name: label });
    expect(list).toHaveAttribute("aria-label", label);

    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(2);

    const first = screen.getByTestId("skills-palette-item-riassumi");
    expect(first).toHaveAttribute("id", "skills-palette-option-riassumi");
    expect(first).toHaveAttribute("aria-selected", "true");

    const second = screen.getByTestId("skills-palette-item-traduci");
    expect(second).toHaveAttribute("aria-selected", "false");

    fireEvent.mouseEnter(second);
    expect(onHighlightChange).toHaveBeenCalledWith(1);
  });

  it("mostra il segnale dei connettori nascosti con il link alle connessioni", async () => {
    const { onClose } = await renderPalette({
      items: [],
      hiddenConnectorProviders: ["google"],
    });

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(i18n.t("chat.skillsPalette.connectorHidden"));

    const link = within(status).getByRole("link", {
      name: i18n.t("chat.skillsPalette.connectorHiddenCta"),
    });
    expect(link).toHaveAttribute("href", "/mcp-connections");

    fireEvent.click(link);
    expect(onClose).toHaveBeenCalled();
  });

  it("non mostra il segnale dei connettori nascosti quando la lista è vuota o assente", async () => {
    await renderPalette({ items: [skill()] });

    expect(screen.queryByText(i18n.t("chat.skillsPalette.connectorHidden"))).toBeNull();
    expect(
      screen.queryByRole("link", { name: i18n.t("chat.skillsPalette.connectorHiddenCta") }),
    ).toBeNull();
  });
});
