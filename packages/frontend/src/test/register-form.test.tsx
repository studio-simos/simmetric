// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import "@/i18n";
import { clearToken, getToken } from "@/lib/auth-token";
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

const { RegisterForm } = await import("@/components/auth/register-form");

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const CONFIG_ON = { resetViaEmail: true, allowSelfRegistration: true, maxUploadBytes: 10485760 };
const CONFIG_OFF = { ...CONFIG_ON, allowSelfRegistration: false };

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
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

function renderForm() {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <RegisterForm />
    </QueryClientProvider>,
  );
}

async function fillForm(values = { password: "password1", confirm: "password1" }) {
  fireEvent.change(await screen.findByLabelText("Nome utente"), { target: { value: "reader" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "reader@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: values.password } });
  fireEvent.change(screen.getByLabelText("Conferma password"), {
    target: { value: values.confirm },
  });
  fireEvent.click(screen.getByRole("button", { name: "Crea account" }));
}

const registerCalls = () =>
  fetchMock.mock.calls.filter((entry) => String(entry[0]).endsWith("/auth/register"));

describe("RegisterForm", () => {
  it("shows a status skeleton while the auth config is pending", () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    renderForm();

    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("fails closed when self-registration is disabled", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_OFF) });
    renderForm();

    expect(await screen.findByTestId("register-closed")).toBeTruthy();
  });

  it("fails closed when the auth config errors", async () => {
    mockRoutes({
      "/auth/auth-config": () =>
        response({ error: { code: "BOOM", message: "boom" } }, { ok: false, status: 500 }),
    });
    renderForm();

    expect(await screen.findByTestId("register-closed")).toBeTruthy();
  });

  it("creates the account without logging in", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/register": () => response({ user: { id: "u2" }, token: "ignored" }),
    });
    renderForm();

    await fillForm();

    expect(await screen.findByText("Account creato. Benvenuto!")).toBeTruthy();
    expect(getToken()).toBeNull();
    expect(registerCalls()).toHaveLength(1);
  });

  it("renders the 409 ceiling badge and preserves the values", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/register": () =>
        response(
          { error: { code: "QUOTA", message: "Quota raggiunta" } },
          { ok: false, status: 409 },
        ),
    });
    renderForm();

    await fillForm();

    expect(await screen.findByText("Limite utenti")).toBeTruthy();
    expect(screen.getByText("Quota raggiunta")).toBeTruthy();
    expect((screen.getByLabelText("Nome utente") as HTMLInputElement).value).toBe("reader");
  });

  it("switches to the closed arm on a 403", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/register": () =>
        response({ error: { code: "FORBIDDEN", message: "nope" } }, { ok: false, status: 403 }),
    });
    renderForm();

    await fillForm();

    expect(await screen.findByTestId("register-closed")).toBeTruthy();
  });

  it("renders the generic error and keeps the values", async () => {
    mockRoutes({
      "/auth/auth-config": () => response(CONFIG_ON),
      "/auth/register": () =>
        response({ error: { code: "BOOM", message: "boom" } }, { ok: false, status: 500 }),
    });
    renderForm();

    await fillForm();

    expect(
      await screen.findByText("Impossibile creare l'account. Controlla i dati e riprova."),
    ).toBeTruthy();
    expect((screen.getByLabelText("Nome utente") as HTMLInputElement).value).toBe("reader");
  });

  it("checks the mismatch on submit only", async () => {
    mockRoutes({ "/auth/auth-config": () => response(CONFIG_ON) });
    renderForm();

    await fillForm({ password: "password1", confirm: "password2" });

    expect(await screen.findByText("Le password non corrispondono")).toBeTruthy();
    expect(registerCalls()).toHaveLength(0);
  });
});
