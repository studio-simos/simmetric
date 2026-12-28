// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { HtmlSnippetsPanel } from "@/components/settings/html-snippets-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Overrides {
  permissions?: string[];
  snippets?: unknown;
  loadFail?: boolean;
  createFail?: boolean;
  updateStatus?: number;
}

/** The real server strips attribute vectors at write time. */
const sanitize = (html: string) => html.replace(/\son\w+="[^"]*"/gi, "");

/** A tiny server: rows are stored, written back and listed again. */
function stubFetch(overrides: Overrides = {}) {
  let rows: Record<string, unknown>[] = Array.isArray(overrides.snippets)
    ? (overrides.snippets as Record<string, unknown>[])
    : [];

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
    if (url.includes("/html-snippets") && method === "GET") {
      return Promise.resolve(overrides.loadFail ? json({ error: "boom" }, 500) : json(rows));
    }
    if (url.includes("/html-snippets") && method === "POST") {
      if (overrides.createFail) return Promise.resolve(json({ error: "Invalid" }, 400));
      const body = JSON.parse(String(init?.body)) as { name: string; html: string };
      const created = {
        id: "s-new",
        ...body,
        html: sanitize(body.html),
        createdAt: "2026-01-01T00:00:00Z",
      };
      rows = [created, ...rows];
      return Promise.resolve(json(created, 201));
    }
    if (url.includes("/html-snippets") && method === "PUT") {
      if (overrides.updateStatus) {
        return Promise.resolve(json({ error: "Snippet not found" }, overrides.updateStatus));
      }
      const id = url.split("/html-snippets/")[1] ?? "";
      const body = JSON.parse(String(init?.body)) as { name?: string; html?: string };
      const patch = body.html === undefined ? body : { ...body, html: sanitize(body.html) };
      rows = rows.map((row) => (row["id"] === id ? { ...row, ...patch } : row));
      return Promise.resolve(json(rows.find((row) => row["id"] === id)));
    }
    if (url.includes("/html-snippets") && method === "DELETE") {
      const id = url.split("/html-snippets/")[1] ?? "";
      rows = rows.filter((row) => row["id"] !== id);
      return Promise.resolve(json({ ok: true }));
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
  render(<HtmlSnippetsPanel />, { wrapper });
  return client;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("HtmlSnippetsPanel", () => {
  it("senza admin:settings dice che la sezione è riservata e non chiede nulla", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/html-snippets")),
    ).toHaveLength(0);
  });

  it("un elenco vuoto lo dice invece di mostrare una tabella senza righe", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByText(/nessuno snippet/i)).toBeInTheDocument();
  });

  it("creare uno snippet lo fa comparire in tabella", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Nuovo snippet" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Contatti" } });
    fireEvent.change(screen.getByLabelText("HTML"), { target: { value: "<p>ciao</p>" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByText("Contatti")).toBeInTheDocument();
  });

  it("uno snippet senza nome non viene inviato", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Nuovo snippet" }));
    fireEvent.change(await screen.findByLabelText("HTML"), { target: { value: "<p>x</p>" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/nome/i);
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(0);
  });

  it("la modifica riapre l'HTML conservato dal server e dice che è stato ripulito", async () => {
    stubFetch({
      snippets: [{ id: "s1", name: "Contatti", html: "<p>sanificato</p>" }],
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Modifica Contatti" }));

    expect(await screen.findByLabelText("HTML")).toHaveValue("<p>sanificato</p>");
    expect(screen.getByText(/ripulisce l'HTML/i)).toBeInTheDocument();
  });

  it("modificare solo il nome non riscrive l'HTML che un altro può aver cambiato", async () => {
    stubFetch({ snippets: [{ id: "s1", name: "Contatti", html: "<p>vecchio</p>" }] });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Modifica Contatti" }));
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Contatti 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
        ),
      ).toHaveLength(1),
    );
    const put = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
    );
    expect(JSON.parse(String((put?.[1] as RequestInit | undefined)?.body))).toEqual({ name: "Contatti 2" });
  });

  it("dopo il salvataggio si rilegge ciò che il server ha conservato, non ciò che si è digitato", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Nuovo snippet" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Contatti" } });
    fireEvent.change(screen.getByLabelText("HTML"), {
      target: { value: '<p onclick="rubato()">ciao</p>' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    fireEvent.click(await screen.findByRole("button", { name: "Modifica Contatti" }));
    expect(await screen.findByLabelText("HTML")).toHaveValue("<p>ciao</p>");
  });

  it("salvare uno snippet che un altro ha eliminato lo dice in italiano", async () => {
    stubFetch({ snippets: [{ id: "s1", name: "Contatti", html: "<p>x</p>" }], updateStatus: 404 });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Modifica Contatti" }));
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Contatti 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non esiste più/i);
  });

  it("eliminare chiede conferma prima di cancellare", async () => {
    stubFetch({ snippets: [{ id: "s1", name: "Contatti", html: "<p>x</p>" }] });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Elimina Contatti" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    const deletes = () =>
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === "DELETE",
      );
    expect(deletes()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Elimina lo snippet" }));
    await waitFor(() => expect(deletes()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Contatti")).toBeNull());
  });

  it("un errore di lettura si dice, con la possibilità di riprovare", async () => {
    stubFetch({ loadFail: true });
    renderPanel();

    expect(await screen.findByText(/non è stato possibile leggere/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un salvataggio rifiutato lo dice, senza chiudere il dialogo", async () => {
    stubFetch({ createFail: true });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Nuovo snippet" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Contatti" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
  });
});
