// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { TemplatesPanel } from "@/components/settings/templates-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const LEGAL = {
  id: "t1",
  slug: "legal",
  name: "Legal Case",
  description: "Legal work",
  icon: "⚖️",
  systemPrompt: "You are a legal assistant.",
  skills: ["rag_search"],
  embeddingModel: null,
  isBuiltIn: true,
};

const ZETA = {
  id: "t3",
  slug: "zeta",
  name: "Zeta",
  description: "Desc",
  icon: "🧪",
  systemPrompt: "Sei zeta.",
  skills: ["a", "b"],
  embeddingModel: "m1",
  isBuiltIn: false,
};

interface Reply {
  status: number;
  body: unknown;
}

let templatesReply: unknown;
let postReply: Reply;
let putReply: Reply;
let deleteReply: Reply;
let networkDown: boolean;
let readDown: boolean;
let getCalls: number;
let holdDelete: boolean;
let releaseDelete: (() => void) | null;

function meBody() {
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
    permissions: ["admin:settings"],
  };
}

function stubFetch() {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (String(url).endsWith("/auth/me")) return Promise.resolve(json(meBody()));
    if (String(url).includes("/templates") && method === "GET") {
      getCalls += 1;
      // The first GET is how the list appears; later ones are the re-reads
      // after a write. A real outage takes those down too.
      if (readDown && getCalls > 1) return Promise.reject(new TypeError("network"));
      return Promise.resolve(json(templatesReply));
    }
    if (String(url).includes("/templates") && method === "POST") {
      return Promise.resolve(json(postReply.body, postReply.status));
    }
    if (String(url).includes("/templates") && method === "PUT") {
      if (networkDown) return Promise.reject(new TypeError("network"));
      return Promise.resolve(json(putReply.body, putReply.status));
    }
    if (String(url).includes("/templates") && method === "DELETE") {
      if (holdDelete) {
        return new Promise<Response>((resolve) => {
          releaseDelete = () => resolve(json(deleteReply.body, deleteReply.status));
        });
      }
      return Promise.resolve(json(deleteReply.body, deleteReply.status));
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
  render(<TemplatesPanel />, { wrapper });
  return client;
}

function templateGets() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/templates") && method === "GET";
  });
}

function callsOf(method: string) {
  return fetchMock.mock.calls.filter(([, init]) => {
    return ((init as RequestInit | undefined)?.method ?? "GET") === method;
  });
}

async function openCreate() {
  fireEvent.click(await screen.findByRole("button", { name: "Nuovo modello" }));
  return screen.findByRole("dialog");
}

async function openEdit() {
  fireEvent.click(await screen.findByRole("button", { name: "Modifica Zeta" }));
  return screen.findByRole("dialog");
}

async function openDelete() {
  fireEvent.click(await screen.findByRole("button", { name: "Elimina Zeta" }));
  return screen.findByRole("dialog");
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  templatesReply = [LEGAL, ZETA];
  postReply = { status: 201, body: {} };
  putReply = { status: 200, body: {} };
  deleteReply = { status: 200, body: { message: "Template deleted" } };
  networkDown = false;
  readDown = false;
  getCalls = 0;
  holdDelete = false;
  releaseDelete = null;
});

afterEach(() => vi.unstubAllGlobals());

