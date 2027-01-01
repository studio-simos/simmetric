// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import "@/i18n";
import { SettingsSectionBody } from "@/components/settings/settings-section-body";
import { setToken } from "@/lib/auth-token";
import type { PluginManifestView } from "@/lib/plugin-manifest";

/**
 * Phase 241 — the host matrix (UI-SPEC §2). The registry is driven through the
 * hook, and the chunk never runs: the marker proves the entry mounted.
 */
const manifest = vi.hoisted(() => ({
  view: {
    status: "unknown",
    routes: [],
    settingsSections: [],
    settingsSubsections: [],
    adminNav: [],
  } as unknown as PluginManifestView,
}));

vi.mock("@/hooks/use-plugin-manifest", () => ({
  usePluginManifest: () => manifest.view,
}));

vi.mock("@/components/plugin/plugin-frontend-entry", () => ({
  default: ({ entry }: { entry: { id: string } }) =>
    createElement("div", { "data-testid": "plugin-entry", "data-entry-id": entry.id }),
}));

type SectionEntry = FrontendModuleEntry & { slot: "settings.section" };

function readyView(settingsSections: SectionEntry[] = []): PluginManifestView {
  return {
    status: "ready",
    routes: [],
    settingsSections,
    settingsSubsections: [],
    adminNav: [],
  };
}

function unknownView(): PluginManifestView {
  return {
    status: "unknown",
    routes: [],
    settingsSections: [],
    settingsSubsections: [],
    adminNav: [],
  };
}

const ME = {
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: "Rossi",
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [] as string[],
};

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

/** The nine AGENT_* keys the watchdog panel owns, unset as the server reports them. */
const AGENT_WATCHDOG_ENTRIES = [
  "AGENT_WALLCLOCK_TIMEOUT_MS",
  "AGENT_MAX_TOTAL_TOKENS",
  "AGENT_MAX_CONTEXT_BYTES",
  "AGENT_MAX_TOOL_OUTPUT_LENGTH",
  "AGENT_MAX_SKILL_EXECUTION_MS",
  "AGENT_LOOP_DETECTION_WINDOW",
  "AGENT_MEMORY_CHAR_LIMIT",
  "AGENT_MEMORY_REVIEW_INTERVAL",
  "AGENT_MEMORY_DEDUP_THRESHOLD",
].map((key) => ({ key, value: "", readOnly: false }));

const fetchMock = vi.fn();

/** Answer `/auth/me`, `/license/info` and the settings read for panel tests. */
function mockApi(permissions: string[], features: Record<string, boolean> = {}): void {
  fetchMock.mockImplementation((input: unknown) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(jsonResponse({ ...ME, permissions }));
    }
    if (url.endsWith("/license/info")) {
      return Promise.resolve(jsonResponse({ features }));
    }
    if (url.endsWith("/system/settings")) {
      return Promise.resolve(jsonResponse(AGENT_WATCHDOG_ENTRIES));
    }
    return Promise.resolve(jsonResponse({}));
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  manifest.view = unknownView();
  setToken("jwt");
  fetchMock.mockResolvedValue(jsonResponse(ME));
});
afterEach(() => vi.unstubAllGlobals());

function renderBody(slug: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(createElement(SettingsSectionBody, { slug }), { wrapper });
}

describe("SettingsSectionBody", () => {
  it("rende il pannello reale di una sezione portata", async () => {
    renderBody("informazioni-personali");
    expect(await screen.findByLabelText("Nome")).toBeInTheDocument();
  });

  it("collega la sezione accesso ai workspace al pannello reale", async () => {
    renderBody("accesso-workspace");
    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
  });

  it("collega la sezione embed al generatore di snippet", async () => {
    renderBody("embed");
    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
  });

  it("collega la sezione attribuzione spese widget al pannello reale", async () => {
    renderBody("spese-widget");
    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
  });

  it("collega la sezione watchdog agente al pannello reale", async () => {
    mockApi(["admin:settings"]);

    renderBody("watchdog-agente");

    expect(await screen.findByLabelText("Timeout complessivo (ms)")).toBeInTheDocument();
  });

  it("collega la sezione diagnostica al pannello reale", async () => {
    mockApi(["admin:settings"]);

    renderBody("diagnostica");

    expect(
      await screen.findByRole("switch", {
        name: "Mostra i dettagli degli errori del server in chat",
      }),
    ).toBeInTheDocument();
  });

  it("dichiara che una sezione sconosciuta non è collegata invece di mostrare dati finti", () => {
    renderBody("sezione-inesistente");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Questa sezione non è ancora collegata al server",
    );
    // Nessun controllo: una sezione non portata non finge una superficie.
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("SettingsSectionBody — gli host del plugin", () => {
  it("non rende nulla per la cronologia DLP finché il manifest è ignoto", () => {
    const { container } = renderBody("cronologia-dlp");

    // D-09: nessuno skeleton, nessun flash dell'avviso di licenza.
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("Questa sezione è riservata agli amministratori.")).toBeNull();
  });

  it("non rende nulla per il backup finché il manifest è ignoto", () => {
    const { container } = renderBody("backup");

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/backup_enabled/)).toBeNull();
  });

  it("mostra l'avviso di licenza quando il manifest è pronto senza entry (backup)", async () => {
    manifest.view = readyView();
    mockApi(["backup:destination:read"], { backup_enabled: false });

    renderBody("backup");

    expect(await screen.findByText(/backup_enabled/)).toBeInTheDocument();
    expect(screen.getByText(/I backup richiedono la licenza Enterprise/)).toBeInTheDocument();
  });

  it("monta il chunk quando il manifest fornisce una entry (connettori)", () => {
    manifest.view = readyView([
      {
        id: "connectors-panel",
        pluginId: "enterprise",
        slot: "settings.section",
        slotParent: "connettori",
        moduleUrl: "/api/plugin-assets/enterprise/connectors-panel.js",
      },
    ]);

    renderBody("connettori");

    expect(screen.getByTestId("plugin-entry")).toHaveAttribute(
      "data-entry-id",
      "connectors-panel",
    );
    // D-09: with the chunk mounted the community notice must not appear.
    expect(screen.queryByText(/I connettori sono una funzione community/)).toBeNull();
  });

  it("mostra la notice community quando il manifest è pronto senza entry (connettori)", async () => {
    manifest.view = readyView();
    mockApi(["admin:settings"]);

    renderBody("connettori");

    expect(
      await screen.findByText(/I connettori sono una funzione community in questa versione/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-entry")).toBeNull();
  });

  it("distingue un profilo illeggibile da un permesso mancante (connettori)", async () => {
    manifest.view = readyView();
    // The profile request fails — NOT a "you lack the permission" situation.
    fetchMock.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(jsonResponse({ error: "unauthorized" }, 401));
      }
      if (url.endsWith("/license/info")) {
        return Promise.resolve(jsonResponse({ features: {} }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    renderBody("connettori");

    expect(await screen.findByText("Impossibile leggere il tuo profilo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    // Sending an admin to look for a role problem that does not exist would be
    // the wrong diagnosis; the denied message must not appear here.
    expect(screen.queryByText("Questa sezione è riservata agli amministratori.")).toBeNull();
    expect(screen.queryByText(/I connettori sono una funzione community/)).toBeNull();
  });

  it("nasconde la notice community a un profilo senza admin:settings (connettori)", async () => {
    manifest.view = readyView();
    mockApi([]);

    renderBody("connettori");

    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/I connettori sono una funzione community/)).toBeNull();
  });
});
