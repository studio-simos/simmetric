// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WebSearchPanel } from "@/components/settings/web-search-panel";
import { setToken } from "@/lib/auth-token";
import { INTERNAL_SEARXNG_TEMPLATE } from "@/lib/web-search";

const LEGACY_BRIDGE_ADDRESS = ["10", "0", "3", "3"].join(".");

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Overrides {
  permissions?: string[];
  entries?: { key: string; value: string; readOnly?: boolean; envOverridden?: boolean }[];
  putReply?: { updated: string[]; rejected: string[] };
  testReply?: { status?: number; body: unknown };
  testGate?: Promise<void>;
}

function stubFetch(overrides: Overrides = {}) {
  const entries = overrides.entries ?? [
    { key: "web_search_provider", value: "searxng", readOnly: false, envOverridden: false },
    { key: "searxng_url", value: "", readOnly: false, envOverridden: false },
  ];

  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
          id: "u1",
          username: "anna",
          email: "a@b.it",
          firstName: "Anna",
          lastName: "Rossi",
          avatar: null,
          customInstructions: null,
          textSize: null,
          mustChangePassword: false,
          hasOnboarded: true,
          roles: [],
          permissions: overrides.permissions ?? ["admin:settings"],
        }),
      );
    }
    if (url.includes("/system/settings/web-search-test") && method === "POST") {
      const reply = overrides.testReply ?? { body: { ok: true, code: "ok", status: 200 } };
      const respond = () => json(reply.body, reply.status ?? 200);
      return overrides.testGate === undefined
        ? Promise.resolve(respond())
        : overrides.testGate.then(respond);
    }
    if (url.includes("/system/settings") && method === "GET") {
      return Promise.resolve(json(entries));
    }
    if (url.includes("/system/settings") && method === "PUT") {
      const reply = overrides.putReply ?? { updated: ["web_search_provider"], rejected: [] };
      return Promise.resolve(json(reply));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<WebSearchPanel />, { wrapper });
}

function puts() {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  );
}

function writes() {
  return fetchMock.mock.calls.filter(([, init]) => {
    const method = (init as RequestInit | undefined)?.method;
    return method === "PUT" || method === "POST";
  });
}

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function testPosts() {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).includes("/system/settings/web-search-test") &&
      (init as RequestInit | undefined)?.method === "POST",
  );
}

const itCopy = JSON.parse(readSource("../i18n/locales/it.json")) as Record<string, string>;

