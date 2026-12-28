// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { WidgetCostPanel } from "@/components/settings/widget-cost-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const USER = "9f8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const STORED = "11111111-1111-4111-8111-111111111111";
const WIDGET_ID = "22222222-2222-4222-8222-222222222222";
const SECOND_ID = "33333333-3333-4333-8333-333333333333";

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
  permissions: ["admin:settings", "widget:manage"],
};

const WIDGET = {
  id: WIDGET_ID,
  name: "Supporto",
  isActive: true,
  position: "bottom-right",
  primaryColor: null,
  logoUrl: null,
  botName: null,
  costAttributionUserId: null,
  deletedAt: null,
};

const ATTRIBUTED = {
  ...WIDGET,
  id: SECOND_ID,
  name: "Vendite",
  costAttributionUserId: STORED,
};

interface Fixture {
  permissions?: string[];
  widgets?: unknown;
  widgetsStatus?: number;
  license?: unknown;
  licenseStatus?: number;
  usersStatus?: number;
  putStatus?: number;
  putEcho?: "same" | "other";
  putUnparsable?: boolean;
}

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
          ...ADMIN,
          permissions: fixture.permissions ?? ["admin:settings", "widget:manage"],
        }),
      );
    }
    if (target.endsWith("/license/info")) {
      if (fixture.licenseStatus !== undefined && fixture.licenseStatus >= 400) {
        return Promise.resolve(json({ error: "boom" }, fixture.licenseStatus));
      }
      return Promise.resolve(
        json(fixture.license ?? { tier: "enterprise", features: { widget_enabled: true } }),
      );
    }
    if (target.includes("/widgets/owner-user-search")) {
      if (fixture.usersStatus !== undefined && fixture.usersStatus >= 400) {
        return Promise.resolve(json({ error: "no" }, fixture.usersStatus));
      }
      const q = new URL(target, "http://x").searchParams.get("q") ?? "";
      return Promise.resolve(json(q === "an" ? [{ id: USER, username: "anna" }] : []));
    }
    if (init?.method === "PUT") {
      if (fixture.putStatus !== undefined && fixture.putStatus >= 400) {
        return Promise.resolve(json({ error: "no" }, fixture.putStatus));
      }
      if (fixture.putUnparsable) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("empty body");
          },
        } as unknown as Response);
      }
      const body = JSON.parse(String(init.body)) as { costAttributionUserId: string | null };
      const echoed =
        fixture.putEcho === "other"
          ? { costAttributionUserId: STORED }
          : { costAttributionUserId: body.costAttributionUserId };
      return Promise.resolve(json({ id: WIDGET_ID, ...echoed }));
    }
    if (target.endsWith("/widgets")) {
      return Promise.resolve(
        json(fixture.widgets ?? [WIDGET, ATTRIBUTED], fixture.widgetsStatus ?? 200),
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
  render(<WidgetCostPanel />, { wrapper });
  return client;
}

function callsTo(part: string) {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes(part));
}

function listCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/widgets"));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("senza permesso non legge widget né licenza", async () => {
  renderPanel({ permissions: [] });
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(callsTo("/widgets")).toHaveLength(0);
  expect(callsTo("/license/info")).toHaveLength(0);
});

it("mostra l'attribuzione attuale senza inventare un nome", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: SECOND_ID } });

  expect(await screen.findByTestId("widget-cost-current")).toHaveTextContent("#11111111…");
  fireEvent.change(screen.getByLabelText("Widget"), { target: { value: WIDGET_ID } });
  expect(await screen.findByTestId("widget-cost-current")).toHaveTextContent(
    "Predefinita (risolta dal server)",
  );
});

it("con la licenza spenta mostra l'avviso e non offre l'editor", async () => {
  renderPanel({ license: { tier: "community", features: { widget_enabled: false } } });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  expect(
    await screen.findByText(
      "La modifica richiede la licenza Enterprise (widget_enabled): il server risponde 402. Qui vedi solo l'attribuzione attuale.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Salva" })).toBeNull();
  expect(callsTo("/widgets/owner-user-search")).toHaveLength(0);
});

it("con la licenza illeggibile non finge che sia spenta", async () => {
  renderPanel({ license: {} });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  expect(
    await screen.findByText(
      "Non so se la licenza copre la modifica (widget_enabled): lascio l'attribuzione in sola lettura.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Salva" })).toBeNull();
});

