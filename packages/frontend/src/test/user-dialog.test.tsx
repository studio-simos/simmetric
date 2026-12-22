// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { UserDialog } from "@/components/settings/user-dialog";
import { setToken } from "@/lib/auth-token";
import type { AdminUser } from "@/lib/user-types";

const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn() },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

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
  {
    id: "r3",
    name: "Revisore",
    description: "Legge e basta",
    isDefault: false,
    permissions: ["chat:read"],
    menuSections: [],
  },
];

const bruno: AdminUser = {
  id: "u2",
  username: "bruno",
  email: "bruno@b.it",
  createdAt: "2026-02-11T10:00:00.000Z",
  roles: [{ id: "r1", name: "Amministratore", isDefault: true }],
  permissions: ["admin:settings"],
  maxSponsoredUsers: null,
};

type Handler = (url: string, init: RequestInit) => Response | undefined;

function renderDialog(user: AdminUser | null = null, handler: Handler = () => undefined) {
  const onClose = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/roles") return ok(roles);
    if (url === "/api/users/u2") return ok(bruno);
    return ok({ userId: "u9" }, 201);
  });
  render(<UserDialog user={user} onClose={onClose} />, { wrapper });
  return { onClose, client };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

function postTo(suffix: string): Array<[string, RequestInit]> {
  return calls().filter(
    ([url, init]) => String(url).endsWith(suffix) && (init.method ?? "GET") !== "GET",
  );
}

function fillCreate() {
  fireEvent.change(screen.getByLabelText("Nome utente"), { target: { value: "carla" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "carla@b.it" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "segretissima" } });
}

