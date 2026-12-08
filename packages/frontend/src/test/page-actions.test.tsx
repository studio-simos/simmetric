// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 256 (D-07/D-09/D-11/D-12/D-13) — the header contract.
 *
 * Both menus are `menuitemradio` groups: the language marks the *effective*
 * language and offers only the enabled ones (fail-open to all eight), the theme
 * marks the *stored preference* (`system` included). The re-alignment effect is
 * the dangerous surface: it must never compute from the fail-open while the
 * policy is unresolved, and it must never persist.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { PageActions } from "@/components/layout/page-actions";
import { useChatStore } from "@/lib/chat-store";
import { UI_LANGUAGE_STORAGE_KEY } from "@/lib/ui-language";

type Policy = { enabledLanguages: string[]; defaultUiLanguage: string };

/** The `useAuthConfig` answer each test decides; hoisted so the mock sees it. */
const authState = vi.hoisted(() => ({
  result: {
    data: { enabledLanguages: ["it"], defaultUiLanguage: "it" },
    isError: false,
  } as {
    data: { enabledLanguages: string[]; defaultUiLanguage: string } | undefined;
    isError: boolean;
  },
}));

vi.mock("@/queries/use-auth-lifecycle", () => ({
  useAuthConfig: () => authState.result,
}));

const LANGUAGE_TRIGGER = /Lingua dell'interfaccia/;
const THEME_TRIGGER = /Tema dell'interfaccia/;

function setPolicy(data: Policy | undefined) {
  authState.result = { data, isError: data === undefined };
}

function clearCookies() {
  for (const entry of document.cookie.split(";")) {
    const name = entry.split("=")[0]?.trim();
    if (name) document.cookie = `${name}=; Max-Age=0; Path=/`;
  }
}

async function openLanguageMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: LANGUAGE_TRIGGER }), {
    key: "ArrowDown",
  });
  await screen.findByRole("menu");
}

async function openThemeMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: THEME_TRIGGER }), {
    key: "ArrowDown",
  });
  await screen.findByRole("menu");
}

beforeEach(async () => {
  localStorage.clear();
  clearCookies();
  await i18n.changeLanguage("it");
  localStorage.clear();
  useChatStore.setState({ theme: "dark" });
  setPolicy({ enabledLanguages: ["it"], defaultUiLanguage: "it" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PageActions — language menu", () => {
  it("lists only the enabled languages in bundle order and marks the effective one", async () => {
    setPolicy({ enabledLanguages: ["it", "en", "de"], defaultUiLanguage: "it" });
    render(<PageActions />);

    await openLanguageMenu();

    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "Italiano",
      "English",
      "Deutsch",
    ]);
    expect(screen.getByRole("menuitemradio", { name: /Italiano/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: /English/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("does not mark a stored preference for a language the policy disabled (D-07)", async () => {
    setPolicy({ enabledLanguages: ["it", "en", "de"], defaultUiLanguage: "it" });
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "fr");
    render(<PageActions />);

    await openLanguageMenu();

    expect(screen.queryByRole("menuitemradio", { name: /Français/ })).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: /Italiano/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Kept in storage, merely ignored (D-07).
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("fr");
  });

  it("fails open to all eight languages with no disabled state when the policy is unresolved", async () => {
    setPolicy(undefined);
    render(<PageActions />);

    const trigger = screen.getByRole("button", { name: LANGUAGE_TRIGGER });
    expect(trigger).toBeEnabled();

    await openLanguageMenu();

    const items = screen.getAllByRole("menuitemradio");
    expect(items).toHaveLength(8);
    for (const item of items) {
      expect(item).not.toHaveAttribute("data-disabled");
    }
  });

  it("writes cookie + localStorage and changes language only on selection", async () => {
    setPolicy({ enabledLanguages: ["it", "en", "de"], defaultUiLanguage: "it" });
    render(<PageActions />);

    await openLanguageMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Deutsch/ }));

    await waitFor(() => expect(i18n.language).toBe("de"));
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("de");
    expect(document.cookie).toContain("simmetric-language=de");
    // The badge shows the effective code, not the stored label.
    expect(screen.getByRole("button", { name: /Oberflächensprache/ })).toHaveTextContent("de");
  });
});

describe("PageActions — theme menu", () => {
  it("renders exactly four entries in light, dark, hacker, system order", async () => {
    render(<PageActions />);

    await openThemeMenu();

    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "Chiaro",
      "Scuro",
      "Hacker",
      "Sistema",
    ]);
    // The beforeEach preference is dark.
    expect(screen.getByRole("menuitemradio", { name: /Scuro/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Each row carries its own theme icon, decorative only (IN-01): queried by
    // class because the checked row also renders the primitive's radio dot.
    const expectedIcons = ["lucide-sun", "lucide-moon", "lucide-terminal", "lucide-monitor"];
    items.forEach((item, index) => {
      const icon = item.querySelector(`svg.${expectedIcons[index]}`);
      expect(icon).not.toBeNull();
      expect(icon).toHaveAttribute("aria-hidden", "true");
    });
  });

  it("shows the stored preference for system, never the resolved theme (D-13)", async () => {
    useChatStore.setState({ theme: "system" });
    // An OS in dark mode changes the document classes, never the trigger.
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
      return {
        matches: query.includes("dark"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      } as unknown as MediaQueryList;
    });

    render(<PageActions />);

    expect(
      screen.getByRole("button", { name: "Tema dell'interfaccia: Sistema" }),
    ).toBeInTheDocument();

    await openThemeMenu();
    expect(screen.getByRole("menuitemradio", { name: /Sistema/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("persists a picked theme through the store", async () => {
    render(<PageActions />);

    await openThemeMenu();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Hacker/ }));

    await waitFor(() => expect(useChatStore.getState().theme).toBe("hacker"));
    expect(
      screen.getByRole("button", { name: "Tema dell'interfaccia: Hacker" }),
    ).toBeInTheDocument();
  });
});

describe("PageActions — policy re-alignment (D-09)", () => {
  it("does not call changeLanguage while the policy is unresolved (no flash)", async () => {
    await i18n.changeLanguage("en");
    setPolicy(undefined);
    const spy = vi.spyOn(i18n, "changeLanguage");

    render(<PageActions />);

    await screen.findByRole("button", { name: "Interface language: en" });
    expect(spy).not.toHaveBeenCalled();
    expect(i18n.language).toBe("en");
  });

  it("moves to a language the new policy enables, without writing storage", async () => {
    setPolicy({ enabledLanguages: ["it", "en"], defaultUiLanguage: "en" });
    await i18n.changeLanguage("en");
    const spy = vi.spyOn(i18n, "changeLanguage");

    const { rerender } = render(<PageActions />);
    // Effective language already matches the painted one: no call yet.
    await waitFor(() => expect(spy).not.toHaveBeenCalled());

    // The admin disables English while this tab is open.
    setPolicy({ enabledLanguages: ["it"], defaultUiLanguage: "it" });
    rerender(<PageActions />);

    await waitFor(() => expect(i18n.language).toBe("it"));
    expect(spy).toHaveBeenCalledTimes(1);
    // Every destination belongs to the resolved policy's enabled set.
    for (const [code] of spy.mock.calls) expect(["it"]).toContain(code);
    // Re-alignment never persists: only an explicit selection writes.
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(document.cookie).not.toContain("simmetric-language=");
  });
});
