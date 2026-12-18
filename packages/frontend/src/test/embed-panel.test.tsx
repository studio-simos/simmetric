// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { EmbedPanel } from "@/components/settings/embed-panel";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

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

const WIDGET = {
  id: "w1",
  name: "Supporto",
  isActive: true,
  position: "bottom-right",
  primaryColor: "#123456",
  logoUrl: null,
  botName: "Simmetric",
  deletedAt: null,
};

const SECOND = {
  id: "w2",
  name: "Vendite",
  isActive: false,
  position: "bottom-left",
  primaryColor: null,
  logoUrl: "https://cdn.example/logo.png",
  botName: null,
  deletedAt: null,
};

interface Fixture {
  permissions?: string[];
  widgets?: unknown;
  widgetsStatus?: number;
  settings?: unknown;
}

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["admin:settings"] }),
      );
    }
    if (target.includes("/system/settings")) {
      return Promise.resolve(json(fixture.settings ?? []));
    }
    if (target.endsWith("/widgets")) {
      return Promise.resolve(
        json(fixture.widgets ?? [WIDGET, SECOND], fixture.widgetsStatus ?? 200),
      );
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
  render(<EmbedPanel />, { wrapper });
  return client;
}

function widgetCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/widgets"));
}

function settingsCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings"));
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});

it("senza permesso dice quale serve e non legge i widget", async () => {
  renderPanel({ permissions: [] });
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(widgetCalls()).toHaveLength(0);
  expect(settingsCalls()).toHaveLength(0);
});

it("elenca i widget e segnala quelli inattivi", async () => {
  renderPanel();
  expect(await screen.findByRole("option", { name: "Supporto" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Vendite (Inattivo)" })).toBeInTheDocument();
});

it("genera lo snippet iframe del widget scelto", async () => {
  renderPanel();
  const select = await screen.findByLabelText("Widget");
  fireEvent.change(select, { target: { value: "w1" } });

  const snippet = await screen.findByTestId("embed-snippet");
  expect(snippet.textContent).toContain("/widget/w1?primaryColor=%23123456");
  expect(snippet.textContent).toContain('title="Supporto"');
});

it("lo stile script usa la posizione e il branding del widget", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w2" } });
  fireEvent.click(screen.getByLabelText("Script"));

  const snippet = await screen.findByTestId("embed-snippet");
  expect(snippet.textContent).toContain('data-widget-id="w2"');
  expect(snippet.textContent).toContain('data-position="bottom-left"');
  expect(snippet.textContent).toContain('data-logo-url="https://cdn.example/logo.png"');
  expect(snippet.textContent).not.toContain("<iframe");
  // G-271-8: the script container carries the canonical fixed overlay style.
  expect(snippet.textContent).toContain("position: fixed; bottom: 0; left: 0;");
  expect(snippet.textContent).toContain("pointer-events: none");
});

it("il colore globale è solo un ripiego per l'iframe", async () => {
  renderPanel({ settings: [{ key: "BRANDING_PRIMARY_COLOR", value: "#973C00" }] });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w2" } });

  const snippet = await screen.findByTestId("embed-snippet");
  expect(snippet.textContent).toContain("?primaryColor=%23973C00");
});

it("senza alcun colore non inventa un parametro", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w2" } });

  const snippet = await screen.findByTestId("embed-snippet");
  expect(snippet.textContent).not.toContain("primaryColor");
});

it("il nome dell'app viene dalle impostazioni e non è inventato", async () => {
  renderPanel({ settings: [{ key: "BRANDING_APP_NAME", value: "Studio Rossi" }] });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });

  const snippet = await screen.findByTestId("embed-snippet");
  expect(snippet.textContent).toContain("<!-- Studio Rossi widget embed: Supporto -->");
});

it("esporta i valori che romperebbero l'HTML", async () => {
  renderPanel({ widgets: [{ ...WIDGET, name: 'X" --> <b>' }] });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });

  const snippet = await screen.findByTestId("embed-snippet");
  expect(snippet.textContent).not.toContain('X" --> <b>');
  expect(snippet.textContent).toContain("&lt;b&gt;");
});

