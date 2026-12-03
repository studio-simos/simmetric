// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { QuotaPresetsPanel } from "@/components/settings/quota-presets-panel";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

const toastSuccess = vi.fn();
const toastWarning = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    warning: (message: string) => toastWarning(message),
    error: vi.fn(),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastWarning.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

interface Fixture {
  permissions?: string[];
  meStatus?: number;
  settings?: unknown;
  settingsStatus?: number;
  readOnlyKeys?: string[];
  onSave?: (body: unknown) => { body: unknown; status: number };
}

function respond(fixture: Fixture) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: status < 400 ? "OK" : "Error",
      json: async () => body,
    });
    if (url.endsWith("/auth/me")) {
      const status = fixture.meStatus ?? 200;
      return status >= 400
        ? reply({ error: "boom" }, status)
        : reply({
            id: "a1",
            username: "admin",
            email: "a@b.it",
            firstName: null,
            lastName: null,
            avatar: null,
            customInstructions: null,
            textSize: null,
            mustChangePassword: false,
            hasOnboarded: true,
            roles: [],
            permissions: fixture.permissions ?? ["admin:settings"],
          });
    }
    if (url.endsWith("/system/settings") && init?.method === "PUT") {
      const answer = fixture.onSave?.(JSON.parse(String(init.body))) ?? {
        body: { updated: [], rejected: [] },
        status: 200,
      };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/system/settings")) {
      return reply(fixture.settings ?? [], fixture.settingsStatus ?? 200);
    }
    return reply({});
  });
}

const entries = [
  { key: "QUOTA_COST_EUR_DEFAULT", value: "25" },
  { key: "QUOTA_STORAGE_GB_DEFAULT", value: "10" },
  { key: "QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M", value: "500" },
  { key: "QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M", value: "1500" },
  { key: "QUOTA_COST_TIERS", value: '{"base":{"limitEur":10}}' },
].map((entry) => ({ ...entry, readOnly: false }));

const clientRef: { current: QueryClient | null } = { current: null };

function renderPanel(fixture: Fixture = {}) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clientRef.current = client;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<QuotaPresetsPanel />, { wrapper });
}

function field(label: string) {
  return screen.findByLabelText(label);
}

function saveBody(): { configs: Array<{ key: string; value: string }> } {
  const put = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
    ([, init]) => init?.method === "PUT",
  );
  return JSON.parse(String(put?.[1].body));
}

