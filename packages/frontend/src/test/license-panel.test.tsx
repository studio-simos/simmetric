// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { LicensePanel } from "@/components/settings/license-panel";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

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
  meStatus?: number;
  status?: unknown;
  statusCode?: number;
  onSave?: (body: unknown) => { body: unknown; status: number };
  onClear?: () => { body: unknown; status: number };
}

const slotStatus = {
  source: "slot",
  tier: "enterprise",
  licensee: "ACME Srl",
  expiresAt: "2027-01-31T00:00:00.000Z",
  reason: "ok",
  envLicenseKeyPresent: false,
};

function respond(fixture: Fixture) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      statusText: status < 400 ? "OK" : "Error",
      json: async () => body,
    });
    if (url.endsWith("/auth/me")) {
      const status = fixture.meStatus ?? 200;
      return status >= 400
        ? reply({ error: "boom" }, status)
        : reply({
            id: "a1",
            username: "admin",
            email: "a@b.it",
            firstName: null,
            lastName: null,
            avatar: null,
            customInstructions: null,
            textSize: null,
            mustChangePassword: false,
            hasOnboarded: true,
            roles: [],
            permissions: fixture.permissions ?? ["admin:settings"],
          });
    }
    if (url.endsWith("/license/instance") && init?.method === "PUT") {
      const answer = fixture.onSave?.(JSON.parse(String(init.body))) ?? {
        body: { tier: "enterprise" },
        status: 200,
      };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/license/instance") && init?.method === "DELETE") {
      const answer = fixture.onClear?.() ?? { body: { tier: "community" }, status: 200 };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/license/instance")) {
      return reply(fixture.status ?? slotStatus, fixture.statusCode ?? 200);
    }
    return reply({});
  });
}

const clientRef: { current: QueryClient | null } = { current: null };

function renderPanel(fixture: Fixture = {}) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clientRef.current = client;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<LicensePanel />, { wrapper });
}

function deletes(): number {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => init?.method === "DELETE",
  ).length;
}

function licenseCalls(): string[] {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>)
    .map(([url]) => url)
    .filter((url) => url.includes("/api/license/"));
}

