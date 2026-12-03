// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { FiltersPanel } from "@/components/settings/filters-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const DLP = {
  name: "dlp",
  priority: -1,
  enabled: true,
  hasInlet: true,
  hasOutlet: true,
  outletStreaming: true,
  description: "DLP PII redaction",
};

const AUDIT = {
  name: "audit",
  priority: 5,
  enabled: false,
  hasInlet: false,
  hasOutlet: true,
  outletStreaming: false,
  description: "Audit trail",
};

interface Overrides {
  permissions?: string[];
  reply?: unknown;
  replyStatus?: number;
  patchReply?: unknown;
  patchStatus?: number;
  meStatus?: number;
}

function meBody(permissions: string[]) {
  return {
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
    permissions,
  };
}

function stubFetch(overrides: Overrides = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json(meBody(overrides.permissions ?? ["filters:manage"]), overrides.meStatus ?? 200),
      );
    }
    if (url.includes("/filters") && method === "GET") {
      // Deliberately in registry order, NOT priority order: the panel must sort.
      return Promise.resolve(json(overrides.reply ?? [AUDIT, DLP], overrides.replyStatus ?? 200));
    }
    if (url.includes("/filters") && method === "PATCH") {
      return Promise.resolve(
        json(overrides.patchReply ?? { message: "ok" }, overrides.patchStatus ?? 200),
      );
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<FiltersPanel />, { wrapper });
  return client;
}

function filterCalls(method: "GET" | "PATCH") {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const actual = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/filters") && actual === method;
  });
}

