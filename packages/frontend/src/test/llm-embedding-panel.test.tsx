// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { LlmEmbeddingPanel } from "@/components/settings/llm-embedding-panel";
import { setToken } from "@/lib/auth-token";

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
  settings?: unknown;
  settingsStatus?: number;
  models?: unknown[];
  onSave?: () => { body: unknown; status: number };
}

const entries = [
  { key: "LLM_TEMPERATURE", value: "0.7" },
  { key: "LLM_MAX_TOKENS", value: "4096" },
  { key: "EMBEDDING_PROVIDER", value: "ollama" },
  { key: "EMBEDDING_MODEL", value: "nomic-embed-text" },
  { key: "SYNTHESIS_LLM_PROVIDER_ID", value: "" },
  { key: "SYNTHESIS_LLM_MODEL", value: "" },
].map((entry) => ({ ...entry, readOnly: false }));

const providers = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    models: [
      { id: "m1", name: "nomic-embed-text", displayName: "Nomic", isEmbedding: true },
      { id: "m2", name: "llava:latest", displayName: "LLaVA", isEmbedding: false },
    ],
  },
  {
    id: "p2",
    name: "OpenAI",
    type: "openai",
    models: [
      { id: "m3", name: "text-embedding-3-small", displayName: "3-small", isEmbedding: true },
      { id: "m4", name: "gpt-4o", displayName: "GPT-4o", isEmbedding: false },
    ],
  },
];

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
    if (url.endsWith("/system/settings") && init?.method === "PUT") {
      const answer = fixture.onSave?.() ?? { body: { updated: [], rejected: [] }, status: 200 };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/system/settings")) {
      return reply(fixture.settings ?? entries, fixture.settingsStatus ?? 200);
    }
    if (url.includes("/providers/models/available")) {
      return reply(fixture.models ?? providers);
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
  render(<LlmEmbeddingPanel />, { wrapper });
}

function saveBody(): { configs: Array<{ key: string; value: string }> } {
  const put = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
    ([, init]) => init?.method === "PUT",
  );
  return JSON.parse(String(put?.[1].body));
}

function puts() {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => init?.method === "PUT",
  );
}

