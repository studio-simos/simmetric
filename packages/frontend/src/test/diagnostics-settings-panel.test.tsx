// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import {
  DiagnosticsPanel,
  DiagnosticsSettingsPanel,
} from "@/components/settings/diagnostics-settings-panel";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsEntry } from "@/lib/system-settings-types";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: vi.fn(), warning: vi.fn() },
}));

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Scenario {
  permissions?: string[];
  entries?: SettingsEntry[];
  settingsFailOnce?: number;
  settingsFailFromCall?: number;
  putStatus?: number;
  putEcho?: unknown;
  deferMe?: boolean;
  deferSettings?: boolean;
}

let currentEntries: SettingsEntry[] = [];
let releaseMe: ((response: Response) => void) | undefined;
let releaseSettings: ((response: Response) => void) | undefined;

function meBody(permissions: string[]) {
  return {
    id: "u1",
    username: "anna",
    email: "a@b.it",
    firstName: "Anna",
    lastName: "Rossi",
    avatar: null,
    customInstructions: null,
    textSize: null,
    mustChangePassword: false,
    hasOnboarded: true,
    roles: [],
    permissions,
  };
}

function stubFetch(overrides: Scenario = {}) {
  currentEntries = overrides.entries ?? [];
  releaseMe = undefined;
  releaseSettings = undefined;
  let settingsCalls = 0;

  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      if (overrides.deferMe) {
        return new Promise<Response>((resolve) => {
          releaseMe = resolve;
        });
      }
      return Promise.resolve(json(meBody(overrides.permissions ?? ["admin:settings"])));
    }
    if (url.includes("/system/settings/server-errors") && method === "PUT") {
      const status = overrides.putStatus ?? 200;
      if (status >= 400) return Promise.resolve(json({ error: "refused" }, status));
      const sent = JSON.parse(String(init?.body)) as { enabled?: boolean };
      const echo = overrides.putEcho ?? { enabled: sent.enabled };
      if (
        echo !== null &&
        typeof echo === "object" &&
        typeof (echo as { enabled?: unknown }).enabled === "boolean"
      ) {
        currentEntries = [
          {
            key: "SHOW_SERVER_ERRORS",
            value: String((echo as { enabled: boolean }).enabled),
            readOnly: false,
            envOverridden: false,
          },
        ];
      }
      return Promise.resolve(json(echo));
    }
    if (url.includes("/system/settings") && method === "GET") {
      settingsCalls += 1;
      if (
        overrides.settingsFailFromCall !== undefined &&
        settingsCalls >= overrides.settingsFailFromCall
      ) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      if (overrides.settingsFailOnce !== undefined && settingsCalls === 1) {
        return Promise.resolve(json({ error: "boom" }, overrides.settingsFailOnce));
      }
      if (overrides.deferSettings) {
        return new Promise<Response>((resolve) => {
          releaseSettings = resolve;
        });
      }
      return Promise.resolve(json(currentEntries));
    }
    return Promise.resolve(json({}));
  });
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function renderWrapper(): QueryClient {
  const client = newClient();
  render(<DiagnosticsSettingsPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function renderPanel(): QueryClient {
  const client = newClient();
  render(<DiagnosticsPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function puts(): [string, RequestInit][] {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  ) as [string, RequestInit][];
}

function settingsGets(): unknown[] {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).includes("/system/settings") &&
      !String(url).includes("/server-errors") &&
      ((init as RequestInit | undefined)?.method ?? "GET") === "GET",
  );
}

const TOGGLE_LABEL = "Mostra i dettagli degli errori del server in chat";

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => vi.unstubAllGlobals());

describe("DiagnosticsSettingsPanel", () => {
  it("un non-admin non vede il pannello e non chiede /system/settings", async () => {
    stubFetch({ permissions: [] });
    renderWrapper();

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(TOGGLE_LABEL)).toBeNull();
    expect(settingsGets()).toHaveLength(0);
  });

  it("mostra lo scheletro mentre /auth/me è in corso senza chiedere settings", async () => {
    stubFetch({ deferMe: true });
    renderWrapper();

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(settingsGets()).toHaveLength(0);

    await waitFor(() => expect(releaseMe).toBeDefined());
    releaseMe?.(json(meBody(["admin:settings"])));

    expect(await screen.findByRole("switch", { name: TOGGLE_LABEL })).toBeInTheDocument();
  });
});

