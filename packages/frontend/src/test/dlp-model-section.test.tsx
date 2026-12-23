// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { DlpModelSection } from "@/components/settings/dlp-model-section";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn(), warning: vi.fn() },
}));

const TITLE = "Modello di analisi DLP";
const SELECT_LABEL = "Modello di analisi";
const AUTO_LABEL = "Automatico — Ollama locale";
const AUTO_DESCRIPTION =
  "Il server sceglie un modello Ollama locale disponibile. Le classi deterministiche girano sempre senza il modello.";
const LOCAL_BADGE = "Locale";
const CLOUD_BADGE = "Cloud";
const CLOUD_OPT_IN_LABEL = "Consenti l'invio del testo a un modello cloud";
const CLOUD_WARNING =
  "Questo modello invia il testo da analizzare a un provider cloud, fuori dall'istanza. La mascheratura resta attiva, ma il testo viene trasmesso prima di essere mascherato.";
const CONFIRM_TITLE = "Inviare il testo a un modello cloud?";
const CONFIRM_CONFIRM = "Attiva modello cloud";
const CONFIRM_CANCEL = "Annulla";
const EGRESS_NOTE =
  "Su questo server l'uscita di rete è bloccata: i modelli cloud non possono essere chiamati e l'analisi ripiega sulle regole deterministiche.";
const SAVE = "Salva modello DLP";
const SAVED = "Modello di analisi DLP salvato.";
const LOAD_ERROR = "Impossibile leggere le impostazioni del modello di analisi DLP.";
const SAVE_ERROR = "Impossibile salvare il modello di analisi DLP. Riprova.";
const CLOUD_OPT_IN_REQUIRED =
  "Questo modello gira nel cloud: attiva il consenso cloud prima di salvare.";
const INVALID = "Il modello DLP selezionato non è valido.";
const ADMIN_ONLY = "Questa sezione è riservata agli amministratori.";
const UNRESOLVED =
  "Nessun modello di analisi è risolto al momento: le regole deterministiche restano attive senza NER.";
const SERVER_SECRET = "provider-secret-https://internal.example";

const AUTO = { providerId: "", model: "", allowCloud: false };
const LOCAL_OPTION = {
  providerId: "p-local",
  providerName: "Ollama",
  providerType: "ollama",
  model: "llama3",
  displayName: "Llama 3",
  cloud: false,
};
const CLOUD_OPTION = {
  providerId: "p-cloud",
  providerName: "OpenAI",
  providerType: "openai",
  model: "gpt-4o-mini",
  displayName: null,
  cloud: true,
};
const LOCAL_TARGET = { providerId: "p-local", model: "llama3", cloud: false };
const CLOUD_TARGET = { providerId: "p-cloud", model: "gpt-4o-mini", cloud: true };
const LOCAL_VALUE = JSON.stringify(["p-local", "llama3"]);
const CLOUD_VALUE = JSON.stringify(["p-cloud", "gpt-4o-mini"]);

function baseState(overrides: Record<string, unknown> = {}) {
  return {
    setting: AUTO,
    resolved: LOCAL_TARGET,
    egressBlocked: false,
    models: [LOCAL_OPTION, CLOUD_OPTION],
    ...overrides,
  };
}

interface Scenario {
  state?: unknown;
  getFailOnce?: number;
  getDeferred?: boolean;
  putStatus?: number;
  putError?: unknown;
}

