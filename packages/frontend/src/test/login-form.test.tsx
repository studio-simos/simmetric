// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import "@/i18n";
import { LoginForm } from "@/components/auth/login-form";
import { clearToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

// The policy links use the router's Link; this suite renders the form without
// a RouterProvider, so the anchor is stubbed.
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

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const CONFIG = { resetViaEmail: true, allowSelfRegistration: true, maxUploadBytes: 10485760 };

const fetchMock = vi.fn();

/**
 * Route the stub by URL: the form reads its policy first (GET /auth/auth-config)
 * and only then submits (POST /auth/login). A positional assertion would read the
 * config call's body — there isn't one.
 */
function mockFetchByUrl({
  config = () => response(CONFIG),
  login = () => response({ user: {}, token: "jwt-1" }),
}: {
  config?: () => Promise<Response> | Response;
  login?: () => Promise<Response> | Response;
} = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/auth-config")) return Promise.resolve(config());
    if (url.endsWith("/auth/login")) return Promise.resolve(login());
    return Promise.resolve(response({}));
  });
}

const loginCalls = () =>
  fetchMock.mock.calls.filter((call) => String(call[0]).endsWith("/auth/login"));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

function renderForm(onSuccess = vi.fn()) {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <LoginForm onSuccess={onSuccess} />
    </QueryClientProvider>,
  );
  return onSuccess;
}

async function fillAndSubmit(): Promise<void> {
  fireEvent.change(screen.getByLabelText("Nome utente"), { target: { value: "admin" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
  fireEvent.click(screen.getByRole("button", { name: "Accedi" }));
}

describe("LoginForm", () => {
  it("submits credentials and calls onSuccess", async () => {
    mockFetchByUrl();
    const onSuccess = renderForm();

    await fillAndSubmit();

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    const calls = loginCalls();
    expect(calls).toHaveLength(1);
    const options = calls[0]?.[1] as RequestInit;
    expect(options.body).toBe(JSON.stringify({ username: "admin", password: "pw" }));
  });

  it("shows the server error and keeps the form", async () => {
    mockFetchByUrl({
      login: () =>
        response({ error: { code: "AUTH", message: "Credenziali non valide" } }, { ok: false, status: 401 }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByText("Credenziali non valide")).toBeTruthy();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("disables the submit button while pending", async () => {
    let resolveLogin: (value: Response) => void = () => {};
    mockFetchByUrl({
      // The policy read resolves immediately: the pending state under test is
      // the login mutation's, not the config query's.
      login: () =>
        new Promise<Response>((resolve) => {
          resolveLogin = resolve;
        }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Accesso in corso…" })).toBeDisabled(),
    );

    resolveLogin(response({ user: {}, token: "jwt-1" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });

  it("shows both policy links once the auth config resolves", async () => {
    mockFetchByUrl();
    renderForm();

    expect(await screen.findByText("Password dimenticata?")).toBeTruthy();
    expect(await screen.findByText("Crea un account")).toBeTruthy();
  });

  it("hides both policy links while the auth config is pending", () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    renderForm();

    expect(screen.queryByText("Password dimenticata?")).toBeNull();
    expect(screen.queryByText("Crea un account")).toBeNull();
  });

  it("hides both policy links when the auth config errors", async () => {
    mockFetchByUrl({
      config: () =>
        response({ error: { code: "BOOM", message: "boom" } }, { ok: false, status: 500 }),
    });
    renderForm();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText("Password dimenticata?")).toBeNull();
    expect(screen.queryByText("Crea un account")).toBeNull();
  });

  it("occupa tutta la larghezza del contenitore flessibile", () => {
    // AuthGate mounts every page inside SidebarProvider, which is a flex ROW:
    // a surface without w-full shrinks to its content and the card ends up
    // pinned to the left instead of centred.
    renderForm();
    const surface = document.querySelector(".min-h-full");
    expect(surface).not.toBeNull();
    expect(surface).toHaveClass("w-full");
    expect(surface).toHaveClass("justify-center");
  });
});
