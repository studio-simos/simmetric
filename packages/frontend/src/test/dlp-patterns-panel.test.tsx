// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { DlpPatternsPanel } from "@/components/settings/dlp-patterns-panel";
import { setToken } from "@/lib/auth-token";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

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

const BUILTIN = {
  id: "b1",
  name: "email",
  displayName: "Email",
  pattern: "[\\w.]+@[\\w.]+",
  patternFlags: "gu",
  replacement: "[REDACTED]",
  isEnabled: true,
  isBuiltIn: true,
};

const CUSTOM = {
  id: "c1",
  name: "iban_it",
  displayName: "IBAN italiano",
  pattern: "IT\\d",
  patternFlags: "gu",
  replacement: "[REDACTED]",
  isEnabled: true,
  isBuiltIn: false,
};

interface Fixture {
  permissions?: string[];
  patterns?: unknown;
  patternsStatus?: number;
  createReply?: { status: number; body: unknown };
  updateReply?: (id: string, body: unknown) => { status: number; body: unknown };
  deleteReply?: { status: number; body: unknown };
  networkDown?: boolean;
}

function respond(fixture: Fixture = {}) {
  let reads = 0;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (String(url).endsWith("/auth/me")) {
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["admin:settings"] }),
      );
    }
    if (String(url).endsWith("/system/dlp/patterns") && method === "GET") {
      reads += 1;
      return Promise.resolve(
        json(fixture.patterns ?? { patterns: [BUILTIN, CUSTOM] }, fixture.patternsStatus ?? 200),
      );
    }
    if (String(url).endsWith("/system/dlp/patterns") && method === "POST") {
      if (fixture.networkDown) return Promise.reject(new TypeError("network"));
      const reply = fixture.createReply ?? {
        status: 201,
        body: { pattern: { ...CUSTOM, id: "new", name: "iban_it" } },
      };
      return Promise.resolve(json(reply.body, reply.status));
    }
    if (String(url).includes("/system/dlp/patterns/") && method === "PUT") {
      const id = String(url).split("/").pop() ?? "";
      const body = JSON.parse(String(init?.body));
      const reply = fixture.updateReply?.(id, body) ?? {
        status: 200,
        body: { pattern: { ...CUSTOM, id, ...body } },
      };
      return Promise.resolve(json(reply.body, reply.status));
    }
    if (String(url).includes("/system/dlp/patterns/") && method === "DELETE") {
      const reply = fixture.deleteReply ?? { status: 200, body: { message: "ok" } };
      return Promise.resolve(json(reply.body, reply.status));
    }
    return Promise.resolve(json({}));
  });
  return { reads: () => reads };
}

function renderPanel(fixture: Fixture = {}) {
  const counters = respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<DlpPatternsPanel />, { wrapper });
  return counters;
}

function calls(method: string) {
  return fetchMock.mock.calls.filter(
    ([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method,
  ) as Array<[string, RequestInit]>;
}

async function openCreate() {
  fireEvent.click(await screen.findByRole("button", { name: "Aggiungi pattern" }));
}

async function fillCreate(values: {
  name?: string;
  displayName?: string;
  pattern?: string;
  flags?: string;
  replacement?: string;
}) {
  if (values.name !== undefined)
    fireEvent.change(screen.getByLabelText("Nome (snake_case)"), {
      target: { value: values.name },
    });
  if (values.displayName !== undefined)
    fireEvent.change(screen.getByLabelText("Etichetta"), {
      target: { value: values.displayName },
    });
  if (values.pattern !== undefined)
    fireEvent.change(screen.getByLabelText("Espressione regolare"), {
      target: { value: values.pattern },
    });
  if (values.flags !== undefined)
    fireEvent.change(screen.getByLabelText("Flag"), { target: { value: values.flags } });
  if (values.replacement !== undefined)
    fireEvent.change(screen.getByLabelText("Sostituzione"), {
      target: { value: values.replacement },
    });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  toastSuccess.mockReset();
  toastError.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it("senza permesso dichiara la sezione riservata e non legge i pattern", async () => {
  renderPanel({ permissions: [] });
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/system/dlp/patterns"))).toBe(
    false,
  );
});

it("elenca i pattern con badge incluso e stato", async () => {
  renderPanel();
  expect(await screen.findByText("Email")).toBeInTheDocument();
  expect(screen.getByText("IBAN italiano")).toBeInTheDocument();
  expect(screen.getByText("Incluso")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Abilita o disabilita Email" })).toBeChecked();
});

it("il toggle scrive subito e la risposta confermata è un successo", async () => {
  renderPanel();
  fireEvent.click(
    await screen.findByRole("switch", { name: "Abilita o disabilita IBAN italiano" }),
  );

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Pattern salvato."));
  expect(JSON.parse(String(calls("PUT")[0]?.[1].body))).toEqual({ isEnabled: false });
});

it("una risposta che non conferma il toggle è un esito sconosciuto", async () => {
  const counters = renderPanel({
    updateReply: (id) => ({ status: 200, body: { pattern: { ...CUSTOM, id, isEnabled: true } } }),
  });
  fireEvent.click(
    await screen.findByRole("switch", { name: "Abilita o disabilita IBAN italiano" }),
  );

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la scrittura è andata a buon fine: ho riletto la lista.",
    ),
  );
  expect(counters.reads()).toBeGreaterThanOrEqual(2);
});

it("un nome non snake_case è rifiutato prima dell'invio", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "IBAN-It", displayName: "IBAN", pattern: "IT" });
  fireEvent.click(screen.getByRole("button", { name: "Crea pattern" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Il nome deve contenere solo lettere minuscole, cifre e underscore.",
  );
  expect(calls("POST")).toHaveLength(0);
});