it("il cambio di snippet spegne l'avviso di copia", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });
  await screen.findByTestId("embed-snippet");
  fireEvent.click(screen.getByRole("button", { name: "Copia" }));
  await screen.findByText("Copiato.");

  fireEvent.click(screen.getByLabelText("Script"));

  await waitFor(() => expect(screen.queryByText("Copiato.")).toBeNull());
});

it("la copia riuscita lo dice", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });
  const snippet = await screen.findByTestId("embed-snippet");
  fireEvent.click(screen.getByRole("button", { name: "Copia" }));

  expect(writeText).toHaveBeenCalledWith(snippet.textContent);
  expect(await screen.findByText("Copiato.")).toBeInTheDocument();
});

it("una copia rifiutata non diventa un successo", async () => {
  writeText.mockRejectedValue(new Error("denied"));
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });
  await screen.findByTestId("embed-snippet");
  fireEvent.click(screen.getByRole("button", { name: "Copia" }));

  expect(
    await screen.findByText("Non è stato possibile copiare: seleziona il codice e copialo a mano."),
  ).toBeInTheDocument();
  expect(screen.queryByText("Copiato.")).toBeNull();
});

it("un errore del server offre Riprova e la richiesta riparte", async () => {
  renderPanel({ widgetsStatus: 500, widgets: { error: "boom" } });
  expect(
    await screen.findByText("Non è stato possibile leggere l'elenco dei widget."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

  await waitFor(() => expect(widgetCalls().length).toBeGreaterThanOrEqual(2));
});

it("una risposta illeggibile non è una lista vuota", async () => {
  renderPanel({ widgets: { widgets: [] } });
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali widget esistono.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Widget")).toBeNull();
});

it("una lista vuota non è un errore", async () => {
  renderPanel({ widgets: [] });
  expect(
    await screen.findByText(
      "Non c'è alcun widget da incorporare: creane uno prima di generare lo snippet.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Widget")).toBeNull();
});

it("una risposta tutta malformata non è una lista vuota", async () => {
  renderPanel({ widgets: [{ id: "rotto" }] });
  expect(
    await screen.findByText(
      "Il server ha restituito 1 widget, ma non è leggibile: servono id, nome, stato e posizione.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(
      "Non c'è alcun widget da incorporare: creane uno prima di generare lo snippet.",
    ),
  ).toBeNull();
});

it("senza clipboard la copia non diventa un successo", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });
  await screen.findByTestId("embed-snippet");
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });

  fireEvent.click(screen.getByRole("button", { name: "Copia" }));

  expect(
    await screen.findByText("Non è stato possibile copiare: seleziona il codice e copialo a mano."),
  ).toBeInTheDocument();
  expect(screen.queryByText("Copiato.")).toBeNull();
});

it("se il widget scelto sparisce la selezione non torna da sola", async () => {
  const client = renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });
  await screen.findByTestId("embed-snippet");

  respond({ widgets: [SECOND] });
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.widgets.list });
  });
  await waitFor(() => expect(screen.queryByTestId("embed-snippet")).toBeNull());

  respond({ widgets: [WIDGET, SECOND] });
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.widgets.list });
  });

  await waitFor(() => expect(screen.getByRole("option", { name: "Supporto" })).toBeInTheDocument());
  expect(screen.queryByTestId("embed-snippet")).toBeNull();
  expect((screen.getByLabelText("Widget") as HTMLSelectElement).value).toBe("");
});

it("conta le righe malformate e nasconde quelle cancellate", async () => {
  renderPanel({
    widgets: [WIDGET, { id: "rotto" }, { ...SECOND, deletedAt: "2026-10-01T00:00:00Z" }],
  });
  expect(
    await screen.findByText("1 widget non è leggibile ed è stato omesso."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /Vendite/ })).toBeNull();
});

it("l'anteprima iframe c'è solo nello stile iframe", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: "w1" } });
  expect(await screen.findByTitle("Anteprima di Supporto")).toBeInTheDocument();

  fireEvent.click(screen.getByLabelText("Script"));
  expect(screen.queryByTitle("Anteprima di Supporto")).toBeNull();
});