describe("DiagnosticsPanel", () => {
  it("ripete il controllo admin e non rende nulla senza permesso", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    expect(screen.queryByRole("switch")).toBeNull();
    expect(settingsGets()).toHaveLength(0);
  });

  it("mostra lo scheletro mentre le impostazioni caricano", async () => {
    stubFetch({ deferSettings: true });
    renderPanel();

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByRole("switch")).toBeNull();

    await waitFor(() => expect(releaseSettings).toBeDefined());
    releaseSettings?.(json([]));

    expect(await screen.findByRole("switch", { name: TOGGLE_LABEL })).toBeInTheDocument();
  });

  it.each([
    ["riga assente", [] as SettingsEntry[]],
    ["riga false", [{ key: "SHOW_SERVER_ERRORS", value: "false" }] as SettingsEntry[]],
  ])("con %s mostra il toggle spento, offHint e globalNote", async (_label, entries) => {
    stubFetch({ entries });
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAttribute(
      "aria-describedby",
      "diagnostics-hint diagnostics-global-note",
    );
    expect(
      screen.getByText(
        "La chat mostra il messaggio di errore generico. Attiva questa opzione per vedere l'errore classificato del server durante la diagnosi.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Impostazione globale: vale per tutti i workspace/)).toBeInTheDocument();
  });

  it("nello stato attivo mostra onHint e il toggle è acceso", async () => {
    stubFetch({
      entries: [
        { key: "SHOW_SERVER_ERRORS", value: "true", readOnly: false, envOverridden: false },
      ],
    });
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });
    expect(toggle).toBeChecked();
    expect(
      screen.getByText(/Se attivo, la chat mostra un messaggio di errore classificato del server/),
    ).toBeInTheDocument();
  });

  it("un errore di lettura mostra loadError e Riprova che rifà la richiesta", async () => {
    stubFetch({ settingsFailOnce: 500 });
    renderPanel();

    expect(
      await screen.findByText("Impossibile leggere l'impostazione diagnostica."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByRole("switch", { name: TOGGLE_LABEL })).toBeInTheDocument();
    expect(settingsGets()).toHaveLength(2);
  });

  it("il toggle salva via route dedicata, mostra il toast e semina/invalida la cache", async () => {
    stubFetch({ entries: [] });
    const client = renderWrapper();
    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Impostazione diagnostica salvata."),
    );

    const call = puts()[0];
    expect(call).toBeDefined();
    expect(call![0]).toBe("/api/system/settings/server-errors");
    const body = JSON.parse(String(call![1].body)) as Record<string, unknown>;
    expect(body).toEqual({ enabled: true });

    await waitFor(() =>
      expect(screen.getByRole("switch", { name: TOGGLE_LABEL })).toBeChecked(),
    );
    const cached = client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all);
    expect(cached?.find((entry) => entry.key === "SHOW_SERVER_ERRORS")?.value).toBe("true");
    expect(settingsGets().length).toBeGreaterThanOrEqual(2);
  });

  it("l'eco salvato sopravvive a un refetch fallito preservando i flag", async () => {
    stubFetch({
      entries: [
        { key: "SHOW_SERVER_ERRORS", value: "false", readOnly: false, envOverridden: true },
      ],
      settingsFailFromCall: 2,
    });
    const client = renderWrapper();
    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Impostazione diagnostica salvata."),
    );
    await waitFor(() =>
      expect(
        client
          .getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)
          ?.find((entry) => entry.key === "SHOW_SERVER_ERRORS")?.value,
      ).toBe("true"),
    );
    const entry = client
      .getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)
      ?.find((candidate) => candidate.key === "SHOW_SERVER_ERRORS");
    expect(entry?.envOverridden).toBe(true);
    expect(entry?.readOnly).toBe(false);
  });

  it("un 403 mostra settings.adminOnly come alert", async () => {
    stubFetch({ putStatus: 403 });
    renderPanel();
    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });

    fireEvent.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Questa sezione è riservata agli amministratori.",
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("un errore di scrittura mostra settings.diagnostics.saveError come alert", async () => {
    stubFetch({ putStatus: 500 });
    renderPanel();
    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });

    fireEvent.click(toggle);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile salvare l'impostazione diagnostica. Riprova.",
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("readOnly disabilita il toggle e mostra la nota", async () => {
    stubFetch({
      entries: [
        { key: "SHOW_SERVER_ERRORS", value: "true", readOnly: true, envOverridden: false },
      ],
    });
    renderPanel();

    const toggle = await screen.findByRole("switch", { name: TOGGLE_LABEL });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    expect(
      screen.getByText(
        "Il server segnala questa impostazione come sola lettura: si modifica nella propria configurazione.",
      ),
    ).toBeInTheDocument();
  });
});
