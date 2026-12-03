// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ProviderModelList } from "@/components/settings/provider-models";
import { setToken } from "@/lib/auth-token";
import type { ProviderModelSummary, ProviderView } from "@/lib/provider-types";

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (message: string) => toastError(message) },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastError.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function model(overrides: Partial<ProviderModelSummary> = {}): ProviderModelSummary {
  return {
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
    ...overrides,
  };
}

function provider(overrides: Partial<ProviderView> = {}): ProviderView {
  return {
    id: "p1",
    name: "Anthropic",
    type: "anthropic",
    baseUrl: "https://api.anthropic.com",
    apiKey: "sk-a****wxyz",
    isEnabled: true,
    isDefault: false,
    lastError: null,
    lastSyncAt: null,
    models: [
      model({ id: "m1", name: "claude-sonnet-5", isDefault: true }),
      model({ id: "m2", name: "claude-haiku-5", isEnabled: false }),
    ],
    ...overrides,
  };
}

function setup(
  view: ProviderView = provider(),
  canWrite = true,
  // A pending promise keeps the PUT in flight, so a test can move server
  // truth underneath the optimistic write before it settles.
  modelUpdate?: Response | Promise<Response>,
  availableModels: unknown = [],
) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    // The picker payload only exists for the capability chips.
    if (url === "/api/providers/models/available") return ok(availableModels);
    if (init.method === "DELETE") return ok({ message: "Model deleted successfully" });
    if (url.endsWith("/set-default")) return ok({ message: "Default model updated" });
    if (init.method === "PUT") {
      if (modelUpdate) return modelUpdate;
      return ok({ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet" });
    }
    return ok({});
  });
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const ui = (next: ProviderView) => (
    <ProviderModelList provider={next} canWrite={canWrite} />
  );
  const { rerender } = render(ui(view), { wrapper });
  // Same QueryClient and canWrite: re-render as the provider panel would after
  // a refetch delivered another writer's snapshot.
  const rerenderWith = (next: ProviderView) => rerender(ui(next));
  return { client, rerenderWith };
}

/**
 * The list now also fetches `/providers/models/available` (and refetches it
 * after a mutation), so "the last call" means the last write, never a GET.
 */
function mutationCalls(): unknown[][] {
  return fetchMock.mock.calls.filter(([, init]) => {
    const method = (init as RequestInit | undefined)?.method;
    return typeof method === "string" && method !== "GET";
  });
}

function lastCall(): [string, RequestInit] {
  return mutationCalls().at(-1) as unknown as [string, RequestInit];
}

