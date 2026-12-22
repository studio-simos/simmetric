// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { PrivacyAdminPanel, resolveDisplayedAdminPrivacyMode } from "@/components/settings/privacy-admin-panel";
import { PrivacyAdminSettingsPanel } from "@/components/settings/privacy-admin-settings-panel";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: vi.fn(), warning: vi.fn() },
}));

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
  envOverridden?: boolean;
}

interface Scenario {
  permissions?: string[];
  entries?: Entry[];
  settingsStatus?: number;
  settingsFailOnce?: number;
  settingsFailFromCall?: number;
  putStatus?: number;
  putEcho?: unknown;
  deferPut?: boolean;
  deferMe?: boolean;
  deferSettings?: boolean;
  networkError?: boolean;
}

const DEFAULT_ENTRIES: Entry[] = [{ key: "ADMIN_PRIVACY_MODE", value: "explicit" }];

let currentEntries: Entry[] = DEFAULT_ENTRIES;
let releasePut: ((response: Response) => void) | undefined;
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
  currentEntries = overrides.entries ?? DEFAULT_ENTRIES;
  releasePut = undefined;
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
    if (url.includes("/system/settings/admin-privacy") && method === "PUT") {
      if (overrides.networkError) return Promise.reject(new TypeError("Failed to fetch"));
      const status = overrides.putStatus ?? 200;
      if (status >= 400) return Promise.resolve(json({ error: "refused" }, status));
      const sent = JSON.parse(String(init?.body)) as { mode?: string };
      const echo = overrides.putEcho ?? { mode: sent.mode };
      if (overrides.deferPut) {
        currentEntries = [{ key: "ADMIN_PRIVACY_MODE", value: sent.mode ?? "explicit" }];
        return new Promise<Response>((resolve) => {
          releasePut = resolve;
        });
      }
      if (
        echo !== null &&
        typeof echo === "object" &&
        typeof (echo as { mode?: unknown }).mode === "string"
      ) {
        currentEntries = [{ key: "ADMIN_PRIVACY_MODE", value: (echo as { mode: string }).mode }];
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
      return Promise.resolve(json(currentEntries, overrides.settingsStatus ?? 200));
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
  render(<PrivacyAdminSettingsPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function renderPanel(): QueryClient {
  const client = newClient();
  render(<PrivacyAdminPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function puts(): [string, RequestInit][] {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  ) as [string, RequestInit][];
}

const saveButton = () => screen.getByRole("button", { name: "Salva la modalità privacy" });

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => vi.unstubAllGlobals());

describe("resolveDisplayedAdminPrivacyMode", () => {
  it("lascia passare i tre modi e mappa mancante, vuoto o sconosciuto a explicit", () => {
    expect(resolveDisplayedAdminPrivacyMode("full")).toBe("full");
    expect(resolveDisplayedAdminPrivacyMode("explicit")).toBe("explicit");
    expect(resolveDisplayedAdminPrivacyMode("none")).toBe("none");
    expect(resolveDisplayedAdminPrivacyMode(undefined)).toBe("explicit");
    expect(resolveDisplayedAdminPrivacyMode("")).toBe("explicit");
    expect(resolveDisplayedAdminPrivacyMode("FULL")).toBe("explicit");
    expect(resolveDisplayedAdminPrivacyMode("bogus")).toBe("explicit");
  });
});

describe("PrivacyAdminSettingsPanel", () => {
  it("un non-admin non vede il pannello e non chiede /system/settings", async () => {
    stubFetch({ permissions: [] });
    renderWrapper();

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me")),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Modalità privacy admin")).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);
  });

  it("mostra lo scheletro mentre /auth/me è in corso senza chiedere settings", async () => {
    stubFetch({ deferMe: true });
    renderWrapper();

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);

    await waitFor(() => expect(releaseMe).toBeDefined());
    releaseMe?.(json(meBody(["admin:settings"])));

    expect(await screen.findByText("Modalità privacy admin")).toBeInTheDocument();
  });
});

