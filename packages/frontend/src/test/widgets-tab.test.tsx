// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WidgetsTab } from "@/components/analytics/widgets-tab";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const serverError = () =>
  ({
    ok: false,
    status: 500,
    statusText: "Server Error",
    json: async () => ({ error: "boom" }),
  }) as Response;

const widgetRow = { id: "w1", name: "Bot" };

const summaryRow = { totalConversations: 3, unansweredRate: 0.2, qualityRate: 0.8 };
const emptySummary = { totalConversations: 0, unansweredRate: 0, qualityRate: 0 };

const dailyRow = {
  date: "2026-11-03",
  conversations: 3,
  unansweredCount: 1,
  qualitySum: 2,
  unansweredRate: 0.2,
  qualityRate: 0.8,
};

const topicRow = { topic: "Spedizioni", count: 2 };

interface Stubs {
  widgets?: unknown;
  summary?: unknown;
  daily?: unknown;
  topics?: unknown;
  widgetsError?: boolean;
  summaryError?: boolean;
  dailyError?: boolean;
  topicsError?: boolean;
}

function stubFetch({
  widgets = [widgetRow],
  summary = emptySummary,
  daily = [],
  topics = [],
  widgetsError = false,
  summaryError = false,
  dailyError = false,
  topicsError = false,
}: Stubs = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/widgets/analytics/widgets")) {
      return Promise.resolve(widgetsError ? serverError() : ok(widgets));
    }
    if (url.includes("/widgets/analytics/summary")) {
      return Promise.resolve(summaryError ? serverError() : ok(summary));
    }
    if (url.includes("/widgets/analytics/daily")) {
      return Promise.resolve(dailyError ? serverError() : ok(daily));
    }
    if (url.includes("/widgets/analytics/topics")) {
      return Promise.resolve(topicsError ? serverError() : ok(topics));
    }
    return Promise.resolve(ok({}));
  });
}

const callsTo = (path: string) =>
  fetchMock.mock.calls.filter(([input]) => String(input).includes(path));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfil) => {
    resolve = fulfil;
  });
  return { promise, resolve };
}

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WidgetsTab />
    </QueryClientProvider>,
  );
}