it("una regex non compilabile è rifiutata prima dell'invio", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "iban_it", displayName: "IBAN", pattern: "([" });
  fireEvent.click(screen.getByRole("button", { name: "Crea pattern" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/non è valida/);
  expect(calls("POST")).toHaveLength(0);
});

it("crea un pattern valido e chiude il dialog", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "iban_it", displayName: "IBAN", pattern: "IT\\d", flags: "gu" });
  fireEvent.click(screen.getByRole("button", { name: "Crea pattern" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Pattern creato."));
  expect(JSON.parse(String(calls("POST")[0]?.[1].body))).toEqual({
    name: "iban_it",
    displayName: "IBAN",
    pattern: "IT\\d",
    patternFlags: "gu",
    replacement: "[REDACTED]",
    isEnabled: true,
  });
  expect(screen.queryByRole("button", { name: "Crea pattern" })).toBeNull();
});

it("un nome duplicato mostra il messaggio del server nel dialog", async () => {
  renderPanel({
    createReply: {
      status: 409,
      body: { error: "A pattern with this name already exists" },
    },
  });
  await openCreate();
  await fillCreate({ name: "iban_it", displayName: "IBAN", pattern: "IT\\d" });
  fireEvent.click(screen.getByRole("button", { name: "Crea pattern" }));

  expect(await screen.findByText("A pattern with this name already exists")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Crea pattern" })).toBeInTheDocument();
});

it("su un built-in solo etichetta e stato vengono inviati", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Modifica Email" }));

  expect(screen.getByLabelText("Espressione regolare")).toBeDisabled();
  expect(screen.getByLabelText("Flag")).toBeDisabled();
  expect(screen.getByLabelText("Sostituzione")).toBeDisabled();
  expect(
    screen.getByText("Nei pattern inclusi si possono cambiare solo etichetta e stato."),
  ).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Etichetta"), { target: { value: "Email aziendale" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Pattern salvato."));
  expect(JSON.parse(String(calls("PUT")[0]?.[1].body))).toEqual({
    displayName: "Email aziendale",
    isEnabled: true,
  });
});

it("un built-in non offre l'eliminazione, un custom sì", async () => {
  renderPanel();
  expect(await screen.findByRole("button", { name: "Elimina IBAN italiano" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Elimina Email" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Elimina IBAN italiano" }));
  expect(await screen.findByText("Eliminare il pattern?")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Elimina" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Pattern eliminato."));
  expect(calls("DELETE")[0]?.[0]).toContain("/system/dlp/patterns/c1");
});

it("l'anteprima maschera il testo localmente senza inviare nulla", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "a_finder", displayName: "A", pattern: "a", flags: "g" });
  fireEvent.change(screen.getByLabelText("Testo di prova (non viene inviato al server)"), {
    target: { value: "banana" },
  });
  fireEvent.change(screen.getByLabelText("Sostituzione"), { target: { value: "X" } });

  expect(await screen.findByText("3 corrispondenze")).toBeInTheDocument();
  expect(screen.getByText("bXnXnX")).toBeInTheDocument();
  expect(calls("POST")).toHaveLength(0);
});

it("una lista illeggibile lo dice e le righe malformate sono contate", async () => {
  renderPanel({ patterns: {} });
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali pattern esistono.",
    ),
  ).toBeInTheDocument();

  renderPanel({ patterns: { patterns: [CUSTOM, { id: "x" }] } });
  expect(await screen.findByText("IBAN italiano")).toBeInTheDocument();
  expect(await screen.findByText("Voci non leggibili omesse: 1.")).toBeInTheDocument();
});

