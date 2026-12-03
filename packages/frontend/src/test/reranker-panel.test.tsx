// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { RerankerPanel } from "@/components/settings/reranker-panel";
import { setToken } from "@/lib/auth-token";

const { toastSuccess, toastWarning } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, warning: toastWarning, error: vi.fn() },
}));

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const ADMIN = {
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
  permissions: ["admin:settings"],
};

interface Fixture {
  permissions?: string[];
  entries?: unknown;
  settingsStatus?: number;
  /** The refetch that follows a successful save fails. */
  failGetAfterSave?: boolean;
  onSave?: () => { body: unknown; status: number };
}

const baseEntries = [
  { key: "rag_reranker_enabled", value: "false", readOnly: false },
  { key: "rag_reranker_candidate_pool", value: "4", readOnly: false },
];

function respond(fixture: Fixture) {
  let settingsReads = 0;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/auth/me")) {
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["admin:settings"] }),
      );
    }
    if (String(url).endsWith("/system/settings") && init?.method === "PUT") {
      const answer = fixture.onSave?.() ?? {
        body: { updated: [{ key: "x" }], rejected: [] },
        status: 200,
      };
      return Promise.resolve(json(answer.body, answer.status));
    }
    if (String(url).endsWith("/system/settings")) {
      settingsReads += 1;
      if (fixture.failGetAfterSave && settingsReads > 1) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      return Promise.resolve(json(fixture.entries ?? baseEntries, fixture.settingsStatus ?? 200));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel(fixture: Fixture = {}) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<RerankerPanel />, { wrapper });
}

function puts() {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT") as Array<
    [string, RequestInit]
  >;
}

