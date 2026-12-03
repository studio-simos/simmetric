// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { ChatCitations } from "@/components/chat/chat-citations";

const sources = [
  {
    documentId: "d1",
    documentName: "Manuale",
    pageNumber: 4,
    score: 0.875,
    chunkText: "Estratto rilevante",
  },
  { documentId: "d2", documentName: "" },
];

describe("ChatCitations", () => {
  it("is collapsed until opened, then shows the details", () => {
    const { container } = render(<ChatCitations sources={sources} />);
    expect(screen.queryByText("Manuale")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fonti (2)" }));
    expect(screen.getByText("Manuale")).toBeTruthy();
    expect(screen.getByText("Pagina 4")).toBeTruthy();
    expect(screen.getByText("87.5%")).toBeTruthy();
    expect(screen.getByText("Estratto rilevante")).toBeTruthy();
    expect(screen.getByText("Documento senza titolo")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fonti (2)" }));
    expect(screen.queryByText("Manuale")).toBeNull();
    expect(container.textContent).not.toMatch(/undefined/);
  });

  it("renders nothing without sources", () => {
    const { container } = render(<ChatCitations sources={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("does not invent a score for a null value", () => {
    const withNull = [
      { documentId: "d3", documentName: "Terzo", score: null },
    ] as unknown as Parameters<typeof ChatCitations>[0]["sources"];
    render(<ChatCitations sources={withNull} />);
    fireEvent.click(screen.getByRole("button", { name: "Fonti (1)" }));
    expect(screen.getByText("Terzo")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
  });
});
