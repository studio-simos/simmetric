// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { OcrPanel } from "@/components/settings/ocr-panel";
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
  settings?: unknown;
  settingsStatus?: number;
  models?: unknown[];
  ocrCatalog?: unknown[];
  onSave?: () => { body: unknown; status: number };
}

const entries = [
  { key: "OCR_ENGINE", value: "tesseract" },
  { key: "OCR_LANGS", value: "eng+ita" },
  { key: "OCR_DEFAULT_MODEL", value: "" },
  { key: "OCR_DEFAULT_MODE", value: "text" },
  { key: "OCR_DEFAULT_CUSTOM_INSTRUCTIONS", value: "" },
].map((entry) => ({ ...entry, readOnly: false }));

/** The endpoint answers one row per provider, each carrying its models. */
const models = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    models: [
      { id: "m1", name: "llava:latest", displayName: "LLaVA", isOcr: true },
      { id: "m3", name: "glm-generic", displayName: "GLM", isOcr: true },
      { id: "m2", name: "qwen:7b", displayName: "Qwen", isOcr: false },
    ],
  },
];

/** `GET /ocr/models`: which installed model performs which mode. */
const ocrCatalog = [
  { name: "llava:latest", supportedModes: ["text", "generic"] },
  { name: "glm-generic", supportedModes: ["generic"] },
];

/** The five owned keys with the given values; everything else stays unset. */
function configured(values: Record<string, string>, readOnly: string[] = []) {
  return entries.map((entry) => ({
    ...entry,
    value: values[entry.key] ?? entry.value,
    readOnly: readOnly.includes(entry.key),
  }));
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
      const answer = fixture.onSave?.() ?? {
        body: { updated: ["x"], rejected: [] },
        status: 200,
      };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/system/settings")) {
      return reply(fixture.settings ?? entries, fixture.settingsStatus ?? 200);
    }
    if (url.includes("/providers/models/available")) {
      return reply(fixture.models ?? models);
    }
    if (url.includes("/ocr/models")) {
      return reply(fixture.ocrCatalog ?? ocrCatalog);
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
  render(<OcrPanel />, { wrapper });
}

function saveBody(): { configs: Array<{ key: string; value: string }> } {
  const put = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
    ([, init]) => init?.method === "PUT",
  );
  return JSON.parse(String(put?.[1].body));
}

