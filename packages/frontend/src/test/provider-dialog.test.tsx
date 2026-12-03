// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ProviderDialog } from "@/components/settings/provider-dialog";
import { setToken } from "@/lib/auth-token";
import type { ProviderView } from "@/lib/provider-types";

const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn() },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const existing: ProviderView = {
  id: "p1",
  name: "Anthropic",
  type: "anthropic",
  endpointType: null,
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-a****wxyz",
  isEnabled: true,
  isDefault: false,
  lastError: null,
  lastSyncAt: null,
  models: [],
};

/** A provider that already has a model: the type change is refused. */
const withModels: ProviderView = {
  ...existing,
  models: [
    {
      id: "m1",
      name: "claude-sonnet-5",
      displayName: null,
      isEnabled: true,
      isAvailable: true,
      isOcr: false,
      isEmbedding: false,
      isDefault: false,
      temperature: null,
      maxTokens: null,
      isLocal: false,
      inputCostPerToken: null,
      outputCostPerToken: null,
      currency: null,
      lastCostUpdated: null,
    },
  ],
};

/** A generic provider whose protocol is already stored. */
const generic: ProviderView = {
  ...existing,
  type: "generic",
  endpointType: "openai",
};

/** A provider whose stored type the client does not recognize, with no models. */
const unknown: ProviderView = {
  ...existing,
  type: "UNKNOWN",
  models: [],
};

/** A row installed from the old `xiaomi-mimo` preset: native type, zero models. */
const xiaomi: ProviderView = {
  ...existing,
  name: "Xiaomi MiMo",
  type: "xiaomi",
  baseUrl: "https://api.xiaomimimo.com/v1",
  models: [],
};

function renderDialog(provider: ProviderView | null = null) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  fetchMock.mockImplementation(async () => ok(existing));
  render(<ProviderDialog provider={provider} onClose={onClose} />, { wrapper });
  return { onClose };
}

function lastBody(): Record<string, unknown> {
  return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as Record<string, unknown>;
}

function optionValues(select: HTMLElement): string[] {
  return Array.from(select.querySelectorAll("option")).map((option) => option.value);
}

