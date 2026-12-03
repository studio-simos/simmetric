// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { SystemTab } from "@/components/analytics/system-tab";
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

const tokenRow = {
  date: "2026-11-01",
  promptTokens: 100,
  completionTokens: 50,
  totalTokens: 150,
  count: 2,
};

const modelRow = {
  model: "gpt-4o",
  modelDisplayName: "GPT-4o",
  totalTokens: 900,
  promptTokens: 600,
  completionTokens: 300,
  count: 3,
};

const userRow = {
  userId: "u1",
  username: "anna",
  email: "anna@example.com",
  totalTokens: 1234,
  promptTokens: 1000,
  completionTokens: 234,
  count: 5,
};

interface Stubs {
  tokens?: unknown;
  models?: unknown;
  topUsers?: unknown;
  tokensError?: boolean;
  modelsError?: boolean;
  topUsersError?: boolean;
}

function stubFetch({
  tokens = [],
  models = [],
  topUsers = [],
  tokensError = false,
  modelsError = false,
  topUsersError = false,
}: Stubs = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/system/analytics/tokens")) {
      return Promise.resolve(tokensError ? serverError() : ok(tokens));
    }
    if (url.includes("/system/analytics/models")) {
      return Promise.resolve(modelsError ? serverError() : ok(models));
    }
    if (url.includes("/system/analytics/top-users")) {
      return Promise.resolve(topUsersError ? serverError() : ok(topUsers));
    }
    return Promise.resolve(ok({}));
  });
}

const callsTo = (path: string) =>
  fetchMock.mock.calls.filter(([input]) => String(input).includes(path));

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SystemTab />
    </QueryClientProvider>,
  );
}

describe("SystemTab", () => {
  it("mostra i tre grafici quando i dati arrivano", async () => {
    stubFetch({ tokens: [tokenRow], models: [modelRow], topUsers: [userRow] });
    renderTab();

    expect(await screen.findByText(/token giornalieri/i)).toBeTruthy();
    expect(screen.getByText(/ripartizione modelli/i)).toBeTruthy();
    expect(screen.getByText(/utenti più attivi/i)).toBeTruthy();
    expect(await screen.findByText("anna")).toBeTruthy();
    expect(screen.getByText("anna@example.com")).toBeTruthy();
    // The donut has no built-in legend, so the card carries the model identity.
    expect(screen.getByText("GPT-4o", { exact: false })).toBeTruthy();
  });

  it("mostra il messaggio vuoto quando tutte e tre le risposte sono vuote", async () => {
    stubFetch();
    renderTab();

    expect(await screen.findByText("Nessun dato per il periodo selezionato.")).toBeTruthy();
  });

  it("mostra un payload illeggibile come errore, non come assenza di dati", async () => {
    stubFetch({ tokens: { nope: true } });
    renderTab();

    expect(await screen.findByText("I dati restituiti non sono leggibili.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
    // Only the token card is unreadable: its own card must not say "no data".
    const title = screen.getByText(/token giornalieri/i);
    const card = title.closest("div.rounded-xl");
    expect(card).toBeInstanceOf(HTMLElement);
    if (card instanceof HTMLElement) {
      expect(within(card).queryByText(/nessun dato/i)).toBeNull();
      expect(within(card).getByText("I dati restituiti non sono leggibili.")).toBeTruthy();
    }
  });

  it("mostra un errore HTTP diversamente da un corpo illeggibile", async () => {
    stubFetch({ tokensError: true });
    renderTab();

    expect(await screen.findByText("Impossibile caricare le statistiche.")).toBeTruthy();
    expect(screen.queryByText("I dati restituiti non sono leggibili.")).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
  });

  it("il retry ricarica solo la query fallita", async () => {
    stubFetch({ tokens: { nope: true }, models: [modelRow], topUsers: [userRow] });
    renderTab();

    expect(await screen.findByText("I dati restituiti non sono leggibili.")).toBeTruthy();
    const modelCallsBefore = callsTo("/system/analytics/models").length;

    stubFetch({ tokens: [tokenRow], models: [modelRow], topUsers: [userRow] });
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    await waitFor(() =>
      expect(callsTo("/system/analytics/tokens").length).toBeGreaterThanOrEqual(2),
    );
    expect(callsTo("/system/analytics/models").length).toBe(modelCallsBefore);
  });

  it("la tabella formatta i numeri nella lingua attiva", async () => {
    // Italian CLDR starts grouping at five digits (minimumGroupingDigits=2), so
    // 12.345 distinguishes the active locale: English would render 12,345.
    stubFetch({
      tokens: [tokenRow],
      models: [modelRow],
      topUsers: [{ ...userRow, totalTokens: 12345 }],
    });
    renderTab();

    expect(await screen.findByText("12.345")).toBeTruthy();
  });
});
