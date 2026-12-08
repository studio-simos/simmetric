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
import { normalizeProvider } from "@/lib/provider-normalize";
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

/** A plain text provider: the pre-plan payload must stay byte-identical. */
const textProvider: ProviderView = {
  id: "p1",
  name: "Anthropic",
  type: "anthropic",
  endpointType: null,
  kind: "text",
  imageEngine: null,
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-a****wxyz",
  isEnabled: true,
  isDefault: false,
  lastError: null,
  lastSyncAt: null,
  models: [],
};

/**
 * A stored image provider. `endpointType: "openai"` keeps a kind switch back
 * to text valid once the (generic) chat protocol is shown again.
 */
const storedImage: ProviderView = {
  ...textProvider,
  id: "p-img",
  name: "Local A1111",
  type: "generic",
  endpointType: "openai",
  kind: "image",
  imageEngine: "a1111",
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
};

function renderDialog(provider: ProviderView | null = null) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  fetchMock.mockImplementation(async () => ok(textProvider));
  render(<ProviderDialog provider={provider} onClose={onClose} />, { wrapper });
  return { onClose };
}

function lastBody(): Record<string, unknown> {
  return JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as Record<string, unknown>;
}

function optionValues(select: HTMLElement): string[] {
  return Array.from(select.querySelectorAll("option")).map((option) => option.value);
}

const kindSelect = () => screen.getByLabelText("Tipo di provider") as HTMLSelectElement;
const engineSelect = () => screen.getByLabelText("Motore immagine") as HTMLSelectElement;

describe("normalizeProvider — kind + imageEngine (D-20)", () => {
  it("legge kind e il motore memorizzato dal server", () => {
    const provider = normalizeProvider({
      id: "p-img",
      name: "Local A1111",
      type: "generic",
      kind: "image",
      imageEngine: "gemini",
      baseUrl: "http://127.0.0.1:7860",
    });
    expect(provider).toMatchObject({ kind: "image", imageEngine: "gemini" });
  });

  it("un payload senza kind è un provider testuale senza motore", () => {
    const provider = normalizeProvider({ id: "p1", name: "Anthropic" });
    expect(provider).toMatchObject({ kind: "text", imageEngine: null });
  });

  it("kind e motore fuori vocabolario normalizzano a text/null", () => {
    const provider = normalizeProvider({
      id: "p1",
      name: "X",
      kind: "boh",
      imageEngine: "boh",
    });
    expect(provider).toMatchObject({ kind: "text", imageEngine: null });
  });
});

describe("ProviderDialog — image rows (D-20)", () => {
  it("il tipo di provider offre testo e immagine", () => {
    renderDialog();
    expect(optionValues(kindSelect())).toEqual(["text", "image"]);
  });

  it("in creazione imageEngine non esiste finché kind è testo", () => {
    renderDialog();
    expect(screen.queryByLabelText("Motore immagine")).toBeNull();
  });

  it("un provider immagine memorizzato riapre con kind e motore selezionati", () => {
    renderDialog(storedImage);
    expect(kindSelect()).toHaveProperty("value", "image");
    expect(engineSelect()).toHaveProperty("value", "a1111");
  });

  it("il motore offre esattamente i tre engine chiusi", () => {
    renderDialog(storedImage);
    expect(optionValues(engineSelect()).filter(Boolean)).toEqual(["openai", "gemini", "a1111"]);
  });

  it("in creazione invia kind image, type generic e il motore scelto", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Local A1111" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://127.0.0.1:7860" },
    });
    fireEvent.change(kindSelect(), { target: { value: "image" } });
    fireEvent.change(engineSelect(), { target: { value: "gemini" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toEqual({
      name: "Local A1111",
      type: "generic",
      baseUrl: "http://127.0.0.1:7860",
      kind: "image",
      imageEngine: "gemini",
    });
  });

  it("un provider testuale conserva il payload che inviava prima del piano", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic" } });
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "anthropic" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://api.anthropic.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toEqual({
      name: "Anthropic",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
    });
  });

  it("in modifica un name-only save di un provider testuale non invia kind", async () => {
    const { onClose } = renderDialog(textProvider);
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Anthropic Corp" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).not.toHaveProperty("kind");
    expect(lastBody()).not.toHaveProperty("imageEngine");
  });

  it("tornando a testo invia kind text e nessun motore", async () => {
    const { onClose } = renderDialog(storedImage);
    fireEvent.change(kindSelect(), { target: { value: "text" } });
    expect(screen.queryByLabelText("Motore immagine")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ kind: "text" });
    expect(lastBody()).not.toHaveProperty("imageEngine");
  });

  it("un image provider senza motore blocca il salvataggio con errore localizzato", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Local A1111" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://127.0.0.1:7860" },
    });
    fireEvent.change(kindSelect(), { target: { value: "image" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Scegli un motore immagine per un provider di immagini.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("l'errore del motore sparisce appena se ne sceglie uno", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Local A1111" } });
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://127.0.0.1:7860" },
    });
    fireEvent.change(kindSelect(), { target: { value: "image" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    fireEvent.change(engineSelect(), { target: { value: "openai" } });
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Crea provider" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ kind: "image", imageEngine: "openai" });
  });

  it("cambiare motore in modifica invia solo il nuovo engine", async () => {
    const { onClose } = renderDialog(storedImage);
    fireEvent.change(engineSelect(), { target: { value: "openai" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toMatchObject({ name: "Local A1111", imageEngine: "openai" });
    expect(lastBody()).not.toHaveProperty("kind");
  });

  it("con kind image la riga del tipo testuale non esiste", () => {
    renderDialog(storedImage);
    expect(screen.queryByLabelText("Tipo")).toBeNull();
    expect(screen.getByLabelText("Motore immagine")).toBeInTheDocument();
  });

  it("passando a image il tipo testuale sparisce e appare il motore", () => {
    renderDialog(textProvider);
    expect(screen.getByLabelText("Tipo")).toBeInTheDocument();
    expect(screen.queryByLabelText("Motore immagine")).toBeNull();

    fireEvent.change(kindSelect(), { target: { value: "image" } });
    expect(screen.queryByLabelText("Tipo")).toBeNull();
    expect(screen.getByLabelText("Motore immagine")).toBeInTheDocument();
  });

  it("passando a image in modifica non invia i campi testuali", async () => {
    const { onClose } = renderDialog(textProvider);
    fireEvent.change(kindSelect(), { target: { value: "image" } });
    fireEvent.change(engineSelect(), { target: { value: "a1111" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(lastBody()).toEqual({
      name: "Anthropic",
      isEnabled: true,
      kind: "image",
      imageEngine: "a1111",
    });
  });
});
