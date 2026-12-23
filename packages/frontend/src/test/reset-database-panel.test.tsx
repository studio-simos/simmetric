// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ResetDatabasePanel } from "@/components/settings/reset-database-panel";
import { setToken } from "@/lib/auth-token";
import { useResetDatabase } from "@/queries/use-reset-database";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Overrides {
  permissions?: string[];
  postReply?: unknown;
  postStatus?: number;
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
        json(meBody(overrides.permissions ?? ["admin:settings"]), overrides.meStatus ?? 200),
      );
    }
    if (url.includes("/system/reset-db") && method === "POST") {
      return Promise.resolve(
        json(
          overrides.postReply ?? { message: "Database reset completed" },
          overrides.postStatus ?? 200,
        ),
      );
    }
    return Promise.resolve(json({}));
  });
}

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderPanel() {
  const client = makeClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ResetDatabasePanel />, { wrapper });
  return client;
}

function posts() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/system/reset-db") && method === "POST";
  });
}

function postBody(index = 0): unknown {
  const call = posts()[index];
  if (!call) throw new Error("nessun POST registrato");
  const [, init] = call as [string, RequestInit];
  return JSON.parse(String(init.body));
}

async function openDialog(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Azzera il database" }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("ResetDatabasePanel", () => {
  it("senza admin:settings la sezione è riservata e non offre l'azione", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Azzera il database" })).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("dice cosa elimina, cosa resta e che non si torna allo stato iniziale", async () => {
    stubFetch();
    renderPanel();

    expect(
      await screen.findByText(/Vengono eliminati documenti, chat e messaggi/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Le memorie legate ai messaggi eliminati/i)).toBeInTheDocument();
    expect(screen.getByText(/Restano workspace, progetti, utenti, ruoli/i)).toBeInTheDocument();
    expect(screen.getByText(/licenze/i)).toBeInTheDocument();
    expect(screen.getByText(/irreversibile/i)).toBeInTheDocument();
    expect(screen.getByText(/non registra un evento nel log/i)).toBeInTheDocument();
    expect(screen.queryByText(/stato iniziale/i)).toBeNull();
    expect(screen.queryByText(/esporta/i)).toBeNull();
  });

  it("la conferma si abilita solo con RESET esatto", async () => {
    stubFetch();
    renderPanel();

    await openDialog();
    const confirm = screen.getByRole("button", { name: "Azzera definitivamente" });
    const input = screen.getByLabelText("Scrivi RESET per confermare");
    expect(confirm).toBeDisabled();

    fireEvent.change(input, { target: { value: "reset" } });
    expect(confirm).toBeDisabled();

    fireEvent.change(input, { target: { value: " RESET" } });
    expect(confirm).toBeDisabled();

    fireEvent.change(input, { target: { value: "RESET " } });
    expect(confirm).toBeDisabled();

    fireEvent.change(input, { target: { value: "RESET" } });
    expect(confirm).not.toBeDisabled();
  });

  it("confermare manda il corpo esatto e al successo chiude e riferisce", async () => {
    stubFetch();
    renderPanel();

    await openDialog();
    fireEvent.change(screen.getByLabelText("Scrivi RESET per confermare"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Azzera definitivamente" }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(postBody()).toEqual({ confirm: "RESET" });
    expect(
      await screen.findByText(/Azzeramento completato: documenti, chat e messaggi/i),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("annullare chiude la finestra, azzera il testo e non manda nulla", async () => {
    stubFetch();
    renderPanel();

    await openDialog();
    fireEvent.change(screen.getByLabelText("Scrivi RESET per confermare"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(0);

    // Reopening starts disarmed: a typed confirmation must not survive.
    await openDialog();
    expect(screen.getByLabelText("Scrivi RESET per confermare")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Azzera definitivamente" })).toBeDisabled();
  });

  it("un permesso perso non si racconta come successo", async () => {
    stubFetch({ postReply: { error: "Admin access required" }, postStatus: 403 });
    renderPanel();

    await openDialog();
    fireEvent.change(screen.getByLabelText("Scrivi RESET per confermare"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Azzera definitivamente" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha più il permesso/i);
    expect(screen.queryByText(/Azzeramento completato/i)).toBeNull();
  });

  it("un 401 si legge come permesso perso", async () => {
    stubFetch({ postReply: { error: "Authentication required" }, postStatus: 401 });
    renderPanel();

    await openDialog();
    fireEvent.change(screen.getByLabelText("Scrivi RESET per confermare"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Azzera definitivamente" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha più il permesso/i);
  });

  it("un esito sconosciuto non si racconta come fallimento", async () => {
    stubFetch({ postReply: { error: "boom" }, postStatus: 500 });
    renderPanel();

    await openDialog();
    fireEvent.change(screen.getByLabelText("Scrivi RESET per confermare"), {
      target: { value: "RESET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Azzera definitivamente" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /non so se l'azzeramento è avvenuto/i,
    );
    expect(screen.queryByText(/Azzeramento completato/i)).toBeNull();
  });

  it("il pulsante di conferma non parte due volte", async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["admin:settings"])));
      }
      if (url.includes("/system/reset-db") && method === "POST") {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    await openDialog();
    fireEvent.change(screen.getByLabelText("Scrivi RESET per confermare"), {
      target: { value: "RESET" },
    });
    const confirm = screen.getByRole("button", { name: "Azzera definitivamente" });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    // An irreversible request in flight must not be dismissible: closing the
    // dialog would look like a cancel while the server keeps deleting.
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Chiudi" }));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.click(confirm);
    expect(posts()).toHaveLength(1);

    release?.(json({ message: "Database reset completed" }));
    expect(await screen.findByText(/Azzeramento completato/i)).toBeInTheDocument();
  });

  it("un profilo in errore non si confonde con un problema del reset", async () => {
    stubFetch({ meStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere il tuo profilo/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(/Azzeramento/i)).toBeNull();
  });
});

describe("useResetDatabase", () => {
  it("invalida tutte le query dopo il successo", async () => {
    stubFetch();
    const client = makeClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useResetDatabase(), { wrapper });
    await result.current.mutateAsync();

    expect(invalidate).toHaveBeenCalled();
  });

  it("invalida tutte le query anche quando l'esito non arriva", async () => {
    stubFetch({ postReply: { error: "boom" }, postStatus: 500 });
    const client = makeClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useResetDatabase(), { wrapper });
    await expect(result.current.mutateAsync()).rejects.toThrow();

    expect(invalidate).toHaveBeenCalled();
  });
});