function saveBody() {
  return JSON.parse(String(puts()[0]?.[1].body)) as {
    configs: Array<{ key: string; value: string }>;
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  toastSuccess.mockReset();
  toastWarning.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("RerankerPanel", () => {
  it("senza permesso dichiara la sezione riservata e non chiede impostazioni", async () => {
    renderPanel({ permissions: [] });
    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/system/settings"))).toBe(
      false,
    );
  });

  it("legge stato e pool dal server", async () => {
    renderPanel();
    const toggle = await screen.findByRole("switch", { name: "Abilita il reranker" });
    expect(toggle).not.toBeChecked();
    expect(screen.getByLabelText("Candidati per risultato (×)")).toHaveValue(4);
  });

  it("solo il valore esattamente «true» accende il reranker", async () => {
    renderPanel({
      entries: [
        { key: "rag_reranker_enabled", value: "true", readOnly: false },
        { key: "rag_reranker_candidate_pool", value: "8", readOnly: false },
      ],
    });
    expect(await screen.findByRole("switch", { name: "Abilita il reranker" })).toBeChecked();
    expect(screen.getByLabelText("Candidati per risultato (×)")).toHaveValue(8);
  });

  it("«TRUE» e «1» restano spenti come li legge il server", async () => {
    renderPanel({
      entries: [
        { key: "rag_reranker_enabled", value: "TRUE", readOnly: false },
        { key: "rag_reranker_candidate_pool", value: "1", readOnly: false },
      ],
    });
    expect(await screen.findByRole("switch", { name: "Abilita il reranker" })).not.toBeChecked();
  });

  it("salva solo la chiave cambiata", async () => {
    renderPanel();
    const pool = await screen.findByLabelText("Candidati per risultato (×)");
    fireEvent.change(pool, { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Preferenze del reranker salvate."),
    );
    expect(saveBody()).toEqual({
      configs: [{ key: "rag_reranker_candidate_pool", value: "6" }],
    });
  });

  it.each(["0", "1.5", "abc", "", "9007199254740993"])(
    "rifiuta il pool non valido «%s» senza scrivere",
    async (value) => {
      renderPanel();
      const pool = await screen.findByLabelText("Candidati per risultato (×)");
      fireEvent.change(pool, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Salva" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Inserisci un numero intero maggiore di zero.",
      );
      expect(puts()).toHaveLength(0);
    },
  );

  it("accendere il reranker scrive la stringa che il server legge", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("switch", { name: "Abilita il reranker" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Preferenze del reranker salvate."),
    );
    expect(saveBody()).toEqual({
      configs: [{ key: "rag_reranker_enabled", value: "true" }],
    });
  });

  it("dopo un salvataggio riuscito il valore resta anche se il refetch fallisce", async () => {
    renderPanel({ failGetAfterSave: true });
    const pool = await screen.findByLabelText("Candidati per risultato (×)");
    fireEvent.change(pool, { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Preferenze del reranker salvate."),
    );
    // La cache pre-PUT non deve annullare il valore appena accettato, e un
    // refetch fallito non deve sostituire un pannello che ha già i dati.
    await waitFor(() =>
      expect(screen.getByLabelText("Candidati per risultato (×)")).toHaveValue(6),
    );
    expect(
      screen.queryByText("Non è stato possibile leggere le impostazioni del reranker."),
    ).toBeNull();
  });

  it("senza modifiche il salvataggio è disabilitato", async () => {
    renderPanel();
    expect(await screen.findByRole("button", { name: "Salva" })).toBeDisabled();
  });

  it("un rifiuto parziale lascia la chiave rifiutata da salvare e la nomina", async () => {
    renderPanel({
      onSave: () => ({
        body: {
          updated: [{ key: "rag_reranker_enabled" }],
          rejected: ["rag_reranker_candidate_pool"],
        },
        status: 200,
      }),
    });
    const toggle = await screen.findByRole("switch", { name: "Abilita il reranker" });
    const pool = screen.getByLabelText("Candidati per risultato (×)");
    fireEvent.click(toggle);
    fireEvent.change(pool, { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Salvato in parte: il server ha rifiutato rag_reranker_candidate_pool.",
      ),
    );
    expect(screen.getByRole("switch", { name: "Abilita il reranker" })).toBeChecked();
    const retry = screen.getByRole("button", { name: "Salva" });
    expect(retry).toBeEnabled();

    // La base è avanzata per l'enabled accettato: il secondo invio manda solo
    // la chiave rifiutata, non di nuovo quella già salvata.
    fireEvent.click(retry);
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.parse(String(puts()[1]?.[1].body))).toEqual({
      configs: [{ key: "rag_reranker_candidate_pool", value: "6" }],
    });
  });

  it("una chiave enabled in sola lettura disabilita lo switch e lo dichiara", async () => {
    renderPanel({
      entries: [
        { key: "rag_reranker_enabled", value: "false", readOnly: true },
        { key: "rag_reranker_candidate_pool", value: "4", readOnly: false },
      ],
    });
    expect(await screen.findByRole("switch", { name: "Abilita il reranker" })).toBeDisabled();
    expect(
      screen.getByText(
        "Il server dichiara questa impostazione in sola lettura: si cambia nella sua configurazione.",
      ),
    ).toBeInTheDocument();
  });

  it("un errore di lettura offre Riprova invece di mostrare default", async () => {
    renderPanel({ settingsStatus: 500 });
    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni del reranker."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("una lettura incompleta è inaffidabile: manca una chiave", async () => {
    renderPanel({ entries: [baseEntries[0]] });
    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni del reranker."),
    ).toBeInTheDocument();
  });

  it("una chiave in sola lettura non si può modificare e lo dice", async () => {
    renderPanel({
      entries: [
        { key: "rag_reranker_enabled", value: "false", readOnly: false },
        { key: "rag_reranker_candidate_pool", value: "4", readOnly: true },
      ],
    });
    expect(await screen.findByLabelText("Candidati per risultato (×)")).toBeDisabled();
    expect(
      screen.getByText(
        "Il server dichiara questa impostazione in sola lettura: si cambia nella sua configurazione.",
      ),
    ).toBeInTheDocument();
  });
});
