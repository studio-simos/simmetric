// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchiveConfigPanel } from "@/components/knowledge/archive-config-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const archive = {
  id: "a1",
  name: "Manuale",
  slug: "manuale",
  description: null,
  _count: { pages: 0 },
  autoIndex: false,
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

const config = {
  agentPersona: "balanced",
  purpose: "Documentare il prodotto",
  scope: "Solo clienti",
  schemaPrompt: "Regole editoriali",
  linkingDensity: { min: 0.005, max: 0.15 },
};

const serverError = () =>
  ({
    ok: false,
    status: 500,
    statusText: "Server Error",
    json: async () => ({ error: "boom" }),
  }) as Response;

function mockApi({
  pendingConfig = false,
  configBody = config,
  failAutoIndex = false,
}: {
  pendingConfig?: boolean;
  configBody?: unknown;
  failAutoIndex?: boolean;
} = {}) {
  const pending = new Promise<Response>(() => {});
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/api/archives/a1/config")) {
      if (method === "PUT") return Promise.resolve(ok({ message: "ok" }));
      return pendingConfig ? pending : Promise.resolve(ok(configBody));
    }
    if (url.endsWith("/api/archives/a1")) {
      if (method === "PUT" && failAutoIndex) return Promise.resolve(serverError());
      return Promise.resolve(ok(archive));
    }
    return Promise.resolve(ok([]));
  });
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ArchiveConfigPanel archiveId="a1" />
    </QueryClientProvider>,
  );
  return client;
}

function putCall(path: string): [string, RequestInit] | undefined {
  return fetchMock.mock.calls.find(
    ([url, init]) =>
      String(url).endsWith(path) && (init as RequestInit | undefined)?.method === "PUT",
  ) as [string, RequestInit] | undefined;
}

describe("ArchiveConfigPanel", () => {
  it("non salva finché la configurazione non è caricata", () => {
    mockApi({ pendingConfig: true });
    renderPanel();

    expect(screen.getByRole("button", { name: /salva/i })).toBeDisabled();
  });

  it("salva i campi e limita lo schema prompt a 10 000 caratteri", async () => {
    mockApi();
    renderPanel();

    const prompt = await screen.findByLabelText("Schema prompt");
    fireEvent.change(prompt, { target: { value: "x".repeat(10_001) } });

    expect(screen.getByRole("button", { name: /salva/i })).toBeDisabled();
    expect(screen.getByText(/10001/)).toBeTruthy();

    fireEvent.change(prompt, { target: { value: "Nuove regole" } });
    fireEvent.change(screen.getByLabelText("Persona"), { target: { value: "exploratory" } });
    fireEvent.change(screen.getByLabelText("Scopo"), { target: { value: "Scopo nuovo" } });
    fireEvent.change(screen.getByLabelText("Ambito"), { target: { value: "Ambito nuovo" } });
    fireEvent.change(screen.getByLabelText("Densità minima"), { target: { value: "0.01" } });
    fireEvent.change(screen.getByLabelText("Densità massima"), { target: { value: "0.2" } });

    fireEvent.click(screen.getByRole("button", { name: /salva/i }));

    await waitFor(() => expect(putCall("/api/archives/a1/config")).toBeTruthy());
    const [, init] = putCall("/api/archives/a1/config")!;
    expect(JSON.parse(String(init.body))).toEqual({
      agentPersona: "exploratory",
      purpose: "Scopo nuovo",
      scope: "Ambito nuovo",
      schemaPrompt: "Nuove regole",
      linkingDensity: { min: 0.01, max: 0.2 },
    });
  });

  it("permette di configurare un archivio senza config salvata e salva i default", async () => {
    mockApi({ configBody: { rawSourcesImmutable: true } });
    renderPanel();

    // The loading header and the loaded form are different subtrees: re-query
    // the button instead of holding on to the detached disabled one.
    await waitFor(() => expect(screen.getByRole("button", { name: /salva/i })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /salva/i }));

    await waitFor(() => expect(putCall("/api/archives/a1/config")).toBeTruthy());
    const [, init] = putCall("/api/archives/a1/config")!;
    expect(JSON.parse(String(init.body))).toEqual({
      agentPersona: "balanced",
      purpose: "",
      scope: "",
      schemaPrompt: "",
      linkingDensity: { min: 0.005, max: 0.15 },
    });
  });

  it("lo switch autoIndex fa una PUT separata", async () => {
    mockApi();
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: /indice automatico/i });
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);

    await waitFor(() => expect(putCall("/api/archives/a1")).toBeTruthy());
    const [, init] = putCall("/api/archives/a1")!;
    expect(JSON.parse(String(init.body))).toEqual({ autoIndex: true });
  });

  it("riporta lo switch indietro quando la PUT fallisce", async () => {
    mockApi({ failAutoIndex: true });
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: /indice automatico/i });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
  });

  it("rifiuta densità fuori intervallo o invertite", async () => {
    mockApi();
    renderPanel();

    const minField = await screen.findByLabelText("Densità minima");
    const maxField = screen.getByLabelText("Densità massima");

    fireEvent.change(maxField, { target: { value: "2" } });
    expect(screen.getByRole("button", { name: /salva/i })).toBeDisabled();
    expect(screen.getByText(/tra 0 e 1/i)).toBeTruthy();

    fireEvent.change(maxField, { target: { value: "0.1" } });
    fireEvent.change(minField, { target: { value: "0.5" } });
    expect(screen.getByRole("button", { name: /salva/i })).toBeDisabled();
  });

  it("mostra errore e riprova quando il payload non è un oggetto", async () => {
    let configCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/archives/a1/config")) {
        configCalls += 1;
        return Promise.resolve(configCalls === 1 ? ok("not-a-config") : ok(config));
      }
      if (url.endsWith("/api/archives/a1")) return Promise.resolve(ok(archive));
      return Promise.resolve(ok([]));
    });
    renderPanel();

    expect(await screen.findByText(/impossibile leggere/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /riprova/i }));

    expect(await screen.findByLabelText("Schema prompt")).toBeTruthy();
  });
});
