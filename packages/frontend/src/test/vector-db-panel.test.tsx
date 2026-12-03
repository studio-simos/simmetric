// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { VectorDbPanel } from "@/components/settings/vector-db-panel";
import { setToken } from "@/lib/auth-token";

const toastSuccess = vi.fn();
const toastWarning = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    warning: (message: string) => toastWarning(message),
    error: (message: string) => toastError(message),
    info: vi.fn(),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastWarning.mockReset();
  toastError.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

interface Fixture {
  permissions?: string[];
  settings?: unknown;
  settingsStatus?: number;
  onSave?: () => { body: unknown; status: number };
  onTest?: () => { body: unknown; status: number };
}

const entries = [
  { key: "VECTOR_DB_PROVIDER", value: "lancedb" },
  { key: "VECTOR_DB_URL", value: "" },
  { key: "VECTOR_DB_API_KEY", value: "" },
].map((entry) => ({ ...entry, readOnly: false }));

function respond(fixture: Fixture) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: status < 400 ? "OK" : "Error",
      json: async () => body,
    });
    if (url.endsWith("/auth/me")) {
      return reply({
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
    if (url.endsWith("/system/settings/vector-db-test")) {
      const answer = fixture.onTest?.() ?? { body: { ok: true }, status: 200 };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/system/settings") && init?.method === "PUT") {
      const answer = fixture.onSave?.() ?? { body: { updated: [], rejected: [] }, status: 200 };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/system/settings")) {
      return reply(fixture.settings ?? entries, fixture.settingsStatus ?? 200);
    }
    return reply({});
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
  render(<VectorDbPanel />, { wrapper });
}

function saveBody(): { configs: Array<{ key: string; value: string }> } {
  const put = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
    ([, init]) => init?.method === "PUT",
  );
  return JSON.parse(String(put?.[1].body));
}

function putCalls(): number {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => init?.method === "PUT",
  ).length;
}

async function chooseProvider(name: RegExp) {
  fireEvent.click(await screen.findByRole("combobox", { name: "Database vettoriale" }));
  fireEvent.click(await screen.findByRole("option", { name }));
}

