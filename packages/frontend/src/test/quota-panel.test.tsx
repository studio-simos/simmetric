// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { QuotaPanel } from "@/components/settings/quota-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, statusText: "OK", json: async () => body }) as Response;

const payload = {
  userId: "u1",
  cost: {
    limitCents: 5000,
    limitEur: 50,
    usedCents: 1250,
    nextResetAt: "2026-12-01T00:00:00.000Z",
    source: "tier",
  },
  storage: { limitGb: 10, usedBytes: 2_500_000_000, source: "preset" },
};

function renderPanel(body: unknown = payload, status = 200) {
  fetchMock.mockResolvedValue(ok(body, status));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<QuotaPanel />, { wrapper });
}

describe("QuotaPanel", () => {
  it("mostra la spesa sul limite e quando si azzera", async () => {
    renderPanel();

    const cost = await screen.findByTestId("quota-cost");
    expect(within(cost).getByText(/12,50/)).toBeInTheDocument();
    expect(within(cost).getByText(/50,00/)).toBeInTheDocument();
    expect(within(cost).getByText(/2026/)).toBeInTheDocument();
    expect(within(cost).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
  });

  it("senza limite mostra la spesa e dice che non c'è un tetto", async () => {
    renderPanel({
      ...payload,
      cost: {
        ...payload.cost,
        limitCents: null,
        limitEur: null,
        source: "unset",
        nextResetAt: null,
      },
    });

    const cost = await screen.findByTestId("quota-cost");
    expect(within(cost).getByText("Nessun limite")).toBeInTheDocument();
    expect(within(cost).getByText(/12,50/)).toBeInTheDocument();
    expect(within(cost).queryByRole("progressbar")).toBeNull();
  });

  it("un tetto di zero è un tetto, non l'assenza di un tetto", async () => {
    // The server accepts an explicit 0 and enforces it: nothing may be spent.
    renderPanel({
      ...payload,
      cost: { ...payload.cost, limitCents: 0, limitEur: 0, usedCents: 0, source: "override" },
    });

    const cost = await screen.findByTestId("quota-cost");
    expect(within(cost).queryByText("Nessun limite")).toBeNull();
    expect(within(cost).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    expect(within(cost).getByText(/0,00/)).toBeInTheDocument();
  });

  it("con un tetto di zero il primo centesimo speso riempie la barra", async () => {
    renderPanel({
      ...payload,
      cost: { ...payload.cost, limitCents: 0, limitEur: 0, usedCents: 250, source: "override" },
    });

    const cost = await screen.findByTestId("quota-cost");
    expect(within(cost).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("uno spazio con tetto di zero è un tetto", async () => {
    renderPanel({
      ...payload,
      storage: { limitGb: 0, usedBytes: 0, source: "override" },
    });

    const storage = await screen.findByTestId("quota-storage");
    expect(within(storage).queryByText("Nessun limite")).toBeNull();
    expect(within(storage).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  });

  it("mostra lo spazio nella stessa unità del limite", async () => {
    renderPanel();

    const storage = await screen.findByTestId("quota-storage");
    expect(within(storage).getByText(/2,5 GB/)).toBeInTheDocument();
    expect(within(storage).getByText(/10 GB/)).toBeInTheDocument();
    expect(within(storage).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
  });

  it("senza blocco spazio non inventa una sezione", async () => {
    renderPanel({ ...payload, storage: null });

    await screen.findByTestId("quota-cost");
    expect(screen.queryByTestId("quota-storage")).toBeNull();
  });

  it("sull'errore offre di riprovare", async () => {
    renderPanel({ error: "boom" }, 500);

    expect(
      await screen.findByText("Non è stato possibile leggere la tua quota."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
  });

  it("carica senza mostrare numeri finti", () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<QuotaPanel />, { wrapper });

    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "Caricamento…");
    expect(screen.queryByTestId("quota-cost")).toBeNull();
  });
});
