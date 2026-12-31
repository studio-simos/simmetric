// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { DlpPanel } from "@/components/settings/dlp-panel";
import { setToken } from "@/lib/auth-token";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError, warning: vi.fn() },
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

const ROLES = [
  { id: "r1", name: "admin" },
  { id: "r2", name: "editor" },
];

interface Fixture {
  permissions?: string[];
  entries?: unknown;
  settingsStatus?: number;
  dlpModel?: unknown;
  dlpModelStatus?: number;
  roles?: unknown;
  rolesStatus?: number;
  networkDown?: boolean;
  onSave?: () => { body: unknown; status: number };
  onSaveDeferred?: () => Promise<{ body: unknown; status: number }>;
}

const baseEntries = [
  { key: "DLP_ENABLED", value: "true", readOnly: false },
  { key: "DLP_BYPASS_ROLES", value: "[]", readOnly: false },
];

const DLP_MODEL_STATE = {
  setting: { providerId: "", model: "", allowCloud: false },
  resolved: { providerId: "p-local", model: "llama3", cloud: false },
  egressBlocked: false,
  models: [
    {
      providerId: "p-local",
      providerName: "Ollama",
      providerType: "ollama",
      model: "llama3",
      displayName: "Llama 3",
      cloud: false,
    },
  ],
};

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/auth/me")) {
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["admin:settings"] }),
      );
    }
    if (String(url).endsWith("/roles")) {
      return Promise.resolve(json(fixture.roles ?? ROLES, fixture.rolesStatus ?? 200));
    }
    if (String(url).endsWith("/system/settings/dlp-model")) {
      return Promise.resolve(
        json(fixture.dlpModel ?? DLP_MODEL_STATE, fixture.dlpModelStatus ?? 200),
      );
    }
    if (String(url).endsWith("/system/settings") && init?.method === "PUT") {
      if (fixture.networkDown) return Promise.reject(new TypeError("network"));
      if (fixture.onSaveDeferred) {
        return fixture.onSaveDeferred().then((answer) => json(answer.body, answer.status));
      }
      const answer = fixture.onSave?.() ?? {
        body: {
          updated: [{ key: "DLP_ENABLED" }, { key: "DLP_BYPASS_ROLES" }],
          rejected: [],
        },
        status: 200,
      };
      return Promise.resolve(json(answer.body, answer.status));
    }
    if (String(url).endsWith("/system/settings")) {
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
  render(<DlpPanel />, { wrapper });
  return client;
}

function puts() {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT") as Array<
    [string, RequestInit]
  >;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  toastSuccess.mockReset();
  toastError.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it("senza permesso dichiara la sezione riservata e non legge nulla", async () => {
  renderPanel({ permissions: [] });
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/system/settings"))).toBe(
    false,
  );
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/roles"))).toBe(false);
});

it("legge lo stato della scansione", async () => {
  renderPanel();
  expect(await screen.findByRole("switch", { name: "Scansione DLP attiva" })).toBeChecked();
});

it("mostra la sezione del modello di analisi DLP prima della scansione documenti", async () => {
  renderPanel();

  const title = await screen.findByText("Modello di analisi DLP");
  expect(screen.getByRole("switch", { name: "Scansione DLP attiva" })).toBeInTheDocument();
  expect(screen.getByRole("spinbutton")).toBeInTheDocument();
  expect(screen.getByLabelText("Modello di analisi")).toBeInTheDocument();

  const inner = title.closest("section");
  const wrapper = inner?.parentElement?.closest("section");
  expect(wrapper).toHaveClass("border-t", "pt-5");
  expect(wrapper?.previousElementSibling).toContainElement(
    document.getElementById("dlp-unmask-retention-save"),
  );
  expect(wrapper?.nextElementSibling?.tagName).toBe("SECTION");
  expect(wrapper?.nextElementSibling).toHaveClass("border-t", "pt-5");
});

it.each(["false", "FALSE", "0", "no", "off", "", "   "])(
  "la truth table condivisa spegne la scansione per «%j»",
  async (value) => {
    renderPanel({
      entries: [
        { key: "DLP_ENABLED", value, readOnly: false },
        { key: "DLP_BYPASS_ROLES", value: "[]", readOnly: false },
      ],
    });
    expect(await screen.findByRole("switch", { name: "Scansione DLP attiva" })).not.toBeChecked();
  },
);