describe("VectorDbPanel", () => {
  it("senza il permesso legge che la sezione è riservata e non chiede niente", async () => {
    renderPanel({ permissions: [] });

    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      (fetchMock.mock.calls as Array<[string]>).some(([url]) => url.includes("/system/settings")),
    ).toBe(false);
  });

  it("con il database incluso non mostra indirizzo né chiave", async () => {
    renderPanel();

    expect(
      await screen.findByRole("combobox", { name: "Database vettoriale" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Indirizzo")).toBeNull();
    expect(screen.queryByLabelText("Chiave API")).toBeNull();
  });

  it("scegliendo un servizio esterno compare l'indirizzo suggerito", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Qdrant/);

    expect(await screen.findByLabelText("Indirizzo")).toHaveValue("http://qdrant:6333");
  });

  it("un servizio esterno senza indirizzo non si salva", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Chroma/);
    const url = await screen.findByLabelText("Indirizzo");
    fireEvent.change(url, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/indirizzo/i);
    expect(putCalls()).toBe(0);
  });

  it("una chiave salvata non compare e il campo lo dichiara", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "qdrant", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://qdrant:6333", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "sk-segreta", readOnly: false },
      ],
    });

    const key = await screen.findByLabelText("Chiave API");
    expect(key).toHaveValue("");
    expect(document.body.textContent).not.toContain("sk-segreta");
    expect(screen.getByText(/Una chiave è configurata/)).toBeInTheDocument();
  });

  it("salvare senza toccare la chiave non la riscrive", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "qdrant", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://qdrant:6333", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "sk-segreta", readOnly: false },
      ],
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    await screen.findByLabelText("Chiave API");
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://qdrant:7000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([{ key: "VECTOR_DB_URL", value: "http://qdrant:7000" }]);
  });

  it("la rimozione della chiave invia la stringa vuota", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "qdrant", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://qdrant:6333", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "sk-segreta", readOnly: false },
      ],
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi la chiave" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([{ key: "VECTOR_DB_API_KEY", value: "" }]);
  });

  it("la prova di connessione c'è solo per Milvus e ne riferisce l'esito", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "milvus", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://milvus:19530", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "", readOnly: false },
      ],
      onTest: () => ({ body: { ok: false, error: "connection refused" }, status: 200 }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Prova connessione" }));
    expect(await screen.findByText(/connection refused/)).toBeInTheDocument();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("con un altro provider la prova non è offerta", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Qdrant/);

    expect(screen.queryByRole("button", { name: "Prova connessione" })).toBeNull();
    expect(screen.getByText(/solo per Milvus/i)).toBeInTheDocument();
  });

  it("cambiando ancora provider l'indirizzo suggerito segue il provider", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Qdrant/);
    expect(await screen.findByLabelText("Indirizzo")).toHaveValue("http://qdrant:6333");

    await chooseProvider(/Milvus/);
    expect(await screen.findByLabelText("Indirizzo")).toHaveValue("http://milvus:19530");
  });

  it("un indirizzo scritto a mano sopravvive al cambio di provider", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Qdrant/);
    fireEvent.change(await screen.findByLabelText("Indirizzo"), {
      target: { value: "http://mio-qdrant:7000" },
    });
    await chooseProvider(/Chroma/);

    expect(await screen.findByLabelText("Indirizzo")).toHaveValue("http://mio-qdrant:7000");
  });

  it("tornando al database incluso i campi spariscono", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Qdrant/);
    await screen.findByLabelText("Indirizzo");
    await chooseProvider(/Incluso/);

    expect(screen.queryByLabelText("Indirizzo")).toBeNull();
    expect(screen.queryByLabelText("Chiave API")).toBeNull();
  });

  it("pgvector non chiede un indirizzo: il server usa DATABASE_URL", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/PostgreSQL/);

    expect(screen.queryByLabelText("Indirizzo")).toBeNull();
    expect(screen.queryByLabelText("Chiave API")).toBeNull();
    expect(screen.getByText(/DATABASE_URL/)).toBeInTheDocument();
  });

  it("la prova di connessione manda i valori del form, non quelli salvati", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "milvus", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://milvus:19530", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "sk-vecchia", readOnly: false },
      ],
    });

    fireEvent.change(await screen.findByLabelText("Indirizzo"), {
      target: { value: "http://milvus-lan:19531" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    await waitFor(() =>
      expect(
        (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([url]) =>
          url.endsWith("/vector-db-test"),
        ),
      ).toBe(true),
    );
    const call = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(([url]) =>
      url.endsWith("/vector-db-test"),
    );
    expect(JSON.parse(String(call?.[1].body))).toEqual({
      provider: "milvus",
      url: "http://milvus-lan:19531",
    });
  });

  it("una chiave digitata non si perde se il server la rifiuta", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "qdrant", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://qdrant:6333", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "", readOnly: false },
      ],
      onSave: () => ({ body: { updated: [], rejected: ["VECTOR_DB_API_KEY"] }, status: 200 }),
    });

    const key = await screen.findByLabelText("Chiave API");
    fireEvent.change(key, { target: { value: "sk-nuova" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(toastWarning).toHaveBeenCalled());

    expect(screen.getByLabelText("Chiave API")).toHaveValue("sk-nuova");

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(putCalls()).toBe(2));
    expect(saveBody().configs).toEqual([{ key: "VECTOR_DB_API_KEY", value: "sk-nuova" }]);
  });

  it("con il database incluso una chiave rimasta si può ancora rimuovere", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "lancedb", readOnly: false },
        { key: "VECTOR_DB_URL", value: "", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "sk-vecchia", readOnly: false },
      ],
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi la chiave" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([{ key: "VECTOR_DB_API_KEY", value: "" }]);
  });

  it("un errore di sessione non è una sezione riservata", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/auth/me")) {
        return { ok: false, status: 500, statusText: "Error", json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => entries };
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<VectorDbPanel />, { wrapper });

    expect(
      await screen.findByText("Non è stato possibile leggere il tuo profilo."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/riservata agli amministratori/)).toBeNull();
  });

  it("correggere l'indirizzo fa sparire l'avviso precedente", async () => {
    renderPanel();

    await screen.findByRole("combobox", { name: "Database vettoriale" });
    await chooseProvider(/Chroma/);
    const url = await screen.findByLabelText("Indirizzo");
    fireEvent.change(url, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://chroma:8000" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("una chiave rifiutata dal server non è un successo", async () => {
    renderPanel({
      settings: [
        { key: "VECTOR_DB_PROVIDER", value: "qdrant", readOnly: false },
        { key: "VECTOR_DB_URL", value: "http://qdrant:6333", readOnly: false },
        { key: "VECTOR_DB_API_KEY", value: "", readOnly: false },
      ],
      onSave: () => ({ body: { updated: [], rejected: ["VECTOR_DB_URL"] }, status: 200 }),
    });

    const url = await screen.findByLabelText("Indirizzo");
    fireEvent.change(url, { target: { value: "http://qdrant:7000" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Salvato in parte: il server ha rifiutato VECTOR_DB_URL.",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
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
