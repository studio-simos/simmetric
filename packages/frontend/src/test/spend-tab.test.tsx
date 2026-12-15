// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatSpendAmount } from "@simmetric-chat/shared/utils/formatSpend";

import "@/i18n";
import { SpendTab } from "@/components/analytics/spend-tab";
import { formatTokens } from "@/lib/analytics-format";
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

const zeroBuckets = {
  unpriced: 0,
  nullCurrency: 0,
  orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
};

const payload = (overrides: Record<string, unknown> = {}) => ({
  days: 30,
  currencies: [],
  buckets: zeroBuckets,
  defaultOrg: null,
  ...overrides,
});

const emptyPayload = payload();

const usdBlock = {
  currency: "USD",
  original: 12.34,
  billed: 14.5,
  principals: [
    { type: "user", id: "u1", name: "Ada", runs: 4, tokens: 1200, original: 3.2, billed: null },
    {
      type: "unattributed",
      id: "",
      name: null,
      runs: 1,
      tokens: 50,
      original: 0.5,
      billed: 0.6,
    },
    { type: "widget", id: "w1", name: "Bot", runs: 2, tokens: 2000, original: 5, billed: 6 },
    {
      type: "connector",
      id: "c1",
      name: "Mail",
      runs: 3,
      tokens: 3000,
      original: 3.64,
      billed: 7.9,
    },
  ],
};

const eurBlock = {
  currency: "EUR",
  original: 8,
  billed: null,
  principals: [],
};

function stubFetch(body: unknown = emptyPayload, options: { error?: boolean } = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/system/analytics/spend")) {
      return Promise.resolve(options.error ? serverError() : ok(body));
    }
    return Promise.resolve(ok({}));
  });
}

const amountText = (value: number, currency: string) => {
  const formatted = formatSpendAmount(value, currency, { locale: "it" });
  if (formatted === null) throw new Error("unexpected null amount");
  return formatted.replace(/\s+/g, " ");
};

