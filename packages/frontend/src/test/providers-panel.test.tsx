// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ProvidersPanel } from "@/components/settings/providers-panel";
import { setToken } from "@/lib/auth-token";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: (message: string) => toastError(message),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  providers = defaultProviders();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const me = (permissions: string[]) => ({
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: "Rossi",
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions,
});

function defaultProviders() {
  return [
    {
      id: "p1",
      name: "Anthropic",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-a****wxyz",
      isEnabled: true,
      isDefault: false,
      lastError: null,
      models: [{ id: "m1", name: "claude-sonnet-5" }],
    },
    {
      id: "p2",
      name: "Ollama locale",
      type: "ollama",
      baseUrl: "http://ollama:11434",
      apiKey: null,
      isEnabled: true,
      isDefault: true,
      lastError: "Connessione rifiutata",
      models: [],
    },
  ];
}

let providers = defaultProviders();

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function setup(
  handler: Handler = () => undefined,
  permissions = ["provider:read", "provider:write"],
) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(me(permissions));
    if (url === "/api/providers") return ok(providers);
    return ok({});
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const utils = render(<ProvidersPanel />, { wrapper });
  return { ...utils, client };
}

async function card(name: string): Promise<HTMLElement> {
  const node = await screen.findByText(name);
  const item = node.closest("li");
  if (!item) throw new Error(`no card for ${name}`);
  return item;
}

