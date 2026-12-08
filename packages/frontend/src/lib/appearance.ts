// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { SettingsEntry } from "./system-settings-types";

/**
 * Appearance preferences. The theme is the one that reaches the document
 * (`.dark` and `.theme-hacker` classes), the rest are browser-local knobs the
 * shell applies directly — none of them is per-user data the server knows.
 */

export type ThemePreference = "light" | "dark" | "hacker" | "system";

/** What the document is actually told to be, once `system` is resolved. */
export type ResolvedTheme = "light" | "dark" | "hacker";

/**
 * The four preferences, in the order both the header menu and the Aspetto
 * panel show them. One exported constant so the two surfaces cannot drift.
 */
export const THEME_VALUES: readonly ThemePreference[] = ["light", "dark", "hacker", "system"];

function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_VALUES as readonly string[]).includes(value);
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === "system") return prefersDark ? "dark" : "light";
  return preference;
}

/** Anything unusable — a value from an older build, a tampered store — is dark. */
export function readStoredTheme(raw: unknown): ThemePreference {
  return isThemePreference(raw) ? raw : "dark";
}

/**
 * Phase 256 (THEME-01, D-14) — the pre-hydration boot script.
 *
 * Emitted through the root route's `head().scripts`, so TanStack applies the
 * per-request CSP nonce automatically (`HeadContent`/`Asset`); the E2E gate in
 * `e2e/csp-app.spec.ts` asserts every inline script carries that nonce.
 *
 * It runs before React, reads the zustand `simmetric-chat` key the store is
 * persisted under, and paints `.dark`/`.theme-hacker` on `<html>` so the theme
 * does not flash. `system` follows `prefers-color-scheme`; an absent or
 * unusable value falls back to the historical `dark` default. It is deliberately
 * self-contained: no `eval`, no `new Function`, no `innerHTML`, no
 * imports — only `localStorage`, `JSON.parse`, `classList` and `matchMedia`.
 */
export const THEME_BOOT_SCRIPT =
  '(function(){try{var raw=localStorage.getItem("simmetric-chat");var parsed=raw?JSON.parse(raw):{};var stored=parsed&&parsed.state?parsed.state.theme:void 0;var theme=stored==="light"||stored==="dark"||stored==="hacker"||stored==="system"?stored:"dark";var dark=theme==="dark"||theme==="hacker"||(theme==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var root=document.documentElement;root.classList.toggle("dark",dark);root.classList.toggle("theme-hacker",theme==="hacker");}catch(error){var fallback=document.documentElement;fallback.classList.add("dark");fallback.classList.remove("theme-hacker");}})();';

/* ------------------------------------------------------------------ */
/*  UI font scale — the chrome, not the conversation                   */
/* ------------------------------------------------------------------ */

export type UiFontScale = "sm" | "md" | "lg";

/**
 * Unitless on purpose: the value multiplies the base size the reader picked,
 * and `calc()` cannot multiply two lengths. As a length it was silently
 * ignored, which is why the scale did nothing at first.
 */
const UI_FONT_SCALE_VALUES: Record<UiFontScale, string> = {
  sm: "0.9375",
  md: "1",
  lg: "1.125",
};

export const UI_FONT_SCALE_STORAGE_KEY = "simmetric.uiFontScale";

/** The literal map is the only source of CSS: a stored string can never inject any. */
export function readStoredUiFontScale(raw: unknown): UiFontScale {
  return raw === "sm" || raw === "lg" ? raw : "md";
}

export function applyUiFontScale(scale: UiFontScale): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("--ui-font-scale", UI_FONT_SCALE_VALUES[scale]);
}

/* ------------------------------------------------------------------ */
/*  Accent colour — the white-label BRANDING_PRIMARY_COLOR             */
/* ------------------------------------------------------------------ */

// Module-internal since Phase 241: the branding/accent panel moved to the
// plugin, so only the boot path remains — it re-applies a colour persisted by
// that panel through `readStoredAccent`/`applyAccentColor`. The palette itself
// is plugin-owned now; there is no community default to fall back to.
const ACCENT_STORAGE_KEY = "simmetric.accentColor";

