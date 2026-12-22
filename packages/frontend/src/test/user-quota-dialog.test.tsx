// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { UserQuotaDialog } from "@/components/settings/user-quota-dialog";
import { setToken } from "@/lib/auth-token";
import type { AdminUser } from "@/lib/user-types";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: (message: string) => toastError(message),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    statusText: status < 400 ? "OK" : "Error",
    json: async () => body,
  }) as Response;

const forbidden = () =>
  ({
    ok: false,
    status: 403,
    statusText: "Forbidden",
    json: async () => ({ error: { message: "Admin-only quota fields" } }),
  }) as Response;

const bruno: AdminUser = {
  id: "u2",
  username: "bruno",
  email: "bruno@b.it",
  createdAt: "2026-02-11T10:00:00.000Z",
  roles: [{ id: "r2", name: "Editor", isDefault: false }],
  permissions: ["chat:write"],
  maxSponsoredUsers: null,
};

const quota = {
  userId: "u2",
  resetAnchorDate: "2026-11-01T00:00:00.000Z",
  tokens: { limit: 100, used: 90, source: "preset" },
  cost: {
    limitCents: 5000,
    limitEur: 50,
    usedCents: 1250,
    nextResetAt: "2026-12-01T00:00:00.000Z",
    source: "tier",
    tier: "Standard",
  },
  storage: { limitGb: 10, usedBytes: 2_500_000_000, source: "preset" },
};

type Handler = (url: string, init: RequestInit) => Response | undefined;

function renderDialog(canEditLimits = true, handler: Handler = () => undefined) {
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
    return ok(quota);
  });
  render(<UserQuotaDialog user={bruno} canEditLimits={canEditLimits} onClose={onClose} />, {
    wrapper,
  });
  return { onClose, client };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

function writesTo(suffix: string): Array<[string, RequestInit]> {
  return calls().filter(
    ([url, init]) => String(url).endsWith(suffix) && (init.method ?? "GET") !== "GET",
  );
}

function bodyOf(request: [string, RequestInit]): Record<string, unknown> {
  return JSON.parse(String(request[1].body)) as Record<string, unknown>;
}

describe("UserQuotaDialog", () => {
  it("mostra token, costo e spazio con la sorgente del server", async () => {
    renderDialog();

    expect(await screen.findByText("Utilizzo attuale")).toBeInTheDocument();
    expect(screen.getByText("90 / 100")).toBeInTheDocument();
    expect(screen.getByText(/12,50/)).toBeInTheDocument();
    expect(screen.getByText(/50,00/)).toBeInTheDocument();
    expect(screen.getByText(/2,5 GB/)).toBeInTheDocument();
    expect(screen.getAllByText("predefinito").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("piano")).toBeInTheDocument();
    expect(screen.getByText("piano: Standard")).toBeInTheDocument();
  });

  it("un salvataggio admin con campi vuoti invia null, mai zero", async () => {
    renderDialog(true, (url, init) => {
      if (url === "/api/quota/u2" && (init.method ?? "GET") === "GET") {
        return ok({ ...quota, resetAnchorDate: null });
      }
      return undefined;
    });
    await screen.findByText("Utilizzo attuale");
    fireEvent.click(screen.getByRole("button", { name: "Salva quota" }));

    await waitFor(() => expect(writesTo("/api/quota/u2")).toHaveLength(1));
    const body = bodyOf(writesTo("/api/quota/u2")[0] as [string, RequestInit]);
    expect(body).toEqual({
      tokenQuotaLimit: null,
      tokenQuotaUnlimited: false,
      storageQuotaGb: null,
      storageQuotaUnlimited: false,
      resetAnchorDate: null,
    });
    expect(body["tokenQuotaLimit"]).not.toBe(0);
    expect(body["storageQuotaGb"]).not.toBe(0);
  });

  it("un salvataggio admin con numeri e ancora invia i numeri e un ISO", async () => {
    renderDialog();
    await screen.findByText("Utilizzo attuale");

    fireEvent.change(screen.getByLabelText("Quota token (token per finestra di 30 giorni)"), {
      target: { value: "1000" },
    });
    fireEvent.change(screen.getByLabelText("Quota di spazio (GB)"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Data di inizio azzeramento ricorrente"), {
      target: { value: "2026-12-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva quota" }));

    await waitFor(() => expect(writesTo("/api/quota/u2")).toHaveLength(1));
    const body = bodyOf(writesTo("/api/quota/u2")[0] as [string, RequestInit]);
    expect(body["tokenQuotaLimit"]).toBe(1000);
    expect(body["storageQuotaGb"]).toBe(5);
    expect(body["resetAnchorDate"]).toBe("2026-12-01T00:00:00.000Z");
  });

  it("senza admin:settings nasconde token e ancora e invia solo lo spazio", async () => {
    renderDialog(false);
    await screen.findByText("Utilizzo attuale");

    expect(
      screen.queryByLabelText("Quota token (token per finestra di 30 giorni)"),
    ).toBeNull();
    expect(screen.queryByLabelText("Data di inizio azzeramento ricorrente")).toBeNull();
    expect(screen.getByText(/riservate all'amministratore/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Quota di spazio (GB)"), {
      target: { value: "20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva quota" }));

    await waitFor(() => expect(writesTo("/api/quota/u2")).toHaveLength(1));
    const body = bodyOf(writesTo("/api/quota/u2")[0] as [string, RequestInit]);
    expect(body).toEqual({ storageQuotaGb: 20, storageQuotaUnlimited: false });
  });

  it("un 403 dice che serve un amministratore e non annuncia un successo", async () => {
    const { onClose } = renderDialog(true, (url, init) => {
      if (url === "/api/quota/u2" && init.method === "PUT") return forbidden();
      return undefined;
    });
    await screen.findByText("Utilizzo attuale");
    fireEvent.click(screen.getByRole("button", { name: "Salva quota" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Solo un amministratore/);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("l'azzeramento confermato invia il kind che il server accetta", async () => {
    renderDialog();
    await screen.findByText("Utilizzo attuale");
    fireEvent.click(screen.getByRole("button", { name: "Azzera ora il consumo di costo" }));

    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Azzera il consumo di costo" }));

    await waitFor(() => expect(writesTo("/api/quota/u2/reset")).toHaveLength(1));
    const [url, init] = writesTo("/api/quota/u2/reset")[0] as [string, RequestInit];
    expect(url).toBe("/api/quota/u2/reset");
    expect(JSON.parse(String(init.body))).toEqual({ kind: "cost" });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });
});
