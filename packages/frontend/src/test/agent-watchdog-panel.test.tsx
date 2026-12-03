// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { AgentWatchdogPanel } from "@/components/settings/agent-watchdog-panel";
import { setToken } from "@/lib/auth-token";

const toastSuccess = vi.fn();
const toastWarning = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    warning: (message: string) => toastWarning(message),
    error: vi.fn(),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastWarning.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

interface Fixture {
  permissions?: string[];
  settings?: unknown;
  settingsStatus?: number;
  onSave?: () => { body: unknown; status: number };
}

const KEYS = [
  "AGENT_WALLCLOCK_TIMEOUT_MS",
  "AGENT_MAX_TOTAL_TOKENS",
  "AGENT_MAX_CONTEXT_BYTES",
  "AGENT_MAX_TOOL_OUTPUT_LENGTH",
  "AGENT_MAX_SKILL_EXECUTION_MS",
  "AGENT_LOOP_DETECTION_WINDOW",
  "AGENT_MEMORY_CHAR_LIMIT",
  "AGENT_MEMORY_REVIEW_INTERVAL",
  "AGENT_MEMORY_DEDUP_THRESHOLD",
];

/** None of the nine keys is in CONFIG_DEFAULTS: unset reads as the empty string. */
const entries = KEYS.map((key) => ({ key, value: "", readOnly: false }));

const DEFAULTS = {
  AGENT_WALLCLOCK_TIMEOUT_MS: "600000",
  AGENT_MAX_TOTAL_TOKENS: "200000",
  AGENT_MAX_CONTEXT_BYTES: "500000",
  AGENT_MAX_TOOL_OUTPUT_LENGTH: "5000",
  AGENT_MAX_SKILL_EXECUTION_MS: "60000",
  AGENT_LOOP_DETECTION_WINDOW: "3",
  AGENT_MEMORY_CHAR_LIMIT: "2000",
  AGENT_MEMORY_REVIEW_INTERVAL: "10",
  AGENT_MEMORY_DEDUP_THRESHOLD: "0.92",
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
      return reply({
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
    if (url.endsWith("/system/settings") && init?.method === "PUT") {
      const answer = fixture.onSave?.() ?? {
        body: { updated: KEYS, rejected: [] },
        status: 200,
      };
      return reply(answer.body, answer.status);
    }
    if (url.endsWith("/system/settings")) {
      return reply(fixture.settings ?? entries, fixture.settingsStatus ?? 200);
    }
    return reply({});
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
  render(<AgentWatchdogPanel />, { wrapper });
}

function saveBody(): { configs: Array<{ key: string; value: string }> } {
  const put = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
    ([, init]) => init?.method === "PUT",
  );
  return JSON.parse(String(put?.[1].body));
}

function puts() {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => init?.method === "PUT",
  );
}

describe("AgentWatchdogPanel", () => {
  it("senza il permesso legge che la sezione è riservata e non chiede niente", async () => {
    renderPanel({ permissions: [] });

    expect(
      await screen.findByText("Questa sezione è riservata agli amministratori."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      (fetchMock.mock.calls as Array<[string]>).some(([url]) => url.includes("/system/settings")),
    ).toBe(false);
  });

  it("con i nove valori vuoti mostra i vecchi predefiniti", async () => {
    renderPanel();

    expect(await screen.findByLabelText("Timeout complessivo (ms)")).toHaveValue(
      Number(DEFAULTS.AGENT_WALLCLOCK_TIMEOUT_MS),
    );
    expect(screen.getByLabelText("Token totali massimi")).toHaveValue(
      Number(DEFAULTS.AGENT_MAX_TOTAL_TOKENS),
    );
    expect(screen.getByLabelText("Dimensione massima del contesto (byte)")).toHaveValue(
      Number(DEFAULTS.AGENT_MAX_CONTEXT_BYTES),
    );
    expect(screen.getByLabelText("Finestra di rilevamento loop")).toHaveValue(
      Number(DEFAULTS.AGENT_LOOP_DETECTION_WINDOW),
    );
    expect(screen.getByLabelText("Soglia di deduplicazione memoria (0,85-0,99)")).toHaveValue(
      Number(DEFAULTS.AGENT_MEMORY_DEDUP_THRESHOLD),
    );
  });

  it("idrata un valore salvato", async () => {
    renderPanel({
      settings: entries.map((entry) =>
        entry.key === "AGENT_MAX_TOTAL_TOKENS" ? { ...entry, value: "123456" } : entry,
      ),
    });

    expect(await screen.findByLabelText("Token totali massimi")).toHaveValue(123456);
  });

  it("salva i nove valori in un'unica richiesta, nell'ordine dichiarato", async () => {
    renderPanel({ onSave: () => ({ body: { updated: KEYS, rejected: [] }, status: 200 }) });

    const wallclock = await screen.findByLabelText("Timeout complessivo (ms)");
    fireEvent.change(wallclock, { target: { value: "900000" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Watchdog agente salvato."));
    expect(saveBody().configs).toEqual([
      { key: "AGENT_WALLCLOCK_TIMEOUT_MS", value: "900000" },
      { key: "AGENT_MAX_TOTAL_TOKENS", value: DEFAULTS.AGENT_MAX_TOTAL_TOKENS },
      { key: "AGENT_MAX_CONTEXT_BYTES", value: DEFAULTS.AGENT_MAX_CONTEXT_BYTES },
      { key: "AGENT_MAX_TOOL_OUTPUT_LENGTH", value: DEFAULTS.AGENT_MAX_TOOL_OUTPUT_LENGTH },
      { key: "AGENT_MAX_SKILL_EXECUTION_MS", value: DEFAULTS.AGENT_MAX_SKILL_EXECUTION_MS },
      { key: "AGENT_LOOP_DETECTION_WINDOW", value: DEFAULTS.AGENT_LOOP_DETECTION_WINDOW },
      { key: "AGENT_MEMORY_CHAR_LIMIT", value: DEFAULTS.AGENT_MEMORY_CHAR_LIMIT },
      { key: "AGENT_MEMORY_REVIEW_INTERVAL", value: DEFAULTS.AGENT_MEMORY_REVIEW_INTERVAL },
      { key: "AGENT_MEMORY_DEDUP_THRESHOLD", value: DEFAULTS.AGENT_MEMORY_DEDUP_THRESHOLD },
    ]);
  });

  it("un valore vuoto è un errore, mai uno zero inviato al server", async () => {
    renderPanel();

    const wallclock = await screen.findByLabelText("Timeout complessivo (ms)");
    fireEvent.change(wallclock, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Timeout complessivo (ms)");
    expect(puts()).toHaveLength(0);
  });

  it("una chiave rifiutata è un salvataggio parziale e resta da ritentare", async () => {
    renderPanel({
      onSave: () => ({
        body: { updated: [], rejected: ["AGENT_MAX_TOTAL_TOKENS"] },
        status: 200,
      }),
    });

    const tokens = await screen.findByLabelText("Token totali massimi");
    fireEvent.change(tokens, { target: { value: "250000" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Salvato in parte: il server ha rifiutato AGENT_MAX_TOTAL_TOKENS.",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(puts()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.parse(String(puts()[1]?.[1].body)).configs).toContainEqual({
      key: "AGENT_MAX_TOTAL_TOKENS",
      value: "250000",
    });
  });

  it("sull'errore di lettura offre di riprovare", async () => {
    renderPanel({ settingsStatus: 500 });

    expect(
      await screen.findByText("Non è stato possibile leggere le impostazioni."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
  });
});