describe("LlmEmbeddingPanel", () => {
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

  it("idrata temperatura, token, provider e modello", async () => {
    renderPanel();

    expect(await screen.findByLabelText("Temperatura")).toHaveValue("0.7");
    expect(screen.getByLabelText("Token massimi per risposta")).toHaveValue("4096");
    expect(screen.getByLabelText("Provider di embedding")).toBeInTheDocument();
    expect(screen.getByLabelText("Modello di embedding")).toBeInTheDocument();
  });

  it("rifiuta una temperatura fuori intervallo senza chiamare il server", async () => {
    renderPanel();

    const temperature = await screen.findByLabelText("Temperatura");
    fireEvent.change(temperature, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/temperatura/i);
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
  });

  it("rifiuta token massimi che non sono un intero positivo", async () => {
    renderPanel();

    const tokens = await screen.findByLabelText("Token massimi per risposta");
    fireEvent.change(tokens, { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/token/i);
  });

  it("scegliendo un provider offre i suoi modelli e li salva", async () => {
    renderPanel({ onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }) });

    await screen.findByLabelText("Provider di embedding");
    fireEvent.click(screen.getByRole("combobox", { name: "Provider di embedding" }));
    fireEvent.click(await screen.findByRole("option", { name: /OpenAI/ }));

    const modelTrigger = await screen.findByRole("combobox", { name: "Modello di embedding" });
    fireEvent.click(modelTrigger);
    fireEvent.click(await screen.findByRole("option", { name: /3-small/ }));

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([
      { key: "EMBEDDING_PROVIDER", value: "openai" },
      { key: "EMBEDDING_MODEL", value: "text-embedding-3-small" },
    ]);
  });

  it("con l'embedding locale il modello è libero e può restare vuoto", async () => {
    renderPanel({ onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }) });

    await screen.findByLabelText("Provider di embedding");
    fireEvent.click(screen.getByRole("combobox", { name: "Provider di embedding" }));
    fireEvent.click(await screen.findByRole("option", { name: /Locale/ }));

    const model = await screen.findByLabelText("Modello di embedding");
    expect(model.tagName).toBe("INPUT");

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    // The remote model's name must not follow the provider into the local
    // embedder: the server would try to load it and fail.
    expect(saveBody().configs).toEqual([
      { key: "EMBEDDING_PROVIDER", value: "local" },
      { key: "EMBEDDING_MODEL", value: "" },
    ]);
  });

  it("un valore salvato che non è più un tipo noto viene dichiarato", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "EMBEDDING_PROVIDER" ? { ...entry, value: "mistral" } : entry,
      ),
    });

    expect(await screen.findByText(/non è un tipo di provider riconosciuto/i)).toBeInTheDocument();
  });

  it("una chiave rifiutata dal server non è un successo", async () => {
    const result = { body: { updated: [], rejected: ["EMBEDDING_MODEL"] }, status: 200 };
    renderPanel({ onSave: () => result });

    const tokens = await screen.findByLabelText("Token massimi per risposta");
    fireEvent.change(tokens, { target: { value: "2048" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Salvato in parte: il server ha rifiutato EMBEDDING_MODEL.",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("un id di provider salvato viene scritto come tipo al primo salvataggio", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "EMBEDDING_PROVIDER" ? { ...entry, value: "p1" } : entry,
      ),
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    expect(await screen.findByText(/verrà scritto il tipo/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Temperatura"), { target: { value: "1.2" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    // The server resolves `EMBEDDING_PROVIDER` as a TYPE: leaving the id in
    // place makes every embedding lookup miss.
    expect(saveBody().configs).toContainEqual({
      key: "EMBEDDING_PROVIDER",
      value: "ollama",
    });
  });

  it("un tipo valido resta selezionato anche senza modelli disponibili", async () => {
    renderPanel({
      models: [
        {
          id: "p1",
          name: "Ollama",
          type: "ollama",
          models: [{ id: "m1", name: "llava:latest", isEmbedding: false }],
        },
      ],
    });

    const trigger = await screen.findByRole("combobox", { name: "Provider di embedding" });
    expect(trigger).toHaveTextContent(/ollama/i);
    expect(trigger).not.toHaveTextContent("Scegli un provider");
  });

  it("un modello salvato che non è più in elenco resta visibile", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "EMBEDDING_MODEL" ? { ...entry, value: "bge-m3" } : entry,
      ),
    });

    const model = await screen.findByLabelText("Modello di embedding");
    expect(model.tagName).toBe("INPUT");
    expect(model).toHaveValue("bge-m3");
    expect(screen.getByText(/non è fra i modelli/i)).toBeInTheDocument();
  });

  it("non offre un modello che il server non saprebbe trovare", async () => {
    renderPanel({
      models: [
        {
          id: "p1",
          name: "Ollama A",
          type: "ollama",
          models: [{ id: "m1", name: "nomic-embed-text", isEmbedding: true }],
        },
        {
          id: "p2",
          name: "Ollama B",
          type: "ollama",
          models: [{ id: "m2", name: "bge-m3", isEmbedding: true }],
        },
      ],
    });

    await screen.findByLabelText("Provider di embedding");
    fireEvent.click(screen.getByRole("combobox", { name: "Provider di embedding" }));
    fireEvent.click(await screen.findByRole("option", { name: /Ollama/ }));

    // The server picks the first enabled provider of the type, and we cannot
    // know which one that is: only a model both providers expose is offered.
    // Here none is common, so the field falls back to free text instead of
    // proposing a name half the providers cannot honour.
    expect(screen.queryByRole("combobox", { name: "Modello di embedding" })).toBeNull();
    const model = screen.getByLabelText("Modello di embedding");
    expect(model.tagName).toBe("INPUT");
  });

  it("non offre tipi che il contratto del server non conosce", async () => {
    renderPanel({
      models: [
        {
          id: "p9",
          name: "Gemini",
          type: "gemini",
          models: [{ id: "m9", name: "embed-001", isEmbedding: true }],
        },
      ],
    });

    await screen.findByLabelText("Provider di embedding");
    fireEvent.click(screen.getByRole("combobox", { name: "Provider di embedding" }));
    expect(await screen.findByRole("option", { name: /Locale/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Gemini/ })).toBeNull();
  });

  it("avverte se con l'embedding locale resta un nome di modello remoto", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "EMBEDDING_PROVIDER"
          ? { ...entry, value: "local" }
          : entry.key === "EMBEDDING_MODEL"
            ? { ...entry, value: "nomic-embed-text" }
            : entry,
      ),
    });

    expect(
      await screen.findByText(/Con il motore locale questo nome non esiste/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Modello di embedding")).toHaveValue("nomic-embed-text");
  });

  it("tornando al provider di partenza ritrova il modello salvato", async () => {
    renderPanel({
      settings: [
        { key: "LLM_TEMPERATURE", value: "0.7", readOnly: false },
        { key: "LLM_MAX_TOKENS", value: "4096", readOnly: false },
        { key: "EMBEDDING_PROVIDER", value: "ollama", readOnly: false },
        { key: "EMBEDDING_MODEL", value: "nomic-embed-text", readOnly: false },
      ],
      models: [
        {
          id: "p1",
          name: "Ollama",
          type: "ollama",
          models: [
            { id: "m1", name: "nomic-embed-text", isEmbedding: true },
            { id: "m2", name: "bge-m3", isEmbedding: true },
          ],
        },
        {
          id: "p2",
          name: "OpenAI",
          type: "openai",
          models: [{ id: "m3", name: "text-embedding-3-small", isEmbedding: true }],
        },
      ],
    });

    await screen.findByLabelText("Provider di embedding");
    fireEvent.click(screen.getByRole("combobox", { name: "Provider di embedding" }));
    fireEvent.click(await screen.findByRole("option", { name: /OpenAI/ }));
    fireEvent.click(await screen.findByRole("combobox", { name: "Provider di embedding" }));
    fireEvent.click(await screen.findByRole("option", { name: /Ollama/ }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    // Nothing changed, so nothing is written — including the model, which must
    // not silently move to another embedding space.
    expect(await screen.findByText("Nessuna modifica da salvare.")).toBeInTheDocument();
  });

  it("sull'errore di lettura offre di riprovare", async () => {
    renderPanel({ settingsStatus: 500 });

    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
  });

  it("senza coppia di sintesi offre il predefinito del server e lo dichiara", async () => {
    renderPanel();

    const select = await screen.findByLabelText("Modello");
    expect(select).toHaveValue("");
    expect(screen.getByText(/Nessuna coppia salvata/)).toBeInTheDocument();
  });

  it("idrata la coppia di sintesi salvata", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "SYNTHESIS_LLM_PROVIDER_ID"
          ? { ...entry, value: "p1" }
          : entry.key === "SYNTHESIS_LLM_MODEL"
            ? { ...entry, value: "llava:latest" }
            : entry,
      ),
    });

    expect(await screen.findByLabelText("Modello")).toHaveValue("p1:llava:latest");
    expect(screen.queryByText(/Nessuna coppia salvata/)).toBeNull();
  });

  it("salva provider e modello di sintesi insieme", async () => {
    renderPanel({ onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }) });

    const select = await screen.findByLabelText("Modello");
    fireEvent.change(select, { target: { value: "p2:gpt-4o" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modello di sintesi" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Modello di sintesi salvato."));
    expect(saveBody().configs).toEqual([
      { key: "SYNTHESIS_LLM_PROVIDER_ID", value: "p2" },
      { key: "SYNTHESIS_LLM_MODEL", value: "gpt-4o" },
    ]);
  });

  it("una coppia rifiutata è un errore e resta da ritentare", async () => {
    renderPanel({
      onSave: () => ({
        body: { updated: [], rejected: ["SYNTHESIS_LLM_MODEL"] },
        status: 200,
      }),
    });

    const select = await screen.findByLabelText("Modello");
    fireEvent.change(select, { target: { value: "p2:gpt-4o" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modello di sintesi" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Il server ha rifiutato SYNTHESIS_LLM_MODEL",
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(puts()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Salva modello di sintesi" }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.parse(String(puts()[1]?.[1].body)).configs).toEqual([
      { key: "SYNTHESIS_LLM_PROVIDER_ID", value: "p2" },
      { key: "SYNTHESIS_LLM_MODEL", value: "gpt-4o" },
    ]);
  });

  it("una coppia in sola lettura non è modificabile e non ha un salvataggio", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "SYNTHESIS_LLM_PROVIDER_ID"
          ? { ...entry, value: "p1", readOnly: true }
          : entry.key === "SYNTHESIS_LLM_MODEL"
            ? { ...entry, value: "llava:latest" }
            : entry,
      ),
    });

    const select = await screen.findByLabelText("Modello");
    expect(select).toBeDisabled();
    expect(screen.getByText(/fissata dalla configurazione del server/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva modello di sintesi" })).toBeNull();
  });
});
