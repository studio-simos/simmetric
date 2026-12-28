// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { CustomProviderDialog } from "@/components/settings/custom-provider-dialog";
import { setToken } from "@/lib/auth-token";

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

const createdProvider = {
  id: "p9",
  name: "Custom",
  type: "generic",
  endpointType: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-****wxyz",
  isEnabled: true,
  isDefault: false,
  lastError: null,
  lastSyncAt: null,
  models: [],
};

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function renderDialog(handler: Handler = () => undefined) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/providers") return ok(createdProvider);
    return ok({});
  });
  render(<CustomProviderDialog onClose={onClose} />, { wrapper });
  return { onClose };
}

function lastBody(): unknown {
  return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
}

function bodyFor(url: string): unknown {
  const call = fetchMock.mock.calls.find(([called]) => called === url);
  return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body));
}

function probeOnce(result: unknown) {
  return (url: string) =>
    url === "/api/providers/probe"
      ? Promise.resolve(ok(result))
      : url === "/api/providers"
        ? Promise.resolve(ok(createdProvider))
        : undefined;
}

function fill(values: { name?: string; baseUrl?: string; apiKey?: string }) {
  if (values.name !== undefined) {
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: values.name } });
  }
  if (values.baseUrl !== undefined) {
    fireEvent.change(screen.getByLabelText("Indirizzo"), { target: { value: values.baseUrl } });
  }
  if (values.apiKey !== undefined) {
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: values.apiKey } });
  }
}

