// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BrandingBootstrap } from "@/components/layout/branding-bootstrap";
import type { SettingsEntry } from "@/lib/system-settings-types";

const mocks = vi.hoisted(() => ({
  useSystemSettings: vi.fn(),
  useToken: vi.fn(),
}));

vi.mock("@/queries/use-system-settings", () => ({
  useSystemSettings: mocks.useSystemSettings,
}));

vi.mock("@/hooks/use-token", () => ({
  useToken: mocks.useToken,
}));

const ACCENT_CACHE = "simmetric.accentColor";

function entry(key: string, value: string): SettingsEntry {
  return { key, value, readOnly: false, envOverridden: false };
}

function brand(): string {
  return document.documentElement.style.getPropertyValue("--brand");
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty("--brand");
  mocks.useToken.mockReset().mockReturnValue("jwt");
  mocks.useSystemSettings.mockReset();
});

describe("BrandingBootstrap", () => {
  it("applies and caches the server accent", () => {
    mocks.useSystemSettings.mockReturnValue({
      data: [entry("BRANDING_PRIMARY_COLOR", "#973C00")],
    });

    render(<BrandingBootstrap />);

    expect(mocks.useSystemSettings).toHaveBeenCalledWith(true);
    expect(brand()).toBe("#973C00");
    expect(localStorage.getItem(ACCENT_CACHE)).toBe("#973C00");
  });

  it("clears the inline accent and the cache when the server reports none", () => {
    localStorage.setItem(ACCENT_CACHE, "#000000");
    document.documentElement.style.setProperty("--brand", "#000000");
    mocks.useSystemSettings.mockReturnValue({
      data: [entry("BRANDING_APP_NAME", "Acme")],
    });

    render(<BrandingBootstrap />);

    expect(brand()).toBe("");
    expect(localStorage.getItem(ACCENT_CACHE)).toBeNull();
  });

  it("lets the server accent win over a pre-seeded cache", () => {
    localStorage.setItem(ACCENT_CACHE, "#000000");
    mocks.useSystemSettings.mockReturnValue({
      data: [entry("BRANDING_PRIMARY_COLOR", "#22c55e")],
    });

    render(<BrandingBootstrap />);

    expect(brand()).toBe("#22c55e");
    expect(localStorage.getItem(ACCENT_CACHE)).toBe("#22c55e");
  });

  it("does nothing while the settings are still loading", () => {
    document.documentElement.style.setProperty("--brand", "#000000");
    localStorage.setItem(ACCENT_CACHE, "#000000");
    mocks.useSystemSettings.mockReturnValue({ data: undefined });

    render(<BrandingBootstrap />);

    expect(brand()).toBe("#000000");
    expect(localStorage.getItem(ACCENT_CACHE)).toBe("#000000");
  });
});
