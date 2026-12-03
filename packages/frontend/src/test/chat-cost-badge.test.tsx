// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { ChatCostBadge } from "@/components/chat/chat-cost-badge";

describe("ChatCostBadge", () => {
  it("shows the charged amount with a tilde", () => {
    const { container } = render(<ChatCostBadge cost={{ totalCost: 0.000015, currency: "USD" }} />);
    expect(container.textContent).toContain("≈");
    expect(container.textContent).toMatch(/0[.,]000015/);
  });

  it("prefers the billed amount", () => {
    const { container } = render(
      <ChatCostBadge cost={{ totalCost: 1, billedCost: 1.5, currency: "USD" }} />,
    );
    expect(container.textContent).toMatch(/1[.,]50/);
    expect(container.textContent).not.toMatch(/1[.,]00/);
  });

  it("renders nothing when the price is N/A", () => {
    const { container } = render(<ChatCostBadge cost={{ totalCost: null, currency: "USD" }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing without a currency", () => {
    const { container } = render(<ChatCostBadge cost={{ totalCost: 1 }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when cost is absent", () => {
    const { container } = render(<ChatCostBadge cost={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("does not name the chip with a prohibited aria-label", () => {
    render(<ChatCostBadge cost={{ totalCost: 1, currency: "USD" }} />);
    expect(screen.queryByLabelText(/Costo:/)).toBeNull();
    expect(screen.getByTitle(/Costo:/)).toBeTruthy();
  });
});