describe("ProviderModelList", () => {
  it("mostra i modelli con nome e stato", () => {
    setup();
    expect(screen.getByText("claude-sonnet-5")).toBeInTheDocument();
    expect(screen.getByText("claude-haiku-5")).toBeInTheDocument();
    expect(screen.getByText("Predefinito")).toBeInTheDocument();
    expect(screen.getByText("Disabilitato")).toBeInTheDocument();
  });

  it("dice quando il provider non ha modelli", () => {
    setup(provider({ models: [] }));
    expect(screen.getByText(/Nessun modello/)).toBeInTheDocument();
  });

  it("abilita e disabilita un modello", async () => {
    setup();
    fireEvent.click(screen.getByRole("switch", { name: "Abilita claude-haiku-5" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastCall()[0]).toBe("/api/providers/p1/models/m2");
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ isEnabled: true });
  });

  it("rende predefinito un modello", async () => {
    setup(
      provider({
        models: [model({ id: "m1", isDefault: true }), model({ id: "m2", name: "claude-haiku-5" })],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Imposta predefinito: claude-haiku-5" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastCall()[0]).toBe("/api/providers/p1/models/m2/set-default");
  });

  it("mostra l'azione senza il nome del modello ma lo espone come etichetta accessibile", async () => {
    setup(
      provider({
        models: [model({ id: "m1", isDefault: true }), model({ id: "m2", name: "claude-haiku-5" })],
      }),
    );

    expect(
      screen.getByRole("button", { name: "Imposta predefinito: claude-haiku-5" }),
    ).toHaveTextContent(/^Imposta predefinito$/);
    expect(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" })).toHaveTextContent(
      /^Rinomina$/,
    );
    const deleteButton = screen.getByRole("button", { name: "Elimina claude-haiku-5" });
    expect(deleteButton).toHaveTextContent(/^Elimina$/);

    // The dialog title still names the model being deleted.
    fireEvent.click(deleteButton);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Eliminare claude-haiku-5?");
  });

  it("non offre di rendere predefinito un modello disabilitato", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Imposta predefinito: claude-haiku-5" })).toBeNull();
  });

  it("chiede conferma prima di disabilitare il modello predefinito", async () => {
    setup();
    fireEvent.click(screen.getByRole("switch", { name: "Disabilita claude-sonnet-5" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("modello predefinito");
    fireEvent.click(within(dialog).getByRole("button", { name: "Disabilita" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ isEnabled: false });
  });

  it("annullare la conferma lascia il modello attivo", () => {
    setup();
    fireEvent.click(screen.getByRole("switch", { name: "Disabilita claude-sonnet-5" }));
    // The AlertDialog's own cancel keeps the plain label — IN-04 added the
    // entity to the RENAME row's controls only, not to every "Annulla".
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    expect(mutationCalls()).toHaveLength(0);
  });

  it("mette il focus sul campo quando si rinomina", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" }));
    expect(screen.getByLabelText("Nome visualizzato per claude-sonnet-5")).toHaveFocus();
  });

  it("salva la rinomina con Invio e la annulla con Escape", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" }));
    const input = screen.getByLabelText("Nome visualizzato per claude-sonnet-5");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("Nome visualizzato per claude-sonnet-5")).toBeNull();
    expect(mutationCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" }));
    fireEvent.change(screen.getByLabelText("Nome visualizzato per claude-sonnet-5"), {
      target: { value: "Sonnet" },
    });
    fireEvent.keyDown(screen.getByLabelText("Nome visualizzato per claude-sonnet-5"), {
      key: "Enter",
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ displayName: "Sonnet" });
  });

  it("rinomina un modello e salva", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" }));
    fireEvent.change(screen.getByLabelText("Nome visualizzato per claude-sonnet-5"), {
      target: { value: "Sonnet" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva — claude-sonnet-5" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastCall()[0]).toBe("/api/providers/p1/models/m1");
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ displayName: "Sonnet" });
  });

  it("annulla la rinomina senza inviare nulla", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" }));
    fireEvent.click(screen.getByRole("button", { name: "Annulla — claude-sonnet-5" }));

    expect(screen.queryByLabelText("Nome visualizzato per claude-sonnet-5")).toBeNull();
    expect(mutationCalls()).toHaveLength(0);
  });

  it("una rinomina vuota riporta al nome del modello", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Rinomina claude-sonnet-5" }));
    fireEvent.change(screen.getByLabelText("Nome visualizzato per claude-sonnet-5"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva — claude-sonnet-5" }));

    // Clearing the field is how a rename is undone: it sends null, not "".
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ displayName: null });
  });

  it("elimina un modello dopo conferma", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Elimina claude-haiku-5" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastCall()[0]).toBe("/api/providers/p1/models/m2");
    expect(lastCall()[1].method).toBe("DELETE");
  });

  it("la conferma avverte che un modello Ollama viene rimosso dal disco", async () => {
    setup(provider({ type: "ollama", apiKey: null }));
    fireEvent.click(screen.getByRole("button", { name: "Elimina claude-haiku-5" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(/disco/);
  });

  it("senza provider:write non mostra le azioni", () => {
    setup(provider(), false);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Rinomina claude-sonnet-5" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Elimina claude-haiku-5" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Imposta predefinito: claude-haiku-5" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" }),
    ).toBeNull();
  });

  it("mostra le due caselle e il badge Linguaggio solo quando nessun flag è attivo", () => {
    setup(
      provider({
        models: [
          model({ id: "m1", name: "claude-sonnet-5", isDefault: true }),
          model({ id: "m2", name: "claude-haiku-5", isEmbedding: true }),
        ],
      }),
    );

    const rows = screen.getAllByRole("listitem");
    const first = within(rows[0] as HTMLElement);
    const second = within(rows[1] as HTMLElement);

    expect(first.getByRole("checkbox", { name: "OCR per claude-sonnet-5" })).not.toBeChecked();
    expect(
      first.getByRole("checkbox", { name: "Embedding per claude-sonnet-5" }),
    ).not.toBeChecked();
    expect(first.getByText("Linguaggio")).toBeInTheDocument();

    expect(
      second.getByRole("checkbox", { name: "Embedding per claude-haiku-5" }),
    ).toBeChecked();
    expect(second.getByRole("checkbox", { name: "OCR per claude-haiku-5" })).not.toBeChecked();
    expect(second.queryByText("Linguaggio")).toBeNull();

    // The old read-only badges are gone: the only remaining "OCR"/"Embedding"
    // text in a row is the checkbox label, never a badge div stating it again.
    expect(first.queryByText("OCR", { selector: "div" })).toBeNull();
    expect(first.queryByText("Embedding", { selector: "div" })).toBeNull();
  });

  it("attiva OCR inviando solo il campo cambiato", async () => {
    setup(provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }));
    const ocr = screen.getByRole("checkbox", { name: "OCR per claude-sonnet-5" });

    fireEvent.click(ocr);
    expect(ocr).toBeChecked();
    expect(screen.queryByText("Linguaggio")).toBeNull();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/m1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ isOcr: true });
  });

  it("un rifiuto del server ripristina la casella e mostra il messaggio", async () => {
    const rejected = {
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ error: "Model not found on the Ollama server" }),
    } as Response;
    setup(provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }), true, rejected);
    const ocr = screen.getByRole("checkbox", { name: "OCR per claude-sonnet-5" });

    fireEvent.click(ocr);
    expect(ocr).toBeChecked();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Model not found on the Ollama server"),
    );
    await waitFor(() => expect(ocr).not.toBeChecked());
    expect(screen.getByText("Linguaggio")).toBeInTheDocument();
  });

  it("un rifiuto ripristina solo il campo fallito dal valore sincronizzato", async () => {
    // The PUT stays pending so another writer's snapshot can land first.
    let rejectUpdate!: (reason?: unknown) => void;
    const pending = new Promise<Response>((_, reject) => {
      rejectUpdate = reject;
    });
    const { rerenderWith } = setup(
      provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }),
      true,
      pending,
    );
    const ocr = screen.getByRole("checkbox", { name: "OCR per claude-sonnet-5" });

    fireEvent.click(ocr);
    expect(ocr).toBeChecked();

    // A refetch delivers another writer's value for BOTH flags.
    rerenderWith(
      provider({
        models: [model({ id: "m1", name: "claude-sonnet-5", isOcr: true, isEmbedding: true })],
      }),
    );

    rejectUpdate(new Error("network down"));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // The failed field reverts to the LATEST synced snapshot (true), so both
    // checkboxes stay checked. The old whole-object revert restored the
    // pre-click { isOcr: false, isEmbedding: false } and failed here.
    expect(ocr).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Embedding per claude-sonnet-5" })).toBeChecked();
  });

  it("mostra il controllo del prezzo per ogni modello a chi può scrivere", () => {
    setup();

    const pricing = screen.getByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" });
    expect(pricing).toHaveTextContent(/^Imposta prezzo$/);
    expect(
      screen.getByRole("button", { name: "Imposta il prezzo di claude-haiku-5" }),
    ).toBeInTheDocument();
  });

  it("apre il dialog del prezzo con i campi per 1M token e la valuta", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Prezzo del modello");
    expect(within(dialog).getByLabelText("Costo per 1M token di input")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Costo per 1M token di output")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Valuta")).toHaveValue("USD");
  });

  it("salva i prezzi per 1M convertendoli in costo per token", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(within(dialog).getByLabelText("Costo per 1M token di input"), {
      target: { value: "1.5" },
    });
    fireEvent.change(within(dialog).getByLabelText("Costo per 1M token di output"), {
      target: { value: "6" },
    });
    fireEvent.change(within(dialog).getByLabelText("Valuta"), { target: { value: "EUR" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva prezzo" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/m1/pricing");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      inputCostPerToken: 0.0000015,
      outputCostPerToken: 0.000006,
      currency: "EUR",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("azzera il prezzo e chiude il dialog", async () => {
    setup(
      provider({
        models: [
          model({
            id: "m2",
            name: "claude-haiku-5",
            inputCostPerToken: 0.0000015,
            outputCostPerToken: 0.000006,
            currency: "EUR",
          }),
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Imposta il prezzo di claude-haiku-5" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = lastCall();
    expect(url).toBe("/api/providers/p1/models/m2/pricing/reset");
    expect(init.method).toBe("POST");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("precarica i valori salvati riaprendo il dialog", async () => {
    setup(
      provider({
        models: [
          model({
            id: "m1",
            name: "claude-sonnet-5",
            inputCostPerToken: 0.0000015,
            outputCostPerToken: 0.000006,
            currency: "EUR",
          }),
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" }));
    const dialog = await screen.findByRole("dialog");

    expect(within(dialog).getByLabelText("Costo per 1M token di input")).toHaveValue(1.5);
    expect(within(dialog).getByLabelText("Costo per 1M token di output")).toHaveValue(6);
    expect(within(dialog).getByLabelText("Valuta")).toHaveValue("EUR");
  });

  it("arrotonda gli artefatti binari nel precaricamento per 1M", async () => {
    setup(
      provider({
        models: [
          model({
            id: "m1",
            name: "claude-sonnet-5",
            // gpt-4o-mini-like rates: ×1e6 produces 0.15000000000000002 and
            // 0.09999999999999999 in raw binary floating point.
            inputCostPerToken: 1.5e-7,
            outputCostPerToken: 1e-7,
            currency: "USD",
          }),
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" }));
    const dialog = await screen.findByRole("dialog");

    const input = within(dialog).getByLabelText("Costo per 1M token di input") as HTMLInputElement;
    const output = within(dialog).getByLabelText(
      "Costo per 1M token di output",
    ) as HTMLInputElement;
    expect(input.value).toBe("0.15");
    expect(output.value).toBe("0.1");
  });

  it("un modello con prezzo predefinito 0 apre il dialog con 0 nei due campi", async () => {
    // quick 261116-ojl: a default-priced model (0 / 0 / USD) seeds the dialog
    // with a real 0 in both per-1M fields — not an empty "not configured" field.
    setup(
      provider({
        models: [
          model({
            id: "m1",
            name: "claude-sonnet-5",
            inputCostPerToken: 0,
            outputCostPerToken: 0,
            currency: "USD",
          }),
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Imposta il prezzo di claude-sonnet-5" }));
    const dialog = await screen.findByRole("dialog");

    expect(within(dialog).getByLabelText("Costo per 1M token di input")).toHaveValue(0);
    expect(within(dialog).getByLabelText("Costo per 1M token di output")).toHaveValue(0);
    expect(within(dialog).getByLabelText("Valuta")).toHaveValue("USD");
  });

  it("senza provider:write le caselle sono presenti e disabilitate", () => {
    setup(
      provider({ models: [model({ id: "m1", name: "claude-sonnet-5", isEmbedding: true })] }),
      false,
    );

    const ocr = screen.getByRole("checkbox", { name: "OCR per claude-sonnet-5" });
    const embedding = screen.getByRole("checkbox", { name: "Embedding per claude-sonnet-5" });

    expect(ocr).toBeDisabled();
    expect(embedding).toBeDisabled();
    expect(embedding).toBeChecked();
    expect(screen.queryByText("Linguaggio")).toBeNull();
  });

  it("distingue un modello locale da uno cloud", () => {
    setup(
      provider({
        models: [
          model({ id: "m1", name: "llama3", isLocal: true }),
          model({ id: "m2", name: "gpt-oss", isLocal: false }),
        ],
      }),
    );

    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0] as HTMLElement).getByText("Locale")).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText("Cloud")).toBeInTheDocument();
  });

  it("mostra le capacità che arrivano dal payload dei modelli disponibili", async () => {
    setup(
      provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }),
      true,
      undefined,
      [
        {
          id: "p1",
          name: "Anthropic",
          type: "anthropic",
          models: [
            {
              id: "m1",
              name: "claude-sonnet-5",
              capabilities: ["smartest", "reasoning"],
            },
          ],
        },
      ],
    );

    const chips = await screen.findByRole("list", { name: "Capacità" });
    expect(within(chips).getByText("smartest")).toBeInTheDocument();
    expect(within(chips).getByText("reasoning")).toBeInTheDocument();
  });

  it("segnala un modello non disponibile", () => {
    setup(
      provider({
        models: [model({ id: "m1", name: "claude-sonnet-5", isAvailable: false })],
      }),
    );

    expect(screen.getByText("Non disponibile")).toBeInTheDocument();
  });

  it("salva temperatura e token massimi dal dialog dei parametri", async () => {
    setup(provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }));
    fireEvent.click(screen.getByRole("button", { name: "Parametri di claude-sonnet-5" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Parametri del modello");
    fireEvent.change(within(dialog).getByLabelText("Temperatura"), {
      target: { value: "0.5" },
    });
    fireEvent.change(within(dialog).getByLabelText("Token massimi"), {
      target: { value: "4096" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(mutationCalls()).toHaveLength(1));
    expect(lastCall()[0]).toBe("/api/providers/p1/models/m1");
    expect(lastCall()[1].method).toBe("PUT");
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({
      temperature: 0.5,
      maxTokens: 4096,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("con solo la temperatura non invia null per i token massimi", async () => {
    setup(provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }));
    fireEvent.click(screen.getByRole("button", { name: "Parametri di claude-sonnet-5" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Temperatura"), {
      target: { value: "0.5" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(mutationCalls()).toHaveLength(1));
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ temperature: 0.5 });
  });

  it("rifiuta una temperatura fuori intervallo senza inviare nulla", async () => {
    setup(provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }));
    fireEvent.click(screen.getByRole("button", { name: "Parametri di claude-sonnet-5" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Temperatura"), {
      target: { value: "3" },
    });

    expect(within(dialog).getByRole("alert")).toHaveTextContent("temperatura tra 0 e 2");
    expect(within(dialog).getByRole("button", { name: "Salva" })).toBeDisabled();
    expect(mutationCalls()).toHaveLength(0);
  });

  it("disabilita Salva quando entrambi i campi sono vuoti", async () => {
    setup(provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }));
    fireEvent.click(screen.getByRole("button", { name: "Parametri di claude-sonnet-5" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Temperatura")).toHaveValue(null);
    expect(within(dialog).getByLabelText("Token massimi")).toHaveValue(null);
    expect(within(dialog).getByRole("button", { name: "Salva" })).toBeDisabled();
  });

  it("un rifiuto del gate di sezione mostra il testo bloccato", async () => {
    setup(
      provider({ models: [model({ id: "m1", name: "claude-sonnet-5" })] }),
      true,
      {
        ok: false,
        status: 403,
        statusText: "Forbidden",
        json: async () => ({ error: "Section modify denied", section: "llm" }),
      } as Response,
    );
    fireEvent.click(screen.getByRole("button", { name: "Parametri di claude-sonnet-5" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Temperatura"), {
      target: { value: "0.5" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Non hai il permesso di modificare questa sezione.",
      ),
    );
  });
});