it("con la licenza in errore offre Riprova", async () => {
  renderPanel({ licenseStatus: 500 });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  expect(
    await screen.findByText("Non è stato possibile leggere lo stato della licenza."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
  await waitFor(() => expect(callsTo("/license/info").length).toBeGreaterThanOrEqual(2));
});

it("senza widget:manage la ricerca non parte, ma l'editor resta usabile", async () => {
  renderPanel({
    permissions: ["admin:settings"],
    widgets: [{ ...WIDGET, costAttributionUserId: STORED }],
  });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  expect(
    await screen.findByText("Per cercare gli utenti serve il permesso widget:manage."),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Cerca utente")).toBeNull();
  expect(callsTo("/widgets/owner-user-search")).toHaveLength(0);

  fireEvent.change(screen.getByLabelText("Utente"), { target: { value: "__default__" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  expect(await screen.findByText("Attribuzione salvata.")).toBeInTheDocument();
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(JSON.parse(String((put?.[1] as RequestInit | undefined)?.body))).toEqual({
    costAttributionUserId: null,
  });
});

it("cerca e salva solo il campo di attribuzione, dopo la conferma del server", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  fireEvent.change(await screen.findByLabelText("Cerca utente"), { target: { value: "an" } });
  await waitFor(() =>
    expect(callsTo("/widgets/owner-user-search?q=an").length).toBeGreaterThanOrEqual(1),
  );

  fireEvent.change(await screen.findByLabelText("Utente"), { target: { value: USER } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  expect(await screen.findByText("Attribuzione salvata.")).toBeInTheDocument();
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(JSON.parse(String((put?.[1] as RequestInit | undefined)?.body))).toEqual({
    costAttributionUserId: USER,
  });
  await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
});

it("la scelta non sparisce quando la ricerca cambia", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });
  fireEvent.change(await screen.findByLabelText("Cerca utente"), { target: { value: "an" } });
  fireEvent.change(await screen.findByLabelText("Utente"), { target: { value: USER } });

  fireEvent.change(screen.getByLabelText("Cerca utente"), { target: { value: "bo" } });

  await waitFor(() => expect(screen.getByRole("option", { name: "@anna" })).toBeInTheDocument());
  expect((screen.getByLabelText("Utente") as HTMLSelectElement).value).toBe(USER);
});

it("una risposta che non conferma non è un salvataggio e rilegge la lista", async () => {
  renderPanel({ putEcho: "other" });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });
  fireEvent.change(await screen.findByLabelText("Cerca utente"), { target: { value: "an" } });
  fireEvent.change(await screen.findByLabelText("Utente"), { target: { value: USER } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  expect(
    await screen.findByText(
      "Non so se il server ha salvato: rileggi la lista per vedere il valore effettivo.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText("Attribuzione salvata.")).toBeNull();
  await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
});

it("un corpo non parsabile sul 2xx è un esito sconosciuto", async () => {
  renderPanel({ putUnparsable: true });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });
  fireEvent.change(await screen.findByLabelText("Cerca utente"), { target: { value: "an" } });
  fireEvent.change(await screen.findByLabelText("Utente"), { target: { value: USER } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  expect(
    await screen.findByText(
      "Non so se il server ha salvato: rileggi la lista per vedere il valore effettivo.",
    ),
  ).toBeInTheDocument();
  await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
});

it("un 402 sul salvataggio è un avviso di licenza e rilegge il flag", async () => {
  renderPanel({ putStatus: 402 });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });
  fireEvent.change(await screen.findByLabelText("Cerca utente"), { target: { value: "an" } });
  fireEvent.change(await screen.findByLabelText("Utente"), { target: { value: USER } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  expect(
    await screen.findByText("Il server risponde che la modifica richiede la licenza Enterprise."),
  ).toBeInTheDocument();
  await waitFor(() => expect(callsTo("/license/info").length).toBeGreaterThanOrEqual(2));
});

it("un 403 sul salvataggio parla di permesso", async () => {
  renderPanel({ putStatus: 403 });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });
  fireEvent.change(await screen.findByLabelText("Cerca utente"), { target: { value: "an" } });
  fireEvent.change(await screen.findByLabelText("Utente"), { target: { value: USER } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  expect(
    await screen.findByText("Il tuo profilo non ha più il permesso di cambiare l'attribuzione."),
  ).toBeInTheDocument();
});

it("una ricerca in errore lo dice", async () => {
  renderPanel({ usersStatus: 500 });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  expect(await screen.findByText("Non è stato possibile cercare gli utenti.")).toBeInTheDocument();
});

it("una ricerca senza permesso lo dice", async () => {
  renderPanel({ usersStatus: 403 });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  expect(
    await screen.findByText("Per cercare gli utenti serve il permesso widget:manage."),
  ).toBeInTheDocument();
});

it("un utente memorizzato fuori dalla finestra resta selezionabile", async () => {
  renderPanel();
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: SECOND_ID } });

  expect(await screen.findByRole("option", { name: "#11111111…" })).toBeInTheDocument();
  expect((screen.getByLabelText("Utente") as HTMLSelectElement).value).toBe(STORED);
});

it("salva è disabilitato finché la scelta non cambia", async () => {
  renderPanel({ widgets: [{ ...WIDGET, costAttributionUserId: USER }] });
  fireEvent.change(await screen.findByLabelText("Widget"), { target: { value: WIDGET_ID } });

  const save = await screen.findByRole("button", { name: "Salva" });
  expect(save).toBeDisabled();
});

it("una lista vuota non è un errore", async () => {
  renderPanel({ widgets: [] });
  expect(
    await screen.findByText("Non c'è alcun widget: creane uno prima di attribuire le spese."),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Widget")).toBeNull();
});

it("una risposta illeggibile non è una lista vuota", async () => {
  renderPanel({ widgets: { widgets: [] } });
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali widget esistono.",
    ),
  ).toBeInTheDocument();
});

it("un errore del server offre Riprova", async () => {
  renderPanel({ widgets: { error: "boom" }, widgetsStatus: 500 });
  expect(
    await screen.findByText("Non è stato possibile leggere l'elenco dei widget."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
  await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2));
});

it("conta le righe malformate", async () => {
  renderPanel({ widgets: [WIDGET, { id: "rotto" }] });
  expect(
    await screen.findByText("1 widget non è leggibile ed è stato omesso."),
  ).toBeInTheDocument();
});
