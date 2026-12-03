// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { DocumentStatusBadge } from "@/components/knowledge/document-status-badge";

describe("DocumentStatusBadge", () => {
  it("labels each status", () => {
    const cases = [
      ["pending", "In attesa"],
      ["processing", "In elaborazione"],
      ["completed", "Pronto"],
      ["failed", "Errore"],
      ["cancelled", "Annullato"],
    ] as const;
    for (const [status, label] of cases) {
      const { unmount } = render(<DocumentStatusBadge status={status} progress={0} />);
      expect(screen.getByText(new RegExp(label))).toBeTruthy();
      unmount();
    }
  });

  it("shows progress only while processing", () => {
    const { unmount } = render(<DocumentStatusBadge status="processing" progress={42} />);
    expect(screen.getByText(/42%/)).toBeTruthy();
    unmount();
    render(<DocumentStatusBadge status="completed" progress={42} />);
    expect(screen.queryByText(/%/)).toBeNull();
  });
});
