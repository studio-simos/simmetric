// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { DocumentDlpChip } from "@/components/knowledge/document-dlp-chip";
import { TooltipProvider } from "@/components/ui/tooltip";

const doc = (
  state: string | null,
  count: number | null = null,
  scannedAt: string | null = null,
) => ({
  dlpScanState: state,
  dlpScannedAt: scannedAt,
  dlpEntityCount: count,
});

describe("DocumentDlpChip", () => {
  it("non mostra nulla per un documento mai scansionato", () => {
    const { container } = render(<DocumentDlpChip document={doc(null)} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("mostra il conteggio entità quando ci sono", () => {
    render(<DocumentDlpChip document={doc("scanned", 3)} />);
    expect(screen.getByTestId("dlp-chip")).toHaveTextContent("3");
  });

  it("mostra pulito quando la scansione non trova entità", () => {
    render(<DocumentDlpChip document={doc("scanned", 0)} />);
    expect(screen.getByTestId("dlp-chip")).toHaveTextContent("Pulito");
  });

  it("mostra la scansione in coda", () => {
    render(<DocumentDlpChip document={doc("queued")} />);
    expect(screen.getByTestId("dlp-chip")).toHaveTextContent("Scansione in coda");
  });

  it("mostra la scansione in corso", () => {
    render(<DocumentDlpChip document={doc("scanning")} />);
    expect(screen.getByTestId("dlp-chip")).toHaveTextContent("Scansione in corso");
  });

  it("mostra il fallimento in rosso", () => {
    render(<DocumentDlpChip document={doc("failed")} />);
    const chip = screen.getByTestId("dlp-chip");
    expect(chip).toHaveTextContent("Scansione non riuscita");
    expect(chip.className).toContain("bg-destructive");
  });

  it("mostra la data della scansione nel tooltip", async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <DocumentDlpChip document={doc("scanned", 3, "2026-11-03T10:00:00Z")} />
      </TooltipProvider>,
    );
    fireEvent.focus(screen.getByTestId("dlp-chip"));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent(/Scansionato il/);
  });
});
