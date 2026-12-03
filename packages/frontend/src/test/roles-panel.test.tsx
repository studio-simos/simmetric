// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { RolesPanel } from "@/components/settings/roles-panel";
import { setToken } from "@/lib/auth-token";

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (message: string) => toastError(message) },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastError.mockReset();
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
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions,
});

function defaultRoles() {
  return [
    {
      id: "r1",
      name: "Amministratore",
      description: "Accesso completo",
      isDefault: true,
      permissions: ["admin:roles", "chat:read"],
      menuSections: ["chat", "settings"],
    },
    {
      id: "r2",
      name: "Editor",
      description: "Può scrivere",
      isDefault: false,
      permissions: ["chat:write"],
      menuSections: ["chat"],
    },
  ];
}

let roles = defaultRoles();

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function setup(handler: Handler = () => undefined, permissions = ["admin:settings"]) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(me(permissions));
    if (url === "/api/roles") return ok(roles);
    if (url === "/api/roles/r1") return ok(roles[0]);
    if (url === "/api/roles/r2") return ok(roles[1]);
    return ok({});
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<RolesPanel />, { wrapper });
  return { client };
}

async function card(name: string): Promise<HTMLElement> {
  const node = await screen.findByText(name);
  const item = node.closest("li");
  if (!item) throw new Error(`no card for ${name}`);
  return item;
}

describe("RolesPanel", () => {
  beforeEach(() => {
    roles = defaultRoles();
  });

  it("mostra i ruoli con nome, descrizione e conteggi", async () => {
    setup();
    const admin = await card("Amministratore");
    expect(within(admin).getByText("Accesso completo")).toBeInTheDocument();
    expect(within(admin).getByText("Predefinito")).toBeInTheDocument();
    expect(within(admin).getByText("2 permessi")).toBeInTheDocument();
    expect(within(admin).getByText("2 voci di menu")).toBeInTheDocument();
  });

  it("dice quando non ci sono ruoli", async () => {
    roles = [];
    setup();
    expect(await screen.findByText(/Nessun ruolo/)).toBeInTheDocument();
  });

  it("mostra l'errore della lista con la possibilità di riprovare", async () => {
    let attempts = 0;
    setup((url) => {
      if (url !== "/api/roles") return undefined;
      attempts += 1;
      if (attempts === 1)
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "Internal server error" }),
        } as Response);
      return Promise.resolve(ok(roles));
    });

    expect(await screen.findByText(/Non è stato possibile leggere i ruoli/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("Amministratore")).toBeInTheDocument();
  });

  it("elimina un ruolo dopo conferma", async () => {
    setup((url, init) => {
      if (url === "/api/roles/r2" && init.method === "DELETE") {
        roles = roles.filter((role) => role.id !== "r2");
        return Promise.resolve(ok({ message: "Role deleted" }));
      }
      return undefined;
    });
    const editor = await card("Editor");
    fireEvent.click(within(editor).getByRole("button", { name: "Elimina — Editor" }));

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByText("Editor")).toBeNull());
  });

  it("non offre l'eliminazione del ruolo predefinito", async () => {
    setup();
    const admin = await card("Amministratore");
    expect(within(admin).queryByRole("button", { name: "Elimina — Amministratore" })).toBeNull();
  });

  it("mostra solo l'azione generica mentre il nome resta nel nome accessibile", async () => {
    setup();
    const editor = await card("Editor");

    const edit = within(editor).getByRole("button", { name: "Modifica — Editor" });
    expect(edit).toHaveTextContent(/^Modifica$/);

    const visibility = within(editor).getByRole("button", { name: "Visibilità — Editor" });
    expect(visibility).toHaveTextContent(/^Visibilità$/);

    const remove = within(editor).getByRole("button", { name: "Elimina — Editor" });
    expect(remove).toHaveTextContent(/^Elimina$/);
  });

  it("senza admin:settings non mostra i controlli di scrittura", async () => {
    // admin:roles exists in the vocabulary but is not what the server checks:
    // every /roles route is requireAdmin, i.e. admin:settings.
    setup(undefined, ["admin:roles"]);
    const editor = await card("Editor");
    expect(screen.queryByRole("button", { name: "Crea ruolo" })).toBeNull();
    expect(within(editor).queryByRole("button", { name: "Modifica — Editor" })).toBeNull();
    expect(within(editor).queryByRole("button", { name: "Elimina — Editor" })).toBeNull();
    expect(within(editor).queryByRole("button", { name: "Visibilità — Editor" })).toBeNull();
  });

  it("apre il dialog di visibilità di un ruolo", async () => {
    setup();
    const editor = await card("Editor");
    fireEvent.click(within(editor).getByRole("button", { name: "Visibilità — Editor" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Visibilità di Editor")).toBeInTheDocument();
  });

  it("apre il dialog di creazione e di modifica", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Crea ruolo" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Nome")).toHaveProperty("value", "");

    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    const editor = await card("Editor");
    fireEvent.click(within(editor).getByRole("button", { name: "Modifica — Editor" }));
    expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Editor");
  });
});
