// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { TeamPanel } from "@/components/settings/team-panel";
import { setToken } from "@/lib/auth-token";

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

interface Fixture {
  permissions?: string[];
  settingsModify?: string[];
  meStatus?: number;
  sectionsStatus?: number;
  users?: unknown[];
  ceiling?: unknown;
}

const mario = {
  id: "s1",
  username: "mario",
  email: "m@b.it",
  disabledAt: null,
  mustChangePassword: false,
  createdAt: "2026-11-01T10:00:00.000Z",
  permissions: [],
};

function respond(fixture: Fixture) {
  fetchMock.mockImplementation(async (url: string) => {
    const json = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: status < 400 ? "OK" : "Error",
      json: async () => body,
    });
    if (url.endsWith("/auth/me")) {
      const status = fixture.meStatus ?? 200;
      return status >= 400
        ? json({ error: "boom" }, status)
        : json({
            id: "a1",
            username: "agenzia",
            email: "a@b.it",
            firstName: null,
            lastName: null,
            avatar: null,
            customInstructions: null,
            textSize: null,
            mustChangePassword: false,
            hasOnboarded: true,
            roles: [],
            permissions: fixture.permissions ?? ["agency:users:manage"],
          });
    }
    if (url.endsWith("/roles/me/menu-sections")) {
      const sectionsStatus = fixture.sectionsStatus ?? 200;
      if (sectionsStatus >= 400) return json({ error: "boom" }, sectionsStatus);
      return json({
        menuSections: [],
        settingsSections: [],
        settingsModify: fixture.settingsModify ?? ["team"],
        settingsSubSections: [],
        settingsSubSectionModify: [],
      });
    }
    if (url.endsWith("/agency/users")) {
      return json({ users: fixture.users ?? [mario] });
    }
    if (url.endsWith("/agency/ceiling")) {
      return json(fixture.ceiling ?? { maxSponsoredUsers: 5, active: 1, remaining: 4 });
    }
    return json({});
  });
}

function renderPanel(fixture: Fixture = {}) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<TeamPanel />, { wrapper });
  return { client };
}

function agencyCalls(): string[] {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>)
    .map(([url]) => url)
    .filter((url) => url.includes("/api/agency/"));
}

