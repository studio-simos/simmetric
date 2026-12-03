// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ChartCard } from "@/components/analytics/chart-card";

describe("ChartCard", () => {
  it("mostra uno skeleton mentre carica", () => {
    const { container } = render(<ChartCard title="Token giornalieri" state="loading" />);
    expect(container.querySelector(".animate-pulse")).toBeTruthy();
  });

  it("mostra il messaggio vuoto", () => {
    render(<ChartCard title="Token giornalieri" state="empty" />);
    expect(screen.getByText(/nessun dato/i)).toBeTruthy();
  });

  it("mostra il messaggio d'errore e richiama onRetry", () => {
    const onRetry = vi.fn();
    render(
      <ChartCard
        title="Token giornalieri"
        state="error"
        errorMessage="I dati restituiti non sono leggibili."
        onRetry={onRetry}
      />,
    );

    expect(screen.getByText("I dati restituiti non sono leggibili.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("mostra titolo, descrizione e figli quando è pronto", () => {
    render(
      <ChartCard title="Token giornalieri" description="Ultimi 7 giorni" state="ready">
        <p>grafico</p>
      </ChartCard>,
    );

    expect(screen.getByText("Token giornalieri")).toBeTruthy();
    expect(screen.getByText("Ultimi 7 giorni")).toBeTruthy();
    expect(screen.getByText("grafico")).toBeTruthy();
  });
});
