// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { AgencyTempPasswordDialog } from "@/components/settings/agency-temp-password-dialog";
import { AgencyUserDialog } from "@/components/settings/agency-user-dialog";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const fail = (body: unknown, status: number) =>
  ({ ok: false, status, statusText: "Conflict", json: async () => body }) as Response;

const created = (generatedPassword?: string) => ({
  user: { id: "s1", username: "mario", email: "m@b.it", mustChangePassword: true },
  ...(generatedPassword === undefined ? {} : { generatedPassword }),
});

function renderDialog() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<AgencyUserDialog onClose={onClose} onCreated={onCreated} />, { wrapper });
  return { onClose, onCreated, client };
}

function fill(username: string, email: string, password = "") {
  fireEvent.change(screen.getByLabelText("Nome utente"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  if (password) {
    fireEvent.change(screen.getByLabelText("Password (facoltativa)"), {
      target: { value: password },
    });
  }
}

describe("AgencyUserDialog", () => {
  it("rifiuta un nome utente fuori dalla forma ammessa senza chiamare il server", () => {
    renderDialog();
    fill("Mario", "m@b.it");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    expect(screen.getByText(/lettere minuscole/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rifiuta un'email senza chiocciola senza chiamare il server", () => {
    renderDialog();
    fill("mario", "non-una-email");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    expect(screen.getByText(/indirizzo email valido/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rifiuta una password di sette caratteri senza chiamare il server", () => {
    renderDialog();
    fill("mario", "m@b.it", "corta12");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    expect(screen.getByText(/almeno 8 caratteri/i)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lascia generare la password e la consegna a chi ha aperto il dialog", async () => {
    const { onClose, onCreated } = renderDialog();
    fetchMock.mockResolvedValueOnce(ok(created("pw1"), 201));

    fill("mario", "m@b.it");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(onCreated.mock.calls[0]?.[0]).toMatchObject({
      id: "s1",
      generatedPassword: "pw1",
    });
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body));
    expect(body).toEqual({ username: "mario", email: "m@b.it" });
    expect(onClose).toHaveBeenCalled();
  });

  it("consegna la password scelta e nessuna password generata", async () => {
    const { onCreated } = renderDialog();
    fetchMock.mockResolvedValueOnce(ok(created()));

    fill("mario", "m@b.it", "segretissima");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(onCreated.mock.calls[0]?.[0]).toMatchObject({ generatedPassword: null });
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body));
    expect(body.password).toBe("segretissima");
  });

  it("non lascia la password generata nella cache delle mutazioni", async () => {
    const { client, onCreated } = renderDialog();
    fetchMock.mockResolvedValueOnce(ok(created("pw1"), 201));

    fill("mario", "m@b.it");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    // Wait for the mutation to have actually resolved before looking at the
    // cache — an absence assertion passes trivially while it is still empty.
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const cached = client
      .getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state.data ?? null))
      .join(" ");
    expect(cached).not.toContain("pw1");
  });

  it("riferisce il messaggio del server quando il nome è già in uso", async () => {
    const { onCreated } = renderDialog();
    fetchMock.mockResolvedValueOnce(fail({ error: "Username or email already in use" }, 409));

    fill("mario", "m@b.it");
    fireEvent.click(screen.getByRole("button", { name: "Crea" }));

    expect(await screen.findByText(/Username or email already in use/)).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
  });
});

describe("AgencyTempPasswordDialog", () => {
  it("mostra la password una volta e si chiude", () => {
    const onClose = vi.fn();
    render(<AgencyTempPasswordDialog password="pw1" onClose={onClose} />);

    expect(screen.getByText("pw1")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Chiudi" })[0]!);
    expect(onClose).toHaveBeenCalled();
  });
});