it("modifica un custom inviando solo i campi cambiati", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Modifica IBAN italiano" }));

  expect(screen.getByLabelText("Espressione regolare")).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Espressione regolare"), {
    target: { value: "IT\\d{2}" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Pattern salvato."));
  expect(JSON.parse(String(calls("PUT")[0]?.[1].body))).toEqual({
    displayName: "IBAN italiano",
    pattern: "IT\\d{2}",
    isEnabled: true,
  });
});

it("senza il flag globale non c'è anteprima e il salvataggio è rifiutato", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "a_finder", displayName: "A", pattern: "a", flags: "u" });
  fireEvent.change(screen.getByLabelText("Testo di prova (non viene inviato al server)"), {
    target: { value: "banana" },
  });

  expect(screen.queryByText(/corrispondenz/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Crea pattern" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "I flag possono contenere solo lettere e devono includere g.",
  );
  expect(calls("POST")).toHaveLength(0);
});

it("l'anteprima con un'emoji non va in loop sulle corrispondenze vuote", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "digits", displayName: "Cifre", pattern: "\\d*", flags: "gu" });
  fireEvent.change(screen.getByLabelText("Testo di prova (non viene inviato al server)"), {
    target: { value: "😀abc" },
  });

  const line = await screen.findByText(/\d+ corrispondenze/);
  const count = Number(/(\d+)/.exec(line.textContent ?? "")?.[1] ?? "0");
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(100);
});

it("l'anteprima non fa alcuna chiamata di scrittura", async () => {
  renderPanel();
  await openCreate();
  await fillCreate({ name: "a_finder", displayName: "A", pattern: "a", flags: "gu" });
  fireEvent.change(screen.getByLabelText("Testo di prova (non viene inviato al server)"), {
    target: { value: "banana" },
  });

  expect(await screen.findByText(/corrispondenz/)).toBeInTheDocument();
  expect(calls("POST")).toHaveLength(0);
  expect(calls("PUT")).toHaveLength(0);
  expect(calls("DELETE")).toHaveLength(0);
});

it("un 400 del toggle mostra il messaggio del server", async () => {
  renderPanel({
    updateReply: () => ({ status: 400, body: { error: "Cannot modify built-in pattern regex" } }),
  });
  fireEvent.click(
    await screen.findByRole("switch", { name: "Abilita o disabilita IBAN italiano" }),
  );

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith("Cannot modify built-in pattern regex"),
  );
});

it("un 404 del toggle rilegge la lista", async () => {
  const counters = renderPanel({
    updateReply: () => ({ status: 404, body: { error: "DLP pattern not found" } }),
  });
  fireEvent.click(
    await screen.findByRole("switch", { name: "Abilita o disabilita IBAN italiano" }),
  );

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Il server non ha trovato il pattern: potrebbe non essere modificabile da questa organizzazione. Ho riletto la lista.",
    ),
  );
  expect(counters.reads()).toBeGreaterThanOrEqual(2);
});

it("un 2xx illeggibile del toggle è sconosciuto e rilegge", async () => {
  const counters = renderPanel({ updateReply: () => ({ status: 200, body: {} }) });
  fireEvent.click(
    await screen.findByRole("switch", { name: "Abilita o disabilita IBAN italiano" }),
  );

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la scrittura è andata a buon fine: ho riletto la lista.",
    ),
  );
  expect(counters.reads()).toBeGreaterThanOrEqual(2);
});

it("un 5xx in creazione è sconosciuto e chiude il dialog", async () => {
  renderPanel({ createReply: { status: 502, body: { error: "Bad Gateway" } } });
  await openCreate();
  await fillCreate({ name: "iban_it", displayName: "IBAN", pattern: "IT\\d" });
  fireEvent.click(screen.getByRole("button", { name: "Crea pattern" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Non so se la scrittura è andata a buon fine: ho riletto la lista.",
    ),
  );
  expect(screen.queryByRole("button", { name: "Crea pattern" })).toBeNull();
});

it("una lista vuota dice che non ci sono pattern", async () => {
  renderPanel({ patterns: { patterns: [] } });
  expect(await screen.findByText("Nessun pattern configurato.")).toBeInTheDocument();
});

it("tutte le righe illeggibili offrono Riprova", async () => {
  renderPanel({ patterns: { patterns: [null] } });
  expect(
    await screen.findByText("Il server ha elencato 1 pattern, ma nessuno è leggibile."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("un errore 400 in eliminazione mostra il messaggio del server", async () => {
  renderPanel({
    deleteReply: { status: 400, body: { error: "Cannot delete a built-in pattern" } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Elimina IBAN italiano" }));
  fireEvent.click(await screen.findByRole("button", { name: "Elimina" }));

  await waitFor(() => expect(toastError).toHaveBeenCalledWith("Cannot delete a built-in pattern"));
});