const HEX_RE = /^#[0-9a-f]{6}$/i;

export function isHexColor(value: string): boolean {
  return HEX_RE.test(value.trim());
}

/** The stored brand colour, or null when the row is missing or unusable. */
export function accentFromSettings(entries: readonly SettingsEntry[]): string | null {
  const value = entries.find((entry) => entry.key === "BRANDING_PRIMARY_COLOR")?.value.trim() ?? "";
  return isHexColor(value) ? value : null;
}

/**
 * Painting is a single CSS variable on <html>: it overrides both the light and
 * the dark `--brand`, so one property re-themes every accent-coloured surface.
 * `null` removes the inline value, letting the stylesheet default (`:root`,
 * `.dark`, `.theme-hacker`) show through — there is no community colour.
 *
 * The foreground is derived from the accent (WCAG relative luminance, the
 * higher-contrast of black/white), never inherited from the theme: the theme
 * defaults are tuned for the stylesheet's own brand (`oklch` near-white for
 * light, near-black for dark), so a mid-luminance custom accent paired with a
 * dark theme's near-black foreground measured 1.92–2.64:1 on every primary
 * button and brand chip (2026-12-08 UAT finding). The stylesheet already
 * names `--brand`/`--brand-foreground` as the two inline values this seam owns.
 */
export function applyAccentColor(color: string | null): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  if (color === null) {
    root.removeProperty("--brand");
    root.removeProperty("--brand-foreground");
    return;
  }
  root.setProperty("--brand", color);
  root.setProperty("--brand-foreground", readableForeground(color));
}

/** One sRGB channel (0–255) → linear-light, per WCAG 2.x. */
function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a validated #rrggbb colour. */
function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) =>
    channelToLinear(Number.parseInt(hex.slice(offset, offset + 2), 16)),
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The black or white text that maximises contrast on `hex`. Pure endpoints,
 * not theme tokens: a custom accent must stay readable on every theme, and
 * the theme's own foreground is exactly what fails for mid-luminance colours.
 * An unparseable value falls back to white (the stylesheet's light default).
 */
export function readableForeground(hex: string): "#000000" | "#ffffff" {
  if (!isHexColor(hex)) return "#ffffff";
  const luminance = relativeLuminance(hex.trim());
  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithBlack = (luminance + 0.05) / 0.05;
  return contrastWithBlack >= contrastWithWhite ? "#000000" : "#ffffff";
}

/**
 * The server value is authoritative; localStorage is only the pre-hydration
 * cache the mount effect reads before the settings request answers, so an
 * absent server colour removes the cache instead of inventing a fallback.
 */
export function storeAccentColor(color: string | null): void {
  try {
    if (color === null) {
      localStorage.removeItem(ACCENT_STORAGE_KEY);
      return;
    }
    localStorage.setItem(ACCENT_STORAGE_KEY, color);
  } catch {
    // Nothing to report: the colour applies to this page either way.
  }
}

export function readStoredAccent(raw: unknown): string | null {
  return typeof raw === "string" && isHexColor(raw) ? raw : null;
}

/** Everything the document needs at boot, read once and safely. */
export function readStoredAppearance(): {
  fontScale: UiFontScale;
  accent: string | null;
} {
  if (typeof localStorage === "undefined") {
    return { fontScale: "md", accent: null };
  }
  const read = (key: string): string | null => {
    try {
      return localStorage.getItem(key);
    } catch {
      // Storage can be denied (private window, blocked site data): the app
      // still renders, the choice simply does not outlive the tab.
      return null;
    }
  };
  return {
    fontScale: readStoredUiFontScale(read(UI_FONT_SCALE_STORAGE_KEY)),
    accent: readStoredAccent(read(ACCENT_STORAGE_KEY)),
  };
}

/** Persisting is best-effort for the same reason reading is. */
export function storeAppearancePreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to report: the choice applies to this page either way.
  }
}
