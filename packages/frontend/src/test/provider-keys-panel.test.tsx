// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ProviderKeysPanel } from "@/components/settings/provider-keys-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

const MODELS = [
  {
    id: "openai",
    name: "OpenAI",
    type: "openai",
    models: [
      { id: "m1", name: "gpt-4o" },
      { id: "m2", name: "gpt-4o-mini" },
    ],
  },
  {
    id: "ollama",
    name: "Ollama",
    type: "ollama",
    models: [{ id: "m3", name: "llama3", isLocal: true }],
  },
];

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Overrides {
  keys?: unknown;
  models?: unknown;
  putReply?: { body: unknown; status: number };
  verifyReply?: { body: unknown; status: number };
  modelsFail?: boolean;
  keysFail?: boolean;
}

function stubFetch(overrides: Overrides = {}) {
  // Stateful, like the server: a saved key comes back in the next listing.
  let stored: { providerId: string; maskedKey: string | null }[] =
    (overrides.keys as { keys?: { providerId: string; maskedKey: string | null }[] } | undefined)
      ?.keys ?? [];
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.includes("/providers/models/available")) {
      return Promise.resolve(
        overrides.modelsFail ? json({ error: "boom" }, 500) : json(overrides.models ?? MODELS),
      );
    }
    if (url.includes("/me/provider-keys") && method === "GET") {
      return Promise.resolve(
        overrides.keysFail ? json({ error: "boom" }, 500) : json({ keys: stored }),
      );
    }
    if (url.includes("/verify")) {
      const reply = overrides.verifyReply ?? { body: { verified: true }, status: 200 };
      return Promise.resolve(json(reply.body, reply.status));
    }
    if (method === "PUT") {
      const reply = overrides.putReply ?? {
        body: { providerId: "openai", maskedKey: "sk-1****abcd", saved: true },
        status: 200,
      };
      const saved = reply.body as { providerId: string; maskedKey: string | null };
      stored = [
        ...stored.filter((key) => key.providerId !== saved.providerId),
        { providerId: saved.providerId, maskedKey: saved.maskedKey },
      ];
      return Promise.resolve(json(reply.body, reply.status));
    }
    if (method === "DELETE") {
      const providerId = decodeURIComponent(url.split("/me/provider-keys/")[1] ?? "");
      stored = stored.filter((key) => key.providerId !== providerId);
      return Promise.resolve(json({ deleted: true }));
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
  render(<ProviderKeysPanel />, { wrapper });
  return client;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("ProviderKeysPanel", () => {
  it("un blocco per ogni provider che può avere una chiave, nessuno per quello locale", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByRole("region", { name: "OpenAI" })).toBeInTheDocument();
    expect(screen.getByText("gpt-4o · gpt-4o-mini")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Ollama" })).toBeNull();
  });

  it("una chiave salvata si legge solo come maschera e il campo resta vuoto", async () => {
    stubFetch({
      keys: { keys: [{ providerId: "openai", maskedKey: "sk-1****abcd", updatedAt: null }] },
    });
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    expect(within(region).getByText("sk-1****abcd")).toBeInTheDocument();
    expect(within(region).getByLabelText("Chiave API")).toHaveValue("");
  });

  it("salvare svuota il campo, mostra la maschera e non lascia la chiave in memoria", async () => {
    stubFetch();
    const client = renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    fireEvent.change(within(region).getByLabelText("Chiave API"), {
      target: { value: "sk-1234567890" },
    });
    fireEvent.click(within(region).getByRole("button", { name: "Salva" }));

    expect(await within(region).findByText("sk-1****abcd")).toBeInTheDocument();
    expect(within(region).getByLabelText("Chiave API")).toHaveValue("");
    // Il pannello sfratta la mutazione: la chiave digitata non deve restare
    // nella cache dopo che l'esito è stato letto.
    expect(
      JSON.stringify(
        client
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state),
      ),
    ).not.toContain("sk-1234567890");
  });

  it("una chiave più corta di 8 caratteri è rifiutata senza inviare nulla", async () => {
    stubFetch();
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    fireEvent.change(within(region).getByLabelText("Chiave API"), { target: { value: "short77" } });
    fireEvent.click(within(region).getByRole("button", { name: "Salva" }));

    expect(await within(region).findByRole("alert")).toHaveTextContent(/almeno 8 caratteri/i);
    const puts = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
    );
    expect(puts).toHaveLength(0);
  });

  it("la prova di connessione compare solo dove c'è una chiave e ne riferisce l'esito", async () => {
    stubFetch({ keys: { keys: [{ providerId: "openai", maskedKey: "sk-1****abcd" }] } });
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    fireEvent.click(within(region).getByRole("button", { name: "Verifica" }));

    expect(await screen.findByText(/chiave funziona/i)).toBeInTheDocument();
  });

  it("senza chiave salvata non offre la prova", async () => {
    stubFetch();
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    expect(within(region).queryByRole("button", { name: "Verifica" })).toBeNull();
  });

  it("rimuovere chiede conferma prima di cancellare", async () => {
    stubFetch({ keys: { keys: [{ providerId: "openai", maskedKey: "sk-1****abcd" }] } });
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    fireEvent.click(within(region).getByRole("button", { name: "Rimuovi" }));

    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    const deletes = () =>
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "DELETE",
      );
    expect(deletes()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Rimuovi la chiave" }));
    await waitFor(() => expect(deletes()).toHaveLength(1));
  });

  it("una chiave salvata per un provider non più disponibile resta revocabile", async () => {
    stubFetch({
      keys: { keys: [{ providerId: "chiuso", maskedKey: "sk-9****zzzz" }] },
    });
    renderPanel();

    const region = await screen.findByRole("region", { name: "chiuso" });
    expect(within(region).getByText("sk-9****zzzz")).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Rimuovi" })).toBeInTheDocument();
  });

  it("se cade la sola lettura dei modelli, le chiavi restano gestibili", async () => {
    stubFetch({
      modelsFail: true,
      keys: { keys: [{ providerId: "chiuso", maskedKey: "sk-9****zzzz" }] },
    });
    renderPanel();

    expect(await screen.findByText(/leggere i modelli disponibili/i)).toBeInTheDocument();
    const region = screen.getByRole("region", { name: "chiuso" });
    expect(within(region).getByText("sk-9****zzzz")).toBeInTheDocument();
  });

  it("se cadono entrambe le letture non c'è nulla da mostrare, ma si può riprovare", async () => {
    stubFetch({ modelsFail: true, keysFail: true });
    renderPanel();

    expect(await screen.findByText(/leggere le chiavi dei provider/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("una chiave che il server non sa più mascherare resta revocabile", async () => {
    stubFetch({ keys: { keys: [{ providerId: "openai", maskedKey: null }] } });
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    expect(within(region).queryByText(/\*\*/)).toBeNull();
    expect(within(region).getByRole("button", { name: "Rimuovi" })).toBeInTheDocument();
  });

  it("premere Invio nel campo salva, senza dover cliccare", async () => {
    stubFetch();
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    const input = within(region).getByLabelText("Chiave API");
    fireEvent.change(input, { target: { value: "sk-1234567890" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    expect(await within(region).findByText("sk-1****abcd")).toBeInTheDocument();
  });

  it("una sonda senza chiave dice che la chiave manca, non che è sbagliata", async () => {
    stubFetch({
      keys: { keys: [{ providerId: "openai", maskedKey: "sk-1****abcd" }] },
      verifyReply: { body: { verified: false, error: "auth" }, status: 400 },
    });
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    fireEvent.click(within(region).getByRole("button", { name: "Verifica" }));

    expect(await within(region).findByText(/non c'è una chiave salvata/i)).toBeInTheDocument();
  });

  it("dopo la revoca la maschera sparisce e il campo si svuota", async () => {
    stubFetch({ keys: { keys: [{ providerId: "openai", maskedKey: "sk-1****abcd" }] } });
    renderPanel();

    const region = await screen.findByRole("region", { name: "OpenAI" });
    fireEvent.click(within(region).getByRole("button", { name: "Rimuovi" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi la chiave" }));

    await waitFor(() => expect(within(region).queryByText("sk-1****abcd")).toBeNull());
    expect(within(region).getByLabelText("Chiave API")).toHaveValue("");
  });
});