describe("OcrPanel", () => {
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

  it("idrata motore e lingue", async () => {
    renderPanel();

    expect(await screen.findByLabelText("Motore")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Inglese" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Italiano" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Tedesco" })).not.toBeChecked();
  });

  it("il modello compare solo con il motore Ollama", async () => {
    renderPanel();

    await screen.findByLabelText("Motore");
    expect(screen.queryByLabelText("Modello di visione")).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "Motore" }));
    fireEvent.click(await screen.findByRole("option", { name: "Ollama (modello di visione)" }));

    expect(await screen.findByLabelText("Modello di visione")).toBeInTheDocument();
  });

  it("rifiuta Ollama senza modello senza chiamare il server", async () => {
    renderPanel();

    await screen.findByLabelText("Motore");
    fireEvent.click(screen.getByRole("combobox", { name: "Motore" }));
    fireEvent.click(await screen.findByRole("option", { name: "Ollama (modello di visione)" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/modello/i);
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
  });

  it("non lascia togliere l'ultima lingua", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "OCR_LANGS" ? { ...entry, value: "eng" } : entry,
      ),
    });

    const english = await screen.findByRole("checkbox", { name: "Inglese" });
    expect(english).toBeChecked();
    expect(english).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Italiano" })).not.toBeDisabled();
  });

  it("togliere una lingua la esclude dal corpo", async () => {
    renderPanel({ onSave: () => ({ body: { updated: ["x"], rejected: [] }, status: 200 }) });

    fireEvent.click(await screen.findByRole("checkbox", { name: "Italiano" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Impostazioni OCR salvate."));
    expect(saveBody().configs).toEqual([{ key: "OCR_LANGS", value: "eng" }]);
  });

  it("senza modifiche non chiama il server e non finge un salvataggio", async () => {
    renderPanel();

    await screen.findByLabelText("Motore");
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByText("Nessuna modifica da salvare.")).toBeInTheDocument();
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("una chiave rifiutata dal server non è un successo", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "OCR_LANGS" ? { ...entry, value: "eng+ita" } : entry,
      ),
      onSave: () => ({ body: { updated: [], rejected: ["OCR_LANGS"] }, status: 200 }),
    });

    fireEvent.click(await screen.findByRole("checkbox", { name: "Italiano" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Salvato in parte: il server ha rifiutato OCR_LANGS.",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("offre solo i modelli che il server dichiara adatti all'OCR", async () => {
    renderPanel({ onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }) });

    await screen.findByLabelText("Motore");
    fireEvent.click(screen.getByRole("combobox", { name: "Motore" }));
    fireEvent.click(await screen.findByRole("option", { name: "Ollama (modello di visione)" }));

    const trigger = await screen.findByRole("combobox", { name: "Modello di visione" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("option", { name: "LLaVA — Ollama" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Qwen/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "LLaVA — Ollama" }));

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([
      { key: "OCR_ENGINE", value: "ollama" },
      { key: "OCR_DEFAULT_MODEL", value: "llava:latest" },
    ]);
  });

  it("un modello che non è più in elenco resta visibile e modificabile", async () => {
    renderPanel({
      settings: [
        { key: "OCR_ENGINE", value: "ollama", readOnly: false },
        { key: "OCR_LANGS", value: "eng", readOnly: false },
        { key: "OCR_DEFAULT_MODEL", value: "gpt-x", readOnly: false },
        { key: "OCR_DEFAULT_MODE", value: "text", readOnly: false },
        { key: "OCR_DEFAULT_CUSTOM_INSTRUCTIONS", value: "", readOnly: false },
      ],
    });

    const model = await screen.findByLabelText("Modello di visione");
    expect(model).toHaveValue("gpt-x");
    expect(screen.getByText(/non è fra i modelli/i)).toBeInTheDocument();
  });

  it("una chiave rifiutata resta da ritentare", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "OCR_LANGS" ? { ...entry, value: "eng+ita" } : entry,
      ),
      onSave: () => ({ body: { updated: [], rejected: ["OCR_LANGS"] }, status: 200 }),
    });

    fireEvent.click(await screen.findByRole("checkbox", { name: "Italiano" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(toastWarning).toHaveBeenCalled());

    const puts = () =>
      (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(([, i]) => i?.method === "PUT");
    expect(puts()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.parse(String(puts()[1]?.[1].body)).configs).toEqual([
      { key: "OCR_LANGS", value: "eng" },
    ]);
  });

  it("un aggiornamento da fuori riallinea i campi finché non ho toccato niente", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    client.setQueryData(
      queryKeys.systemSettings.all,
      entries.map((entry) => ({ ...entry, envOverridden: false })),
    );
    respond({ settings: entries });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<OcrPanel />, { wrapper });

    expect(await screen.findByRole("checkbox", { name: "Italiano" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Tedesco" })).not.toBeChecked();

    await act(async () => {
      client.setQueryData(
        queryKeys.systemSettings.all,
        entries.map((entry) =>
          entry.key === "OCR_LANGS"
            ? { ...entry, value: "deu", envOverridden: false }
            : { ...entry, envOverridden: false },
        ),
      );
    });

    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Tedesco" })).toBeChecked());
    expect(screen.getByRole("checkbox", { name: "Italiano" })).not.toBeChecked();
  });

  it("idrata la modalità predefinita e le istruzioni personalizzate", async () => {
    renderPanel({
      settings: configured({
        OCR_ENGINE: "ollama",
        OCR_DEFAULT_MODEL: "llava:latest",
        OCR_DEFAULT_MODE: "generic",
        OCR_DEFAULT_CUSTOM_INSTRUCTIONS: "Leggi le tabelle.",
      }),
    });

    const mode = await screen.findByLabelText("Modalità OCR predefinita");
    expect(mode).toHaveTextContent("OCR generico");
    expect(screen.getByLabelText("Istruzioni personalizzate")).toHaveValue("Leggi le tabelle.");
    expect(screen.getByText("17 / 500")).toBeInTheDocument();
  });

  it("disabilita le modalità che il modello scelto non supporta", async () => {
    renderPanel({
      settings: configured({ OCR_ENGINE: "ollama", OCR_DEFAULT_MODEL: "llava:latest" }),
    });

    // The catalog has to land before the options can be filtered honestly.
    await screen.findByText("Solo le modalità supportate dal modello scelto.");
    fireEvent.click(screen.getByRole("combobox", { name: "Modalità OCR predefinita" }));

    expect(await screen.findByRole("option", { name: "Estrazione di testo" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("option", { name: "Estrazione di tabelle" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("option", { name: "Riconoscimento di figure" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("cambiando modello passa alla prima modalità supportata", async () => {
    renderPanel({
      settings: configured({ OCR_ENGINE: "ollama", OCR_DEFAULT_MODEL: "llava:latest" }),
    });

    await screen.findByText("Solo le modalità supportate dal modello scelto.");
    fireEvent.click(screen.getByRole("combobox", { name: "Modello di visione" }));
    fireEvent.click(await screen.findByRole("option", { name: "GLM — Ollama" }));

    expect(screen.getByLabelText("Modalità OCR predefinita")).toHaveTextContent("OCR generico");
  });

  it("salva modalità e istruzioni insieme", async () => {
    renderPanel({
      settings: configured({ OCR_ENGINE: "ollama", OCR_DEFAULT_MODEL: "llava:latest" }),
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    await screen.findByLabelText("Modalità OCR predefinita");
    fireEvent.click(screen.getByRole("combobox", { name: "Modalità OCR predefinita" }));
    fireEvent.click(await screen.findByRole("option", { name: "OCR generico" }));
    fireEvent.change(screen.getByLabelText("Istruzioni personalizzate"), {
      target: { value: "Leggi bene." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Impostazioni OCR salvate."));
    expect(saveBody().configs).toEqual([
      { key: "OCR_DEFAULT_MODE", value: "generic" },
      { key: "OCR_DEFAULT_CUSTOM_INSTRUCTIONS", value: "Leggi bene." },
    ]);
  });

  it("una chiave in sola lettura è disabilitata e fuori dal corpo", async () => {
    renderPanel({
      settings: configured(
        { OCR_ENGINE: "ollama", OCR_DEFAULT_MODEL: "llava:latest" },
        ["OCR_DEFAULT_CUSTOM_INSTRUCTIONS"],
      ),
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    expect(await screen.findByLabelText("Istruzioni personalizzate")).toBeDisabled();

    fireEvent.click(screen.getByRole("combobox", { name: "Modalità OCR predefinita" }));
    fireEvent.click(await screen.findByRole("option", { name: "OCR generico" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([{ key: "OCR_DEFAULT_MODE", value: "generic" }]);
  });

  it("una modalità non supportata dal modello blocca il salvataggio", async () => {
    renderPanel({
      settings: configured({
        OCR_ENGINE: "ollama",
        OCR_DEFAULT_MODEL: "llava:latest",
        OCR_DEFAULT_MODE: "table",
      }),
    });

    // Wait for the catalog: the unsupported-mode guard is only known once the
    // model's supported modes have arrived.
    await screen.findByText(/non supporta la modalità scelta/);
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "«llava:latest» non supporta la modalità scelta",
    );
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
  });

  it("avverte oltre i 500 caratteri senza impedire il salvataggio", async () => {
    renderPanel({
      settings: configured({ OCR_ENGINE: "ollama", OCR_DEFAULT_MODEL: "llava:latest" }),
      onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
    });

    const instructions = await screen.findByLabelText("Istruzioni personalizzate");
    fireEvent.change(instructions, { target: { value: "x".repeat(501) } });

    expect(
      screen.getByText("Le istruzioni superano i 500 caratteri consigliati."),
    ).toBeInTheDocument();
    expect(screen.getByText("501 / 500")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(saveBody().configs).toEqual([
      { key: "OCR_DEFAULT_CUSTOM_INSTRUCTIONS", value: "x".repeat(501) },
    ]);
  });

  it("non salva quando il modello scelto non è nel catalogo", async () => {
    renderPanel({
      settings: configured({ OCR_ENGINE: "ollama", OCR_DEFAULT_MODEL: "assente:latest" }),
    });

    await screen.findByLabelText("Modalità OCR predefinita");
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile verificare la modalità per «assente:latest»",
    );
    expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(([, i]) => i?.method === "PUT"),
    ).toBe(false);
  });
});
