// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, PLG-04) — the settings rail merge.
 *
 * UI-SPEC §4: plugin `settings.section` entries attach to the community row
 * named by `slotParent` (never a second row), an unknown parent appends to the
 * last group, siblings sort by `order` then `id`, no group is ever created and
 * `settings.subsection` is never a rail row. Zero entries must leave the rail
 * byte-identical: that identity is what keeps Community unchanged.
 */

import { createElement, Fragment, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import "@/i18n";
import { SettingsSectionBody } from "@/components/settings/settings-section-body";
import { SettingsSectionNav } from "@/components/settings/settings-nav";
import { i18n } from "@/i18n";
import { mergeSettingsGroups, type PluginManifestView } from "@/lib/plugin-manifest";
import { settingsGroups } from "@/lib/settings-sections";
import { renderSettings } from "./settings-route-harness";

/** The rail reads the registry through this hook; the test drives the view. */
const manifest = vi.hoisted(() => ({
  view: {
    status: "unknown",
    routes: [],
    settingsSections: [],
    settingsSubsections: [],
    adminNav: [],
  } as unknown as PluginManifestView,
}));

vi.mock("@/hooks/use-plugin-manifest", () => ({
  usePluginManifest: () => manifest.view,
}));

// The settings shell reads the sidebar context; only the trigger needs it.
vi.mock("@/components/ui/sidebar", () => ({ SidebarTrigger: () => null }));

// The chunk never runs: the marker proves the host mounted the entry.
vi.mock("@/components/plugin/plugin-frontend-entry", () => ({
  default: ({ entry }: { entry: { id: string } }) =>
    createElement("div", { "data-testid": "plugin-entry", "data-entry-id": entry.id }),
}));

// The notice asks for the profile and the licence flag; both are deterministic.
vi.mock("@/queries/use-auth", () => ({
  useMe: () => ({
    data: { permissions: ["admin:settings", "backup:destination:read"] },
    isLoading: false,
    isError: false,
    isSuccess: true,
    refetch: () => {},
  }),
  // The settings layout reads breadcrumb reachability (D-04/D-07): unknown
  // menu sections fail open, so the mapped crumbs render as links.
  useMenuSections: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    isSuccess: false,
  }),
}));

vi.mock("@/queries/use-license-feature", () => ({
  useLicenseFeature: () => ({ data: false, isLoading: false, isError: false }),
}));

type SectionEntry = FrontendModuleEntry & { slot: "settings.section" };

function sectionEntry(overrides: Partial<FrontendModuleEntry> = {}): SectionEntry {
  return {
    id: "plugin-section",
    pluginId: "enterprise",
    slot: "settings.section",
    moduleUrl: "/api/plugin-assets/enterprise/panel.js",
    labels: { it: "Pannello plugin", en: "Plugin panel" },
    ...overrides,
  } as SectionEntry;
}

function view(partial: Partial<PluginManifestView> = {}): PluginManifestView {
  return {
    status: "unknown",
    routes: [],
    settingsSections: [],
    settingsSubsections: [],
    adminNav: [],
    ...partial,
  };
}

const ROW_COUNT = settingsGroups.flatMap((group) => group.items).length;

beforeEach(async () => {
  manifest.view = view();
  await i18n.changeLanguage("it");
});

describe("mergeSettingsGroups — the rail contract", () => {
  it("attaches an entry to its existing community parent without a second row", () => {
    const entry = sectionEntry({ id: "connectors-panel", slotParent: "connettori" });

    const merged = mergeSettingsGroups(settingsGroups, [entry]);
    const rows = merged.flatMap((group) => group.items);

    expect(rows).toHaveLength(ROW_COUNT);
    expect(rows.filter((row) => row.slug === "connettori")).toHaveLength(1);
    expect(rows.find((row) => row.slug === "connettori")?.pluginEntry?.id).toBe(
      "connectors-panel",
    );
    expect(merged.map((group) => group.titleKey)).toEqual(
      settingsGroups.map((group) => group.titleKey),
    );
  });

  it("appends an entry with an unknown parent to the last group, creating none", () => {
    const orphan = sectionEntry({ id: "solo-plugin", slotParent: "sezione-assente" });

    const merged = mergeSettingsGroups(settingsGroups, [orphan]);
    const last = merged[merged.length - 1];
    const tail = last?.items[last.items.length - 1];

    expect(merged).toHaveLength(settingsGroups.length);
    expect(tail?.slug).toBe("solo-plugin");
    expect(tail?.pluginEntry?.id).toBe("solo-plugin");
  });

  it("sorts appended siblings by order, then id", () => {
    const late = sectionEntry({ id: "zeta", slotParent: "sezione-assente", order: 20 });
    const early = sectionEntry({ id: "alpha", slotParent: "sezione-assente", order: 10 });

    const merged = mergeSettingsGroups(settingsGroups, [late, early]);
    const last = merged[merged.length - 1];
    const appended = last?.items.slice(-2).map((item) => item.slug);

    expect(appended).toEqual(["alpha", "zeta"]);
  });

  it("never turns a settings.subsection entry into a rail row", () => {
    const branding = sectionEntry({
      id: "branding-panel",
      slot: "settings.subsection",
      slotParent: "aspetto",
    });

    const merged = mergeSettingsGroups(settingsGroups, [branding]);
    const rows = merged.flatMap((group) => group.items);

    expect(rows).toHaveLength(ROW_COUNT);
    expect(rows.some((row) => row.slug === "branding-panel")).toBe(false);
  });

  it("returns a deep-equal copy of the registry with zero entries", () => {
    expect(mergeSettingsGroups(settingsGroups, [])).toEqual(settingsGroups);
  });
});

