// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { brandingFromSettings, useBranding } from "@/hooks/use-branding";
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

function entry(key: string, value: string): SettingsEntry {
  return { key, value, readOnly: false, envOverridden: false };
}

const EMPTY = {
  name: null,
  subtitle: null,
  iconUrl: null,
  accent: null,
};

describe("brandingFromSettings", () => {
  it("trims text and maps empty or missing values to null", () => {
    expect(brandingFromSettings([])).toEqual(EMPTY);
    expect(
      brandingFromSettings([
        entry("BRANDING_APP_NAME", "  Acme  "),
        entry("BRANDING_APP_SUBTITLE", "   "),
      ]),
    ).toEqual({ ...EMPTY, name: "Acme" });
  });

  it("accepts a root-relative icon path", () => {
    expect(
      brandingFromSettings([entry("BRANDING_APP_ICON_URL", "/branding/app-icon.png")]).iconUrl,
    ).toBe("/branding/app-icon.png");
  });

  it("accepts an absolute http(s) icon URL", () => {
    expect(
      brandingFromSettings([entry("BRANDING_APP_ICON_URL", "https://cdn.example/icon.png")])
        .iconUrl,
    ).toBe("https://cdn.example/icon.png");
    expect(
      brandingFromSettings([entry("BRANDING_APP_ICON_URL", "HTTP://cdn.example/icon.png")]).iconUrl,
    ).toBe("HTTP://cdn.example/icon.png");
  });

  it.each([
    "//evil.example/icon.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "branding/app-icon.png",
    "",
  ])("rejects an unusable icon URL: %s", (value) => {
    expect(brandingFromSettings([entry("BRANDING_APP_ICON_URL", value)]).iconUrl).toBeNull();
  });

  it("reads the accent through the six-digit hex check", () => {
    expect(
      brandingFromSettings([entry("BRANDING_PRIMARY_COLOR", "#973C00")]).accent,
    ).toBe("#973C00");
    expect(brandingFromSettings([entry("BRANDING_PRIMARY_COLOR", "orange")]).accent).toBeNull();
  });
});

describe("useBranding", () => {
  beforeEach(() => {
    mocks.useSystemSettings.mockReset();
    mocks.useToken.mockReset();
  });

  it("stays disabled and empty without a token", () => {
    mocks.useToken.mockReturnValue(null);
    mocks.useSystemSettings.mockReturnValue({ data: undefined });

    const { result } = renderHook(() => useBranding());

    expect(mocks.useSystemSettings).toHaveBeenCalledWith(false);
    expect(result.current).toEqual(EMPTY);
  });

  it("derives the four values once a token exists", () => {
    mocks.useToken.mockReturnValue("jwt");
    mocks.useSystemSettings.mockReturnValue({
      data: [
        entry("BRANDING_APP_NAME", "Acme"),
        entry("BRANDING_APP_SUBTITLE", "Supporto"),
        entry("BRANDING_APP_ICON_URL", "/branding/app-icon.png"),
        entry("BRANDING_PRIMARY_COLOR", "#973C00"),
      ],
    });

    const { result } = renderHook(() => useBranding());

    expect(mocks.useSystemSettings).toHaveBeenCalledWith(true);
    expect(result.current).toEqual({
      name: "Acme",
      subtitle: "Supporto",
      iconUrl: "/branding/app-icon.png",
      accent: "#973C00",
    });
  });
});