let currentState: ReturnType<typeof baseState>;
let releaseGet: ((response: Response) => void) | undefined;
let getCalls = 0;
let putBodies: unknown[] = [];

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function stubFetch(scenario: Scenario = {}) {
  currentState = baseState((scenario.state as Record<string, unknown> | undefined) ?? {});
  releaseGet = undefined;
  getCalls = 0;
  putBodies = [];

  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (String(url).endsWith("/system/settings/dlp-model") && method === "PUT") {
      const body = JSON.parse(String(init?.body)) as {
        providerId: string;
        model: string;
        allowCloud: boolean;
      };
      putBodies.push(body);
      const status = scenario.putStatus ?? 200;
      if (status >= 400) {
        return Promise.resolve(
          json(scenario.putError ?? { error: { code: "error", message: SERVER_SECRET } }, status),
        );
      }
      currentState = { ...currentState, setting: body };
      const resolved =
        body.providerId === ""
          ? LOCAL_TARGET
          : body.providerId === "p-cloud"
            ? CLOUD_TARGET
            : { providerId: body.providerId, model: body.model, cloud: false };
      return Promise.resolve(
        json({ setting: body, resolved, egressBlocked: currentState.egressBlocked }),
      );
    }
    if (String(url).endsWith("/system/settings/dlp-model") && method === "GET") {
      getCalls += 1;
      if (scenario.getFailOnce !== undefined && getCalls === 1) {
        return Promise.resolve(
          json({ error: { code: "internal", message: SERVER_SECRET } }, scenario.getFailOnce),
        );
      }
      if (scenario.getDeferred) {
        return new Promise<Response>((resolve) => {
          releaseGet = resolve;
        });
      }
      return Promise.resolve(json(currentState));
    }
    return Promise.resolve(json({}));
  });
}

function renderSection(scenario: Scenario = {}): QueryClient {
  stubFetch(scenario);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<DlpModelSection />, { wrapper });
  return client;
}

const saveButton = () => screen.getByRole("button", { name: SAVE });
const selectField = () => screen.getByLabelText(SELECT_LABEL) as HTMLSelectElement;
const cloudSwitch = () => screen.getByRole("switch", { name: CLOUD_OPT_IN_LABEL });

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => vi.unstubAllGlobals());

describe("DlpModelSection — loading and read failures", () => {
  it("mostra lo scheletro mentre lo stato carica", async () => {
    renderSection({ getDeferred: true });

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByText(TITLE)).toBeNull();

    await waitFor(() => expect(releaseGet).toBeDefined());
    releaseGet?.(json(currentState));

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
  });

  it("un errore di lettura mostra loadError con Riprova e non il testo del server", async () => {
    renderSection({ getFailOnce: 500 });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(LOAD_ERROR);
    expect(alert).not.toHaveTextContent(SERVER_SECRET);

    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(getCalls).toBe(2);
  });
});

