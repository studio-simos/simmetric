// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BrandWordmark } from "@/components/chat/brand-wordmark";

const branding = vi.hoisted(() => ({ subtitle: null as string | null }));

vi.mock("@/hooks/use-app-name", () => ({
  useAppName: () => "Acme",
}));

vi.mock("@/hooks/use-branding", () => ({
  useBranding: () => ({
    name: "Acme",
    subtitle: branding.subtitle,
    iconUrl: null,
    accent: null,
  }),
}));

beforeEach(() => {
  branding.subtitle = null;
});

describe("BrandWordmark", () => {
  it("renders the name and the subtitle directly under it", () => {
    branding.subtitle = "Supporto Acme";
    const { container } = render(<BrandWordmark />);

    const name = screen.getByText("Acme");
    const subtitle = container.querySelector('[data-slot="brand-subtitle"]');

    expect(subtitle).toHaveTextContent("Supporto Acme");
    // The two lines share the same column, and the subtitle comes second.
    expect(subtitle?.parentElement).toBe(name.parentElement);
    expect(name.compareDocumentPosition(subtitle as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("renders no subtitle line when the setting is empty", () => {
    const { container } = render(<BrandWordmark />);

    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="brand-subtitle"]')).toBeNull();
  });

  it("still renders the logo", () => {
    const { container } = render(<BrandWordmark />);

    expect(container.querySelector('[data-slot="simmetric-logo"]')).toHaveAttribute(
      "src",
      "/favicon-96x96.png",
    );
  });
});