describe("ProvidersPanel", () => {
  it("mostra i provider con tipo, indirizzo e numero di modelli", async () => {
    setup();
    const anthropic = await card("Anthropic");
    expect(within(anthropic).getByText("https://api.anthropic.com")).toBeInTheDocument();
    expect(within(anthropic).getByText("anthropic")).toBeInTheDocument();
    expect(within(anthropic).getByText("1 modello")).toBeInTheDocument();

    const ollama = await card("Ollama locale");
    expect(within(ollama).getByText("Predefinito")).toBeInTheDocument();
    expect(within(ollama).getByText("0 modelli")).toBeInTheDocument();
  });

  it("dice quando non ci sono provider", async () => {
    providers = [];
    setup();
    expect(await screen.findByText(/Nessun provider configurato/)).toBeInTheDocument();
  });

  it("mostra l'errore della lista con la possibilità di riprovare", async () => {
    let attempts = 0;
    setup((url) => {
      if (url !== "/api/providers") return undefined;
      attempts += 1;
      if (attempts === 1)
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "Internal server error" }),
        } as Response);
      return Promise.resolve(ok(providers));
    });

    expect(await screen.findByText(/Non è stato possibile leggere i provider/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("Anthropic")).toBeInTheDocument();
  });

  it("rende predefinito un provider", async () => {
    setup((url, init) =>
      url === "/api/providers/p1/set-default" && init.method === "PUT"
        ? Promise.resolve(ok({ ...providers[0], isDefault: true }))
        : undefined,
    );
    const anthropic = await card("Anthropic");
    fireEvent.click(
      within(anthropic).getByRole("button", { name: "Imposta predefinito: Anthropic" }),
    );

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/providers/p1/set-default")).toBe(
        true,
      ),
    );
  });

  it("mostra l'azione senza il nome del provider, che resta nell'etichetta accessibile", async () => {
    setup();
    const anthropic = await card("Anthropic");

    expect(
      within(anthropic).getByRole("button", { name: "Imposta predefinito: Anthropic" }),
    ).toHaveTextContent(/^Imposta predefinito$/);
    expect(
      within(anthropic).getByRole("button", { name: "Aggiorna i modelli di Anthropic" }),
    ).toHaveTextContent(/^Aggiorna$/);
    expect(
      within(anthropic).getByRole("button", { name: "Modifica Anthropic" }),
    ).toHaveTextContent(/^Modifica$/);
    const deleteButton = within(anthropic).getByRole("button", { name: "Elimina Anthropic" });
    expect(deleteButton).toHaveTextContent(/^Elimina$/);

    // The dialog title still names the provider being deleted.
    fireEvent.click(deleteButton);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Eliminare Anthropic?");
  });

  it("abilita e disabilita un provider", async () => {
    setup((url, init) =>
      url === "/api/providers/p1" && init.method === "PUT"
        ? Promise.resolve(ok({ ...providers[0], isEnabled: false }))
        : undefined,
    );
    const anthropic = await card("Anthropic");
    fireEvent.click(within(anthropic).getByRole("switch", { name: "Disabilita Anthropic" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => url === "/api/providers/p1" && (init as RequestInit).method === "PUT",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String((call?.[1] as RequestInit | undefined)?.body))).toEqual({ isEnabled: false });
    });
  });

  it("elimina un provider dopo conferma", async () => {
    setup((url, init) => {
      if (url === "/api/providers/p1" && init.method === "DELETE") {
        providers = providers.filter((row) => row.id !== "p1");
        return Promise.resolve(ok({ message: "Provider deleted successfully" }));
      }
      return undefined;
    });
    const anthropic = await card("Anthropic");
    fireEvent.click(within(anthropic).getByRole("button", { name: "Elimina Anthropic" }));

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByText("Anthropic")).toBeNull());
  });

  it("aggiorna i modelli e dice quanti ne ha trovati", async () => {
    setup((url, init) =>
      url === "/api/providers/p1/models/refresh" && init.method === "POST"
        ? Promise.resolve(ok({ refreshed: 4, models: [] }))
        : undefined,
    );
    const anthropic = await card("Anthropic");
    fireEvent.click(
      within(anthropic).getByRole("button", { name: "Aggiorna i modelli di Anthropic" }),
    );

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("4 modelli trovati"));
  });

  it("annuncia l'azione opposta allo stato del provider", async () => {
    const disabled = defaultProviders();
    disabled[0] = { ...disabled[0], isEnabled: false } as (typeof disabled)[number];
    providers = disabled;
    setup();
    const anthropic = await card("Anthropic");
    expect(
      within(anthropic).getByRole("switch", { name: "Abilita Anthropic" }),
    ).toBeInTheDocument();
    expect(within(anthropic).getByText("Disabilitato")).toBeInTheDocument();
  });

  it("mostra l'ultimo errore del provider", async () => {
    setup();
    const ollama = await card("Ollama locale");
    expect(within(ollama).getByText("Connessione rifiutata")).toBeInTheDocument();
  });

  it("senza provider:write non mostra i controlli di scrittura", async () => {
    setup(undefined, ["provider:read"]);
    const anthropic = await card("Anthropic");
    expect(within(anthropic).queryByRole("switch")).toBeNull();
    expect(within(anthropic).queryByRole("button", { name: "Elimina Anthropic" })).toBeNull();
    expect(
      within(anthropic).queryByRole("button", { name: "Imposta predefinito: Anthropic" }),
    ).toBeNull();
  });

  it("espande e richiude i modelli di un provider", async () => {
    setup();
    const anthropic = await card("Anthropic");
    const show = within(anthropic).getByRole("button", { name: "Mostra i modelli (1) — Anthropic" });
    expect(show).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(show);
    expect(within(anthropic).getByText("claude-sonnet-5")).toBeInTheDocument();

    fireEvent.click(within(anthropic).getByRole("button", { name: "Nascondi i modelli — Anthropic" }));
    expect(within(anthropic).queryByText("claude-sonnet-5")).toBeNull();
  });

  it("apre il dialog di creazione dalla testata", async () => {
    setup();
    await card("Anthropic");
    fireEvent.click(screen.getByRole("button", { name: "Crea provider avanzato" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Nome")).toHaveProperty("value", "");
  });

  it("apre il dialog di modifica dalla scheda", async () => {
    setup();
    const anthropic = await card("Anthropic");
    fireEvent.click(within(anthropic).getByRole("button", { name: "Modifica Anthropic" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Nome")).toHaveProperty("value", "Anthropic");
  });

  it("senza provider:write non mostra il catalogo", async () => {
    setup(undefined, ["provider:read"]);
    await card("Anthropic");
    expect(screen.queryByRole("button", { name: "Aggiungi dal catalogo" })).toBeNull();
  });

  it("apre il catalogo dei preset dalla testata", async () => {
    setup((url) => (url === "/api/provider-presets" ? Promise.resolve(ok([])) : undefined));
    await card("Anthropic");

    fireEvent.click(screen.getByRole("button", { name: "Aggiungi dal catalogo" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Catalogo dei provider")).toBeInTheDocument();
    expect(await within(dialog).findByText("Il catalogo è vuoto.")).toBeInTheDocument();
  });

  it("spiega il rifiuto del gate di sezione", async () => {
    setup((url, init) =>
      url === "/api/providers/p1/set-default" && init.method === "PUT"
        ? Promise.resolve({
            ok: false,
            status: 403,
            statusText: "Forbidden",
            json: async () => ({ error: "Section modify denied", section: "llm" }),
          } as Response)
        : undefined,
    );
    const anthropic = await card("Anthropic");
    fireEvent.click(
      within(anthropic).getByRole("button", { name: "Imposta predefinito: Anthropic" }),
    );

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0]?.[0]).toContain("sezione");
  });

  // The Ollama block mirrors the server gates: the download needs provider:write
  // (assertSectionModify("llm")), Cloud login needs admin (requireAdmin).
  it("con provider:write ma senza admin mostra lo scaricamento Ollama e non il login Cloud", async () => {
    setup(undefined, ["provider:read", "provider:write"]);

    const ollama = await card("Ollama locale");
    expect(within(ollama).getByLabelText("Modello Ollama da scaricare")).toBeInTheDocument();
    expect(within(ollama).queryByRole("button", { name: "Login Cloud" })).toBeNull();

    const anthropic = await card("Anthropic");
    expect(within(anthropic).queryByLabelText("Modello Ollama da scaricare")).toBeNull();
    expect(within(anthropic).queryByRole("button", { name: "Login Cloud" })).toBeNull();
  });

  it("con admin ma senza provider:write mostra il login Cloud e non lo scaricamento", async () => {
    setup(undefined, ["provider:read", "admin:settings"]);

    const ollama = await card("Ollama locale");
    expect(within(ollama).getByRole("button", { name: "Login Cloud" })).toBeInTheDocument();
    expect(within(ollama).queryByLabelText("Modello Ollama da scaricare")).toBeNull();
  });

  it("mostra i tre pulsanti di creazione nell'ordine previsto", async () => {
    setup();
    await card("Anthropic");

    const catalog = screen.getByRole("button", { name: "Aggiungi dal catalogo" });
    const custom = screen.getByRole("button", { name: "Provider personalizzato" });
    const advanced = screen.getByRole("button", { name: "Crea provider avanzato" });

    expect(
      catalog.compareDocumentPosition(custom) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      custom.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("senza provider:write non mostra nessun pulsante di creazione", async () => {
    setup(undefined, ["provider:read"]);
    await card("Anthropic");

    expect(screen.queryByRole("button", { name: "Aggiungi dal catalogo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Provider personalizzato" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Crea provider avanzato" })).toBeNull();
  });

  it("apre il dialog del provider personalizzato dalla testata", async () => {
    setup();
    await card("Anthropic");

    fireEvent.click(screen.getByRole("button", { name: "Provider personalizzato" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Nuovo provider personalizzato")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Tipo di endpoint")).toHaveValue("openai");
    expect(within(dialog).getByLabelText("Indirizzo")).toHaveValue("https://api.openai.com/v1");
  });

  it("mostra il tipo di endpoint sulla card di un provider generico", async () => {
    const rows = defaultProviders();
    rows[0] = {
      ...rows[0],
      type: "generic",
      endpointType: "gemini",
    } as unknown as (typeof rows)[number];
    providers = rows;
    setup();

    const generic = await card("Anthropic");
    expect(within(generic).getByText("generic")).toBeInTheDocument();
    expect(within(generic).getByText("gemini")).toBeInTheDocument();
  });

  it("non mostra undefined quando manca il tipo di endpoint", async () => {
    const rows = defaultProviders();
    rows[0] = { ...rows[0], type: "generic" } as (typeof rows)[number];
    providers = rows;
    setup();

    const generic = await card("Anthropic");
    expect(within(generic).queryByText("undefined")).toBeNull();
    expect(within(generic).getByText("Tipo sconosciuto")).toBeInTheDocument();
  });
});
