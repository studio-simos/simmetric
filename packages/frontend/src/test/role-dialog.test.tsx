// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { RoleDialog } from "@/components/settings/role-dialog";
import { setToken } from "@/lib/auth-token";
import type { RoleView } from "@/lib/role-view";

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

const editor: RoleView = {
  id: "r2",
  name: "Editor",
  description: "Può scrivere",
  isDefault: false,
  permissions: ["chat:read"],
  menuSections: ["chat"],
};

const adminRole: RoleView = {
  id: "r1",
  name: "Amministratore",
  description: null,
  isDefault: true,
  permissions: ["admin:roles"],
  menuSections: ["settings"],
};

type Handler = (url: string, init: RequestInit) => Response | undefined;

function renderDialog(role: RoleView | null = null, handler: Handler = () => undefined) {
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
    if (url === "/api/roles/r2") return ok(editor);
    if (url === "/api/roles/r1") return ok(adminRole);
    if (role) return ok(role);
    return ok(editor, 201);
  });
  render(<RoleDialog role={role} onClose={onClose} />, { wrapper });
  return { onClose, client };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

/** Bodies are indexed by endpoint: the first call of an edit is the GET. */
function bodyOf(pattern: RegExp): unknown {
  const call = calls().find(
    ([url, init]) => pattern.test(String(url)) && (init.method ?? "GET") !== "GET",
  );
  return JSON.parse(String(call?.[1].body));
}

describe("RoleDialog", () => {
  it("crea un ruolo con nome e descrizione", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Revisore" } });
    fireEvent.change(screen.getByLabelText("Descrizione"), { target: { value: "Legge e basta" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea ruolo" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls()[0]?.[0]).toBe("/api/roles");
    expect(bodyOf(/\/api\/roles$/)).toMatchObject({
      name: "Revisore",
      description: "Legge e basta",
    });
  });

  it("salva anche le voci di menu scelte alla creazione", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Revisore" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Documenti" }));
    fireEvent.click(screen.getByRole("button", { name: "Crea ruolo" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The create endpoint has no menuSections field: a second request lands them.
    const menuCall = calls().find(([url]) => String(url).endsWith("/menu-sections"));
    expect(menuCall).toBeTruthy();
    expect(String(menuCall?.[0])).toBe("/api/roles/r2/menu-sections");
    expect(JSON.parse(String(menuCall?.[1].body))).toEqual({ menuSections: ["documents"] });
  });

  it("non invia con un nome vuoto", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Crea ruolo" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Il nome è obbligatorio");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("rilegge il ruolo dal server prima di modificarlo", async () => {
    renderDialog(editor);
    await screen.findByLabelText("Nome");
    expect(calls().some(([url]) => String(url) === "/api/roles/r2")).toBe(true);
  });

  it("non permette di rinominare il ruolo predefinito", async () => {
    renderDialog(adminRole);
    expect(await screen.findByLabelText("Nome")).toBeDisabled();
  });

  it("salva permessi di due gruppi e due voci di menu", async () => {
    const { onClose } = renderDialog(editor);
    fireEvent.click(await screen.findByRole("checkbox", { name: "chat:write" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "document:read" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Documenti" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const patch = bodyOf(/\/api\/roles\/r2$/) as { permissionNames: string[] };
    expect(patch.permissionNames).toEqual(["chat:read", "chat:write", "document:read"]);
    expect(bodyOf(/\/menu-sections$/)).toEqual({ menuSections: ["chat", "documents"] });
  });

  it("conserva un permesso sconosciuto nel salvataggio", async () => {
    const { onClose } = renderDialog(editor, (url) =>
      url === "/api/roles/r2"
        ? ok({ ...editor, permissions: ["chat:read", "futuro:permesso"] })
        : undefined,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const patch = bodyOf(/\/api\/roles\/r2$/) as { permissionNames: string[] };
    expect(patch.permissionNames).toContain("futuro:permesso");
  });

  it("non chiama /menu-sections quando le voci non cambiano", async () => {
    const { onClose } = renderDialog(editor);
    fireEvent.change(await screen.findByLabelText("Descrizione"), { target: { value: "Nuova" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const menuCalls = calls().filter(([url]) => String(url).endsWith("/menu-sections"));
    expect(menuCalls).toHaveLength(0);
  });

  it("dice che le voci di menu non sono state salvate", async () => {
    renderDialog(editor, (url, init) =>
      url === "/api/roles/r2/menu-sections" && init.method === "PUT"
        ? ({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "Documenti" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/voci di menu/i);
  });

  it("seleziona e deseleziona un intero gruppo", async () => {
    renderDialog(editor);
    const all = await screen.findByRole("checkbox", { name: "Seleziona tutti i permessi di Chat" });

    fireEvent.click(all);
    expect(screen.getByRole("checkbox", { name: "chat:write" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "chat:delete" })).toBeChecked();

    fireEvent.click(all);
    expect(screen.getByRole("checkbox", { name: "chat:read" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "chat:delete" })).not.toBeChecked();
  });

  it("salva anche senza nessun permesso selezionato", async () => {
    const { onClose } = renderDialog(editor);
    fireEvent.click(await screen.findByRole("checkbox", { name: "chat:read" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((bodyOf(/\/api\/roles\/r2$/) as { permissionNames: string[] }).permissionNames).toEqual(
      [],
    );
  });

  it("mostra il messaggio del server", async () => {
    renderDialog(null, (url, init) =>
      url === "/api/roles" && init.method === "POST"
        ? ({
            ok: false,
            status: 400,
            statusText: "Bad Request",
            json: async () => ({ error: "Invalid roleId" }),
          } as Response)
        : undefined,
    );
    fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea ruolo" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid roleId");
  });
});