describe("DlpModelSection — default, selection and save", () => {
  it("parte dall'automatico con target locale risolto e nessun avviso cloud", async () => {
    renderSection();
    await screen.findByText(TITLE);

    expect(selectField().value).toBe("");
    expect(screen.getByRole("option", { name: AUTO_LABEL })).toBeInTheDocument();
    expect(screen.getByText(AUTO_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByText(CLOUD_WARNING)).toBeNull();
    expect(screen.queryByText(CLOUD_BADGE)).toBeNull();
    expect(screen.queryByText(UNRESOLVED)).toBeNull();
    expect(screen.queryByText(EGRESS_NOTE)).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it("selezionare un modello locale mostra il badge Locale e salva allowCloud false", async () => {
    renderSection();
    await screen.findByText(TITLE);

    fireEvent.change(selectField(), { target: { value: LOCAL_VALUE } });

    expect(screen.getByText(LOCAL_BADGE)).toBeInTheDocument();
    expect(screen.queryByText(CLOUD_WARNING)).toBeNull();
    expect(screen.queryByText(CLOUD_BADGE)).toBeNull();
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(putBodies).toEqual([{ providerId: "p-local", model: "llama3", allowCloud: false }]);
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(put?.[0]).toBe("/api/system/settings/dlp-model");
    await waitFor(() => expect(saveButton()).toBeDisabled());
  });

  it("un modello cloud richiede il dialog di conferma prima di attivare allowCloud", async () => {
    renderSection();
    await screen.findByText(TITLE);

    fireEvent.change(selectField(), { target: { value: CLOUD_VALUE } });

    expect(screen.getByText(CLOUD_BADGE)).toBeInTheDocument();
    expect(screen.getByText(CLOUD_WARNING)).toBeInTheDocument();
    expect(cloudSwitch()).not.toBeChecked();

    fireEvent.click(cloudSwitch());
    expect(await screen.findByText(CONFIRM_TITLE)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: CONFIRM_CANCEL }));
    await waitFor(() => expect(screen.queryByText(CONFIRM_TITLE)).toBeNull());
    expect(cloudSwitch()).not.toBeChecked();

    fireEvent.click(cloudSwitch());
    await screen.findByText(CONFIRM_TITLE);
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_CONFIRM }));
    await waitFor(() => expect(screen.queryByText(CONFIRM_TITLE)).toBeNull());
    expect(cloudSwitch()).toBeChecked();

    fireEvent.click(saveButton());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(putBodies).toEqual([{ providerId: "p-cloud", model: "gpt-4o-mini", allowCloud: true }]);
  });

  it("passare a un modello locale o automatico riporta allowCloud a false", async () => {
    renderSection();
    await screen.findByText(TITLE);

    fireEvent.change(selectField(), { target: { value: CLOUD_VALUE } });
    fireEvent.click(cloudSwitch());
    await screen.findByText(CONFIRM_TITLE);
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_CONFIRM }));
    await waitFor(() => expect(cloudSwitch()).toBeChecked());

    fireEvent.change(selectField(), { target: { value: "" } });
    expect(screen.getByText(AUTO_DESCRIPTION)).toBeInTheDocument();
    expect(screen.queryByText(CLOUD_WARNING)).toBeNull();

    fireEvent.change(selectField(), { target: { value: LOCAL_VALUE } });
    expect(screen.getByText(LOCAL_BADGE)).toBeInTheDocument();

    fireEvent.click(saveButton());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(putBodies).toEqual([{ providerId: "p-local", model: "llama3", allowCloud: false }]);
  });

  it("mostra la selezione esplicita non risolta e permette di tornare ad Automatico", async () => {
    renderSection({
      state: baseState({
        setting: { providerId: "p-gone", model: "removed-model", allowCloud: false },
        resolved: null,
      }),
    });
    await screen.findByText(TITLE);

    expect(selectField().value).toBe(JSON.stringify(["p-gone", "removed-model"]));
    expect(selectField().selectedOptions[0]?.textContent ?? "").toContain("p-gone — removed-model");
    expect(screen.getByText(UNRESOLVED)).toBeInTheDocument();

    fireEvent.change(selectField(), { target: { value: "" } });

    expect(screen.getByText(AUTO_DESCRIPTION)).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(putBodies).toEqual([{ providerId: "", model: "", allowCloud: false }]);
  });

  it("disattivare l'opt-in cloud su una selezione cloud salvata riporta all'automatico", async () => {
    renderSection({
      state: baseState({
        setting: { providerId: "p-cloud", model: "gpt-4o-mini", allowCloud: true },
        resolved: CLOUD_TARGET,
      }),
    });
    await screen.findByText(TITLE);

    expect(cloudSwitch()).toBeChecked();
    expect(screen.getByText(CLOUD_WARNING)).toBeInTheDocument();

    fireEvent.click(cloudSwitch());

    expect(screen.queryByText(CONFIRM_TITLE)).toBeNull();
    expect(screen.queryByText(CLOUD_WARNING)).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText(AUTO_DESCRIPTION)).toBeInTheDocument();
    expect(selectField().value).toBe("");
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(putBodies).toEqual([{ providerId: "", model: "", allowCloud: false }]);
  });
});

describe("DlpModelSection — egress and unresolved notes", () => {
  it("mostra la nota di egress quando egressBlocked è vero", async () => {
    renderSection({ state: baseState({ egressBlocked: true }) });

    const note = await screen.findByText(EGRESS_NOTE);
    expect(note).toHaveAttribute("role", "status");
  });

  it("mostra la nota unresolved quando resolved è null", async () => {
    renderSection({ state: baseState({ resolved: null }) });

    const note = await screen.findByText(UNRESOLVED);
    expect(note).toHaveAttribute("role", "status");
  });
});

