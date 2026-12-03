// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { DlpNotice } from "@/components/chat/dlp-notice";

describe("DlpNotice", () => {
  it("sums the counts and does not count the elements", () => {
    render(
      <DlpNotice
        matches={[
          { type: "email", count: 1 },
          { type: "phone", count: 2 },
          { type: "credit_card", count: 3 },
        ]}
      />,
    );
    // 1 + 2 + 3 = 6 occurrences across three distinct types — the badge must
    // report the summed count (SEC-05 aggregated shape), not matches.length.
    expect(screen.getByText("Contenuti sensibili rilevati (6)")).toBeTruthy();
  });

  it("renders nothing without matches", () => {
    const { container } = render(<DlpNotice matches={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when matches are absent", () => {
    const { container } = render(<DlpNotice matches={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
