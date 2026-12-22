// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createElement } from "react";
import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import { i18n } from "@/i18n";
import type { PluginManifestView } from "@/lib/plugin-manifest";
import { renderSettings } from "./settings-route-harness";

// The trigger reads the sidebar context, which only exists inside the chat shell.
vi.mock("@/components/ui/sidebar", () => ({ SidebarTrigger: () => null }));

// The registry is driven by the hook; the chunk is never imported here.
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

vi.mock("@/components/plugin/plugin-frontend-entry", () => ({
  default: () => createElement("div", { "data-testid": "plugin-entry" }),
}));

type SectionEntry = FrontendModuleEntry & { slot: "settings.section" };

function readyView(settingsSections: SectionEntry[]): PluginManifestView {
  return {
    status: "ready",
    routes: [],
    settingsSections,
    settingsSubsections: [],
    adminNav: [],
  };
}

beforeEach(async () => {
  manifest.view = {
    status: "unknown",
    routes: [],
    settingsSections: [],
    settingsSubsections: [],
    adminNav: [],
  };
  await i18n.changeLanguage("it");
});

describe("breadcrumb delle impostazioni", () => {
  it("adds the open section to the breadcrumb", async () => {
    renderSettings("lingue");

    expect(await screen.findByRole("link", { name: "Impostazioni" })).toHaveAttribute(
      "href",
      "/settings",
    );
    expect(screen.getByRole("heading", { name: "Lingue" })).toBeInTheDocument();
  });

  it("does not render a second heading for the section", async () => {
    renderSettings("lingue");

    expect(await screen.findAllByRole("heading", { name: "Lingue" })).toHaveLength(1);
  });

  it("names a plugin-only section from the manifest entry", async () => {
    manifest.view = readyView([
      {
        id: "sezione-plugin",
        pluginId: "enterprise",
        slot: "settings.section",
        moduleUrl: "/api/plugin-assets/enterprise/sezione-plugin.js",
        labels: { it: "Sezione plugin", en: "Plugin section" },
      },
    ]);

    renderSettings("sezione-plugin");

    expect(await screen.findByRole("heading", { name: "Sezione plugin" })).toBeInTheDocument();
    // A plugin-only slug has no `descriptionKey`: the row is omitted, not empty.
    expect(document.querySelector("section > p.mb-5")).toBeNull();
    expect(screen.getByTestId("plugin-entry")).toBeInTheDocument();
  });

  it("omits the crumb when neither the registry nor the manifest names the slug", async () => {
    manifest.view = readyView([]);

    renderSettings("sezione-ignota");

    // The root crumb is the only trail item, so it becomes the heading.
    expect(await screen.findByRole("heading", { name: "Impostazioni" })).toBeInTheDocument();
  });
});

describe("trigger mobile del menu sezioni", () => {
  it("constrains and truncates the current-section label inside the trigger", async () => {
    renderSettings("privacy-admin");

    const trigger = await screen.findByRole("button", { name: i18n.t("settings.nav.open") });
    expect(trigger).toHaveClass("w-full", "justify-between");

    const label = within(trigger).getByText("Privacy admin");
    expect(label).toHaveClass("min-w-0", "truncate");

    const rightSpan = label.parentElement;
    expect(rightSpan).not.toBeNull();
    expect(rightSpan).toHaveClass("min-w-0");
    expect(rightSpan?.querySelector("svg")).toHaveClass("shrink-0");

    const menuSpan = within(trigger).getByText("Menu sezioni");
    expect(menuSpan).toHaveClass("shrink-0");
  });
});
