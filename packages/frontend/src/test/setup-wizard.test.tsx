// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { clearToken, getToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

const { navigateMock } = vi.hoisted(() => ({ navigateMock: vi.fn() }));

// The wizard navigates on its own; a full RouterProvider is not needed to test
// the form contract.
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => navigateMock };
});

const { SetupWizard } = await import("@/components/auth/setup-wizard");

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const fetchMock = vi.fn();

function mockRoutes(routes: Record<string, () => Response>) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.keys(routes).find((suffix) => url.endsWith(suffix));
    return Promise.resolve(match === undefined ? response({}) : routes[match]!());
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  navigateMock.mockReset();
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

function renderWizard() {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <SetupWizard />
    </QueryClientProvider>,
  );
}

const heading = (name: string | RegExp) => screen.findByRole("heading", { name });

async function fillAdmin(): Promise<void> {
  fireEvent.change(screen.getByLabelText("Nome utente"), { target: { value: "admin" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "password1" } });
}

async function goToConfirm(): Promise<void> {
  await fillAdmin();
  fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
  await heading("Provider LLM");
  fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
  await heading("Database vettoriale");
  fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
  await heading("Conferma");
}

describe("SetupWizard", () => {
  it("blocks step 0 while the admin fields are invalid", async () => {
    mockRoutes({});
    renderWizard();

    await heading("Account amministratore");
    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));

    expect(await screen.findByText("Il nome utente è obbligatorio.")).toBeTruthy();
    expect(screen.getByText("Inserisci un indirizzo email valido.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Account amministratore" })).toBeTruthy();
  });

  it("walks the four measured steps and submits exactly the six config keys", async () => {
    mockRoutes({
      "/system/initialize": () => response({ user: { id: "u1" }, token: "jwt-init" }),
    });
    renderWizard();
    await goToConfirm();

    expect(screen.getByText("admin")).toBeTruthy();
    expect(screen.getByText("admin@example.com")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Completa configurazione" }));

    await waitFor(() => expect(getToken()).toBe("jwt-init"));
    const call = fetchMock.mock.calls.find((entry) =>
      String(entry[0]).endsWith("/system/initialize"),
    );
    expect((call?.[1] as RequestInit | undefined)?.body).toBe(
      JSON.stringify({
        username: "admin",
        email: "admin@example.com",
        password: "password1",
        config: {
          LLM_PROVIDER: "ollama",
          OLLAMA_BASE_URL: "http://localhost:11434",
          VECTOR_DB_PROVIDER: "lancedb",
        },
      }),
    );
    expect(navigateMock).toHaveBeenCalledWith({ to: "/", replace: true });
  });

  it("persists the Base URL as LLM_API_BASE_URL for a non-ollama provider", async () => {
    mockRoutes({
      "/system/initialize": () => response({ user: { id: "u1" }, token: "jwt-init" }),
    });
    renderWizard();
    await fillAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
    await heading("Provider LLM");

    fireEvent.click(screen.getByRole("combobox", { name: "Provider LLM" }));
    fireEvent.click(await screen.findByRole("option", { name: "openai" }));
    fireEvent.change(screen.getByLabelText("URL base"), {
      target: { value: "https://llm.example.com/v1" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
    await heading("Database vettoriale");
    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
    await heading("Conferma");
    fireEvent.click(screen.getByRole("button", { name: "Completa configurazione" }));

    await waitFor(() => expect(getToken()).toBe("jwt-init"));
    const call = fetchMock.mock.calls.find((entry) =>
      String(entry[0]).endsWith("/system/initialize"),
    );
    const body = JSON.parse((call?.[1] as RequestInit | undefined)?.body as string) as {
      config: Record<string, string | undefined>;
    };
    expect(body.config["LLM_API_BASE_URL"]).toBe("https://llm.example.com/v1");
    expect(body.config["OLLAMA_BASE_URL"]).toBeUndefined();
  });

  it("populates the model select when the LLM probe returns models", async () => {
    mockRoutes({ "/system/probe-llm": () => response({ ok: true, models: ["llama3", "mistral"] }) });
    renderWizard();
    await fillAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
    await heading("Provider LLM");

    fireEvent.click(screen.getByRole("button", { name: "Verifica connessione" }));

    expect(await screen.findByText(/Connessione riuscita/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Modello" })).toBeTruthy();
  });

  it("falls back to a free-text model input on a zero-model probe", async () => {
    mockRoutes({ "/system/probe-llm": () => response({ ok: true, models: [] }) });
    renderWizard();
    await fillAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
    await heading("Provider LLM");

    fireEvent.click(screen.getByRole("button", { name: "Verifica connessione" }));

    expect(
      await screen.findByText("Nessun modello trovato. Controlla l'URL base oppure digita manualmente il nome di un modello."),
    ).toBeTruthy();
    expect(screen.getByLabelText("Modello").tagName).toBe("INPUT");
  });

  it("keeps Next enabled after a failed probe", async () => {
    mockRoutes({ "/system/probe-llm": () => response({ ok: false, error: "refused" }) });
    renderWizard();
    await fillAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Avanti" }));
    await heading("Provider LLM");

    fireEvent.click(screen.getByRole("button", { name: "Verifica connessione" }));

    expect(await screen.findByText(/Impossibile raggiungere/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Avanti" })).toBeEnabled();
  });

  it("renders a 409 without retrying and without a token", async () => {
    mockRoutes({
      "/system/initialize": () =>
        response(
          { error: { code: "CONFLICT", message: "Already initialized" } },
          { ok: false, status: 409 },
        ),
    });
    renderWizard();
    await goToConfirm();

    fireEvent.click(screen.getByRole("button", { name: "Completa configurazione" }));

    expect(
      await screen.findByText(
        "Configurazione non riuscita: Already initialized. Controlla i dettagli e riprova.",
      ),
    ).toBeTruthy();
    expect(getToken()).toBeNull();
    expect(
      fetchMock.mock.calls.filter((entry) => String(entry[0]).endsWith("/system/initialize")),
    ).toHaveLength(1);
  });
});