describe("LicensePanel", () => {
  it("dice che la sezione è riservata e non legge niente", async () => {
    renderPanel({ permissions: [] });

    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(licenseCalls()).toEqual([]);
  });

  it("un profilo illeggibile non è un permesso mancante", async () => {
    renderPanel({ meStatus: 500 });

    expect(
      await screen.findByText("Non è stato possibile leggere il tuo profilo."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Questa sezione è riservata agli amministratori.")).toBeNull();
  });

  it("mostra tier, sorgente, licenziato e scadenza", async () => {
    renderPanel();

    expect(await screen.findByText("ACME Srl")).toBeInTheDocument();
    expect(screen.getByText("Enterprise")).toBeInTheDocument();
    expect(screen.getByText("Chiave incollata")).toBeInTheDocument();
    expect(screen.getByText(/2027/)).toBeInTheDocument();
  });

  it("distingue una licenza che non scade da una scadenza sconosciuta", async () => {
    renderPanel({ status: { ...slotStatus, expiresAt: null } });
    expect(await screen.findByText("Non scade")).toBeInTheDocument();
  });

  it("non dichiara «non scade» una data che non riesce a leggere", async () => {
    renderPanel({ status: { ...slotStatus, expiresAt: "non una data" } });

    expect(await screen.findByText("Non leggibile")).toBeInTheDocument();
    expect(screen.queryByText("Non scade")).toBeNull();
  });

  it("un'installazione Community non ha una licenza che non scade", async () => {
    renderPanel({
      status: {
        source: "community",
        tier: "community",
        licensee: null,
        expiresAt: null,
        reason: "missing",
        envLicenseKeyPresent: false,
      },
    });

    await screen.findByText("Community");
    expect(screen.queryByText("Non scade")).toBeNull();
  });

  it("la chiave non resta nella cache delle mutazioni dopo il salvataggio", async () => {
    renderPanel({ onSave: () => ({ body: { tier: "enterprise" }, status: 200 }) });

    const field = await screen.findByLabelText("Incolla una chiave di licenza");
    fireEvent.change(field, { target: { value: "jwt-segreta" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Licenza attivata."));
    const cached = clientRef.current
      ?.getMutationCache()
      .getAll()
      .map((mutation) =>
        JSON.stringify({ data: mutation.state.data, variables: mutation.state.variables }),
      )
      .join(" ");
    expect(cached).not.toContain("jwt-segreta");
  });

  it("la chiave non resta nella cache nemmeno quando il server la rifiuta", async () => {
    renderPanel({
      onSave: () => ({ body: { error: "License key rejected", reason: "invalid" }, status: 400 }),
    });

    const field = await screen.findByLabelText("Incolla una chiave di licenza");
    fireEvent.change(field, { target: { value: "jwt-segreta" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e salva" }));

    await screen.findByText(/non valida/i);
    const cached = clientRef.current
      ?.getMutationCache()
      .getAll()
      .map((mutation) =>
        JSON.stringify({ data: mutation.state.data, variables: mutation.state.variables }),
      )
      .join(" ");
    expect(cached).not.toContain("jwt-segreta");
  });

  it("non avverte quando non è stato incollato niente", async () => {
    renderPanel({ status: { ...slotStatus, source: "env", reason: "missing", expiresAt: null } });

    await screen.findByText("Da .env");
    expect(screen.queryByText(/non è attiva/i)).toBeNull();
    expect(screen.getByText(/arriva dal file \.env/i)).toBeInTheDocument();
  });

  it("avverte quando la chiave incollata è stata rifiutata", async () => {
    renderPanel({ status: { ...slotStatus, source: "community", reason: "expired" } });

    expect(
      await screen.findByText(/La chiave incollata non è attiva: scaduta\./),
    ).toBeInTheDocument();
  });

  it("salva la chiave, svuota il campo e ricarica lo stato", async () => {
    renderPanel({
      onSave: () => ({ body: { tier: "enterprise", licensee: "ACME" }, status: 200 }),
    });

    const field = await screen.findByLabelText("Incolla una chiave di licenza");
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "  jwt-key  " } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Licenza attivata."));
    const put = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
      ([, init]) => init?.method === "PUT",
    );
    expect(JSON.parse(String(put?.[1].body))).toEqual({ licenseKey: "jwt-key" });
    expect(field).toHaveValue("");
  });

  it("riferisce il motivo del rifiuto e non perde la chiave incollata", async () => {
    renderPanel({
      onSave: () => ({ body: { error: "License key rejected", reason: "expired" }, status: 400 }),
    });

    const field = await screen.findByLabelText("Incolla una chiave di licenza");
    fireEvent.change(field, { target: { value: "jwt-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e salva" }));

    expect(await screen.findByText(/scaduta/i)).toBeInTheDocument();
    expect(field).toHaveValue("jwt-key");
  });

  it("non offre la rimozione quando la licenza non è incollata", async () => {
    renderPanel({ status: { ...slotStatus, source: "env" } });

    await screen.findByText("Da .env");
    expect(screen.queryByRole("button", { name: "Rimuovi licenza" })).toBeNull();
  });

  it("rimuove solo al secondo clic", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi licenza" }));

    // Drain a tick: an implementation that arms and deletes in the same click
    // fires its fetch in a microtask, so a synchronous absence check is vacuous.
    await act(async () => {});
    expect(deletes()).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Conferma rimozione" }));
    await waitFor(() => expect(deletes()).toBe(1));
  });

  it("l'arma di rimozione non sopravvive a un cambio di sorgente", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi licenza" }));
    expect(screen.getByRole("button", { name: "Conferma rimozione" })).toBeInTheDocument();

    // Another administrator clears the pasted key: the source falls back...
    await act(async () => {
      clientRef.current?.setQueryData(queryKeys.license.instance, {
        ...slotStatus,
        source: "env",
      });
    });
    await waitFor(() => expect(screen.getByText(/arriva dal file \.env/)).toBeInTheDocument());
    // ...and comes back, without the person having re-armed anything.
    await act(async () => {
      clientRef.current?.setQueryData(queryKeys.license.instance, slotStatus);
    });

    expect(await screen.findByRole("button", { name: "Rimuovi licenza" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Conferma rimozione" })).toBeNull();
  });
});