it("spegnere scrive subito la chiave DLP_ENABLED", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("switch", { name: "Scansione DLP attiva" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Impostazione DLP salvata."));
  expect(JSON.parse(String(puts()[0]?.[1].body))).toEqual({
    configs: [{ key: "DLP_ENABLED", value: "false" }],
  });
});

it("accendere scrive subito la chiave DLP_ENABLED con «true»", async () => {
  renderPanel({
    entries: [
      { key: "DLP_ENABLED", value: "false", readOnly: false },
      { key: "DLP_BYPASS_ROLES", value: "[]", readOnly: false },
    ],
  });
  fireEvent.click(await screen.findByRole("switch", { name: "Scansione DLP attiva" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Impostazione DLP salvata."));
  expect(JSON.parse(String(puts()[0]?.[1].body))).toEqual({
    configs: [{ key: "DLP_ENABLED", value: "true" }],
  });
});

it("una chiave rifiutata non viene raccontata come salvata", async () => {
  renderPanel({
    onSave: () => ({
      body: { updated: [], rejected: ["DLP_ENABLED"] },
      status: 200,
    }),
  });
  fireEvent.click(await screen.findByRole("switch", { name: "Scansione DLP attiva" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Il server ha rifiutato la modifica: il valore è rimasto quello letto.",
    ),
  );
  expect(toastSuccess).not.toHaveBeenCalled();
  expect(screen.getByRole("switch", { name: "Scansione DLP attiva" })).toBeChecked();
});

it("una rete caduta dichiara che l'esito è sconosciuto e rilegge", async () => {
  renderPanel({ networkDown: true });
  fireEvent.click(await screen.findByRole("switch", { name: "Scansione DLP attiva" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la modifica è stata salvata: ho riletto le impostazioni.",
    ),
  );
  const reads = fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith("/system/settings") &&
      (init as RequestInit | undefined)?.method !== "PUT",
  );
  expect(reads.length).toBeGreaterThanOrEqual(2);
});

it("legge i ruoli esenti salvati", async () => {
  renderPanel({
    entries: [
      { key: "DLP_ENABLED", value: "true", readOnly: false },
      { key: "DLP_BYPASS_ROLES", value: '["admin"]', readOnly: false },
    ],
  });
  expect(await screen.findByRole("checkbox", { name: "admin" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "editor" })).not.toBeChecked();
});

it("esentare un ruolo scrive l'array completo", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("checkbox", { name: "editor" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Impostazione DLP salvata."));
  expect(JSON.parse(String(puts()[0]?.[1].body))).toEqual({
    configs: [{ key: "DLP_BYPASS_ROLES", value: '["editor"]' }],
  });
});

it("un elenco ruoli illeggibile è dichiarato e non diventa «nessun esente»", async () => {
  renderPanel({
    entries: [
      { key: "DLP_ENABLED", value: "true", readOnly: false },
      { key: "DLP_BYPASS_ROLES", value: "{rotto", readOnly: false },
    ],
  });
  expect(
    await screen.findByText(
      "L'elenco dei ruoli esenti salvato non è leggibile: i ruoli non risultano esenti e una nuova selezione lo sostituirà.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "admin" })).not.toBeChecked();
});

it("una lettura incompleta è inaffidabile", async () => {
  renderPanel({ entries: [baseEntries[0]] });
  expect(
    await screen.findByText("Non è stato possibile leggere le impostazioni DLP."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("se i ruoli non si leggono lo dice senza bloccare l'interruttore", async () => {
  renderPanel({ rolesStatus: 500 });
  expect(await screen.findByRole("switch", { name: "Scansione DLP attiva" })).toBeInTheDocument();
  expect(await screen.findByText("Non è stato possibile leggere i ruoli.")).toBeInTheDocument();
});

it("una chiave in sola lettura disabilita il controllo e lo dichiara", async () => {
  renderPanel({
    entries: [
      { key: "DLP_ENABLED", value: "true", readOnly: true },
      { key: "DLP_BYPASS_ROLES", value: "[]", readOnly: false },
    ],
  });
  expect(await screen.findByRole("switch", { name: "Scansione DLP attiva" })).toBeDisabled();
  expect(
    screen.getByText(
      "Il server dichiara questa impostazione in sola lettura: si cambia nella sua configurazione.",
    ),
  ).toBeInTheDocument();
});

it("un 200 che non conferma la chiave non è un successo", async () => {
  renderPanel({
    onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
  });
  fireEvent.click(await screen.findByRole("switch", { name: "Scansione DLP attiva" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la modifica è stata salvata: ho riletto le impostazioni.",
    ),
  );
  expect(toastSuccess).not.toHaveBeenCalled();
});

it("un 5xx di gateway è un esito sconosciuto, non un rifiuto certo", async () => {
  renderPanel({ onSave: () => ({ body: { error: "bad gateway" }, status: 503 }) });
  fireEvent.click(await screen.findByRole("switch", { name: "Scansione DLP attiva" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la modifica è stata salvata: ho riletto le impostazioni.",
    ),
  );
});

it.each(["true", "1", "yes", "TRUE", "on", "garbage"])(
  "la truth table condivisa accende la scansione per «%j»",
  async (value) => {
    renderPanel({
      entries: [
        { key: "DLP_ENABLED", value, readOnly: false },
        { key: "DLP_BYPASS_ROLES", value: "[]", readOnly: false },
      ],
    });
    expect(await screen.findByRole("switch", { name: "Scansione DLP attiva" })).toBeChecked();
  },
);

it("una nuova selezione sostituisce l'elenco ruoli corrotto", async () => {
  renderPanel({
    entries: [
      { key: "DLP_ENABLED", value: "true", readOnly: false },
      { key: "DLP_BYPASS_ROLES", value: "{rotto", readOnly: false },
    ],
  });
  fireEvent.click(await screen.findByRole("checkbox", { name: "admin" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Impostazione DLP salvata."));
  expect(JSON.parse(String(puts()[0]?.[1].body))).toEqual({
    configs: [{ key: "DLP_BYPASS_ROLES", value: '["admin"]' }],
  });
});

// --- Ritenzione della cronologia unmask (248-06) ---

function retentionEntries(value: string, readOnly = false) {
  return [
    { key: "DLP_ENABLED", value: "true", readOnly: false },
    { key: "DLP_BYPASS_ROLES", value: "[]", readOnly: false },
    { key: "DLP_UNMASK_RETENTION_DAYS", value, readOnly },
  ];
}

async function retentionField() {
  return (await screen.findByRole("spinbutton")) as HTMLInputElement;
}

it("senza la chiave di ritenzione il campo mostra 365 e non fa cadere il pannello", async () => {
  renderPanel();
  const field = await retentionField();

  expect(field.value).toBe("365");
  expect(field).toHaveAttribute("type", "number");
  expect(field).toHaveAttribute("inputmode", "numeric");
  expect(field).toHaveAttribute("min", "90");
  expect(document.getElementById("dlp-unmask-retention-default-notice")).not.toBeNull();
  expect(screen.queryByText("Non è stato possibile leggere le impostazioni DLP.")).toBeNull();
  expect(screen.getByRole("switch", { name: "Scansione DLP attiva" })).toBeInTheDocument();
});

it("la sentinella vuota vale «non impostato», non zero giorni", async () => {
  renderPanel({ entries: retentionEntries("") });
  const field = await retentionField();

  expect(field.value).toBe("365");
  expect(document.getElementById("dlp-unmask-retention-default-notice")).not.toBeNull();
  expect(screen.getByRole("switch", { name: "Scansione DLP attiva" })).toBeInTheDocument();
});

it("un valore sotto il minimo si invia com'è e si mostra quello riletto, con avviso", async () => {
  const fixture: Fixture = { entries: retentionEntries("365") };
  fixture.onSave = () => {
    fixture.entries = retentionEntries("90");
    return {
      body: { updated: [{ key: "DLP_UNMASK_RETENTION_DAYS" }], rejected: [] },
      status: 200,
    };
  };
  renderPanel(fixture);
  const field = await retentionField();

  fireEvent.change(field, { target: { value: "30" } });
  fireEvent.click(document.getElementById("dlp-unmask-retention-save") as HTMLButtonElement);

  await waitFor(() => expect(field.value).toBe("90"));
  expect(JSON.parse(String(puts()[0]?.[1].body))).toEqual({
    configs: [{ key: "DLP_UNMASK_RETENTION_DAYS", value: "30" }],
  });
  const warning = document.getElementById("dlp-unmask-retention-warning");
  expect(warning).not.toBeNull();
  expect(warning).toHaveAttribute("role", "status");
  expect(warning?.textContent).not.toBe("");
});

it("una ritenzione in sola lettura disabilita campo e salvataggio", async () => {
  renderPanel({ entries: retentionEntries("365", true) });
  const field = await retentionField();
  const save = document.getElementById("dlp-unmask-retention-save") as HTMLButtonElement;

  expect(field).toBeDisabled();
  expect(save).toBeDisabled();
  expect(
    screen.getByText(
      "Il server dichiara questa impostazione in sola lettura: si cambia nella sua configurazione.",
    ),
  ).toBeInTheDocument();
});

it("un 200 che non nomina la ritenzione non è un successo e rilegge", async () => {
  renderPanel({
    entries: retentionEntries("365"),
    onSave: () => ({ body: { updated: [], rejected: [] }, status: 200 }),
  });
  const field = await retentionField();
  const reads = () =>
    fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).endsWith("/system/settings") &&
        (init as RequestInit | undefined)?.method !== "PUT",
    ).length;
  const before = reads();

  fireEvent.change(field, { target: { value: "120" } });
  fireEvent.click(document.getElementById("dlp-unmask-retention-save") as HTMLButtonElement);

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la modifica è stata salvata: ho riletto le impostazioni.",
    ),
  );
  expect(toastSuccess).not.toHaveBeenCalled();
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
});

it("una rete caduta durante il salvataggio della ritenzione è un esito sconosciuto", async () => {
  renderPanel({ entries: retentionEntries("365"), networkDown: true });
  const field = await retentionField();
  const reads = () =>
    fetchMock.mock.calls.filter(
      ([url, init]) =>
        String(url).endsWith("/system/settings") &&
        (init as RequestInit | undefined)?.method !== "PUT",
    ).length;
  const before = reads();

  fireEvent.change(field, { target: { value: "120" } });
  fireEvent.click(document.getElementById("dlp-unmask-retention-save") as HTMLButtonElement);

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la modifica è stata salvata: ho riletto le impostazioni.",
    ),
  );
  expect(toastSuccess).not.toHaveBeenCalled();
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
});

it("due click rapidi sul salvataggio della ritenzione producono una sola scrittura", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  renderPanel({
    entries: retentionEntries("365"),
    onSaveDeferred: async () => {
      await gate;
      return {
        body: { updated: [{ key: "DLP_UNMASK_RETENTION_DAYS" }], rejected: [] },
        status: 200,
      };
    },
  });
  const field = await retentionField();
  const save = document.getElementById("dlp-unmask-retention-save") as HTMLButtonElement;

  fireEvent.change(field, { target: { value: "120" } });
  fireEvent.click(save);
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(puts()).toHaveLength(1);

  release();
  await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
});

it("un valore non numerico si invia come 365 e si mostra il fallback riletto", async () => {
  const fixture: Fixture = { entries: retentionEntries("120") };
  fixture.onSave = () => {
    fixture.entries = retentionEntries("365");
    return {
      body: { updated: [{ key: "DLP_UNMASK_RETENTION_DAYS" }], rejected: [] },
      status: 200,
    };
  };
  renderPanel(fixture);
  const field = await retentionField();

  fireEvent.change(field, { target: { value: "abc" } });
  fireEvent.click(document.getElementById("dlp-unmask-retention-save") as HTMLButtonElement);

  await waitFor(() => expect(field.value).toBe("365"));
  expect(JSON.parse(String(puts()[0]?.[1].body))).toEqual({
    configs: [{ key: "DLP_UNMASK_RETENTION_DAYS", value: "365" }],
  });
  const warning = document.getElementById("dlp-unmask-retention-warning");
  expect(warning).not.toBeNull();
  expect(warning).toHaveAttribute("role", "status");
  expect(warning?.textContent).not.toBe("");
});
