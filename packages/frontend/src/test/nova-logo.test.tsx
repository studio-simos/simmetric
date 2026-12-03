// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SimmetricLogo } from "@/components/chat/simmetric-logo";

const branding = vi.hoisted(() => ({ iconUrl: null as string | null }));

vi.mock("@/hooks/use-branding", () => ({
  useBranding: () => ({
    name: null,
    subtitle: null,
    iconUrl: branding.iconUrl,
    accent: null,
  }),
}));

beforeEach(() => {
  branding.iconUrl = null;
});

describe("SimmetricLogo", () => {
  function logo(container: HTMLElement): HTMLElement {
    const img = container.querySelector<HTMLElement>('[data-slot="simmetric-logo"]');
    if (img === null) throw new Error("simmetric-logo not rendered");
    return img;
  }

  it("uses the packaged favicon when no icon is configured", () => {
    const { container } = render(<SimmetricLogo />);

    const img = logo(container);
    expect(img).toHaveAttribute("src", "/favicon-96x96.png");
    expect(img).toHaveAttribute("alt", "");
  });

  it("renders the configured icon", () => {
    branding.iconUrl = "/branding/app-icon.png";
    const { container } = render(<SimmetricLogo />);

    const img = logo(container);
    expect(img).toHaveAttribute("src", "/branding/app-icon.png");
    expect(img).toHaveAttribute("alt", "");
  });

  it("falls back to the favicon when the configured image fails", () => {
    branding.iconUrl = "/branding/broken.png";
    const { container } = render(<SimmetricLogo />);

    const img = logo(container);
    fireEvent.error(img);

    expect(img).toHaveAttribute("src", "/favicon-96x96.png");
  });

  it("renders a different URL without an intermediate failed state", () => {
    branding.iconUrl = "/branding/broken.png";
    const { container, rerender } = render(<SimmetricLogo />);
    fireEvent.error(logo(container));

    branding.iconUrl = "/branding/new-icon.png";
    rerender(<SimmetricLogo />);

    expect(logo(container)).toHaveAttribute("src", "/branding/new-icon.png");
  });
});