describe("DlpModelSection — save error mapping", () => {
  const errorCases: Array<[string, Scenario, string]> = [
    [
      "cloud_opt_in_required",
      {
        putStatus: 400,
        putError: {
          error: "Cloud models require explicit opt-in",
          code: "cloud_opt_in_required",
        },
      },
      CLOUD_OPT_IN_REQUIRED,
    ],
    [
      "dlp_model_unresolvable",
      {
        putStatus: 400,
        putError: {
          error: "DLP model could not be resolved",
          code: "dlp_model_unresolvable",
        },
      },
      INVALID,
    ],
    [
      "400",
      {
        putStatus: 400,
        putError: { error: "Invalid DLP model setting" },
      },
      INVALID,
    ],
    [
      "403",
      {
        putStatus: 403,
        putError: { error: { code: "forbidden", message: SERVER_SECRET } },
      },
      ADMIN_ONLY,
    ],
    [
      "500",
      {
        putStatus: 500,
        putError: { error: { code: "internal", message: SERVER_SECRET } },
      },
      SAVE_ERROR,
    ],
  ];

  it.each(errorCases)(
    "un errore %s mostra il messaggio mappato senza esporre il payload e conserva la bozza",
    async (_label, scenario, expected) => {
      renderSection(scenario);
      await screen.findByText(TITLE);

      fireEvent.change(selectField(), { target: { value: LOCAL_VALUE } });
      fireEvent.click(saveButton());

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(expected);
      expect(alert).not.toHaveTextContent(SERVER_SECRET);
      expect(selectField().value).toBe(LOCAL_VALUE);
      expect(saveButton()).toBeEnabled();
      expect(toastSuccess).not.toHaveBeenCalled();
    },
  );

  it("un 400 cloud_opt_in_required piatto sul modello cloud mostra il messaggio dedicato senza esporre il testo del server", async () => {
    const serverMessage = "Cloud models require explicit opt-in";
    renderSection({
      putStatus: 400,
      putError: { error: serverMessage, code: "cloud_opt_in_required" },
    });
    await screen.findByText(TITLE);

    fireEvent.change(selectField(), { target: { value: CLOUD_VALUE } });
    fireEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(CLOUD_OPT_IN_REQUIRED);
    expect(alert).not.toHaveTextContent(serverMessage);
    expect(alert).not.toHaveTextContent(SERVER_SECRET);
    expect(selectField().value).toBe(CLOUD_VALUE);
    expect(cloudSwitch()).not.toBeChecked();
    expect(saveButton()).toBeEnabled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("DlpModelSection — accessibility and narrow layout", () => {
  it("lega le label con htmlFor/id al selettore e allo switch", async () => {
    renderSection();
    await screen.findByText(TITLE);

    const select = selectField();
    expect(select).toHaveAttribute("id", "dlp-model-select");
    expect(screen.getByText(SELECT_LABEL)).toHaveAttribute("for", "dlp-model-select");

    fireEvent.change(select, { target: { value: CLOUD_VALUE } });

    const toggle = cloudSwitch();
    expect(toggle).toHaveAttribute("id", "dlp-model-cloud-opt-in");
    expect(screen.getByText(CLOUD_OPT_IN_LABEL)).toHaveAttribute(
      "for",
      "dlp-model-cloud-opt-in",
    );
  });

  it("usa classi che si adattano senza larghezze fisse", async () => {
    renderSection();
    await screen.findByText(TITLE);

    const section = screen.getByText(TITLE).closest("section");
    expect(section).toHaveClass("min-w-0");
    const select = selectField();
    expect(select).toHaveClass("w-full", "min-w-0");

    const fixedWidth = /\b(?:min-)?w-\[\d+px\]\b|\bw-(?:10|12|16|20|24|32|40|48|64)\b/;
    expect(section?.className ?? "").not.toMatch(fixedWidth);
    expect(select.className).not.toMatch(fixedWidth);
  });
});