describe("CustomProviderDialog", () => {
  it("parte con il tipo openai e l'indirizzo precompilato", () => {
    renderDialog();
    expect(screen.getByLabelText("Tipo di endpoint")).toHaveValue("openai");
    expect(screen.getByLabelText("Indirizzo")).toHaveValue("https://api.openai.com/v1");
    expect(screen.getByLabelText("Nome")).toHaveValue("");
    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("ricompila l'indirizzo quando cambia il tipo", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Tipo di endpoint"), { target: { value: "gemini" } });
    expect(screen.getByLabelText("Indirizzo")).toHaveValue(
      "https://generativelanguage.googleapis.com/v1beta",
    );
    fireEvent.change(screen.getByLabelText("Tipo di endpoint"), {
      target: { value: "anthropic" },
    });
    expect(screen.getByLabelText("Indirizzo")).toHaveValue("https://api.anthropic.com");
  });

  it("non sovrascrive un indirizzo digitato quando cambia il tipo", () => {
    renderDialog();
    fill({ baseUrl: "https://example.com/v1" });
    fireEvent.change(screen.getByLabelText("Tipo di endpoint"), {
      target: { value: "anthropic" },
    });
    expect(screen.getByLabelText("Indirizzo")).toHaveValue("https://example.com/v1");
  });

  it("non invia senza nome", async () => {
    renderDialog();
    fill({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Il nome è obbligatorio");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lega l'errore al campo e lo cancella quando si corregge", async () => {
    renderDialog();
    fill({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    const nameField = screen.getByLabelText("Nome");
    await waitFor(() => expect(nameField).toHaveAttribute("aria-invalid", "true"));
    expect(nameField).toHaveAttribute("aria-describedby", "custom-provider-name-error");

    fireEvent.change(nameField, { target: { value: "C" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(nameField).not.toHaveAttribute("aria-invalid");
  });

  it("non invia senza API key", async () => {
    renderDialog();
    fill({ name: "Custom" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("La API key è obbligatoria");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("non invia con un indirizzo non valido", async () => {
    renderDialog();
    fill({ name: "Custom", baseUrl: "api.openai.com/v1", apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Inserisci un indirizzo valido");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("crea un provider generico con i valori correnti", async () => {
    const { onClose } = renderDialog();
    fill({ name: "  Custom  ", apiKey: "  sk-test  " });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/api/providers");
    expect(lastBody()).toEqual({
      name: "Custom",
      type: "generic",
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
    });
    expect(toastSuccess).toHaveBeenCalledWith("Provider creato");
  });

  it("rimuove lo slash finale dall'indirizzo", async () => {
    const { onClose } = renderDialog();
    fill({ name: "Custom", baseUrl: "https://api.openai.com/v1/", apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ baseUrl: "https://api.openai.com/v1" });
  });

  it("mostra il messaggio del server quando la creazione fallisce", async () => {
    renderDialog((url) =>
      url === "/api/providers"
        ? Promise.resolve({
            ok: false,
            status: 400,
            statusText: "Bad Request",
            json: async () => ({ error: "Invalid endpoint" }),
          } as Response)
        : undefined,
    );
    fill({ name: "Custom", apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid endpoint");
  });

  it("disabilita la Prova connessione senza API key", () => {
    renderDialog();
    expect(screen.getByRole("button", { name: "Prova connessione" })).toBeDisabled();
  });

  it("abilita la Prova connessione con un indirizzo http(s) e la key", () => {
    renderDialog();
    fill({ apiKey: "sk-test" });
    expect(screen.getByRole("button", { name: "Prova connessione" })).toBeEnabled();
  });

  it("disabilita la Prova connessione con un indirizzo non valido", () => {
    renderDialog();
    fill({ baseUrl: "not-a-url", apiKey: "sk-test" });
    expect(screen.getByRole("button", { name: "Prova connessione" })).toBeDisabled();
  });

  it("prova la connessione con i valori correnti", async () => {
    renderDialog(probeOnce({ ok: true, models: ["gpt-4o"] }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/providers/probe")).toBe(true),
    );
    expect(bodyFor("/api/providers/probe")).toEqual({
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
    });
  });

  it("mostra l'esito senza modelli", async () => {
    renderDialog(probeOnce({ ok: true, models: [] }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "nessun modello è stato restituito",
    );
  });

  it("mostra il conteggio, otto nomi e il resto dietro il conteggio", async () => {
    const models = Array.from({ length: 10 }, (_, index) => `model-${index + 1}`);
    renderDialog(probeOnce({ ok: true, models }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Connessione riuscita: 10 modelli trovati.");
    expect(within(status).getByText("model-1")).toBeInTheDocument();
    expect(within(status).getByText("model-8")).toBeInTheDocument();
    expect(within(status).queryByText("model-9")).toBeNull();
    expect(within(status).getByText("+2 altri")).toBeInTheDocument();
  });

  // todo 2026-11-29 (258 IN-04): remote model names feed React keys, so the
  // list must be de-duplicated before it renders.
  it("de-duplica i nomi modello della prova e conta gli unici", async () => {
    renderDialog(probeOnce({ ok: true, models: ["dup", "dup", "unique"] }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Connessione riuscita: 2 modelli trovati.");
    expect(within(status).getAllByText("dup")).toHaveLength(1);
    expect(within(status).getByText("unique")).toBeInTheDocument();
  });

  it("mostra l'errore della prova", async () => {
    renderDialog(probeOnce({ ok: false, error: "timeout" }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Prova connessione non riuscita: la richiesta è scaduta",
    );
  });

  // todo 2026-11-29 (258 WR-03): a legacy or unexpected server string is never
  // rendered verbatim inside the localized dialog.
  it("traduce uno stato sconosciuto invece di mostrarne il testo grezzo", async () => {
    renderDialog(probeOnce({ ok: false, error: "Probe timed out" }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Prova connessione non riuscita: errore sconosciuto");
    expect(alert).not.toHaveTextContent("Probe timed out");
  });

  it("cancella l'esito quando cambia la API key", async () => {
    renderDialog(probeOnce({ ok: true, models: ["m1"] }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));
    await screen.findByRole("status");

    fill({ apiKey: "sk-other" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("cancella l'esito quando cambia l'indirizzo", async () => {
    renderDialog(probeOnce({ ok: true, models: ["m1"] }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));
    await screen.findByRole("status");

    fill({ baseUrl: "https://api.openai.com/v1/" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("scarta l'esito di una Prova arrivato dopo una modifica dei valori", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    renderDialog((url) => (url === "/api/providers/probe" ? pending : undefined));

    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/providers/probe")).toBe(true),
    );

    // The values change while the request is still in flight.
    fill({ baseUrl: "https://example.com/v1" });
    release(ok({ ok: true, models: ["gpt-4o"] }));

    // It settles (the button is enabled again) but the outcome belongs to the old URL.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Prova connessione" })).toBeEnabled(),
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cancella l'esito quando cambia il tipo di endpoint", async () => {
    renderDialog(probeOnce({ ok: true, models: ["m1"] }));
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));
    await screen.findByRole("status");

    fireEvent.change(screen.getByLabelText("Tipo di endpoint"), {
      target: { value: "anthropic" },
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("resta abilitato a creare senza Prova connessione", () => {
    renderDialog();
    expect(screen.getByRole("button", { name: "Crea provider" })).toBeEnabled();
  });

  it("mostra lo stato di caricamento della creazione", async () => {
    renderDialog((url) =>
      url === "/api/providers" ? new Promise<Response>(() => {}) : undefined,
    );
    fill({ name: "Custom", apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    const submit = await screen.findByRole("button", { name: "Creazione…" });
    expect(submit).toBeDisabled();
  });

  it("mostra lo stato di caricamento della prova", async () => {
    renderDialog((url) =>
      url === "/api/providers/probe" ? new Promise<Response>(() => {}) : undefined,
    );
    fill({ apiKey: "sk-test" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));

    const probe = await screen.findByRole("button", { name: "Prova connessione in corso…" });
    expect(probe).toBeDisabled();
  });

  it("non mostra la key nel testo del dialog dopo l'esito", async () => {
    renderDialog(probeOnce({ ok: true, models: ["m1"] }));
    fill({ apiKey: "sk-secret-value" });
    fireEvent.click(screen.getByRole("button", { name: "Prova connessione" }));
    await screen.findByRole("status");

    expect(screen.queryByText(/sk-secret-value/)).toBeNull();
  });
});