const callsTo = (path: string) =>
  fetchMock.mock.calls.filter(([input]) => String(input).includes(path));

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <SpendTab />,
  });
  const widgetEditRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/widgets/$widgetId/edit",
    component: () => <p>widget edit</p>,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => <p>settings section</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, widgetEditRoute, settingsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe("SpendTab", () => {
  it("renders one card per currency in response order with formatted totals and no cross-currency total", async () => {
    stubFetch(payload({ currencies: [usdBlock, eurBlock] }));
    renderTab();

    const titles = await screen.findAllByText(/Spese in /);
    expect(titles.map((node) => node.textContent)).toEqual(["Spese in USD", "Spese in EUR"]);

    expect(
      screen.getByText(amountText(12.34, "USD")),
    ).toBeInTheDocument();
    expect(
      screen.getByText(amountText(14.5, "USD")),
    ).toBeInTheDocument();
    expect(
      screen.getByText(amountText(8, "EUR")),
    ).toBeInTheDocument();
    // The EUR block's billed total is null: the translated unavailable label.
    const eurCard = titles[1]!.closest("div.rounded-xl");
    expect(eurCard).not.toBeNull();
    expect(within(eurCard as HTMLElement).getByText("N/D")).toBeInTheDocument();

    // Never a grand total across currencies.
    expect(
      screen.queryByText(amountText(20.34, "USD")),
    ).toBeNull();
    expect(screen.queryByText(/^Totale$/)).toBeNull();
  });

  it("renders principal rows in fixed order with six columns and formatted values", async () => {
    stubFetch(payload({ currencies: [usdBlock] }));
    renderTab();

    const table = await screen.findByRole("table", { name: "Spese in USD" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    expect(headers).toEqual([
      "Soggetto",
      "Esecuzioni",
      "Token",
      "Importo originale",
      "Importo fatturato",
      "Valuta",
    ]);

    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText("Widget")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Connettore")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("Utente")).toBeInTheDocument();
    expect(within(rows[3]!).getByText("Non attribuito")).toBeInTheDocument();

    // Widget row: runs/tokens via formatTokens, amounts via formatSpendAmount.
    expect(within(rows[0]!).getByText(formatTokens(2, "it"))).toBeInTheDocument();
    expect(within(rows[0]!).getByText(formatTokens(2000, "it"))).toBeInTheDocument();
    expect(
      within(rows[0]!).getByText(amountText(5, "USD")),
    ).toBeInTheDocument();
    expect(within(rows[0]!).getByText("USD")).toBeInTheDocument();

    // User row: null billed resolves to common.notAvailable, never 0.
    expect(
      within(rows[2]!).getByText(amountText(3.2, "USD")),
    ).toBeInTheDocument();
    expect(within(rows[2]!).getByText("N/D")).toBeInTheDocument();
    expect(within(rows[2]!).queryByText(amountText(0, "USD"))).toBeNull();
  });

  it("links widget, connector and user rows and leaves unattributed plain", async () => {
    stubFetch(payload({ currencies: [usdBlock] }));
    renderTab();

    const widgetLink = await screen.findByRole("link", { name: "Apri widget Bot" });
    expect(widgetLink).toHaveAttribute("href", "/widgets/w1/edit");
    const connectorLink = screen.getByRole("link", {
      name: "Apri le impostazioni dei connettori per Mail",
    });
    expect(connectorLink).toHaveAttribute("href", "/settings/connettori");
    const userLink = screen.getByRole("link", {
      name: "Apri le impostazioni utente per Ada",
    });
    expect(userLink).toHaveAttribute("href", "/settings/utenti");

    for (const link of [widgetLink, connectorLink, userLink]) {
      expect(link.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    }

    const table = screen.getByRole("table", { name: "Spese in USD" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[3]!).queryByRole("link")).toBeNull();
  });

  it("shows the loading skeletons with aria-busy and keeps the period filter mounted", async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderTab();

    const loading = await screen.findByLabelText("Caricamento…");
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("radiogroup", { name: "Periodo" })).toBeInTheDocument();

    const skeletons = loading.querySelectorAll(".animate-pulse");
    expect(skeletons.length).toBeGreaterThan(0);
    for (const skeleton of skeletons) {
      expect(skeleton).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("shows the HTTP error card with a retry button", async () => {
    stubFetch(emptyPayload, { error: true });
    renderTab();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Impossibile caricare le spese.");
    expect(screen.getByRole("button", { name: "Ricarica dati spesa" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Periodo" })).toBeInTheDocument();
  });

  it("shows the unreadable payload error instead of the empty state", async () => {
    stubFetch({ nope: true });
    renderTab();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("I dati di spesa restituiti non sono leggibili.");
    expect(screen.getByRole("button", { name: "Ricarica dati spesa" })).toBeInTheDocument();
    expect(screen.queryByText("Nessuna spesa registrata")).toBeNull();
  });

  it("shows the empty state for a zero-block zero-bucket period", async () => {
    stubFetch(emptyPayload);
    renderTab();

    expect(await screen.findByText("Nessuna spesa registrata")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Nessuna spesa di utilizzo è stata registrata per il periodo selezionato. Scegli un periodo più lungo per ampliare l'intervallo.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Periodo" })).toBeInTheDocument();
  });

  it("requests the new days value when the period changes", async () => {
    stubFetch(emptyPayload);
    renderTab();

    expect(await screen.findByText("Nessuna spesa registrata")).toBeInTheDocument();
    expect(callsTo("spend?days=30").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("radio", { name: "Ultimi 90 giorni" }));

    expect(await screen.findByText("Nessuna spesa registrata")).toBeInTheDocument();
    expect(callsTo("spend?days=90").length).toBeGreaterThan(0);
  });

  it("omits the bucket card in the empty state", async () => {
    stubFetch(emptyPayload);
    renderTab();

    expect(await screen.findByText("Nessuna spesa registrata")).toBeInTheDocument();
    expect(screen.queryByText("Righe fuori dai totali per valuta")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("renders the bucket card for a populated payload even with all-zero counters", async () => {
    stubFetch(payload({ currencies: [usdBlock], buckets: zeroBuckets }));
    renderTab();

    expect(await screen.findByText("Righe fuori dai totali per valuta")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Le righe senza prezzo, senza valuta e orfane sono conteggiate qui e non vengono mai riattribuite a un soggetto.",
      ),
    ).toBeInTheDocument();
    const bucketTable = screen.getByRole("table", { name: "Righe fuori dai totali per valuta" });
    expect(
      within(bucketTable)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Bucket", "Righe"]);
    const rows = within(bucketTable).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]!.textContent)).toEqual([
      "Righe senza prezzo",
      "Righe con prezzo senza valuta",
      "Righe senza chat",
      "Righe collegate a una chat inesistente",
      "Righe collegate a una chat eliminata",
    ]);
    for (const row of rows) {
      expect(within(row).getAllByRole("cell")[1]).toHaveTextContent("0");
    }
    expect(within(bucketTable).queryByRole("link")).toBeNull();
  });

  it("renders bucket rows in fixed order and only the supplied soft-deleted message and default-org rows", async () => {
    stubFetch(
      payload({
        currencies: [],
        buckets: {
          unpriced: 1,
          nullCurrency: 2,
          orphans: { chatless: 3, danglingChat: 4, softDeletedChat: 5, softDeletedMessage: 6 },
        },
        defaultOrg: { bucket: "default-org", rows: 7 },
      }),
    );
    renderTab();

    expect(
      await screen.findByText(
        "Nessuna spesa con prezzo in una valuta per il periodo selezionato. Le righe fuori dai totali per valuta sono conteggiate qui sotto.",
      ),
    ).toBeInTheDocument();
    const bucketTable = screen.getByRole("table", { name: "Righe fuori dai totali per valuta" });
    const rows = within(bucketTable).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(7);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]!.textContent)).toEqual([
      "Righe senza prezzo",
      "Righe con prezzo senza valuta",
      "Righe senza chat",
      "Righe collegate a una chat inesistente",
      "Righe collegate a una chat eliminata",
      "Righe collegate a un messaggio eliminato",
      "Righe dell'organizzazione predefinita (non riattribuite)",
    ]);
    expect(rows.map((row) => within(row).getAllByRole("cell")[1]!.textContent)).toEqual([
      formatTokens(1, "it"),
      formatTokens(2, "it"),
      formatTokens(3, "it"),
      formatTokens(4, "it"),
      formatTokens(5, "it"),
      formatTokens(6, "it"),
      formatTokens(7, "it"),
    ]);
    expect(within(bucketTable).queryByRole("link")).toBeNull();
  });

  it("switching period shows skeletons without stale data until the new answer arrives", async () => {
    let resolveNext!: (value: Response) => void;
    const next = new Promise<Response>((resolve) => {
      resolveNext = resolve;
    });
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("days=90")) return next;
      if (url.includes("/system/analytics/spend")) {
        return Promise.resolve(
          ok(payload({ days: 30, currencies: [usdBlock], buckets: zeroBuckets })),
        );
      }
      return Promise.resolve(ok({}));
    });
    renderTab();

    expect(await screen.findByText("Spese in USD")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Ultimi 90 giorni" }));
    await waitFor(() => expect(callsTo("spend?days=90").length).toBeGreaterThan(0));

    // The previous period's block is gone; the loading state takes its place.
    expect(screen.queryByText("Spese in USD")).toBeNull();
    expect(screen.getByLabelText("Caricamento…")).toHaveAttribute("aria-busy", "true");

    resolveNext(ok(payload({ days: 90, currencies: [eurBlock], buckets: zeroBuckets })));
    expect(await screen.findByText("Spese in EUR")).toBeInTheDocument();
  });

  it("clicking the active period keeps the selection and requests no other range", async () => {
    stubFetch(payload({ currencies: [usdBlock], buckets: zeroBuckets }));
    renderTab();

    expect(await screen.findByText("Spese in USD")).toBeInTheDocument();
    const callsBefore = callsTo("/system/analytics/spend").length;
    fireEvent.click(screen.getByRole("radio", { name: "Ultimi 30 giorni" }));

    expect(callsTo("/system/analytics/spend").length).toBe(callsBefore);
    expect(screen.getByRole("radio", { name: "Ultimi 30 giorni" })).toHaveAttribute(
      "data-state",
      "on",
    );
  });

  it("keeps the period filter usable after an error and requests the new range", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("days=7")) {
        return Promise.resolve(
          ok(payload({ days: 7, currencies: [usdBlock], buckets: zeroBuckets })),
        );
      }
      if (url.includes("/system/analytics/spend")) return Promise.resolve(serverError());
      return Promise.resolve(ok({}));
    });
    renderTab();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Periodo" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Ultimi 7 giorni" }));

    expect(await screen.findByText("Spese in USD")).toBeInTheDocument();
    expect(callsTo("spend?days=7").length).toBeGreaterThan(0);
  });

  it("retry refetches only the spend query for the current period", async () => {
    let calls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/system/analytics/spend")) {
        calls += 1;
        return Promise.resolve(
          calls === 1
            ? serverError()
            : ok(payload({ currencies: [usdBlock], buckets: zeroBuckets })),
        );
      }
      return Promise.resolve(ok({}));
    });
    renderTab();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ricarica dati spesa" }));

    expect(await screen.findByText("Spese in USD")).toBeInTheDocument();
    expect(
      new Set(fetchMock.mock.calls.map(([input]) => String(input))),
    ).toEqual(new Set(["/api/system/analytics/spend?days=30"]));
    expect(callsTo("spend?days=30").length).toBe(2);
  });

  it("renders a currency block with totals and no principal rows", async () => {
    stubFetch(payload({ currencies: [eurBlock], buckets: zeroBuckets }));
    renderTab();

    expect(await screen.findByText("Spese in EUR")).toBeInTheDocument();
    expect(screen.getByText(amountText(8, "EUR"))).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Spese in EUR" });
    expect(within(table).getAllByRole("row")).toHaveLength(1);
  });

  it("pins accessible attributes and introduces no sortable headers or row click handlers", async () => {
    stubFetch(payload({ currencies: [usdBlock], buckets: zeroBuckets }));
    const router = renderTab();

    const table = await screen.findByRole("table", { name: "Spese in USD" });
    expect(table).toHaveAttribute("aria-labelledby", "spend-currency-USD");
    expect(document.getElementById("spend-currency-USD")).not.toBeNull();

    for (const header of within(table).getAllByRole("columnheader")) {
      expect(header).not.toHaveAttribute("aria-sort");
      expect(header.querySelector("button, a")).toBeNull();
    }

    const link = screen.getByRole("link", { name: "Apri widget Bot" });
    for (const cls of [
      "text-primary",
      "hover:underline",
      "focus-visible:outline-none",
      "focus-visible:ring-2",
      "focus-visible:ring-ring",
      "focus-visible:ring-offset-2",
      "rounded-sm",
    ]) {
      expect(link.className).toContain(cls);
    }
    const arrow = link.querySelector("svg");
    expect(arrow).toHaveAttribute("aria-hidden", "true");
    expect(arrow?.getAttribute("class") ?? "").toContain("size-3");

    // Clicking a non-link cell does not navigate anywhere.
    const rows = within(table).getAllByRole("row").slice(1);
    const unattributedRow = rows[3]!;
    expect(unattributedRow).not.toHaveAttribute("role", "button");
    fireEvent.click(within(unattributedRow).getAllByRole("cell")[0]!);
    expect(router.state.location.pathname).toBe("/");

    const bucketTable = screen.getByRole("table", { name: "Righe fuori dai totali per valuta" });
    expect(bucketTable).toHaveAttribute("aria-labelledby", "spend-buckets-title");
    expect(document.getElementById("spend-buckets-title")).not.toBeNull();
  });

  it("truncates long widget, connector and user principal names inside their cells and keeps overflow on the table wrapper", async () => {
    const longName = "n".repeat(120);
    const expected = [
      {
        type: "widget",
        id: "w-long",
        ariaLabel: `Apri widget ${longName}`,
      },
      {
        type: "connector",
        id: "c-long",
        ariaLabel: `Apri le impostazioni dei connettori per ${longName}`,
      },
      {
        type: "user",
        id: "u-long",
        ariaLabel: `Apri le impostazioni utente per ${longName}`,
      },
    ] as const;
    stubFetch(
      payload({
        currencies: [
          {
            currency: "USD",
            original: 3,
            billed: 3,
            principals: expected.map((principal) => ({
              type: principal.type,
              id: principal.id,
              name: longName,
              runs: 1,
              tokens: 1,
              original: 1,
              billed: 1,
            })),
          },
        ],
        buckets: zeroBuckets,
      }),
    );
    renderTab();

    const table = await screen.findByRole("table", { name: "Spese in USD" });
    expect(table.parentElement?.className ?? "").toContain("overflow-auto");

    for (const principal of expected) {
      const link = screen.getByRole("link", { name: principal.ariaLabel });
      const label = within(link).getByText(longName);
      expect(label).toHaveAttribute("title", longName);
      expect(label.className).toContain("truncate");

      const mutedId = screen.getByText(principal.id);
      expect(mutedId).toHaveAttribute("title", principal.id);
      expect(mutedId.className).toContain("text-xs");
      expect(mutedId.className).toContain("text-muted-foreground");

      expect(link.closest("td")).not.toBeNull();
    }
  });

  it("falls back to the id for a blank name and never links a row with an empty id", async () => {
    stubFetch(
      payload({
        currencies: [
          {
            currency: "USD",
            original: 2,
            billed: 2,
            principals: [
              { type: "widget", id: "w2", name: null, runs: 1, tokens: 1, original: 1, billed: 1 },
              { type: "user", id: "", name: "Ghost", runs: 1, tokens: 1, original: 1, billed: 1 },
            ],
          },
        ],
        buckets: zeroBuckets,
      }),
    );
    renderTab();

    const widgetLink = await screen.findByRole("link", { name: "Apri widget w2" });
    expect(within(widgetLink).getByText("w2")).toBeInTheDocument();
    expect(within(widgetLink).getByText("w2")).toHaveAttribute("title", "w2");
    expect(screen.getByText("Ghost")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Ghost/ })).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});

const SPEND_TAB_SOURCE = readFileSync(
  resolve(process.cwd(), "src/components/analytics/spend-tab.tsx"),
  "utf8",
);

function stripFullLineComments(source: string): string {
  return source
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
}

describe("spend-tab source guards", () => {
  const code = stripFullLineComments(SPEND_TAB_SOURCE);

  it("has no quoted hardcoded unavailable label and resolves null through common.notAvailable", () => {
    expect(code).not.toMatch(/["'`](?:N\/D|N\/A)["'`]/);
    expect(code).toContain('t("common.notAvailable")');
  });

  it("introduces no new animation classes and no color-only meaning", () => {
    expect(code).not.toMatch(/\banimate-/);
    expect(code).not.toMatch(/\b(?:text|bg)-(?:red|green|emerald|rose)-\d/);
    expect(code).not.toContain("dangerouslySetInnerHTML");
  });
});
