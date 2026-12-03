// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import "@/i18n";
import { createQueryClient } from "@/lib/query-client";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  const React = await import("react");
  function Link({
    to,
    className,
    children,
  }: {
    to: string;
    className?: string;
    children?: ReactNode;
  }) {
    return React.createElement("a", { href: to, className }, children);
  }
  return { ...actual, Link };
});

const { ResetPasswordForm } = await import("@/components/auth/reset-password-form");

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const CONFIG_ON = { resetViaEmail: true, allowSelfRegistration: true, maxUploadBytes: 10485760 };
const CONFIG_OFF = { ...CONFIG_ON, resetViaEmail: false };
const VALID_TOKEN = "a".repeat(40);

const fetchMock = vi.fn();

function mockRoutes(routes: Record<string, () => Promise<Response> | Response>) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.keys(routes).find((suffix) => url.endsWith(suffix));
    return Promise.resolve(match === undefined ? response({}) : routes[match]!());
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderForm(token?: string) {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ResetPasswordForm token={token} />
    </QueryClientProvider>,
  );
}

const forgotCalls = () =>
  fetchMock.mock.calls.filter((entry) => String(entry[0]).endsWith("/auth/forgot-password"));
const resetCalls = () =>
  fetchMock.mock.calls.filter((entry) => String(entry[0]).endsWith("/auth/reset-password"));

async function submitForgot(identifier = "reader@example.com") {
  fireEvent.change(await screen.findByLabelText("Nome utente o email"), {
    target: { value: identifier },
  });
  fireEvent.click(screen.getByRole("button", { name: "Invia link di reset" }));
}

describe("ResetPasswordForm — forgot", () => {
  it("renders the forgot form when the token is absent", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm();

    expect(await screen.findByLabelText("Nome utente o email")).toBeTruthy();
  });

  it("renders the forgot form when the token is malformed", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm("too-short");

    expect(await screen.findByLabelText("Nome utente o email")).toBeTruthy();
  });

  it("disables submit while the identifier is empty", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm();

    expect(await screen.findByRole("button", { name: "Invia link di reset" })).toBeDisabled();
  });

  it("renders the same sent copy on a 200", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/forgot-password": () => response({ message: "sent" }),
    });
    renderForm();
    await submitForgot();

    expect(
      await screen.findByText(
        "Se quell'indirizzo email è nel nostro database, ti invieremo un'email per reimpostare la password.",
      ),
    ).toBeTruthy();
  });

  it("renders the same sent copy on a 429", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/forgot-password": () =>
        response({ error: { code: "RATE", message: "too many" } }, { ok: false, status: 429 }),
    });
    renderForm();
    await submitForgot();

    expect(await screen.findByText(/Se quell'indirizzo email è nel nostro database/)).toBeTruthy();
  });

  it("renders the disabled arm when reset-by-email is off", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_OFF),
      "/auth/forgot-password": () =>
        response({ error: { code: "OFF", message: "off" } }, { ok: false, status: 404 }),
    });
    renderForm();
    await submitForgot();

    expect(
      await screen.findByText(/La reimpostazione della password è gestita dal tuo amministratore/),
    ).toBeTruthy();
  });

  it("treats a 404 as the disabled arm even when the cached config says on", async () => {
    // The server answers 404 only with the policy off; the unknown-identifier
    // arm is a uniform 200. A stale/absent auth-config must not flip this.
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/forgot-password": () =>
        response({ error: { code: "OFF", message: "off" } }, { ok: false, status: 404 }),
    });
    renderForm();
    await submitForgot();

    expect(
      await screen.findByText(/La reimpostazione della password è gestita dal tuo amministratore/),
    ).toBeTruthy();
  });

  it("renders a network error without leaking engine text", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/auth-config")) return Promise.resolve(response(CONFIG_ON));
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    renderForm();
    await submitForgot();

    expect(
      await screen.findByText("Impossibile inviare l'email di reset. Controlla la connessione e riprova."),
    ).toBeTruthy();
  });
});

describe("ResetPasswordForm — reset", () => {
  it("renders the reset form for a well-formed token", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm(VALID_TOKEN);

    expect(await screen.findByLabelText("Nuova password")).toBeTruthy();
  });

  it("scrubs the token from the address bar at mount", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm(VALID_TOKEN);

    expect(await screen.findByLabelText("Nuova password")).toBeTruthy();
    expect(replaceSpy).toHaveBeenCalledWith({}, "", "/reset-password");
  });

  it("scrubs the token on success and never logs in", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/reset-password": () => response({ message: "updated" }),
    });
    renderForm(VALID_TOKEN);

    fireEvent.change(await screen.findByLabelText("Nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.change(screen.getByLabelText("Conferma nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiorna password" }));

    expect(await screen.findByText("Password aggiornata. Ora puoi accedere.")).toBeTruthy();
    expect(replaceSpy).toHaveBeenCalledWith({}, "", "/reset-password");
  });

  it("scrubs the token and shows one uniform invalid-token copy on a 400", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/reset-password": () =>
        response({ error: { code: "INVALID", message: "expired" } }, { ok: false, status: 400 }),
    });
    renderForm(VALID_TOKEN);

    fireEvent.change(await screen.findByLabelText("Nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.change(screen.getByLabelText("Conferma nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiorna password" }));

    expect(
      await screen.findByText("Questo link di reset non è più valido. Richiedine uno nuovo."),
    ).toBeTruthy();
    expect(await screen.findByLabelText("Nome utente o email")).toBeTruthy();
    expect(replaceSpy).toHaveBeenCalledWith({}, "", "/reset-password");
  });

  it("keeps the token and renders the error on a 5xx", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/reset-password": () =>
        response({ error: { code: "BOOM", message: "boom" } }, { ok: false, status: 500 }),
    });
    renderForm(VALID_TOKEN);

    fireEvent.change(await screen.findByLabelText("Nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.change(screen.getByLabelText("Conferma nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiorna password" }));

    expect(await screen.findByText("Impossibile aggiornare la password. Riprova.")).toBeTruthy();
    expect(screen.getByLabelText("Nuova password")).toBeTruthy();
  });

  it("checks the mismatch on submit only and posts nothing", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm(VALID_TOKEN);

    fireEvent.change(await screen.findByLabelText("Nuova password"), {
      target: { value: "password1" },
    });
    fireEvent.change(screen.getByLabelText("Conferma nuova password"), {
      target: { value: "password2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiorna password" }));

    expect(await screen.findByText("Le password non corrispondono")).toBeTruthy();
    expect(resetCalls()).toHaveLength(0);
    expect(forgotCalls()).toHaveLength(0);
  });
});
