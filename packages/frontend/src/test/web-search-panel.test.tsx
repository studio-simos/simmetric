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
});
