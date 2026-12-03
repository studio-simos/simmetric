// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THEME_BOOT_SCRIPT } from "@/lib/appearance";

const STORE_KEY = "simmetric-chat";

function stubPrefersDark(prefersDark: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: prefersDark && query === "(prefers-color-scheme: dark)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

/** Execute the boot script exactly as the browser would, in this jsdom. */
function runBootScript(): void {
  // Intentional: the argument is the module-level `THEME_BOOT_SCRIPT` constant,
  // a fixed string literal with no interpolation, never user input. This is the
  // only way to run the shipped browser script body under jsdom.
  new Function(THEME_BOOT_SCRIPT)();
}

function writeStoredTheme(theme: string): void {
  localStorage.setItem(STORE_KEY, JSON.stringify({ state: { theme }, version: 0 }));
}

function hasDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

function hasHacker(): boolean {
  return document.documentElement.classList.contains("theme-hacker");
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.className = "";
  localStorage.clear();
});

describe("THEME_BOOT_SCRIPT", () => {
  it("does not use eval or new Function (no string-generated code)", () => {
    expect(THEME_BOOT_SCRIPT).not.toContain("eval(");
    expect(THEME_BOOT_SCRIPT).not.toContain("new Function");
  });

  it("light: removes both document classes", () => {
    document.documentElement.className = "dark theme-hacker";
    writeStoredTheme("light");
    stubPrefersDark(true);

    runBootScript();

    expect(hasDark()).toBe(false);
    expect(hasHacker()).toBe(false);
  });

  it("dark: sets .dark and leaves .theme-hacker off", () => {
    writeStoredTheme("dark");
    stubPrefersDark(false);

    runBootScript();

    expect(hasDark()).toBe(true);
    expect(hasHacker()).toBe(false);
  });

  it("hacker: sets both .dark and .theme-hacker", () => {
    writeStoredTheme("hacker");
    stubPrefersDark(false);

    runBootScript();

    expect(hasDark()).toBe(true);
    expect(hasHacker()).toBe(true);
  });

  it("system with a dark OS preference: sets .dark", () => {
    writeStoredTheme("system");
    stubPrefersDark(true);

    runBootScript();

    expect(hasDark()).toBe(true);
    expect(hasHacker()).toBe(false);
  });

  it("system with a light OS preference: removes .dark", () => {
    document.documentElement.className = "dark";
    writeStoredTheme("system");
    stubPrefersDark(false);

    runBootScript();

    expect(hasDark()).toBe(false);
    expect(hasHacker()).toBe(false);
  });

  it("absent preference: falls back to dark", () => {
    stubPrefersDark(false);

    runBootScript();

    expect(hasDark()).toBe(true);
    expect(hasHacker()).toBe(false);
  });

  it("unreadable JSON: falls back to dark and drops .theme-hacker", () => {
    document.documentElement.className = "theme-hacker";
    localStorage.setItem(STORE_KEY, "{not json");
    stubPrefersDark(false);

    runBootScript();

    expect(hasDark()).toBe(true);
    expect(hasHacker()).toBe(false);
  });

  it("an unknown stored theme resolves to dark", () => {
    writeStoredTheme("neon");
    stubPrefersDark(false);

    runBootScript();

    expect(hasDark()).toBe(true);
    expect(hasHacker()).toBe(false);
  });
});
