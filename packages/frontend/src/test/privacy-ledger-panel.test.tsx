// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { PrivacyLedgerPanel } from "@/components/settings/privacy-ledger-panel";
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
  permissions: ["privacy:ledger:read"],
};

const ONLINE = {
  id: "l1",
  kind: "online",
  origin: "server",
  pipeline: "chat",
  providerId: "p1",
  model: "m1",
  userId: "user-12345678",
  chatId: "chat-abc",
  documentId: null,
  bytes: 120,
  statusCode: 200,
  payload: '{"msg":"[REDACTED]"}',
  createdAt: "2026-11-04T09:00:00Z",
};

const LOCAL = {
  id: "l2",
  kind: "local",
  origin: "collector",
  pipeline: "ocr",
  providerId: null,
  model: null,
  userId: null,
  chatId: null,
  documentId: "doc-1",
  bytes: 2048,
  statusCode: null,
  payload: null,
  createdAt: "2026-11-03T09:00:00Z",
};

interface Fixture {
  permissions?: string[];
  logs?: unknown;
  total?: number;
  status?: number;
  failAfterFirst?: boolean;
  shrinkOnSecondPage?: boolean;
}

function respond(fixture: Fixture = {}) {
  let reads = 0;
  let shrunk = false;
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/auth/me")) {
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["privacy:ledger:read"] }),
      );
    }
    if (String(url).includes("/privacy-ledger")) {
      reads += 1;
      const offset = new URL(String(url), "http://x").searchParams.get("offset");
      if (fixture.shrinkOnSecondPage && offset === "20") {
        shrunk = true;
        return Promise.resolve(json({ logs: [], total: 5 }));
      }
      if (fixture.shrinkOnSecondPage && shrunk) {
        return Promise.resolve(json({ logs: [ONLINE], total: 5 }));
      }
      if (fixture.failAfterFirst && reads > 1) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      const body =
        fixture.logs !== undefined || fixture.status !== undefined
          ? json(
              fixture.logs !== undefined ? { logs: fixture.logs, total: fixture.total ?? 2 } : {},
              fixture.status ?? 200,
            )
          : json({ logs: [ONLINE, LOCAL], total: fixture.total ?? 2 });
      return Promise.resolve(body);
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
  render(<PrivacyLedgerPanel />, { wrapper });
  return client;
}

function ledgerCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes("/privacy-ledger"));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("senza permesso dice quale serve e non legge il ledger", async () => {
  renderPanel({ permissions: [] });
  expect(
    await screen.findByText("Il log privacy richiede il permesso privacy:ledger:read."),
  ).toBeInTheDocument();
  expect(ledgerCalls()).toHaveLength(0);
});

it("mostra direzione, funzione e volume delle righe", async () => {
  renderPanel();
  expect(await screen.findByText("Online")).toBeInTheDocument();
  expect(screen.getByText("Locale")).toBeInTheDocument();
  expect(screen.getByTitle("chat")).toHaveTextContent("Chat");
  expect(screen.getByTitle("ocr")).toHaveTextContent("OCR");
  expect(screen.queryByText("chat")).toBeNull();
  expect(screen.queryByText("ocr")).toBeNull();
  expect(screen.getByText("120 B")).toBeInTheDocument();
  expect(screen.getByText("2.0 KB")).toBeInTheDocument();
});

it("il filtro direzione restringe la pagina", async () => {
  renderPanel();
  await screen.findByText("Online");
  fireEvent.change(screen.getByLabelText("Direzione"), { target: { value: "local" } });

  expect(screen.queryByText("Online")).toBeNull();
  expect(screen.getByText("Locale")).toBeInTheDocument();
});

it("i filtri per utente e chat restringono la pagina", async () => {
  renderPanel();
  await screen.findByText("Online");
  fireEvent.change(screen.getByLabelText("Filtra per utente"), {
    target: { value: "user-123" },
  });
  expect(screen.queryByTitle("ocr")).toBeNull();
  expect(screen.getByTitle("chat")).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Filtra per utente"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Filtra per chat id"), {
    target: { value: "chat-abc" },
  });
  expect(screen.queryByTitle("ocr")).toBeNull();
  expect(screen.getByTitle("chat")).toBeInTheDocument();
});

it("un filtro che svuota la pagina non è un ledger vuoto", async () => {
  renderPanel();
  await screen.findByText("Online");
  fireEvent.change(screen.getByLabelText("Filtra per chat id"), {
    target: { value: "nessuna" },
  });

  expect(
    screen.getByText("Nessuna voce in questa pagina corrisponde ai filtri."),
  ).toBeInTheDocument();
  expect(screen.queryByText("Nessuna voce nel ledger")).toBeNull();
});

it("espandendo una riga online mostra il payload mascherato alla lettera", async () => {
  renderPanel();
  await screen.findByText("Online");
  fireEvent.click(screen.getAllByRole("button", { name: "Mostra payload" })[0]!);

  expect(screen.getByText('{"msg":"[REDACTED]"}')).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Nascondi payload" })).toBeInTheDocument();
  expect(screen.getByText("Utente")).toBeInTheDocument();
  expect(screen.getByText("user-12345678")).toBeInTheDocument();
});

it("un tag pipeline sconosciuto resta il tag grezzo", async () => {
  renderPanel({ logs: [{ ...ONLINE, pipeline: "custom" }], total: 1 });
  expect(await screen.findByText("Online")).toBeInTheDocument();
  expect(screen.getByTitle("custom")).toHaveTextContent(/^custom$/);
});

