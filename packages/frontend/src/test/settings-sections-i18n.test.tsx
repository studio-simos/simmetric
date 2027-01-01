// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { SettingsSectionNav } from "@/components/settings/settings-nav";
import { i18n } from "@/i18n";
import enCatalogue from "@/i18n/locales/en.json";
import itCatalogue from "@/i18n/locales/it.json";
import { settingsGroups } from "@/lib/settings-sections";

const ITALIAN: Record<string, string> = itCatalogue;
const ENGLISH: Record<string, string> = enCatalogue;

function renderNav() {
  const rootRoute = createRootRoute({ component: () => <SettingsSectionNav variant="sidebar" /> });
  const sectionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([sectionRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

beforeEach(async () => {
  await i18n.changeLanguage("it");
});

describe("registro delle sezioni e traduzioni", () => {
  it("tiene Aspetto fra le sezioni del profilo, senza un gruppo proprio", () => {
    const profile = settingsGroups.find((group) => group.titleKey === "settings.groups.profile");
    expect(profile?.items.map((item) => item.slug)).toContain("aspetto");
    expect(settingsGroups.map((group) => group.titleKey)).not.toContain(
      "settings.groups.appearance",
    );
  });

  it("registra configurazione-env e parametri-runtime nel gruppo avanzato", () => {
    const advanced = settingsGroups.find(
      (group) => group.titleKey === "settings.groups.advanced",
    );
    const slugs = advanced?.items.map((item) => item.slug) ?? [];
    expect(slugs).toContain("configurazione-env");
    expect(slugs).toContain("parametri-runtime");
  });

  it("registra diagnostica subito dopo parametri-runtime e prima di backup", () => {
    const advanced = settingsGroups.find(
      (group) => group.titleKey === "settings.groups.advanced",
    );
    const slugs = advanced?.items.map((item) => item.slug) ?? [];
    const runtimeIndex = slugs.indexOf("parametri-runtime");
    expect(runtimeIndex).toBeGreaterThanOrEqual(0);
    expect(slugs[runtimeIndex + 1]).toBe("diagnostica");
    expect(slugs.indexOf("backup")).toBeGreaterThan(runtimeIndex + 1);
  });

  it("ogni sezione ha titolo, nome e descrizione in entrambe le lingue", () => {
    for (const group of settingsGroups) {
      expect(ITALIAN[group.titleKey], group.titleKey).toBeTruthy();
      expect(ENGLISH[group.titleKey], group.titleKey).toBeTruthy();
      for (const item of group.items) {
        for (const key of [item.labelKey, item.descriptionKey]) {
          expect(ITALIAN[key], key).toBeTruthy();
          expect(ENGLISH[key], key).toBeTruthy();
        }
      }
    }
  });

  it("i due cataloghi hanno esattamente le stesse chiavi", () => {
    // Nessuna chiave può esistere in una lingua sola — nemmeno quelle che il
    // registro non nomina, come il pannello delle lingue o la cornice.
    expect(Object.keys(ENGLISH).sort()).toEqual(Object.keys(ITALIAN).sort());
  });

  it("non lascia traduzioni orfane di sezioni che il registro non ha più", () => {
    const expected = [
      ...settingsGroups.flatMap((group) => [
        group.titleKey,
        ...group.items.flatMap((item) => [item.labelKey, item.descriptionKey]),
      ]),
    ].sort();

    for (const catalogue of [ITALIAN, ENGLISH]) {
      const present = Object.keys(catalogue)
        .filter((key) => key.startsWith("settings.sections.") || key.startsWith("settings.groups."))
        .sort();
      expect(present).toEqual(expected);
    }
  });
});

describe("SettingsSectionNav", () => {
  it("legge i nomi delle sezioni in italiano", async () => {
    renderNav();

    expect(await screen.findByText("Lingue")).toBeInTheDocument();
    expect(screen.getByText("Sicurezza")).toBeInTheDocument();
  });

  it("legge gli stessi nomi in inglese quando l'interfaccia è in inglese", async () => {
    await i18n.changeLanguage("en");
    renderNav();

    expect(await screen.findByText("Languages")).toBeInTheDocument();
    expect(screen.getByText("Security")).toBeInTheDocument();
    expect(screen.queryByText("Lingue")).toBeNull();
  });
});
