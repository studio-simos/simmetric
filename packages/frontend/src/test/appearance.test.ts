// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  accentFromSettings,
  applyAccentColor,
  isHexColor,
  readableForeground,
  readStoredAccent,
  readStoredAppearance,
  readStoredTheme,
  readStoredUiFontScale,
  resolveTheme,
} from "@/lib/appearance";
import type { SettingsEntry } from "@/lib/system-settings-types";

function entry(key: string, value: string, readOnly = false): SettingsEntry {
  return { key, value, readOnly, envOverridden: false };
}

describe("resolveTheme", () => {
  it("returns the explicit themes as they are", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("hacker", false)).toBe("hacker");
  });

  it("follows the operating system only for `system`", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});

describe("readStoredTheme", () => {
  it("accepts the four themes and falls back to dark", () => {
    expect(readStoredTheme("hacker")).toBe("hacker");
    expect(readStoredTheme("system")).toBe("system");
    expect(readStoredTheme("neon")).toBe("dark");
    expect(readStoredTheme(null)).toBe("dark");
    expect(readStoredTheme(42)).toBe("dark");
  });
});

describe("chrome preferences", () => {
  it("reads only the scales it knows", () => {
    expect(readStoredUiFontScale("sm")).toBe("sm");
    expect(readStoredUiFontScale("xl")).toBe("md");
    expect(readStoredUiFontScale(null)).toBe("md");
  });

  it("no longer carries a density preference", () => {
    expect(readStoredAppearance()).not.toHaveProperty("density");
  });
});

describe("accent colour", () => {
  it("accepts six-digit hex only", () => {
    expect(isHexColor("#973C00")).toBe(true);
    expect(isHexColor("  #4c6ef5 ")).toBe(true);
    expect(isHexColor("#fff")).toBe(false);
    expect(isHexColor("red")).toBe(false);
    expect(isHexColor("")).toBe(false);
  });

  it("reads the brand colour from the settings, ignoring unusable rows", () => {
    expect(accentFromSettings([entry("BRANDING_PRIMARY_COLOR", "#22c55e")])).toBe("#22c55e");
    expect(accentFromSettings([entry("BRANDING_PRIMARY_COLOR", "verde")])).toBeNull();
    expect(accentFromSettings([entry("BRANDING_APP_NAME", "Simmetric")])).toBeNull();
    expect(accentFromSettings([])).toBeNull();
  });

  it("ignores a cached value that is not a colour", () => {
    expect(readStoredAccent("#00d4ff")).toBe("#00d4ff");
    expect(readStoredAccent("rgb(0,0,0)")).toBeNull();
    expect(readStoredAccent(undefined)).toBeNull();
  });

  it("derives a readable foreground instead of inheriting the theme's", () => {
    // The default branding accent is a mid-luminance orange: white text on it
    // measures ~7:1, the dark theme's near-black token measured 2.64:1.
    expect(readableForeground("#973C00")).toBe("#ffffff");
    expect(readableForeground("#F5C542")).toBe("#000000");
    expect(readableForeground("#0B0B0B")).toBe("#ffffff");
    expect(readableForeground("#FAFAFA")).toBe("#000000");
  });

  it("sets and clears both brand variables together", () => {
    applyAccentColor("#973C00");
    expect(document.documentElement.style.getPropertyValue("--brand")).toBe("#973C00");
    expect(document.documentElement.style.getPropertyValue("--brand-foreground")).toBe(
      "#ffffff",
    );

    applyAccentColor(null);
    expect(document.documentElement.style.getPropertyValue("--brand")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--brand-foreground")).toBe("");
  });
});