it("una riga locale dice che ha solo metadati", async () => {
  renderPanel();
  await screen.findByText("Locale");
  fireEvent.click(screen.getAllByRole("button", { name: "Mostra payload" })[1]!);

  expect(screen.getByText("Elaborazione locale — solo metadati.")).toBeInTheDocument();
});

it("la paginazione usa il totale del server e chiede l'offset successivo", async () => {
  renderPanel({ total: 40 });
  expect(await screen.findByText("Pagina 1 di 2")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Precedente" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Successiva" }));
  await waitFor(() =>
    expect(
      ledgerCalls().map(([url]) => new URL(String(url), "http://x").searchParams.get("offset")),
    ).toEqual(["0", "20"]),
  );
  expect(await screen.findByText("Pagina 2 di 2")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Successiva" })).toBeDisabled();
});

it("un 403 mostra il permesso richiesto", async () => {
  renderPanel({ status: 403 });
  expect(
    await screen.findByText("Il log privacy richiede il permesso privacy:ledger:read."),
  ).toBeInTheDocument();
});

it("un errore HTTP offre Riprova", async () => {
  renderPanel({ status: 500 });
  expect(
    await screen.findByText("Non è stato possibile caricare il log privacy."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("una risposta illeggibile è distinta da un ledger vuoto", async () => {
  renderPanel({ logs: {}, total: 0 });
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali voci esistono.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("un ledger vuoto ha il suo stato", async () => {
  renderPanel({ logs: [], total: 0 });
  expect(await screen.findByText("Nessuna voce nel ledger")).toBeInTheDocument();
});

it("le righe malformate sono omesse e contate", async () => {
  renderPanel({ logs: [ONLINE, { id: "x" }, null], total: 3 });
  expect(await screen.findByText("Online")).toBeInTheDocument();
  expect(await screen.findByText("Voci non leggibili omesse: 2.")).toBeInTheDocument();
});

it("il filtro direzione «online» nasconde le righe locali", async () => {
  renderPanel();
  await screen.findByText("Online");
  fireEvent.change(screen.getByLabelText("Direzione"), { target: { value: "online" } });

  expect(screen.queryByText("Locale")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Mostra payload" })).toHaveLength(1);
});

it("il filtro pipeline raggruppa chat/widget, ocr, embed e altro", async () => {
  const rows = [
    { ...ONLINE, id: "a", pipeline: "chat" },
    { ...ONLINE, id: "b", pipeline: "widget" },
    { ...LOCAL, id: "c", pipeline: "ocr" },
    { ...ONLINE, id: "d", pipeline: "synthesis" },
    { ...ONLINE, id: "e", pipeline: "embed" },
  ];
  renderPanel({ logs: rows, total: 5 });
  await screen.findAllByText("Online");

  fireEvent.change(screen.getByLabelText("Pipeline"), { target: { value: "chat" } });
  expect(screen.getAllByRole("button", { name: "Mostra payload" })).toHaveLength(2);

  fireEvent.change(screen.getByLabelText("Pipeline"), { target: { value: "embed" } });
  expect(screen.getAllByRole("button", { name: "Mostra payload" })).toHaveLength(1);

  fireEvent.change(screen.getByLabelText("Pipeline"), { target: { value: "other" } });
  expect(screen.getAllByRole("button", { name: "Mostra payload" })).toHaveLength(1);
});

it("i filtri sopravvivono al cambio pagina", async () => {
  renderPanel({ total: 40 });
  await screen.findByText("Online");
  fireEvent.change(screen.getByLabelText("Filtra per utente"), {
    target: { value: "user-123" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Successiva" }));

  await waitFor(() =>
    expect(ledgerCalls().some(([url]) => String(url).includes("offset=20"))).toBe(true),
  );
  expect(await screen.findByLabelText("Filtra per utente")).toHaveValue("user-123");
});

it("una pagina oltre il totale viene riportata dentro il range", async () => {
  renderPanel({ total: 40, shrinkOnSecondPage: true });
  await screen.findByText("Online");
  fireEvent.click(screen.getByRole("button", { name: "Successiva" }));

  // La pagina torna dentro il range; il totale può essere quello in cache
  // della pagina 1 (staleTime), non necessariamente quello appena letto.
  expect(await screen.findByText(/Pagina 1 di \d+/)).toBeInTheDocument();
  expect(screen.getByText("Online")).toBeInTheDocument();
  expect(screen.queryByText("Nessuna voce in questa pagina corrisponde ai filtri.")).toBeNull();
});

it("una pagina senza righe leggibili non incolpa i filtri", async () => {
  renderPanel({ logs: [], total: 3 });
  expect(await screen.findByText("Nessuna voce leggibile in questa pagina.")).toBeInTheDocument();
  expect(screen.queryByText("Nessuna voce in questa pagina corrisponde ai filtri.")).toBeNull();
});

it("un refetch fallito lascia le righe ma avvisa", async () => {
  const client = renderPanel({ failAfterFirst: true });
  await screen.findByText("Online");

  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.privacyLedger.panel(0) });
  });

  expect(
    await screen.findByText("Impossibile aggiornare: le voci mostrate possono essere vecchie."),
  ).toBeInTheDocument();
  expect(screen.getByText("Online")).toBeInTheDocument();
});

it("una riga online senza payload non viene raccontata come locale", async () => {
  renderPanel({ logs: [{ ...ONLINE, payload: null }], total: 1 });
  await screen.findByText("Online");
  fireEvent.click(screen.getByRole("button", { name: "Mostra payload" }));

  expect(screen.getByText("Payload non disponibile.")).toBeInTheDocument();
  expect(screen.queryByText("Elaborazione locale — solo metadati.")).toBeNull();
});