function copyPattern(key: string, params: Record<string, string>): RegExp {
  const template = itCopy[key];
  if (template === undefined) throw new Error(`missing Italian copy for ${key}`);
  const parts = template.split(/\{\{(\w+)\}\}/);
  return new RegExp(
    `^${parts
      .map((part, index) =>
        index % 2 === 0
          ? part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          : (params[part] ?? "\\d+"),
      )
      .join("")}$`,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("WebSearchPanel", () => {
  it("senza admin:settings la sezione è riservata e non parte alcuna richiesta", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);
  });

  it("dice che la ricerca può restare spenta per una decisione presa fuori da qui", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByText(/ALLOW_WEB_SEARCH/i)).toBeInTheDocument();
  });

  it("con Tavily non mostra l'indirizzo di SearXNG", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "tavily" },
        { key: "searxng_url", value: "http://x:8080" },
      ],
    });
    renderPanel();

    expect(await screen.findByRole("combobox")).toHaveTextContent("Tavily");
    expect(screen.queryByLabelText("Indirizzo SearXNG")).toBeNull();
  });

  it("scegliere SearXNG fa comparire l'indirizzo, che può restare vuoto e lo spiega", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "tavily" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "SearXNG" }));

    expect(await screen.findByLabelText("Indirizzo SearXNG")).toHaveValue("");
    expect(screen.getByText(/vuoto significa/i)).toBeInTheDocument();
  });

  it("un provider che questa build non conosce resta visibile come tale", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "google" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    expect(await screen.findByText(/non riconosciuto/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveTextContent(/google/i);
  });

  it("un provider sconosciuto si può correggere in SearXNG e la correzione viene salvata", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "google" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: "SearXNG" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "web_search_provider", value: "searxng" }],
    });
  });

  it("salvare manda solo le chiavi cambiate", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "searxng" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    const url = await screen.findByLabelText("Indirizzo SearXNG");
    fireEvent.change(url, { target: { value: "http://searx:8888" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "searxng_url", value: "http://searx:8888" }],
    });
  });

  it("con il provider al default, aprire e salvare senza toccare nulla non scrive niente", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Salva" }));

    expect(await screen.findByText(/nulla da salvare/i)).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });

  it("una scrittura che non ha scritto nulla non è un salvataggio", async () => {
    stubFetch({ putReply: { updated: [], rejected: [] } });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Indirizzo SearXNG"), {
      target: { value: "http://searx:8888" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha scritto/i);
  });

  it("una chiave in sola lettura si mostra disabilitata prima di far digitare", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "searxng" },
        { key: "searxng_url", value: "http://x:8080", readOnly: true },
      ],
    });
    renderPanel();

    expect(await screen.findByLabelText("Indirizzo SearXNG")).toBeDisabled();
    expect(screen.getAllByText(/sola lettura/i).length).toBeGreaterThan(0);
  });

  it("un rifiuto del server si legge come tale", async () => {
    stubFetch({ putReply: { updated: [], rejected: ["searxng_url"] } });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Indirizzo SearXNG"), {
      target: { value: "http://searx:8888" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("il preset compila la bozza con l'indirizzo interno e non salva nulla", async () => {
    stubFetch();
    renderPanel();

    const url = await screen.findByLabelText("Indirizzo SearXNG");
    const preset = screen.getByRole("button", { name: "SearXNG (interno)" });
    expect(preset).toHaveAttribute("aria-describedby", "searxng-preset-hint");
    expect(document.getElementById("searxng-preset-hint")).toHaveTextContent(
      "Compila l'indirizzo con il contenitore SearXNG interno (http://searxng:8080)",
    );

    fireEvent.click(preset);

    expect(url).toHaveValue("http://searxng:8080");
    expect(writes()).toHaveLength(0);
  });

  it("l'anteprima del template compare solo per l'indirizzo interno", async () => {
    stubFetch();
    renderPanel();

    const url = await screen.findByLabelText("Indirizzo SearXNG");
    expect(screen.queryByText(INTERNAL_SEARXNG_TEMPLATE)).toBeNull();

    fireEvent.change(url, { target: { value: "http://searxng:8080/" } });
    expect(screen.getByText(INTERNAL_SEARXNG_TEMPLATE)).toBeInTheDocument();
    expect(screen.getByText("Template della richiesta")).toBeInTheDocument();

    fireEvent.change(url, { target: { value: "http://searx:8888" } });
    expect(screen.queryByText(INTERNAL_SEARXNG_TEMPLATE)).toBeNull();
  });

  it("il preset è disabilitato quando il provider è in sola lettura", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "searxng", readOnly: true },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    expect(await screen.findByRole("button", { name: "SearXNG (interno)" })).toBeDisabled();
  });

  it("il preset è disabilitato quando l'URL è in sola lettura", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "searxng" },
        { key: "searxng_url", value: "", readOnly: true },
      ],
    });
    renderPanel();

    expect(await screen.findByRole("button", { name: "SearXNG (interno)" })).toBeDisabled();
  });

  it("dopo il preset, Salva scrive solo la chiave searxng_url", async () => {
    stubFetch({ putReply: { updated: ["searxng_url"], rejected: [] } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "SearXNG (interno)" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "searxng_url", value: "http://searxng:8080" }],
    });
  });

  it("il link alla documentazione apre docs/SEARXNG.md in una nuova scheda", async () => {
    stubFetch();
    renderPanel();

    const link = await screen.findByRole("link", { name: "Documentazione SearXNG" });
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/studio-simos/simmetric/blob/main/docs/SEARXNG.md",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("sorgenti e cataloghi non contengono l'indirizzo bridge legacy", () => {
    const contents = [
      readSource("../lib/web-search.ts"),
      readSource("../components/settings/web-search-panel.tsx"),
      ...["en", "it", "de", "es", "fr", "pt", "ru", "zh"].map((locale) =>
        readSource(`../i18n/locales/${locale}.json`),
      ),
    ];
    for (const content of contents) {
      expect(content).not.toContain(LEGACY_BRIDGE_ADDRESS);
    }
  });

  it("il bottone di test non compare con Tavily", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "tavily" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    expect(await screen.findByRole("combobox")).toHaveTextContent("Tavily");
    expect(screen.queryByRole("button", { name: "Test ricerca web" })).toBeNull();
  });

  it("il bottone di test non compare con un provider sconosciuto", async () => {
    stubFetch({
      entries: [
        { key: "web_search_provider", value: "google" },
        { key: "searxng_url", value: "" },
      ],
    });
    renderPanel();

    expect(await screen.findByText(/non riconosciuto/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test ricerca web" })).toBeNull();
  });

  it("prima del primo test non compare alcuna riga di esito", async () => {
    stubFetch();
    renderPanel();

    await screen.findByLabelText("Indirizzo SearXNG");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("il test invia l'URL della bozza e non salva nulla", async () => {
    stubFetch();
    renderPanel();

    const button = await screen.findByRole("button", { name: "Test ricerca web" });
    expect(button).toHaveAttribute("aria-describedby", "searxng-test-hint");
    expect(screen.getByText(itCopy["settings.webSearch.testHint"] ?? "")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Indirizzo SearXNG"), {
      target: { value: "http://searxng:8080" },
    });
    fireEvent.click(button);

    await waitFor(() => expect(testPosts()).toHaveLength(1));
    const [, init] = testPosts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ url: "http://searxng:8080" });
    expect(puts()).toHaveLength(0);
  });

  it("con il campo vuoto il test invia un corpo vuoto", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    await waitFor(() => expect(testPosts()).toHaveLength(1));
    const [, init] = testPosts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("il successo con status mostra HTTP e durata", async () => {
    stubFetch({ testReply: { body: { ok: true, code: "ok", status: 200 } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    const line = await screen.findByText(
      copyPattern("settings.webSearch.testOk", { status: "200" }),
    );
    expect(line).toHaveAttribute("role", "status");
    expect(line.className).not.toContain("text-destructive");
  });

  it("il successo senza status mostra solo la durata", async () => {
    stubFetch({ testReply: { body: { ok: true, code: "ok" } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    const line = await screen.findByText(
      copyPattern("settings.webSearch.testOkNoStatus", {}),
    );
    expect(line).toHaveAttribute("role", "status");
  });

  const failureCodes = [
    "json_disabled",
    "unauthorized",
    "not_found",
    "rate_limited",
    "timeout",
    "dns",
    "connection_refused",
    "tls",
    "invalid_url",
    "unexpected_response",
  ] as const;

  it.each(failureCodes)("il codice %s mostra il messaggio dedicato", async (code) => {
    stubFetch({ testReply: { body: { ok: false, code, status: 502 } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    const line = await screen.findByText(
      copyPattern(`settings.webSearch.testError.${code}`, {}),
    );
    expect(line).toHaveAttribute("role", "status");
    expect(line.className).toContain("text-destructive");
  });

  it("http_error con status mostra testError.http_error", async () => {
    stubFetch({ testReply: { body: { ok: false, code: "http_error", status: 503 } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    expect(
      await screen.findByText(
        copyPattern("settings.webSearch.testError.http_error", { status: "503" }),
      ),
    ).toBeInTheDocument();
  });

  it("http_error senza status ricade su testError.unknown", async () => {
    stubFetch({ testReply: { body: { ok: false, code: "http_error" } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    expect(
      await screen.findByText(copyPattern("settings.webSearch.testError.unknown", {})),
    ).toBeInTheDocument();
  });

  it("un codice fuori insieme mostra testError.unknown", async () => {
    stubFetch({ testReply: { body: { ok: false, code: "mystery" } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    expect(
      await screen.findByText(copyPattern("settings.webSearch.testError.unknown", {})),
    ).toBeInTheDocument();
  });

  it("un payload malformato mostra testFailed, non testError.*", async () => {
    stubFetch({ testReply: { body: { surprise: true } } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    expect(
      await screen.findByText(copyPattern("settings.webSearch.testFailed", {})),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Il test non è riuscito/)).toBeNull();
  });

  it.each([401, 403])("un %s dell'endpoint mostra settings.adminOnly", async (status) => {
    stubFetch({
      testReply: { status, body: { error: { code: "forbidden", message: "nope" } } },
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    expect(await screen.findByText(copyPattern("settings.adminOnly", {}))).toBeInTheDocument();
    expect(screen.queryByText(/nope/)).toBeNull();
  });

  it("il detail del server non viene mai mostrato", async () => {
    stubFetch({
      testReply: {
        body: { ok: false, code: "timeout", detail: "SENTINEL-UPSTREAM-BODY" },
      },
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    expect(
      await screen.findByText(copyPattern("settings.webSearch.testError.timeout", {})),
    ).toBeInTheDocument();
    expect(screen.queryByText(/SENTINEL-UPSTREAM-BODY/)).toBeNull();
  });

  it("l'esito si azzera al cambio di URL", async () => {
    stubFetch();
    renderPanel();

    const url = await screen.findByLabelText("Indirizzo SearXNG");
    fireEvent.click(screen.getByRole("button", { name: "Test ricerca web" }));
    await screen.findByText(copyPattern("settings.webSearch.testOk", { status: "200" }));

    fireEvent.change(url, { target: { value: "http://searx:8888" } });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("l'esito si azzera applicando il preset", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));
    await screen.findByText(copyPattern("settings.webSearch.testOk", { status: "200" }));

    fireEvent.click(screen.getByRole("button", { name: "SearXNG (interno)" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("l'esito si azzera dopo un salvataggio riuscito", async () => {
    stubFetch({ putReply: { updated: ["searxng_url"], rejected: [] } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "SearXNG (interno)" }));
    fireEvent.click(screen.getByRole("button", { name: "Test ricerca web" }));
    await screen.findByText(copyPattern("settings.webSearch.testOk", { status: "200" }));

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("durante la richiesta il bottone è disabilitato e dice Verifica in corso…", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubFetch({ testGate: gate });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Test ricerca web" }));

    const pending = await screen.findByRole("button", { name: "Verifica in corso…" });
    expect(pending).toBeDisabled();

    release();
    await screen.findByText(copyPattern("settings.webSearch.testOk", { status: "200" }));
    expect(screen.getByRole("button", { name: "Test ricerca web" })).toBeEnabled();
  });

  it("cambiare l'URL mentre il test è in corso non mostra l'esito del vecchio indirizzo", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubFetch({ testGate: gate });
    renderPanel();

    const url = await screen.findByLabelText("Indirizzo SearXNG");
    fireEvent.click(screen.getByRole("button", { name: "Test ricerca web" }));
    await screen.findByRole("button", { name: "Verifica in corso…" });

    fireEvent.change(url, { target: { value: "http://searx:8888" } });
    release();
    // Let the resolved stale request run through its promise chain.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Test ricerca web" })).toBeEnabled();
  });
});