describe("TemplatesPanel — scrittura", () => {
  it("crea un modello, rilegge l'elenco e chiude il dialogo", async () => {
    stubFetch();
    renderPanel();
    const dialog = await openCreate();

    fireEvent.change(within(dialog).getByLabelText("Nome"), { target: { value: "Assistente" } });
    fireEvent.change(within(dialog).getByLabelText("Slug"), { target: { value: "assistente" } });
    fireEvent.change(within(dialog).getByLabelText("Prompt di sistema"), {
      target: { value: "Sei un assistente." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Crea modello" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [, init] = callsOf("POST")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      slug: "assistente",
      name: "Assistente",
      systemPrompt: "Sei un assistente.",
      skills: ["rag_search", "workspace_memory"],
      persistToDisk: false,
    });
    await waitFor(() => expect(templateGets().length).toBeGreaterThanOrEqual(2));
  });

  it("uno slug già esistente lascia il form aperto e lo dice", async () => {
    postReply = { status: 409, body: { error: "A template with this slug already exists" } };
    stubFetch();
    renderPanel();
    const dialog = await openCreate();

    fireEvent.change(within(dialog).getByLabelText("Nome"), { target: { value: "Assistente" } });
    fireEvent.change(within(dialog).getByLabelText("Slug"), { target: { value: "assistente" } });
    fireEvent.change(within(dialog).getByLabelText("Prompt di sistema"), {
      target: { value: "Sei un assistente." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Crea modello" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/slug è unico/i);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText(/Modello creato/)).toBeNull();
  });

  it("modifica un personalizzato: slug immutabile, campi svuotati come null", async () => {
    stubFetch();
    renderPanel();
    const dialog = await openEdit();

    const slug = within(dialog).getByLabelText("Slug");
    expect(slug).toHaveValue("zeta");
    expect(slug).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("Icona"), { target: { value: "" } });
    fireEvent.change(within(dialog).getByLabelText("Descrizione"), { target: { value: "" } });
    fireEvent.change(within(dialog).getByLabelText("Modello di embedding (opzionale)"), {
      target: { value: "" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [url, init] = callsOf("PUT")[0] as [string, RequestInit];
    expect(String(url)).toContain("/templates/t3");
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Zeta",
      description: null,
      icon: null,
      systemPrompt: "Sei zeta.",
      skills: ["a", "b"],
      embeddingModel: null,
    });
    await waitFor(() => expect(templateGets().length).toBeGreaterThanOrEqual(2));
  });

  it("un 403 dice che il server ha rifiutato", async () => {
    putReply = { status: 403, body: { error: "Built-in templates cannot be modified." } };
    stubFetch();
    renderPanel();
    const dialog = await openEdit();

    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/rifiutato/i);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("un 404 dice che il modello non esiste più", async () => {
    putReply = { status: 404, body: { error: "Template not found" } };
    stubFetch();
    renderPanel();
    const dialog = await openEdit();

    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/non esiste più/i);
  });

  it("un errore di rete dice che l'esito è ignoto e rilegge", async () => {
    networkDown = true;
    stubFetch();
    renderPanel();
    const dialog = await openEdit();

    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/Non so se la scrittura/i);
    await waitFor(() => expect(templateGets().length).toBeGreaterThanOrEqual(2));
  });

  it("se anche la rilettura fallisce, non dice di aver riletto", async () => {
    networkDown = true;
    readDown = true;
    stubFetch();
    renderPanel();
    const dialog = await openEdit();

    fireEvent.click(within(dialog).getByRole("button", { name: "Salva" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /non sono riuscito a rileggere/i,
    );
  });

  it("elimina dopo conferma e rilegge l'elenco", async () => {
    stubFetch();
    renderPanel();
    const dialog = await openDelete();

    expect(within(dialog).getByText(/«Zeta»/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [url, init] = callsOf("DELETE")[0] as [string, RequestInit];
    expect(String(url)).toContain("/templates/t3");
    expect(init.method).toBe("DELETE");
    await waitFor(() => expect(templateGets().length).toBeGreaterThanOrEqual(2));
  });

  it("mentre la DELETE è in volo il dialogo non si chiude", async () => {
    holdDelete = true;
    stubFetch();
    renderPanel();
    const dialog = await openDelete();

    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    const working = await within(dialog).findByRole("button", { name: "Eliminazione…" });
    expect(working).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Annulla" })).toBeDisabled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(callsOf("DELETE")).toHaveLength(1);

    await act(async () => {
      releaseDelete?.();
    });
  });

  it("un 403 sull'eliminazione lo dice nel pannello", async () => {
    deleteReply = { status: 403, body: { error: "Built-in templates cannot be deleted" } };
    stubFetch();
    renderPanel();
    const dialog = await openDelete();

    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("alert")).toHaveTextContent(/rifiutato/i);
  });

  it("un esito ignoto dell'eliminazione non è un fallimento", async () => {
    deleteReply = { status: 500, body: { error: "boom" } };
    stubFetch();
    renderPanel();
    const dialog = await openDelete();

    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Non so se la scrittura/i);
    await waitFor(() => expect(templateGets().length).toBeGreaterThanOrEqual(2));
  });

  it("se anche la rilettura dopo l'eliminazione fallisce, lo dice", async () => {
    deleteReply = { status: 500, body: { error: "boom" } };
    readDown = true;
    stubFetch();
    renderPanel();
    const dialog = await openDelete();

    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("alert")).toHaveTextContent(/non sono riuscito a rileggere/i);
  });
});
