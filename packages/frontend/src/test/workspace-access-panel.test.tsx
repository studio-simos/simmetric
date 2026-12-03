// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspaceAccessPanel } from "@/components/settings/workspace-access-panel";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const ADMIN = {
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
  permissions: ["admin:settings"],
};

const WORKSPACES = [
  { id: "w1", name: "Supporto", projectId: "p1", project: { name: "Assistenza" } },
  { id: "w2", name: "Manuale", projectId: "p1", project: { name: "Assistenza" } },
];

interface Fixture {
  permissions?: string[];
  meStatus?: number;
  workspaces?: unknown;
  workspacesStatus?: number;
  /** First read is unreadable, the retry fails with 500. */
  unreadableThenError?: boolean;
  /** The first read succeeds, every later read fails with 500. */
  failAfterList?: boolean;
  grants?: unknown;
}

function respond(fixture: Fixture = {}) {
  let reads = 0;
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/auth/me")) {
      if (fixture.meStatus) return Promise.resolve(json({ error: "boom" }, fixture.meStatus));
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["admin:settings"] }),
      );
    }
    if (String(url).endsWith("/users")) return Promise.resolve(json([]));
    if (/\/workspaces\/[^/]+\/access$/.test(String(url))) {
      return Promise.resolve(json(fixture.grants ?? []));
    }
    if (String(url).endsWith("/workspaces")) {
      reads += 1;
      if (fixture.unreadableThenError && reads === 1) return Promise.resolve(json({}));
      if (fixture.unreadableThenError && reads > 1) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      if (fixture.failAfterList && reads > 1) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      return Promise.resolve(
        json(fixture.workspaces ?? WORKSPACES, fixture.workspacesStatus ?? 200),
      );
    }
    return Promise.resolve(json({}));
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
  render(<WorkspaceAccessPanel />, { wrapper });
  return client;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("senza permesso dichiara la sezione riservata e non legge i workspace", async () => {
  renderPanel({ permissions: [] });
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/workspaces"))).toBe(false);
});

it("elenca i workspace con il progetto", async () => {
  renderPanel();
  expect(await screen.findByText("Supporto")).toBeInTheDocument();
  expect(screen.getByText("Manuale")).toBeInTheDocument();
  expect(screen.getAllByText("Assistenza")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /Gestisci gli accessi a/ })).toHaveLength(2);
});

it("apre il dialog sul workspace scelto", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Gestisci gli accessi a Manuale" }));

  expect(await screen.findByText("Accessi a Manuale")).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/workspaces/w2/access"))).toBe(
    true,
  );
});

it("una risposta non array è illeggibile, non una lista vuota", async () => {
  renderPanel({ workspaces: {} });
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali workspace esistono.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("un errore HTTP offre Riprova", async () => {
  renderPanel({ workspacesStatus: 500 });
  expect(await screen.findByText("Non è stato possibile leggere i workspace.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("una lista vuota dice che non ci sono workspace", async () => {
  renderPanel({ workspaces: [] });
  expect(await screen.findByText("Nessun workspace da configurare.")).toBeInTheDocument();
});

it("le righe malformate sono omesse e contate", async () => {
  renderPanel({ workspaces: [WORKSPACES[0], { name: "senza id" }, null] });
  expect(await screen.findByText("Supporto")).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByText("Voci non leggibili omesse: 2.")).toBeInTheDocument(),
  );
});

it("un errore HTTP dopo una risposta illeggibile non resta «illeggibile»", async () => {
  renderPanel({ unreadableThenError: true });
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali workspace esistono.",
    ),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
  expect(await screen.findByText("Non è stato possibile leggere i workspace.")).toBeInTheDocument();
});

it("un refetch fallito lascia la lista buona ma avvisa", async () => {
  const client = renderPanel({ failAfterList: true });
  expect(await screen.findByText("Supporto")).toBeInTheDocument();

  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
  });

  expect(await screen.findByText("Non è stato possibile leggere i workspace.")).toBeInTheDocument();
  expect(screen.getByText("Supporto")).toBeInTheDocument();
});

it("un errore del profilo offre Riprova", async () => {
  renderPanel({ meStatus: 500 });
  expect(
    await screen.findByText("Non è stato possibile leggere il tuo profilo."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("tutte le righe illeggibili offrono Riprova", async () => {
  renderPanel({ workspaces: [null] });
  expect(
    await screen.findByText("Il server ha elencato 1 workspace, ma nessuno è leggibile."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});
