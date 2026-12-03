// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createElement } from "react";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import { i18n } from "@/i18n";
import type { PluginManifestView } from "@/lib/plugin-manifest";
import { renderSettings } from "./settings-route-harness";

// The trigger reads the sidebar context, which only exists inside the chat shell.
vi.mock("@/components/ui/sidebar", () => ({ SidebarTrigger: () => null }));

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

beforeEach(async () => {
  document.title = "titolo iniziale";
  manifest.view = {
    status: "unknown",
    routes: [],
    settingsSections: [],
    settingsSubsections: [],
    adminNav: [],
  };
  await i18n.changeLanguage("it");
});

describe("titolo del documento", () => {
  it("è quello della sezione aperta", async () => {
    renderSettings("lingue");

    expect(await screen.findByRole("link", { name: "Lingue" })).toBeInTheDocument();
    expect(document.title).toBe("Lingue · Impostazioni · Simmetric");
  });

  it("cambia lingua insieme alla pagina, senza navigare", async () => {
    // `head` non fa parte dell'albero React: si ricalcola solo alla navigazione.
    // Il tab, che l'utente guarda, deve seguire la lingua come fa il resto.
    renderSettings("lingue");
    expect(await screen.findByRole("link", { name: "Lingue" })).toBeInTheDocument();

    await i18n.changeLanguage("en");

    expect(await screen.findByRole("link", { name: "Languages" })).toBeInTheDocument();
    expect(document.title).toBe("Languages · Settings · Simmetric");
  });

  it("torna al titolo della pagina quando non c'è una sezione", async () => {
    renderSettings("");

    expect(
      await screen.findByRole("navigation", { name: "Sezioni impostazioni" }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Impostazioni · Simmetric");
  });

  it("usa la label del manifest per una sezione solo-plugin", async () => {
    const entry: SectionEntry = {
      id: "sezione-plugin",
      pluginId: "enterprise",
      slot: "settings.section",
      moduleUrl: "/api/plugin-assets/enterprise/sezione-plugin.js",
      labels: { it: "Sezione plugin", en: "Plugin section" },
    };
    manifest.view = {
      status: "ready",
      routes: [],
      settingsSections: [entry],
      settingsSubsections: [],
      adminNav: [],
    };

    renderSettings("sezione-plugin");

    await waitFor(() => expect(document.title).toBe("Sezione plugin · Impostazioni · Simmetric"));
  });
});
