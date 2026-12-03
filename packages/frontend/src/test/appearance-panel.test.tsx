// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (D-06, PLG-04) — the Aspetto split.
 *
 * Community owns `tema` + `testo`; the branding/accent tab arrives as a
 * `settings.subsection` entry attached to `aspetto`. The panel carries no
 * `white_label` token and no accent block, and a failed chunk returns the
 * active tab to `tema`.
 */

import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import "@/i18n";
import { AppearancePanel } from "@/components/settings/appearance-panel";
import { i18n } from "@/i18n";
import type { PluginManifestView } from "@/lib/plugin-manifest";
import { markPluginEntryFailed } from "@/lib/plugin-manifest";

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

/** Captured from the mocked chunk renderer: the failure seam under test. */
const entryState = vi.hoisted(() => ({
  onFail: undefined as ((id: string) => void) | undefined,
}));

vi.mock("@/components/plugin/plugin-frontend-entry", () => ({
  default: ({
    entry,
    onFail,
  }: {
    entry: { id: string };
    onFail?: (id: string) => void;
  }) => {
    entryState.onFail = onFail;
    return createElement(
      "div",
      { "data-testid": "plugin-pane", "data-entry-id": entry.id },
      entry.id,
    );
  },
}));

vi.mock("@/lib/plugin-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plugin-manifest")>();
  return { ...actual, markPluginEntryFailed: vi.fn() };
});

type SubEntry = FrontendModuleEntry & { slot: "settings.subsection" };

function subEntry(overrides: Partial<FrontendModuleEntry> = {}): SubEntry {
  return {
    id: "branding-panel",
    pluginId: "enterprise",
    slot: "settings.subsection",
    slotParent: "aspetto",
    moduleUrl: "/api/plugin-assets/enterprise/branding-panel.js",
    labels: { it: "Branding", en: "Branding" },
    ...overrides,
  } as SubEntry;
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

function selectTab(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}

beforeEach(async () => {
  manifest.view = view();
  entryState.onFail = undefined;
  vi.mocked(markPluginEntryFailed).mockClear();
  await i18n.changeLanguage("it");
});

describe("AppearancePanel — community tabs", () => {
  it("keeps exactly tema and testo in Community", () => {
    render(createElement(AppearancePanel));

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      i18n.t("settings.appearance.tab.theme"),
      i18n.t("settings.appearance.tab.text"),
    ]);
  });

  it("does not render the accent block or any white-label token", () => {
    const { container } = render(createElement(AppearancePanel));

    expect(screen.queryByText(i18n.t("settings.appearance.accentTitle"))).toBeNull();
    expect(container.innerHTML).not.toContain("white_label");
  });

  it("offers no density control in the testo tab", () => {
    render(createElement(AppearancePanel));
    selectTab(i18n.t("settings.appearance.tab.text"));

    // "Densita" and its two options are gone; the other three knobs remain.
    expect(screen.queryByText("Densità")).toBeNull();
    expect(screen.queryByText("Ampia")).toBeNull();
    expect(screen.queryByText("Compatta")).toBeNull();
    expect(screen.getByText(i18n.t("settings.appearance.fontSize"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("settings.appearance.scale.title"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("settings.appearance.replySpeed"))).toBeInTheDocument();
  });
});

describe("AppearancePanel — plugin subsections", () => {
  it("adds one tab per aspetto subsection, ordered by order then id", () => {
    manifest.view = view({
      status: "ready",
      settingsSubsections: [
        subEntry({ id: "zeta", order: 20, labels: { it: "Zeta", en: "Zeta" } }),
        subEntry({ id: "alpha", order: 10, labels: { it: "Alpha", en: "Alpha" } }),
        subEntry({ id: "other-parent", slotParent: "altrove" }),
      ],
    });

    render(createElement(AppearancePanel));

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(4);
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      i18n.t("settings.appearance.tab.theme"),
      i18n.t("settings.appearance.tab.text"),
      "Alpha",
      "Zeta",
    ]);
  });

  it("renders the chunk inside the plugin tab", async () => {
    manifest.view = view({ status: "ready", settingsSubsections: [subEntry()] });

    render(createElement(AppearancePanel));
    selectTab("Branding");

    expect(await screen.findByTestId("plugin-pane")).toHaveAttribute(
      "data-entry-id",
      "branding-panel",
    );
  });

  it("a failed entry reports the id and returns the active tab to tema", async () => {
    manifest.view = view({ status: "ready", settingsSubsections: [subEntry()] });

    render(createElement(AppearancePanel));
    selectTab("Branding");
    expect(await screen.findByTestId("plugin-pane")).toBeInTheDocument();

    act(() => {
      entryState.onFail?.("branding-panel");
    });

    expect(markPluginEntryFailed).toHaveBeenCalledWith("branding-panel");
    // The failed pane is gone and the community theme pane is the active one.
    expect(screen.queryByTestId("plugin-pane")).toBeNull();
    expect(screen.getByText(i18n.t("settings.appearance.themeTitle"))).toBeInTheDocument();
  });

  it("keeps the community strip while the manifest is unknown", () => {
    render(createElement(AppearancePanel));

    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });

  it("wraps the tab strip instead of overflowing", () => {
    manifest.view = view({ status: "ready", settingsSubsections: [subEntry()] });

    render(createElement(AppearancePanel));

    expect(screen.getByRole("tablist")).toHaveClass("flex-wrap");
  });

  it("backstop (zero-one-many): two entries produce four wrapping tabs", () => {
    manifest.view = view({
      status: "ready",
      settingsSubsections: [
        subEntry({ id: "branding-panel", order: 10, labels: { it: "Branding", en: "Branding" } }),
        subEntry({ id: "extra-panel", order: 20, labels: { it: "Extra", en: "Extra" } }),
      ],
    });

    render(createElement(AppearancePanel));

    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(screen.getByRole("tablist")).toHaveClass("flex-wrap");
  });

  it("backstop (long-text): a ~60-character label renders in full, untruncated", () => {
    const longLabel = "Configurazione del marchio e dei colori aziendali del rivenditore";
    expect(longLabel.length).toBeGreaterThanOrEqual(60);
    manifest.view = view({
      status: "ready",
      settingsSubsections: [subEntry({ labels: { it: longLabel, en: longLabel } })],
    });

    render(createElement(AppearancePanel));

    const tab = screen.getByRole("tab", { name: longLabel });
    expect(tab.textContent).toBe(longLabel);
    expect(tab).not.toHaveClass("truncate");
    expect(tab.className).toContain("whitespace-normal");
  });
});