describe("PrivacyAdminPanel", () => {
  it("ripete il controllo admin e non rende nulla senza permesso", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me")),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("mostra lo scheletro mentre le impostazioni caricano", async () => {
    stubFetch({ deferSettings: true });
    renderPanel();

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    await waitFor(() => expect(releaseSettings).toBeDefined());
    releaseSettings?.(json(DEFAULT_ENTRIES));

    expect(await screen.findByText("Modalità privacy admin")).toBeInTheDocument();
  });

  it("un errore di lettura iniziale mostra loadError e Riprova senza opzioni né Salva", async () => {
    stubFetch({ settingsFailOnce: 500 });
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Impossibile leggere l'impostazione della privacy admin.");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salva la modalità privacy" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByText("Modalità privacy admin")).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: "Accesso esplicito con break-glass" }),
    ).toBeChecked();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).includes("/system/settings") &&
          (init as RequestInit | undefined)?.method === "GET",
      ),
    ).toHaveLength(2);
  });

  it.each([
    ["mancante", [] as Entry[]],
    ["sentinella vuota", [{ key: "ADMIN_PRIVACY_MODE", value: "" }]],
    ["sconosciuto", [{ key: "ADMIN_PRIVACY_MODE", value: "weird" }]],
  ])("un valore %s seleziona explicit", async (_label, entries) => {
    stubFetch({ entries });
    renderPanel();

    expect(
      await screen.findByRole("radio", { name: "Accesso esplicito con break-glass" }),
    ).toBeChecked();
  });

  it("mostra tre opzioni in ordine con descrizioni e badge Predefinita solo su explicit", async () => {
    stubFetch();
    renderPanel();

    await screen.findByText("Modalità privacy admin");
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.id)).toEqual([
      "admin-privacy-mode-full",
      "admin-privacy-mode-explicit",
      "admin-privacy-mode-none",
    ]);
    expect(radios[1]).toBeChecked();

    for (const mode of ["full", "explicit", "none"]) {
      expect(document.getElementById(`admin-privacy-mode-${mode}`)).toHaveAttribute(
        "aria-describedby",
        `admin-privacy-mode-${mode}-description`,
      );
      expect(
        document.getElementById(`admin-privacy-mode-${mode}-description`),
      ).toBeInTheDocument();
    }

    expect(screen.getAllByText("Predefinita")).toHaveLength(1);
    expect(radios[1]!.closest("div.flex")?.textContent).toContain("Predefinita");
    expect(radios[0]!.closest("div.flex")?.textContent).not.toContain("Predefinita");
    expect(radios[2]!.closest("div.flex")?.textContent).not.toContain("Predefinita");
  });

  it("una chiave definita dall'ambiente mostra la nota e lascia i controlli abilitati", async () => {
    stubFetch({
      entries: [{ key: "ADMIN_PRIVACY_MODE", value: "explicit", envOverridden: true }],
    });
    renderPanel();

    const explicit = await screen.findByRole("radio", {
      name: "Accesso esplicito con break-glass",
    });
    expect(screen.getByText(/definita anche dalle variabili d'ambiente/)).toBeInTheDocument();
    expect(explicit).not.toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: "Bypass completo (legacy)" }));
    expect(saveButton()).toBeEnabled();
  });

  it("Salva è disabilitato finché la bozza non differisce dalla baseline", async () => {
    stubFetch();
    renderPanel();

    const save = await screen.findByRole("button", { name: "Salva la modalità privacy" });
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }));
    expect(save).toBeEnabled();

    fireEvent.click(screen.getByRole("radio", { name: "Accesso esplicito con break-glass" }));
    expect(save).toBeDisabled();
  });

  it("salva via route dedicata, mostra il toast e aggiorna la baseline", async () => {
    stubFetch();
    renderPanel();
    await screen.findByText("Modalità privacy admin");

    fireEvent.click(screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }));
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Modalità privacy admin salvata."),
    );

    const call = puts()[0];
    expect(call).toBeDefined();
    expect(call![0]).toBe("/api/system/settings/admin-privacy");
    const body = JSON.parse(String(call![1].body)) as Record<string, unknown>;
    expect(body).toEqual({ mode: "none" });
    expect(body).not.toHaveProperty("organizationId");

    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(
      screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }),
    ).toBeChecked();
  });

  it("un refetch fallito dopo il salvataggio mantiene la modalità appena salvata", async () => {
    stubFetch({ settingsFailFromCall: 2 });
    renderPanel();
    await screen.findByRole("radio", { name: "Accesso esplicito con break-glass" });

    fireEvent.click(screen.getByRole("radio", { name: "Bypass completo (legacy)" }));
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Modalità privacy admin salvata."),
    );

    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Bypass completo (legacy)" })).toBeChecked(),
    );
    expect(
      screen.getByRole("radio", { name: "Accesso esplicito con break-glass" }),
    ).not.toBeChecked();
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).includes("/system/settings") &&
          (init as RequestInit | undefined)?.method === "GET",
      ),
    ).toHaveLength(2);
  });

  it("un 400 spiega che la modalità non è valida e conserva la selezione", async () => {
    stubFetch({ putStatus: 400 });
    renderPanel();
    await screen.findByText("Modalità privacy admin");

    fireEvent.click(screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }));
    fireEvent.click(saveButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "La modalità selezionata non è valida.",
    );
    expect(
      screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }),
    ).toBeChecked();
    expect(saveButton()).toBeEnabled();
  });

  const errorCases: Array<[string, Scenario, string]> = [
    ["401", { putStatus: 401 }, "Questa sezione è riservata agli amministratori."],
    ["403", { putStatus: 403 }, "Questa sezione è riservata agli amministratori."],
    ["500", { putStatus: 500 }, "Impossibile salvare la modalità privacy admin. Riprova."],
    ["di rete", { networkError: true }, "Impossibile salvare la modalità privacy admin. Riprova."],
    [
      "eco non valido",
      { putEcho: { mode: "bogus" } },
      "Impossibile salvare la modalità privacy admin. Riprova.",
    ],
  ];

  it.each(errorCases)(
    "un errore %s mostra il messaggio mappato e conserva la selezione",
    async (_label, overrides, expected) => {
      stubFetch(overrides);
      renderPanel();
      await screen.findByText("Modalità privacy admin");

      fireEvent.click(screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }));
      fireEvent.click(saveButton());

      expect(await screen.findByRole("alert")).toHaveTextContent(expected);
      expect(
        screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }),
      ).toBeChecked();
      expect(saveButton()).toBeEnabled();
      expect(toastSuccess).not.toHaveBeenCalled();
    },
  );

  it("una modifica fatta mentre il salvataggio è in volo sopravvive alla risposta", async () => {
    stubFetch({ deferPut: true });
    renderPanel();
    await screen.findByText("Modalità privacy admin");

    fireEvent.click(screen.getByRole("radio", { name: "Accesso esplicito senza break-glass" }));
    const save = saveButton();
    fireEvent.click(save);

    await waitFor(() => expect(releasePut).toBeDefined());
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: "Bypass completo (legacy)" }));
    releasePut?.(json({ mode: "none" }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Modalità privacy admin salvata."),
    );
    expect(screen.getByRole("radio", { name: "Bypass completo (legacy)" })).toBeChecked();
    await waitFor(() => expect(save).toBeEnabled());
  });
});