function patchBody(index = 0): unknown {
  const call = filterCalls("PATCH")[index];
  if (!call) throw new Error("nessun PATCH registrato");
  const [, init] = call as [string, RequestInit];
  return JSON.parse(String(init.body));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("FiltersPanel", () => {
  it("senza filters:manage la sezione è riservata e non legge i plugin", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/filters:manage/)).toBeInTheDocument();
    expect(filterCalls("GET")).toHaveLength(0);
  });

  it("elenca i plugin nell'ordine di esecuzione, con presenze e descrizione", async () => {
    stubFetch();
    renderPanel();

    const switches = await screen.findAllByRole("switch");
    expect(switches[0]).toHaveAttribute("aria-label", "Attiva o disattiva dlp");
    expect(switches[1]).toHaveAttribute("aria-label", "Attiva o disattiva audit");

    expect(screen.getByText("Priorità -1")).toBeInTheDocument();
    expect(screen.getByText("Priorità 5")).toBeInTheDocument();
    expect(screen.getByText("Ingresso")).toBeInTheDocument();
    expect(screen.getAllByText("Uscita")).toHaveLength(2);
    expect(screen.getByText("Streaming")).toBeInTheDocument();
    expect(screen.getByText("DLP PII redaction")).toBeInTheDocument();
    expect(screen.getByText("Audit trail")).toBeInTheDocument();
  });

  it("a parità di priorità ordina per nome", async () => {
    stubFetch({
      reply: [
        { ...DLP, name: "zeta", priority: 2 },
        { ...DLP, name: "alfa", priority: 2 },
      ],
    });
    renderPanel();

    const switches = await screen.findAllByRole("switch");
    expect(switches[0]).toHaveAttribute("aria-label", "Attiva o disattiva alfa");
    expect(switches[1]).toHaveAttribute("aria-label", "Attiva o disattiva zeta");
  });

  it("un elenco vuoto dice che non c'è nulla installato, non che non si sa leggere", async () => {
    stubFetch({ reply: [] });
    renderPanel();

    expect(await screen.findByText(/Nessun plugin di filtro installato/i)).toBeInTheDocument();
    expect(screen.queryByText(/non so leggere/i)).toBeNull();
  });

  it("una risposta illeggibile non diventa «nessun plugin installato»", async () => {
    stubFetch({ reply: { plugins: [] } });
    renderPanel();

    expect(await screen.findByText(/non so leggere/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nessun plugin di filtro installato/i)).toBeNull();
  });

  it("tiene le voci valide e dice quante ne ha omesse", async () => {
    stubFetch({ reply: [DLP, { name: "rotto" }] });
    renderPanel();

    expect(await screen.findByText("dlp")).toBeInTheDocument();
    expect(screen.getByText(/Voci non leggibili omesse: 1/i)).toBeInTheDocument();
  });

  it("se nessuna voce è leggibile non dice che non c'è nulla installato", async () => {
    stubFetch({ reply: [{ name: "rotto" }] });
    renderPanel();

    expect(await screen.findByText(/Il server ha elencato 1 plugin/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nessun plugin di filtro installato/i)).toBeNull();
  });

  it("spegnere un plugin manda enabled=false e rilegge l'elenco", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Attiva o disattiva dlp" }));

    await waitFor(() => expect(filterCalls("PATCH")).toHaveLength(1));
    expect(patchBody()).toEqual({ enabled: false });
    await waitFor(() => expect(filterCalls("GET").length).toBeGreaterThanOrEqual(2));
  });

  it("dopo il successo l'interruttore mostra il valore confermato dal server", async () => {
    let current = [DLP];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["filters:manage"])));
      }
      if (url.includes("/filters") && method === "GET") {
        return Promise.resolve(json(current));
      }
      if (url.includes("/filters") && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { enabled: boolean };
        current = [{ ...DLP, enabled: body.enabled }];
        return Promise.resolve(json({ message: "ok" }));
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: "Attiva o disattiva dlp" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it("accendere un plugin spento manda enabled=true", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Attiva o disattiva audit" }));

    await waitFor(() => expect(filterCalls("PATCH")).toHaveLength(1));
    expect(patchBody()).toEqual({ enabled: true });
  });

  it("codifica il nome del plugin nel percorso", async () => {
    stubFetch({ reply: [{ ...DLP, name: "pii filter" }] });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Attiva o disattiva pii filter" }));

    await waitFor(() => expect(filterCalls("PATCH")).toHaveLength(1));
    const [url] = filterCalls("PATCH")[0] as [string, RequestInit];
    expect(url).toContain("/filters/pii%20filter");
  });

  it("un plugin sparito si legge come tale e l'elenco viene riletto", async () => {
    stubFetch({ patchReply: { error: "Filter plugin not found" }, patchStatus: 404 });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Attiva o disattiva dlp" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Il plugin non esiste più/i);
    await waitFor(() => expect(filterCalls("GET").length).toBeGreaterThanOrEqual(2));
  });

  it("un permesso perso non si racconta come errore di lettura", async () => {
    stubFetch({ patchReply: { error: "Insufficient permissions" }, patchStatus: 403 });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Attiva o disattiva dlp" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha più il permesso/i);
    expect(screen.getByText("dlp")).toBeInTheDocument();
  });

  it("un errore del server sull'interruttore si legge", async () => {
    stubFetch({ patchReply: { error: "boom" }, patchStatus: 500 });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Attiva o disattiva dlp" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Non è stato possibile cambiare il plugin/i,
    );
  });

  it("un errore non-404 rilegge l'elenco: il server può aver già cambiato lo stato", async () => {
    let current = [DLP];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["filters:manage"])));
      }
      if (url.includes("/filters") && method === "GET") {
        return Promise.resolve(json(current));
      }
      if (url.includes("/filters") && method === "PATCH") {
        // The write landed, then the audit step failed: the server answers 500.
        current = [{ ...DLP, enabled: false }];
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: "Attiva o disattiva dlp" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Non è stato possibile cambiare il plugin/i,
    );
    await waitFor(() => expect(toggle).not.toBeChecked());
  });

  it("durante una scrittura nessun interruttore si muove, e il clic doppio è uno", async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["filters:manage"])));
      }
      if (url.includes("/filters") && method === "GET") {
        return Promise.resolve(json([AUDIT, DLP]));
      }
      if (url.includes("/filters") && method === "PATCH") {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    const switches = await screen.findAllByRole("switch");
    const [first, second] = switches;
    if (!first || !second) throw new Error("servono due interruttori");
    fireEvent.click(first);
    await waitFor(() => expect(first).toBeDisabled());
    // One write at a time: the other row must not move either.
    expect(second).toBeDisabled();
    fireEvent.click(first);
    expect(filterCalls("PATCH")).toHaveLength(1);

    release?.(json({ message: "ok" }));
    await waitFor(() => expect(first).not.toBeDisabled());
  });

  it("un errore di lettura offre di riprovare", async () => {
    stubFetch({ replyStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere i plugin di filtro/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un permesso perso sulla lettura non diventa un errore di lettura", async () => {
    stubFetch({ reply: { error: "Insufficient permissions" }, replyStatus: 403 });
    renderPanel();

    expect(await screen.findByText(/non ha il permesso di gestire i filtri/i)).toBeInTheDocument();
    expect(screen.queryByText(/Non è stato possibile leggere i plugin di filtro/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Riprova" })).toBeNull();
  });

  it("un profilo in errore non si confonde con un problema dei plugin", async () => {
    stubFetch({ meStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere il tuo profilo/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(/plugin di filtro/i)).toBeNull();
  });

  it("dice che il cambio è registrato e che i plugin vivono sul filesystem", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByText(/registrata nel log eventi/i)).toBeInTheDocument();
    expect(screen.getByText(/filesystem del server/i)).toBeInTheDocument();
    expect(screen.getByText(/lascia installato ma saltato/i)).toBeInTheDocument();
  });
});