describe("TeamPanel", () => {
  it("dice che la sezione è riservata e non chiede niente al server", async () => {
    renderPanel({ permissions: [] });

    expect(
      await screen.findByText("Questa sezione è riservata a chi gestisce gli utenti dell'agenzia."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(agencyCalls()).toEqual([]);
  });

  it("con il permesso ma senza la sezione modificabile non offre la creazione", async () => {
    renderPanel({ settingsModify: [] });

    expect(await screen.findByText(/non è modificabile per il tuo ruolo/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nuovo utente" })).toBeNull();
    // Reading is still allowed, so the list must still be asked for.
    expect(agencyCalls()).toContain("/api/agency/users");
  });

  it("con la sezione modificabile mostra il pulsante di creazione", async () => {
    renderPanel({ settingsModify: ["team"] });
    expect(await screen.findByRole("button", { name: "Nuovo utente" })).toBeInTheDocument();
  });

  it("elenca gli utenti con stato e soffitto", async () => {
    renderPanel({
      users: [
        mario,
        {
          ...mario,
          id: "s2",
          username: "luisa",
          email: "l@b.it",
          disabledAt: "2026-11-02T09:00:00.000Z",
        },
        { ...mario, id: "s3", username: "gianni", email: "g@b.it", mustChangePassword: true },
      ],
      ceiling: { maxSponsoredUsers: 5, active: 3, remaining: 2 },
    });

    expect(await screen.findByText("mario")).toBeInTheDocument();
    expect(screen.getByText("l@b.it")).toBeInTheDocument();
    expect(screen.getByText("Sospeso")).toBeInTheDocument();
    expect(screen.getByText("In attesa di cambio password")).toBeInTheDocument();
    expect(screen.getByText(/3 di 5/)).toBeInTheDocument();
  });

  it("sospende solo dopo la conferma", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Sospendi" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Sospendere questo utente?")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/disable"))).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: "Sospendi l'utente" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/agency/users/s1/disable")),
      ).toBe(true),
    );
  });

  it("non rimuove dal team se annulli la conferma", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi dal team" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Rimuovere questo utente dal team?")).toBeInTheDocument();

    const removeCalls = () =>
      (fetchMock.mock.calls as Array<[string, RequestInit | undefined]>).filter(
        ([url, init]) =>
          String(url).endsWith("/agency/users/s1") && init?.method === "DELETE",
      );
    expect(removeCalls()).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Annulla" }));
    expect(removeCalls()).toHaveLength(0);
  });

  it("rimuove dal team solo dopo la conferma e lo dice", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi dal team" }));

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Rimuovi dal team" }));

    await waitFor(() =>
      expect(
        (fetchMock.mock.calls as Array<[string, RequestInit | undefined]>).some(
          ([url, init]) =>
            String(url).endsWith("/agency/users/s1") && init?.method === "DELETE",
        ),
      ).toBe(true),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Utente rimosso dal team.");
  });

  it("riattiva senza chiedere conferma", async () => {
    renderPanel({
      users: [{ ...mario, disabledAt: "2026-11-02T09:00:00.000Z" }],
    });

    fireEvent.click(await screen.findByRole("button", { name: "Riattiva" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/agency/users/s1/enable")),
      ).toBe(true),
    );
  });

  it("azzerra la password dopo la conferma e la mostra una volta", async () => {
    renderPanel();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/reset-password")) {
        return { ok: true, status: 200, json: async () => ({ tempPassword: "temp-1" }) };
      }
      if (url.endsWith("/agency/users")) {
        return { ok: true, status: 200, json: async () => ({ users: [mario] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    fireEvent.click(await screen.findByRole("button", { name: "Reimposta password" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText("Azzerare la password?")).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "Azzera la password" }));

    const temp = await screen.findByRole("dialog");
    expect(within(temp).getByText("temp-1")).toBeInTheDocument();
    fireEvent.click(within(temp).getAllByRole("button", { name: "Chiudi" })[0]!);
    await waitFor(() => expect(screen.queryByText("temp-1")).toBeNull());
  });

  it("dopo la creazione con password generata la mostra una volta", async () => {
    renderPanel();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/agency/users")) {
        return { ok: true, status: 200, json: async () => ({ users: [mario] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    fireEvent.click(await screen.findByRole("button", { name: "Nuovo utente" }));
    const create = await screen.findByRole("dialog");

    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/agency/users")) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            user: { id: "s9", username: "nuovo", email: "n@b.it", mustChangePassword: true },
            generatedPassword: "pw-9",
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    fireEvent.change(within(create).getByLabelText("Nome utente"), { target: { value: "nuovo" } });
    fireEvent.change(within(create).getByLabelText("Email"), { target: { value: "n@b.it" } });
    fireEvent.click(within(create).getByRole("button", { name: "Crea" }));

    expect(await screen.findByText("pw-9")).toBeInTheDocument();
  });

  it("una sezione illeggibile non è un ruolo che non può modificare", async () => {
    renderPanel({ sectionsStatus: 500 });

    expect(
      await screen.findByText(/Non è stato possibile verificare i tuoi permessi/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/non è modificabile per il tuo ruolo/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("non dichiara un soffitto che non conosce quando il massimo è zero", async () => {
    renderPanel({
      users: [mario, { ...mario, id: "s2", username: "luisa" }],
      ceiling: { maxSponsoredUsers: 0, active: 2, remaining: 0 },
    });

    expect(await screen.findByText("Utenti attivi: 2")).toBeInTheDocument();
    expect(screen.queryByText(/di 0/)).toBeNull();
  });

  it("la password temporanea non resta nella cache delle mutazioni", async () => {
    const { client } = renderPanel();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/reset-password")) {
        return { ok: true, status: 200, json: async () => ({ tempPassword: "temp-1" }) };
      }
      if (url.endsWith("/agency/users")) {
        return { ok: true, status: 200, json: async () => ({ users: [mario] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    fireEvent.click(await screen.findByRole("button", { name: "Reimposta password" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Azzera la password" }));

    const temp = await screen.findByRole("dialog");
    fireEvent.click(within(temp).getAllByRole("button", { name: "Chiudi" })[0]!);
    await waitFor(() => expect(screen.queryByText("temp-1")).toBeNull());

    const cached = client
      .getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state.data ?? null))
      .join(" ");
    expect(cached).not.toContain("temp-1");
  });

  it("un profilo illeggibile non è un permesso mancante", async () => {
    renderPanel({ meStatus: 500 });

    expect(
      await screen.findByText("Non è stato possibile leggere il tuo profilo."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Questa sezione è riservata a chi gestisce gli utenti dell'agenzia."),
    ).toBeNull();
  });
});