describe("QuotaPresetsPanel", () => {
  it("senza il permesso legge che la sezione è riservata e non chiede niente", async () => {
    renderPanel({ permissions: [], settings: entries });

    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      (fetchMock.mock.calls as Array<[string]>).some(([url]) => url.includes("/system/settings")),
    ).toBe(false);
  });

  it("idrata i cinque campi dai valori correnti", async () => {
    renderPanel({ settings: entries });

    expect(await field("Budget predefinito (€ ogni 30 giorni)")).toHaveValue("25");
    expect(screen.getByLabelText("Spazio predefinito (GB)")).toHaveValue("10");
    expect(screen.getByLabelText("Costo input (centesimi per milione di token)")).toHaveValue(
      "500",
    );
    expect(screen.getByLabelText("Costo output (centesimi per milione di token)")).toHaveValue(
      "1500",
    );
    expect(screen.getByLabelText("Catalogo dei piani (JSON)")).toHaveValue(
      '{"base":{"limitEur":10}}',
    );
  });

  it("rifiuta un euro con tre decimali senza chiamare il server", async () => {
    renderPanel({ settings: entries });

    const cost = await field("Budget predefinito (€ ogni 30 giorni)");
    fireEvent.change(cost, { target: { value: "1.234" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/due decimali/i);
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
  });

  it("rifiuta uno spazio negativo", async () => {
    renderPanel({ settings: entries });

    const storage = await field("Spazio predefinito (GB)");
    fireEvent.change(storage, { target: { value: "-5" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/GB/i);
  });

  it("rifiuta un catalogo di piani che non è JSON", async () => {
    renderPanel({ settings: entries });

    const tiers = await field("Catalogo dei piani (JSON)");
    fireEvent.change(tiers, { target: { value: "{non json" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/JSON/i);
  });

  it("rifiuta un nome di piano fuori regola", async () => {
    renderPanel({ settings: entries });

    const tiers = await field("Catalogo dei piani (JSON)");
    fireEvent.change(tiers, { target: { value: '{"Piano Base":{"limitEur":10}}' } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/minuscole/i);
  });

  it("manda in un solo lotto tutte le chiavi cambiate", async () => {
    renderPanel({
      settings: entries,
      onSave: () => ({ body: { updated: ["x"], rejected: [] }, status: 200 }),
    });

    const cost = await field("Budget predefinito (€ ogni 30 giorni)");
    fireEvent.change(cost, { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Spazio predefinito (GB)"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Predefiniti salvati."));
    const body = saveBody();
    expect(body.configs).toHaveLength(2);
    expect(body.configs).toContainEqual({ key: "QUOTA_COST_EUR_DEFAULT", value: "30" });
    expect(body.configs).toContainEqual({ key: "QUOTA_STORAGE_GB_DEFAULT", value: "20" });
  });

  it("riporta le chiavi che il server ha rifiutato", async () => {
    renderPanel({
      settings: entries,
      onSave: () => ({ body: { updated: [], rejected: ["QUOTA_COST_TIERS"] }, status: 200 }),
    });

    const cost = await field("Budget predefinito (€ ogni 30 giorni)");
    fireEvent.change(cost, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Salvato in parte: il server ha rifiutato QUOTA_COST_TIERS.",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("una chiave in sola lettura non si modifica e non entra nel lotto", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "QUOTA_COST_EUR_DEFAULT" ? { ...entry, readOnly: true } : entry,
      ),
    });

    const cost = await field("Budget predefinito (€ ogni 30 giorni)");
    expect(cost).toBeDisabled();
    expect(screen.getByText(/Valore da ambiente o default/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Spazio predefinito (GB)"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(
        (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
      ).toBe(true),
    );
    const body = saveBody();
    expect(body.configs).toEqual([{ key: "QUOTA_STORAGE_GB_DEFAULT", value: "20" }]);
  });

  it("rifiuta un catalogo che il server non saprebbe leggere", async () => {
    renderPanel({ settings: entries });

    const tiers = await field("Catalogo dei piani (JSON)");
    for (const catalog of [
      '{"base":{"limitEur":0}}',
      '{"base":{"limitEur":10.555}}',
      '{"base":{"limitEur":2000000}}',
    ]) {
      fireEvent.change(tiers, { target: { value: catalog } });
      fireEvent.click(screen.getByRole("button", { name: "Salva" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(/catalogo/i);
    }
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
  });

  it("una risposta che non è una lista non è «tutto vuoto»", async () => {
    renderPanel({ settings: { settings: [] } });

    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva" })).toBeNull();
  });

  it("senza le cinque chiavi non mostra campi da salvare", async () => {
    renderPanel({ settings: [{ key: "SMTP_HOST", value: "mail.example", readOnly: false }] });

    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva" })).toBeNull();
  });

  it("un valore vuoto non diventa zero e una chiave non toccata non viene riscritta", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "QUOTA_COST_EUR_DEFAULT" ? { ...entry, value: "" } : entry,
      ),
      onSave: () => ({ body: { updated: ["x"], rejected: [] }, status: 200 }),
    });

    expect(await field("Budget predefinito (€ ogni 30 giorni)")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Spazio predefinito (GB)"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([{ key: "QUOTA_STORAGE_GB_DEFAULT", value: "20" }]);
  });

  it("manda solo le chiavi che sono cambiate", async () => {
    renderPanel({
      settings: entries,
      onSave: () => ({ body: { updated: ["x"], rejected: [] }, status: 200 }),
    });

    const cost = await field("Budget predefinito (€ ogni 30 giorni)");
    fireEvent.change(cost, { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([{ key: "QUOTA_COST_EUR_DEFAULT", value: "30" }]);
  });

  it("senza modifiche non chiama il server e non finge un salvataggio", async () => {
    renderPanel({ settings: entries });

    await field("Budget predefinito (€ ogni 30 giorni)");
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByText(/Nessuna modifica da salvare/i)).toBeInTheDocument();
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("un aggiornamento non correlato non cancella quello che si sta digitando", async () => {
    renderPanel({ settings: entries });

    const cost = await field("Budget predefinito (€ ogni 30 giorni)");
    fireEvent.change(cost, { target: { value: "30" } });

    await act(async () => {
      clientRef.current?.setQueryData(queryKeys.systemSettings.all, [
        ...entries,
        { key: "SMTP_HOST", value: "mail.example", readOnly: false, envOverridden: false },
      ]);
    });

    expect(screen.getByLabelText("Budget predefinito (€ ogni 30 giorni)")).toHaveValue("30");
  });

  it("sull'errore di lettura offre di riprovare", async () => {
    renderPanel({ settingsStatus: 500 });

    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
  });
});
