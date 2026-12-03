// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { RoleVisibilityDialog } from "@/components/settings/role-visibility-dialog";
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

const role: RoleView = {
  id: "r1",
  name: "Editor",
  description: "Può scrivere",
  isDefault: false,
  permissions: ["chat:read"],
  menuSections: ["chat", "widget"],
};

function sections(overrides: Record<string, unknown> = {}) {
  return {
    sections: [
      { sectionKey: "chat", visible: true, source: "default", canModify: false },
      { sectionKey: "widget", visible: true, source: "override", canModify: false },
      { sectionKey: "profile", visible: true, source: "default", canModify: false },
      { sectionKey: "security", visible: true, source: "default", canModify: true },
      { sectionKey: "advanced", visible: false, source: "override", canModify: false },
      {
        sectionKey: "nonAdminUpload",
        visible: true,
        source: "default",
        canModify: false,
        parentTab: "security",
      },
      ...((overrides["extra"] as unknown[] | undefined) ?? []),
    ],
  };
}

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function renderDialog(handler: Handler = () => undefined) {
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
    if (url === "/api/roles/r1/visibility") return ok(sections());
    return ok({ message: "ok" });
  });
  render(<RoleVisibilityDialog role={role} onClose={onClose} />, { wrapper });
  return { onClose, client };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

function saveBody(): {
  sections: Array<{ sectionKey: string; visible: boolean; canModify?: boolean }>;
} {
  const call = calls().find(([, init]) => init.method === "PUT");
  return JSON.parse(String(call?.[1].body)) as {
    sections: Array<{ sectionKey: string; visible: boolean; canModify?: boolean }>;
  };
}

describe("RoleVisibilityDialog", () => {
  it("mostra le voci di menu che il ruolo ha, tradotte", async () => {
    renderDialog();
    expect(await screen.findByLabelText("Chat")).toBeInTheDocument();
    expect(screen.getByLabelText("Widget")).toBeInTheDocument();
    // Not in the server payload: the role does not have it.
    expect(screen.queryByLabelText("Dashboard")).toBeNull();
    expect(screen.queryByText("chat")).toBeNull();
  });

  it("mostra le sei schede con visibile e modificabile separati", async () => {
    renderDialog();
    const security = await screen.findByLabelText("Sicurezza");
    expect(security).toBeChecked();
    expect(screen.getByLabelText("Sicurezza: modificabile")).toBeChecked();
    expect(screen.getByLabelText("Avanzate")).not.toBeChecked();
    expect(screen.getByLabelText("Profilo")).toBeInTheDocument();
    expect(screen.getByLabelText("LLM e provider")).toBeInTheDocument();
    expect(screen.getByLabelText("Aspetto")).toBeInTheDocument();
    expect(screen.getByLabelText("Il mio team")).toBeInTheDocument();
  });

  it("segna le righe che hanno già una scelta esplicita", async () => {
    renderDialog();
    await screen.findByLabelText("Widget");
    // widget and advanced both carry an explicit row in the fixture.
    expect(screen.getAllByText("Esplicito")).toHaveLength(2);
  });

  it("raggruppa le sottosezioni sotto la loro scheda", async () => {
    renderDialog();
    // The visible switch, not its modify sibling (same label plus a suffix).
    expect(await screen.findByLabelText("Caricamenti non-admin — Sicurezza")).toBeInTheDocument();
  });

  it("salva la visibilità e chiude", async () => {
    const { onClose } = renderDialog();
    fireEvent.click(await screen.findByLabelText("Widget"));
    fireEvent.click(screen.getByRole("button", { name: "Salva visibilità" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const body = saveBody();
    expect(body.sections).toHaveLength(1);
    expect(body.sections[0]).toEqual({ sectionKey: "widget", visible: false });
  });

  it("non invia le righe che nessuno ha toccato", async () => {
    const { onClose } = renderDialog();
    await screen.findByLabelText("Widget");
    fireEvent.click(screen.getByLabelText("Widget"));
    fireEvent.click(screen.getByRole("button", { name: "Salva visibilità" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // Every row written becomes an explicit database row, and `visible: true`
    // on one of them would reveal a section the role's permissions hide.
    const keys = saveBody().sections.map((s) => s.sectionKey);
    expect(keys).toEqual(["widget"]);
  });

  it("per una riga senza scelta esplicita invia il modificabile risolto", async () => {
    const { onClose } = renderDialog();
    fireEvent.click(await screen.findByLabelText("Sicurezza: modificabile"));
    fireEvent.click(screen.getByRole("button", { name: "Salva visibilità" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The row does not exist yet: omitting canModify would create it as a deny.
    expect(saveBody().sections).toEqual([
      { sectionKey: "security", visible: true, canModify: false },
    ]);
  });

  it("non offre il salvataggio quando non è cambiato nulla", async () => {
    renderDialog();
    // Wait for the rows, not for the button: a disabled button during loading
    // would satisfy the assertion for the wrong reason.
    await screen.findByLabelText("Widget");
    expect(screen.getByRole("button", { name: "Salva visibilità" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Widget"));
    expect(screen.getByRole("button", { name: "Salva visibilità" })).toBeEnabled();
  });

  it("nasconde le sottosezioni quando la scheda è spenta", async () => {
    renderDialog();
    expect(await screen.findByLabelText("Caricamenti non-admin — Sicurezza")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Sicurezza"));
    expect(screen.queryByLabelText("Caricamenti non-admin — Sicurezza")).toBeNull();
    expect(screen.getByText(/sottosezioni seguono la scheda/)).toBeInTheDocument();
  });

  it("mostra l'errore di lettura e non offre il salvataggio", async () => {
    renderDialog((url) =>
      url === "/api/roles/r1/visibility"
        ? Promise.resolve({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );

    expect(
      await screen.findByText(/Non è stato possibile leggere la visibilità/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva visibilità" })).toBeNull();
  });

  it("mostra il messaggio del server al salvataggio fallito", async () => {
    renderDialog((url, init) =>
      url === "/api/roles/r1/visibility" && init.method === "PUT"
        ? Promise.resolve({
            ok: false,
            status: 400,
            statusText: "Bad Request",
            json: async () => ({ error: "Unknown section key" }),
          } as Response)
        : undefined,
    );
    fireEvent.click(await screen.findByLabelText("Widget"));
    fireEvent.click(screen.getByRole("button", { name: "Salva visibilità" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Unknown section key");
  });
});
