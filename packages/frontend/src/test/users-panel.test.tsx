// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { UsersPanel } from "@/components/settings/users-panel";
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

const me = (permissions: string[], id = "u1") => ({
  id,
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

function defaultUsers() {
  return [
    {
      id: "u1",
      username: "anna",
      email: "anna@b.it",
      createdAt: "2026-01-05T10:00:00.000Z",
      roles: [{ id: "r1", name: "Amministratore", isDefault: true }],
      permissions: ["admin:settings", "chat:read"],
    },
    {
      id: "u2",
      username: "bruno",
      email: "bruno@b.it",
      createdAt: "2026-02-11T10:00:00.000Z",
      roles: [{ id: "r2", name: "Editor", isDefault: false }],
      permissions: ["chat:write"],
    },
  ];
}

const roles = [
  {
    id: "r1",
    name: "Amministratore",
    description: "Accesso completo",
    isDefault: true,
    permissions: ["admin:settings"],
    menuSections: [],
  },
  {
    id: "r2",
    name: "Editor",
    description: "Può scrivere",
    isDefault: false,
    permissions: ["chat:write"],
    menuSections: [],
  },
];

let users = defaultUsers();

const quotaUsage = (userId: string) => ({
  userId,
  resetAnchorDate: null,
  tokens: { limit: 100, used: 90, source: "preset" },
  cost: {
    limitCents: 5000,
    limitEur: 50,
    usedCents: 1250,
    nextResetAt: null,
    source: "tier",
    tier: "Standard",
  },
  storage: { limitGb: 10, usedBytes: 2_500_000_000, source: "preset" },
});

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function setup(handler: Handler = () => undefined, permissions = ["admin:settings"]) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(me(permissions));
    if (url === "/api/auth/users") return ok(users);
    if (url === "/api/roles") return ok(roles);
    if (url === "/api/quota/u1") return ok(quotaUsage("u1"));
    if (url === "/api/quota/u2") return ok(quotaUsage("u2"));
    return ok({});
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<UsersPanel />, { wrapper });
  return { client };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

async function card(username: string): Promise<HTMLElement> {
  const node = await screen.findByText(username);
  const item = node.closest("li");
  if (!item) throw new Error(`no card for ${username}`);
  return item;
}

describe("UsersPanel", () => {
  beforeEach(() => {
    users = defaultUsers();
  });

  it("mostra gli utenti con ruolo e data di creazione", async () => {
    setup();
    const anna = await card("anna");
    expect(within(anna).getByText("anna@b.it")).toBeInTheDocument();
    expect(within(anna).getByText("Amministratore")).toBeInTheDocument();
    expect(within(anna).getByText(/2026/)).toBeInTheDocument();
  });

  it("dice quando non ci sono utenti", async () => {
    users = [];
    setup();
    expect(await screen.findByText(/Nessun utente/)).toBeInTheDocument();
  });

  it("mostra l'errore della lista con la possibilità di riprovare", async () => {
    let attempts = 0;
    setup((url) => {
      if (url !== "/api/auth/users") return undefined;
      attempts += 1;
      if (attempts === 1)
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "Internal server error" }),
        } as Response);
      return Promise.resolve(ok(users));
    });

    expect(await screen.findByText(/Non è stato possibile leggere gli utenti/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("anna")).toBeInTheDocument();
  });

  it("etichetta chi non ha ruoli invece di inventarne uno", async () => {
    users = [{ ...defaultUsers()[0]!, id: "u3", username: "carla", roles: [], permissions: [] }];
    setup();
    const carla = await card("carla");
    expect(within(carla).getByText("Nessun ruolo")).toBeInTheDocument();
    expect(within(carla).queryByText("Accesso da amministratore")).toBeNull();
  });

  it("mostra il badge amministratore per chi ha admin:settings", async () => {
    setup();
    const anna = await card("anna");
    expect(within(anna).getByText("Accesso da amministratore")).toBeInTheDocument();
  });

  it("non offre l'eliminazione della propria riga", async () => {
    setup();
    const anna = await card("anna");
    expect(within(anna).queryByRole("button", { name: "Elimina — anna" })).toBeNull();
    const bruno = await card("bruno");
    expect(within(bruno).getByRole("button", { name: "Elimina — bruno" })).toBeInTheDocument();
  });

  it("mostra solo l'azione generica mentre il nome utente resta nel nome accessibile", async () => {
    setup();
    const bruno = await card("bruno");

    const edit = within(bruno).getByRole("button", { name: "Modifica — bruno" });
    expect(edit).toHaveTextContent(/^Modifica$/);

    const reset = within(bruno).getByRole("button", { name: "Reimposta password — bruno" });
    expect(reset).toHaveTextContent(/^Reimposta password$/);

    const remove = within(bruno).getByRole("button", { name: "Elimina — bruno" });
    expect(remove).toHaveTextContent(/^Elimina$/);
  });

  it("elimina un utente dopo conferma", async () => {
    setup((url, init) => {
      if (url === "/api/users/u2" && init.method === "DELETE") {
        users = users.filter((user) => user.id !== "u2");
        return Promise.resolve(ok({ message: "User deleted" }));
      }
      return undefined;
    });
    const bruno = await card("bruno");
    fireEvent.click(within(bruno).getByRole("button", { name: "Elimina — bruno" }));

    const dialog = await screen.findByRole("alertdialog");
    // Both halves of the truth: shared work is transferred, the personal
    // chain is destroyed. Saying only the first would sell a destructive
    // decision on false information.
    expect(within(dialog).getByText(/passa all'amministratore/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/personale/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByText("bruno")).toBeNull());
  });

  it("senza admin:settings non mostra i controlli di scrittura", async () => {
    setup(undefined, ["chat:read"]);
    const bruno = await card("bruno");
    expect(screen.queryByRole("button", { name: "Crea utente" })).toBeNull();
    expect(within(bruno).queryByRole("button", { name: "Modifica — bruno" })).toBeNull();
    expect(within(bruno).queryByRole("button", { name: "Elimina — bruno" })).toBeNull();
  });

  it("apre il dialogo di creazione e di modifica", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Crea utente" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Nome utente")).toHaveProperty("value", "");

    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    const bruno = await card("bruno");
    fireEvent.click(within(bruno).getByRole("button", { name: "Modifica — bruno" }));
    expect(await screen.findByLabelText("Nome utente")).toHaveProperty("value", "bruno");
  });

  it("con agency:users:manage mostra la banda quota e l'azione Gestisci quota", async () => {
    setup(undefined, ["admin:settings", "agency:users:manage"]);
    const bruno = await card("bruno");
    const group = within(bruno).getByRole("group", { name: "Utilizzo quota — bruno" });

    expect(await within(group).findByText("90 / 100")).toBeInTheDocument();
    expect(within(group).getByText("2,5 / 10 GB")).toBeInTheDocument();
    expect(
      within(bruno).getByRole("button", { name: "Gestisci quota — bruno" }),
    ).toBeInTheDocument();
  });

  it("senza agency:users:manage non mostra la quota e non la chiede", async () => {
    setup(undefined, ["admin:settings"]);
    const bruno = await card("bruno");

    expect(within(bruno).queryByRole("group", { name: "Utilizzo quota — bruno" })).toBeNull();
    expect(
      within(bruno).queryByRole("button", { name: "Gestisci quota — bruno" }),
    ).toBeNull();
    expect(calls().some(([url]) => String(url).includes("/api/quota/"))).toBe(false);
  });

  it("con solo agency:users:manage mostra la quota ma non la CRUD utenti", async () => {
    setup(undefined, ["agency:users:manage"]);
    const bruno = await card("bruno");

    expect(
      within(bruno).getByRole("button", { name: "Gestisci quota — bruno" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Crea utente" })).toBeNull();
    expect(within(bruno).queryByRole("button", { name: "Modifica — bruno" })).toBeNull();
    expect(within(bruno).queryByRole("button", { name: "Elimina — bruno" })).toBeNull();
  });

  it("apre il dialogo della quota dalla riga", async () => {
    setup(undefined, ["admin:settings", "agency:users:manage"]);
    const bruno = await card("bruno");

    fireEvent.click(within(bruno).getByRole("button", { name: "Gestisci quota — bruno" }));
    expect(await screen.findByText("Quota di bruno")).toBeInTheDocument();
  });

  it("mostra i primi tre permessi e conta i restanti", async () => {
    users = [
      { ...defaultUsers()[1]!, id: "u4", username: "dino", permissions: ["a", "b", "c", "d", "e"] },
    ];
    setup();
    const dino = await card("dino");

    const preview = within(dino).getByText("a, b, c +2");
    expect(preview).toHaveAttribute("aria-label", "Permessi: a, b, c, d, e");
  });

  it("con tre permessi non aggiunge un conteggio", async () => {
    users = [
      { ...defaultUsers()[1]!, id: "u5", username: "eva", permissions: ["x", "y", "z"] },
    ];
    setup();
    const eva = await card("eva");

    expect(within(eva).getByText("x, y, z").textContent).toBe("x, y, z");
  });

  it("dichiara l'assenza di permessi invece di lasciare il vuoto", async () => {
    users = [
      { ...defaultUsers()[1]!, id: "u6", username: "franco", permissions: [] },
    ];
    setup();
    const franco = await card("franco");

    expect(within(franco).getByText("Nessun permesso")).toBeInTheDocument();
    expect(franco.querySelector('[aria-label^="Permessi:"]')).toBeNull();
  });
});
