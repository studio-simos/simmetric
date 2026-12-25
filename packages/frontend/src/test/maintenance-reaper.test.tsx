// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { MaintenancePanel } from "@/components/settings/maintenance-panel";
import { setToken } from "@/lib/auth-token";

const { toastSuccess, toastWarning } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, warning: toastWarning, error: vi.fn() },
}));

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

interface Fixture {
  entries?: unknown;
  settingsStatus?: number;
  failGetAfterSave?: boolean;
  recoverOnRetry?: boolean;
  onSave?: () => { body: unknown; status: number };
}

const baseEntries = [
  { key: "upload_draft_reaper_enabled", value: "true", readOnly: false },
  { key: "upload_draft_reaper_cron", value: "0 3 * * *", readOnly: false },
];

const HOST_NATIVE_ENV = {
  deployment: { mode: "host-native", supervision: { supervised: true, restart: "available" } },
  editor: { writable: true, fileName: ".env" },
  entries: [],
};

function respond(fixture: Fixture) {
  let settingsReads = 0;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/auth/me")) return Promise.resolve(json(ADMIN));
    if (String(url).endsWith("/system/env") && (init?.method ?? "GET") === "GET") {
      return Promise.resolve(json(HOST_NATIVE_ENV));
    }
    if (String(url).endsWith("/system/settings") && init?.method === "PUT") {
      const answer = fixture.onSave?.() ?? {
        body: { updated: [{ key: "x" }], rejected: [] },
        status: 200,
      };
      return Promise.resolve(json(answer.body, answer.status));
    }
    if (String(url).endsWith("/system/settings")) {
      settingsReads += 1;
      if (fixture.failGetAfterSave && settingsReads > 1) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      if (fixture.recoverOnRetry && settingsReads > 1) {
        return Promise.resolve(json(fixture.entries ?? baseEntries));
      }
      return Promise.resolve(json(fixture.entries ?? baseEntries, fixture.settingsStatus ?? 200));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel(fixture: Fixture = {}) {
  respond(fixture);
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <MaintenancePanel />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: new QueryClient() },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function puts() {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT") as Array<
    [string, RequestInit]
  >;
}

function saveBody(index = 0) {
  return JSON.parse(String(puts()[index]?.[1].body)) as {
    configs: Array<{ key: string; value: string }>;
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  toastSuccess.mockReset();
  toastWarning.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it("legge interruttore e frequenza del ripulino dal server, non dai default", async () => {
  renderPanel({
    entries: [
      { key: "upload_draft_reaper_enabled", value: "false", readOnly: false },
      { key: "upload_draft_reaper_cron", value: "15 2 * * 1-5", readOnly: false },
    ],
  });
  expect(await screen.findByRole("switch", { name: "Abilita il ripulino" })).not.toBeChecked();
  expect(screen.getByLabelText("Frequenza (espressione cron)")).toHaveValue("15 2 * * 1-5");
});

it("una frequenza vuota sul server mostra la cadenza effettiva", async () => {
  renderPanel({
    entries: [
      { key: "upload_draft_reaper_enabled", value: "true", readOnly: false },
      { key: "upload_draft_reaper_cron", value: "", readOnly: false },
    ],
  });
  expect(await screen.findByLabelText("Frequenza (espressione cron)")).toHaveValue("0 3 * * *");
});

it("salva solo la frequenza cambiata", async () => {
  renderPanel();
  const cron = await screen.findByLabelText("Frequenza (espressione cron)");
  fireEvent.change(cron, { target: { value: "0 4 * * *" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Impostazioni del ripulino salvate."),
  );
  expect(saveBody()).toEqual({
    configs: [{ key: "upload_draft_reaper_cron", value: "0 4 * * *" }],
  });
});

it("spegnere il ripulino scrive «false»", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("switch", { name: "Abilita il ripulino" }));
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Impostazioni del ripulino salvate."),
  );
  expect(saveBody()).toEqual({
    configs: [{ key: "upload_draft_reaper_enabled", value: "false" }],
  });
});

it.each(["0 3 * *", "0 25 * * *", "60 * * * *", "*/0 * * * *"])(
  "una frequenza invalida «%s» non parte",
  async (value) => {
    renderPanel();
    const cron = await screen.findByLabelText("Frequenza (espressione cron)");
    fireEvent.change(cron, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Espressione cron non valida: attesi cinque campi separati da spazi.",
    );
    expect(puts()).toHaveLength(0);
  },
);

it("un rifiuto parziale avanza la base solo per la chiave accettata", async () => {
  renderPanel({
    onSave: () => ({
      body: {
        updated: [{ key: "upload_draft_reaper_enabled" }],
        rejected: ["upload_draft_reaper_cron"],
      },
      status: 200,
    }),
  });
  const toggle = await screen.findByRole("switch", { name: "Abilita il ripulino" });
  const cron = screen.getByLabelText("Frequenza (espressione cron)");
  fireEvent.click(toggle);
  fireEvent.change(cron, { target: { value: "0 4 * * *" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(toastWarning).toHaveBeenCalledWith(
      "Salvato in parte: il server ha rifiutato upload_draft_reaper_cron.",
    ),
  );
  const retry = screen.getByRole("button", { name: "Salva" });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  await waitFor(() => expect(puts()).toHaveLength(2));
  expect(saveBody(1)).toEqual({
    configs: [{ key: "upload_draft_reaper_cron", value: "0 4 * * *" }],
  });
});

it("dopo un salvataggio il valore resta anche se il refetch fallisce", async () => {
  renderPanel({ failGetAfterSave: true });
  const cron = await screen.findByLabelText("Frequenza (espressione cron)");
  fireEvent.change(cron, { target: { value: "0 4 * * *" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Impostazioni del ripulino salvate."),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Frequenza (espressione cron)")).toHaveValue("0 4 * * *"),
  );
  expect(
    screen.queryByText("Non è stato possibile leggere le impostazioni del ripulino."),
  ).toBeNull();
});

it("una lettura incompleta è inaffidabile", async () => {
  renderPanel({ entries: [baseEntries[0]] });
  expect(
    await screen.findByText("Non è stato possibile leggere le impostazioni del ripulino."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
});

it("una chiave in sola lettura non si può modificare e lo dice", async () => {
  renderPanel({
    entries: [
      { key: "upload_draft_reaper_enabled", value: "true", readOnly: false },
      { key: "upload_draft_reaper_cron", value: "0 3 * * *", readOnly: true },
    ],
  });
  expect(await screen.findByLabelText("Frequenza (espressione cron)")).toBeDisabled();
  expect(
    screen.getByText(
      "Il server dichiara questa impostazione in sola lettura: si cambia nella sua configurazione.",
    ),
  ).toBeInTheDocument();
});

it("una chiave enabled in sola lettura disabilita lo switch e lo dichiara", async () => {
  renderPanel({
    entries: [
      { key: "upload_draft_reaper_enabled", value: "false", readOnly: true },
      { key: "upload_draft_reaper_cron", value: "0 3 * * *", readOnly: false },
    ],
  });
  expect(await screen.findByRole("switch", { name: "Abilita il ripulino" })).toBeDisabled();
  expect(
    screen.getByText(
      "Il server dichiara questa impostazione in sola lettura: si cambia nella sua configurazione.",
    ),
  ).toBeInTheDocument();
});

it("Riprova dopo una lettura fallita riporta il modulo", async () => {
  renderPanel({ settingsStatus: 500, recoverOnRetry: true });
  fireEvent.click(await screen.findByRole("button", { name: "Riprova" }));

  expect(await screen.findByRole("switch", { name: "Abilita il ripulino" })).toBeChecked();
});

it("un rifiuto totale non fa avanzare nessuna base e lascia entrambe da salvare", async () => {
  renderPanel({
    onSave: () => ({
      body: {
        updated: [],
        rejected: ["upload_draft_reaper_enabled", "upload_draft_reaper_cron"],
      },
      status: 200,
    }),
  });
  fireEvent.click(await screen.findByRole("switch", { name: "Abilita il ripulino" }));
  fireEvent.change(screen.getByLabelText("Frequenza (espressione cron)"), {
    target: { value: "0 4 * * *" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));

  await waitFor(() =>
    expect(toastWarning).toHaveBeenCalledWith(
      "Salvato in parte: il server ha rifiutato upload_draft_reaper_enabled, upload_draft_reaper_cron.",
    ),
  );
  expect(screen.getByRole("button", { name: "Salva" })).toBeEnabled();
});