describe("ProviderDialog", () => {
  it("crea un provider con nome, tipo e indirizzo", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic" } });
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "anthropic" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://api.anthropic.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/providers");
    expect(lastBody()).toEqual({
      name: "Anthropic",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
    });
  });

  it("in creazione il tipo offre i sette tipi avanzati e non generic", () => {
    renderDialog();
    const values = optionValues(screen.getByLabelText("Tipo"));
    expect(values).toHaveLength(7);
    expect(values).not.toContain("generic");
  });

  it("non invia con un indirizzo non valido", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "api.anthropic.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Inserisci un indirizzo valido");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("non invia con un nome vuoto", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://api.anthropic.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Il nome è obbligatorio");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("in modifica non precompila la chiave", () => {
    renderDialog(existing);
    expect(screen.getByLabelText("Chiave API")).toHaveProperty("value", "");
    expect(screen.getByText(/Chiave già configurata/)).toBeInTheDocument();
  });

  it("in modifica non invia la chiave se non viene toccata", async () => {
    const { onClose } = renderDialog(existing);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic Corp" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/providers/p1");
    expect(lastBody()).not.toHaveProperty("apiKey");
  });

  it("invia la chiave solo quando viene scritta", async () => {
    const { onClose } = renderDialog(existing);
    fireEvent.change(screen.getByLabelText("Chiave API"), { target: { value: "sk-nuova" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ apiKey: "sk-nuova" });
  });

  it("usa un campo di tipo url per l'indirizzo", () => {
    renderDialog();
    expect(screen.getByLabelText("Indirizzo")).toHaveAttribute("type", "url");
  });

  it("in modifica senza modelli il tipo è un selettore con otto tipi", () => {
    renderDialog(existing);
    const values = optionValues(screen.getByLabelText("Tipo"));
    expect(values).toHaveLength(8);
    expect(values).toContain("generic");
  });

  it("in modifica con modelli il tipo resta testo e mostra il conteggio", () => {
    renderDialog(withModels);
    expect(screen.queryByLabelText("Tipo")).toBeNull();
    expect(screen.getByText("anthropic")).toBeInTheDocument();
    expect(screen.getByText(/ha 1 modello/)).toBeInTheDocument();
  });

  it("con modelli non invia il tipo", async () => {
    const { onClose } = renderDialog(withModels);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic Corp" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).not.toHaveProperty("type");
    expect(lastBody()).not.toHaveProperty("endpointType");
  });

  it("con generic richiede il tipo di endpoint prima di inviare", async () => {
    renderDialog(existing);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "generic" } });
    expect(screen.getByLabelText("Tipo di endpoint")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Scegli il tipo di endpoint per un provider generico.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("invia type generic con il tipo di endpoint scelto", async () => {
    const { onClose } = renderDialog(existing);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "generic" } });
    fireEvent.change(screen.getByLabelText("Tipo di endpoint"), {
      target: { value: "anthropic" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ type: "generic", endpointType: "anthropic" });
  });

  // todo 2026-11-29 (258 IN-07): a name-only save must never rewrite the
  // persisted type of a provider the client only displays as `openai`.
  it("un provider UNKNOWN con soli cambi al nome conserva il tipo memorizzato", async () => {
    const { onClose } = renderDialog(unknown);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic Corp" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).not.toHaveProperty("type");
    expect(lastBody()).not.toHaveProperty("endpointType");
  });

  // todo 2026-11-29 (257 WR-02, owner option c): the repair path for an old
  // `xiaomi` row must stay open — a 0-model provider's type is editable.
  it("una riga xiaomi a 0 modelli può essere riparata cambiando il tipo a openai", async () => {
    const { onClose } = renderDialog(xiaomi);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "openai" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ type: "openai", endpointType: null });
  });

  it("tornando a un tipo concreto azzera endpointType", async () => {
    const { onClose } = renderDialog(generic);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "openai" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ type: "openai", endpointType: null });
  });

  it("invia l'indirizzo senza slash finale", async () => {
    const { onClose } = renderDialog(existing);
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://api.anthropic.com/v1/" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ baseUrl: "https://api.anthropic.com/v1" });
  });

  it("non invia l'indirizzo quando non viene modificato", async () => {
    const { onClose } = renderDialog(existing);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic Corp" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).not.toHaveProperty("baseUrl");
  });

  it("passa isEnabled al server in modifica", async () => {
    const { onClose } = renderDialog(existing);
    fireEvent.click(screen.getByRole("switch", { name: "Abilitato" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ isEnabled: false });
  });

  it("mostra il messaggio del server", async () => {
    renderDialog();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ error: "Invalid request body" }),
    } as Response);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://api.anthropic.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid request body");
  });

  it("mostra il conflitto 409 inline, senza cancellare i modelli", async () => {
    const { onClose } = renderDialog(existing);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      statusText: "Conflict",
      json: async () => ({ error: "Remove the provider's models before changing its type" }),
    } as Response);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "openai" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Il provider ha ancora dei modelli: rimuovili prima di cambiare tipo.",
    );
    expect(onClose).not.toHaveBeenCalled();
    // One PUT only: no destructive follow-up, no retry, no model deletion.
    const methods = fetchMock.mock.calls.map(
      (call) => (call[1] as RequestInit | undefined)?.method,
    );
    expect(methods).toEqual(["PUT"]);
  });

  it("mappa il 403 di sezione su sezione bloccata", async () => {
    renderDialog(existing);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: "Forbidden",
      json: async () => ({ error: "Forbidden", section: "llm" }),
    } as Response);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic Corp" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Non hai il permesso di modificare questa sezione.",
    );
  });
});
