// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { AgencyPermissionsDialog } from "@/components/settings/agency-permissions-dialog";
import type { AgencySubUser } from "@/lib/agency-types";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const mario: AgencySubUser = {
  id: "s1",
  username: "mario",
  email: "m@b.it",
  disabledAt: null,
  mustChangePassword: false,
  createdAt: "2026-11-01T10:00:00.000Z",
  permissions: ["document:upload"],
};

function renderDialog(user: AgencySubUser = mario) {
  const onClose = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  // The panel keeps the live list here; the dialog reads it back on save to
  // notice grants that landed while it was open.
  client.setQueryData(queryKeys.agency.users, [user]);
  render(<AgencyPermissionsDialog user={user} onClose={onClose} />, { wrapper });
  return { onClose, client };
}

describe("AgencyPermissionsDialog", () => {
  it("parte dai permessi correnti e non da un insieme vuoto", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: ["document:upload", "chat:write"] }));
    renderDialog();

    const upload = await screen.findByRole("checkbox", { name: "document:upload" });
    expect(upload).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "chat:write" })).not.toBeChecked();
  });

  it("prende l'elenco dal server, non da una costante del client", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: ["permesso:inventato"] }));
    renderDialog();

    expect(await screen.findByRole("checkbox", { name: "permesso:inventato" })).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/agency/delegatable-permissions");
  });

  it("salva esattamente le caselle selezionate", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: ["document:upload", "chat:write"] }));
    renderDialog();

    fireEvent.click(await screen.findByRole("checkbox", { name: "chat:write" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/api/agency/users/s1/permissions");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      permissions: ["document:upload", "chat:write"],
    });
  });

  it("togliere una concessione la esclude dal corpo", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: ["document:upload", "chat:write"] }));
    renderDialog();

    fireEvent.click(await screen.findByRole("checkbox", { name: "document:upload" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ permissions: [] });
  });

  it("avverte che una concessione non più delegabile sparirebbe salvando", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: ["chat:write"] }));
    renderDialog();

    expect(await screen.findByText(/non sono più delegabili/i)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "document:upload" })).toBeNull();
  });

  it("non sovrascrive una concessione arrivata mentre il dialog era aperto", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: ["document:upload", "chat:write"] }));
    const { client } = renderDialog();

    await screen.findByRole("checkbox", { name: "document:upload" });
    // Another session grants chat:write; the list refreshes underneath.
    client.setQueryData(queryKeys.agency.users, [
      { ...mario, permissions: ["document:upload", "chat:write"] },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByText(/sono cambiati nel frattempo/i)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === "PUT")).toBe(
      false,
    );
  });

  it("dice quando non c'è niente da delegare", async () => {
    fetchMock.mockResolvedValueOnce(ok({ permissions: [] }));
    renderDialog();

    expect(await screen.findByText(/Non hai permessi delegabili/)).toBeInTheDocument();
  });
});