function renderNav(path = "/settings/lingue") {
  const rootRoute = createRootRoute({
    component: () => createElement(SettingsSectionNav, { variant: "sidebar" }),
  });
  const sectionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([sectionRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(createElement(RouterProvider, { router }));
}

describe("SettingsSectionNav — merged rail render", () => {
  it("shows the plugin label on the host row and adds no extra link", async () => {
    manifest.view = view({
      status: "ready",
      settingsSections: [
        sectionEntry({
          id: "connectors-panel",
          slotParent: "connettori",
          labels: { it: "Pannello connettori", en: "Connectors panel" },
        }),
      ],
    });

    renderNav();

    expect(await screen.findByText("Pannello connettori")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(ROW_COUNT);
  });

  it("keeps the active link classes unchanged for a community item", async () => {
    manifest.view = view({ status: "ready" });

    renderNav();

    const active = await screen.findByRole("link", { name: "Lingue" });
    expect(active).toHaveClass("bg-secondary", "text-foreground", "font-medium");
  });

  it("renders the community rail untouched while the manifest is unknown", async () => {
    renderNav();

    expect(await screen.findAllByRole("link")).toHaveLength(ROW_COUNT);
    expect(screen.queryByText("Pannello plugin")).toBeNull();
  });

  it("keeps the desktop rail scrollable and 64 units wide", async () => {
    renderSettings("lingue");

    const rail = await screen.findByRole("navigation", { name: "Sezioni impostazioni" });
    expect(rail).toHaveClass("overflow-y-auto", "md:w-64");
  });
});

/** Hosts whose body belongs to the plugin and falls back to a licence notice. */
const LICENSE_HOSTS = [
  { slug: "backup", flag: "backup_enabled" },
  { slug: "cronologia-dlp", flag: "audit_log_immutable" },
  { slug: "prezzi-saas", flag: "saas_pricing_markup" },
] as const;

/** Every plugin host: the unknown/entry states are shared by all four. */
const ALL_HOSTS = ["backup", "cronologia-dlp", "connettori", "prezzi-saas"] as const;

function renderBody(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children: inner }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, inner);
  return render(createElement(Fragment, null, children), { wrapper });
}

describe("SettingsSectionBody — the host state matrix", () => {
  it.each(ALL_HOSTS)("%s renders nothing while the manifest is unknown", (slug) => {
    manifest.view = view();

    const { container } = renderBody(createElement(SettingsSectionBody, { slug }));

    expect(container).toBeEmptyDOMElement();
  });

  it.each(ALL_HOSTS)("%s mounts the entry when the manifest provides one", (slug) => {
    manifest.view = view({
      status: "ready",
      settingsSections: [sectionEntry({ id: `pannello-${slug}`, slotParent: slug })],
    });

    renderBody(createElement(SettingsSectionBody, { slug }));

    expect(screen.getByTestId("plugin-entry")).toHaveAttribute(
      "data-entry-id",
      `pannello-${slug}`,
    );
  });

  it.each(LICENSE_HOSTS)(
    "$slug shows the licence notice when ready without an entry",
    ({ slug, flag }) => {
      manifest.view = view({ status: "ready" });

      renderBody(createElement(SettingsSectionBody, { slug }));

      expect(screen.getByText(new RegExp(flag))).toBeInTheDocument();
      expect(screen.queryByTestId("plugin-entry")).toBeNull();
    },
  );

  it("connettori shows the community notice when ready without an entry", () => {
    manifest.view = view({ status: "ready" });

    renderBody(createElement(SettingsSectionBody, { slug: "connettori" }));

    expect(
      screen.getByText(/I connettori sono una funzione community in questa versione/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-entry")).toBeNull();
  });

  it("mounts a settings.subsection entry on its leaf host (prezzi-saas)", () => {
    manifest.view = view({
      status: "ready",
      settingsSubsections: [
        {
          id: "saas-pricing-panel",
          pluginId: "saas",
          slot: "settings.subsection",
          slotParent: "prezzi-saas",
          moduleUrl: "/api/plugin-assets/saas/saas-pricing-panel.js",
        } as FrontendModuleEntry & { slot: "settings.subsection" },
      ],
    });

    renderBody(createElement(SettingsSectionBody, { slug: "prezzi-saas" }));

    expect(screen.getByTestId("plugin-entry")).toHaveAttribute(
      "data-entry-id",
      "saas-pricing-panel",
    );
  });

  it("keeps hosts independent: one mounts, the other shows the notice", () => {
    manifest.view = view({
      status: "ready",
      settingsSections: [sectionEntry({ id: "connectors-panel", slotParent: "connettori" })],
    });

    renderBody(
      createElement(
        Fragment,
        null,
        createElement(SettingsSectionBody, { slug: "connettori" }),
        createElement(SettingsSectionBody, { slug: "prezzi-saas" }),
      ),
    );

    expect(screen.getAllByTestId("plugin-entry")).toHaveLength(1);
    expect(screen.getByText(/saas_pricing_markup/)).toBeInTheDocument();
  });
});