describe("WidgetsTab", () => {
  it("mostra i KPI e i grafici del periodo scelto", async () => {
    stubFetch({ summary: summaryRow, daily: [dailyRow], topics: [topicRow] });
    renderTab();

    // The KPI values live in a paragraph; the charts may also draw the same
    // numeral as an axis tick, so the selector keeps the two apart.
    expect(await screen.findByText("3", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("20%", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("80%", { selector: "p" })).toBeInTheDocument();

    // "Conversazioni" labels both the KPI and its chart.
    expect(screen.getAllByText("Conversazioni")).toHaveLength(2);
    expect(screen.getByText("Distribuzione argomenti")).toBeInTheDocument();
    expect(screen.getByText(/Tasso di non risposta · Tasso di qualità/)).toBeInTheDocument();

    // The tab opens on 7 days and on every widget, so no widgetId is sent.
    const summaryCalls = callsTo("/widgets/analytics/summary").map(([input]) => String(input));
    expect(summaryCalls.some((url) => url.includes("days=7") && !url.includes("widgetId"))).toBe(
      true,
    );

    // The period is a radiogroup filter, not a tab set with dangling panels.
    // The period filter and the widget select must not share a name.
    expect(screen.getByRole("radiogroup", { name: "Periodo" })).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Widget" })).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.queryByRole("tab")).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "Widget" }));
    expect(await screen.findByRole("option", { name: "Bot" })).toBeInTheDocument();
  });

  it("cambiare periodo rifetcha con days=30 e non lascia i numeri vecchi come attuali", async () => {
    const nextSummary = deferred<Response>();
    const nextDaily = deferred<Response>();
    const nextTopics = deferred<Response>();

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/widgets/analytics/widgets")) return Promise.resolve(ok([widgetRow]));
      if (url.includes("days=30")) {
        if (url.includes("/summary")) return nextSummary.promise;
        if (url.includes("/daily")) return nextDaily.promise;
        if (url.includes("/topics")) return nextTopics.promise;
      }
      if (url.includes("/widgets/analytics/summary")) return Promise.resolve(ok(summaryRow));
      if (url.includes("/widgets/analytics/daily")) return Promise.resolve(ok([dailyRow]));
      if (url.includes("/widgets/analytics/topics")) return Promise.resolve(ok([topicRow]));
      return Promise.resolve(ok({}));
    });

    renderTab();
    expect(await screen.findByText("3", { selector: "p" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Ultimi 30 giorni" }));

    await waitFor(() => expect(callsTo("days=30").length).toBeGreaterThanOrEqual(3));

    // The new query key has no data yet: the old period's KPI is gone and the
    // loading skeleton takes its place until the new answers arrive.
    expect(screen.queryByText("3", { selector: "p" })).toBeNull();
    expect(document.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);

    nextSummary.resolve(ok({ totalConversations: 9, unansweredRate: 0.5, qualityRate: 0.4 }));
    nextDaily.resolve(ok([{ ...dailyRow, conversations: 9 }]));
    nextTopics.resolve(ok([topicRow]));

    expect(await screen.findByText("9", { selector: "p" })).toBeInTheDocument();
  });

  it("selezionare un widget aggiunge widgetId alle richieste", async () => {
    stubFetch({ widgets: [widgetRow], summary: summaryRow, daily: [dailyRow], topics: [topicRow] });
    renderTab();
    expect(await screen.findByText("3", { selector: "p" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("combobox", { name: "Widget" }));
    fireEvent.click(await screen.findByRole("option", { name: "Bot" }));

    await waitFor(() => {
      expect(callsTo("/widgets/analytics/summary?days=7&widgetId=w1").length).toBeGreaterThan(0);
      expect(callsTo("/widgets/analytics/daily?days=7&widgetId=w1").length).toBeGreaterThan(0);
      expect(callsTo("/widgets/analytics/topics?days=7&widgetId=w1").length).toBeGreaterThan(0);
    });
  });

  it("un widget fuori visibilità mostra nessun dato, non un errore", async () => {
    stubFetch({ widgets: [], summary: emptySummary, daily: [], topics: [] });
    renderTab();

    expect(await screen.findByText("Nessun dato per il periodo selezionato.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Riprova" })).toBeNull();
  });

  it("un corpo illeggibile è un errore con retry, non nessun dato", async () => {
    stubFetch({ summary: { nope: true }, daily: [dailyRow], topics: [topicRow] });
    renderTab();

    expect(await screen.findByText("I dati restituiti non sono leggibili.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(/nessun dato/i)).toBeNull();
    // The two charts that do not read the summary still render.
    expect(screen.getByText("Distribuzione argomenti")).toBeInTheDocument();
  });

  it("un errore HTTP è distinto da un corpo illeggibile", async () => {
    stubFetch({ summaryError: true, daily: [dailyRow], topics: [topicRow] });
    renderTab();

    expect(await screen.findByText("Impossibile caricare le statistiche.")).toBeInTheDocument();
    expect(screen.queryByText("I dati restituiti non sono leggibili.")).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un elenco widget illeggibile è un errore accanto al selettore, non nessun widget", async () => {
    stubFetch({
      widgets: { nope: true },
      summary: summaryRow,
      daily: [dailyRow],
      topics: [topicRow],
    });
    renderTab();

    // The dashboard keeps working from its own reads...
    expect(await screen.findByText("3", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Distribuzione argomenti")).toBeInTheDocument();
    // ...while the picker reports the unreadable body and offers a retry.
    expect(screen.getByText("I dati restituiti non sono leggibili.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    // A failed read is not an empty one: the picker still renders.
    expect(screen.getByRole("combobox", { name: "Widget" })).toBeInTheDocument();
    expect(screen.queryByText(/nessun dato/i)).toBeNull();
  });

  it("un errore HTTP nell'elenco widget è distinto dal corpo illeggibile", async () => {
    stubFetch({ widgetsError: true, summary: summaryRow, daily: [dailyRow], topics: [topicRow] });
    renderTab();

    expect(await screen.findByText("Impossibile caricare le statistiche.")).toBeInTheDocument();
    expect(screen.queryByText("I dati restituiti non sono leggibili.")).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un daily illeggibile rende i due grafici derivati errori con retry", async () => {
    stubFetch({ summary: summaryRow, daily: { nope: true }, topics: [topicRow] });
    renderTab();

    expect(await screen.findAllByText("I dati restituiti non sono leggibili.")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Riprova" })).toHaveLength(2);
    // The topic chart reads another endpoint and stays ready.
    expect(screen.getByText("Distribuzione argomenti")).toBeInTheDocument();
  });
});