describe("UserDialog", () => {
  it("crea un utente con il ruolo scelto", async () => {
    const { onClose } = renderDialog();
    fillCreate();
    fireEvent.click(await screen.findByRole("radio", { name: "Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Crea utente" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = postTo("/auth/admin-register")[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/admin-register");
    // The server resolves the role by NAME: an id would create a roleless user.
    expect(JSON.parse(String(init.body))).toEqual({
      username: "carla",
      email: "carla@b.it",
      password: "segretissima",
      role: "Editor",
    });
  });

  it("non invia con una password corta", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome utente"), { target: { value: "carla" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "carla@b.it" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "corta" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea utente" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/almeno 8 caratteri/);
    expect(postTo("/auth/admin-register")).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("non invia con un'email non valida", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome utente"), { target: { value: "carla" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "carla" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "segretissima" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea utente" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/email/i);
    expect(postTo("/auth/admin-register")).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("in modifica non chiede la password", async () => {
    renderDialog(bruno);
    expect(await screen.findByLabelText("Nome utente")).toHaveProperty("value", "bruno");
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("in creazione non mostra il campo dei sottoutenti massimi", async () => {
    renderDialog();
    expect(await screen.findByLabelText("Nome utente")).toBeInTheDocument();
    expect(screen.queryByLabelText("Sottoutenti massimi")).toBeNull();
  });

  it("in modifica precompila il tetto con null come campo vuoto", async () => {
    renderDialog(bruno);
    expect(await screen.findByLabelText("Sottoutenti massimi")).toHaveProperty("value", "");
  });

  it("in modifica precompila il tetto con zero", async () => {
    renderDialog({ ...bruno, maxSponsoredUsers: 0 });
    expect(await screen.findByLabelText("Sottoutenti massimi")).toHaveProperty("value", "0");
  });

  it("in modifica precompila il tetto con un intero positivo", async () => {
    renderDialog({ ...bruno, maxSponsoredUsers: 5 });
    expect(await screen.findByLabelText("Sottoutenti massimi")).toHaveProperty("value", "5");
  });

  it("con il campo vuoto invia null e non zero", async () => {
    const { onClose } = renderDialog(bruno);
    await screen.findByLabelText("Sottoutenti massimi");
    await screen.findByRole("radio", { name: "Amministratore" });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = postTo("/users/u2")[0] as [string, RequestInit];
    expect(url).toBe("/api/users/u2");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "bruno",
      email: "bruno@b.it",
      maxSponsoredUsers: null,
    });
  });

  it("invia il numero intero scritto nel campo", async () => {
    const { onClose } = renderDialog(bruno);
    fireEvent.change(await screen.findByLabelText("Sottoutenti massimi"), {
      target: { value: "5" },
    });
    await screen.findByRole("radio", { name: "Amministratore" });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [, init] = postTo("/users/u2")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))["maxSponsoredUsers"]).toBe(5);
  });

  it("accetta zero come tetto esplicito", async () => {
    const { onClose } = renderDialog(bruno);
    fireEvent.change(await screen.findByLabelText("Sottoutenti massimi"), {
      target: { value: "0" },
    });
    await screen.findByRole("radio", { name: "Amministratore" });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [, init] = postTo("/users/u2")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))["maxSponsoredUsers"]).toBe(0);
  });

  it.each(["-1", "3.5", "1e3"])("rifiuta %s e non invia nulla", async (bad) => {
    const { onClose } = renderDialog(bruno);
    fireEvent.change(await screen.findByLabelText("Sottoutenti massimi"), {
      target: { value: bad },
    });
    await screen.findByRole("radio", { name: "Amministratore" });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Inserisci un numero intero maggiore o uguale a 0, oppure lascia vuoto il campo.",
    );
    expect(postTo("/users/u2")).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("rifiuta un valore non numerico e non invia nulla", async () => {
    const { onClose } = renderDialog(bruno);
    const input = await screen.findByLabelText("Sottoutenti massimi");
    await screen.findByRole("radio", { name: "Amministratore" });
    // jsdom sanitizes a number input's invalid value to "", so bypass the
    // sanitizer the way a programmatic or autofill draft could carry it.
    Object.defineProperty(input, "value", { configurable: true, get: () => "abc" });
    fireEvent.change(input);
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Inserisci un numero intero maggiore o uguale a 0, oppure lascia vuoto il campo.",
    );
    expect(postTo("/users/u2")).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("durante il salvataggio mantiene il valore e disabilita i pulsanti", async () => {
    renderDialog(bruno, (url, init) => {
      if (url === "/api/users/u2" && init.method === "PUT") {
        return new Promise<Response>(() => {}) as unknown as Response;
      }
      return undefined;
    });
    const input = await screen.findByLabelText("Sottoutenti massimi");
    fireEvent.change(input, { target: { value: "5" } });
    await screen.findByRole("radio", { name: "Amministratore" });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("button", { name: "Salvataggio…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(input).toHaveProperty("value", "5");
  });

  it("cambia il ruolo revocando il vecchio e assegnando il nuovo", async () => {
    const { onClose } = renderDialog(bruno);
    fireEvent.click(await screen.findByRole("radio", { name: "Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const assign = postTo("/roles/assign")[0] as [string, RequestInit];
    const revoke = postTo("/roles/revoke")[0] as [string, RequestInit];
    expect(JSON.parse(String(assign[1].body))).toEqual({ userId: "u2", roleId: "r2" });
    expect(JSON.parse(String(revoke[1].body))).toEqual({ userId: "u2", roleId: "r1" });
  });

  it("non tocca i ruoli quando il ruolo non cambia", async () => {
    const { onClose } = renderDialog(bruno);
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "bruno2@b.it" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(postTo("/roles/assign")).toHaveLength(0);
    expect(postTo("/roles/revoke")).toHaveLength(0);
  });

  it("non tocca i ruoli che non mostra, quando ne ha più di uno", async () => {
    const multi: AdminUser = {
      ...bruno,
      roles: [
        { id: "r1", name: "Amministratore", isDefault: true },
        { id: "r2", name: "Editor", isDefault: false },
      ],
    };
    const { onClose } = renderDialog(multi);
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "bruno2@b.it" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The radio shows one role; the other one was never on screen and must
    // survive a save that was not about roles at all.
    expect(postTo("/roles/assign")).toHaveLength(0);
    expect(postTo("/roles/revoke")).toHaveLength(0);
  });

  it("cambiando ruolo revoca solo quello che mostrava", async () => {
    const multi: AdminUser = {
      ...bruno,
      roles: [
        { id: "r1", name: "Amministratore", isDefault: true },
        { id: "r2", name: "Editor", isDefault: false },
      ],
    };
    const { onClose } = renderDialog(multi);
    fireEvent.click(await screen.findByRole("radio", { name: "Revisore" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(JSON.parse(String(postTo("/roles/assign")[0]?.[1].body))).toEqual({
      userId: "u2",
      roleId: "r3",
    });
    // r2 was never displayed: only the role the radio replaced goes away.
    const revokes = postTo("/roles/revoke");
    expect(revokes).toHaveLength(1);
    expect(JSON.parse(String(revokes[0]?.[1].body))).toEqual({ userId: "u2", roleId: "r1" });
  });

  it("dice che i dati sono salvati ma il ruolo no", async () => {
    renderDialog(bruno, (url) =>
      url === "/api/roles/assign"
        ? ({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );
    fireEvent.click(await screen.findByRole("radio", { name: "Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/ruolo/i);
  });

  it("quando la revoca fallisce dice che il nuovo ruolo è già assegnato", async () => {
    renderDialog(bruno, (url) =>
      url === "/api/roles/revoke"
        ? ({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );
    fireEvent.click(await screen.findByRole("radio", { name: "Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    // The assign landed: telling the admin "the role was not saved" would be
    // false, and they would stop looking at a person who now has two roles.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/assegnato/i);
    expect(alert).toHaveTextContent(/vecchio|non è stato rimosso/i);
  });

  it("non lascia creare con un ruolo mentre i ruoli non sono leggibili", async () => {
    renderDialog(null, (url) =>
      url === "/api/roles"
        ? ({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );

    expect(await screen.findByText(/Non è stato possibile leggere i ruoli/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Crea utente" })).toBeDisabled();
  });

  it("mostra il messaggio del server", async () => {
    renderDialog(null, (url) =>
      url === "/api/auth/admin-register"
        ? ({
            ok: false,
            status: 400,
            statusText: "Bad Request",
            json: async () => ({ error: "Username or email already in use" }),
          } as Response)
        : undefined,
    );
    fillCreate();
    await screen.findByRole("radio", { name: "Editor" });
    fireEvent.click(screen.getByRole("button", { name: "Crea utente" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Username or email already in use");
  });

  it("spiega la lista dei ruoli e segna quello predefinito", async () => {
    renderDialog();

    expect(await screen.findByText(/Il ruolo scelto decide i permessi/)).toBeInTheDocument();

    const defaultLabel = screen.getByText("Amministratore");
    expect(
      within(defaultLabel.parentElement as HTMLElement).getByText("predefinito"),
    ).toBeInTheDocument();

    const otherLabel = screen.getByText("Editor");
    expect(
      within(otherLabel.parentElement as HTMLElement).queryByText("predefinito"),
    ).toBeNull();
  });
});
