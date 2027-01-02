// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ForcePasswordChange } from "@/components/auth/force-password-change";
import { clearToken, getToken, setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

const response = (body: unknown, init: { ok?: boolean; status?: number } = {}) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: "OK",
    json: async () => body,
  }) as Response;

const fetchMock = vi.fn();

function mockFetch({ login }: { login: () => Response }) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/set-initial-password")) {
      return Promise.resolve(response({ message: "Password set successfully" }));
    }
    if (url.endsWith("/auth/login")) return Promise.resolve(login());
    return Promise.resolve(response({}));
  });
}

function renderScreen() {
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ForcePasswordChange username="admin" />
    </QueryClientProvider>,
  );
}

async function submitNewPassword(): Promise<void> {
  fireEvent.change(screen.getByLabelText("Nuova password"), {
    target: { value: "newpassword1" },
  });
  fireEvent.change(screen.getByLabelText("Conferma nuova password"), {
    target: { value: "newpassword1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Imposta nuova password" }));
  await waitFor(() => {
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/auth/login"))).toBe(true);
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
});

afterEach(() => vi.unstubAllGlobals());

describe("ForcePasswordChange — MFA after the forced rotation", () => {
  it("renders the native TOTP step when the re-login answers with a totp challenge", async () => {
    mockFetch({
      login: () =>
        response({
          mfaRequired: true,
          factor: "totp",
          challengeId: "ch-1",
          expiresAt: "2099-01-01T00:00:00.000Z",
        }),
    });
    renderScreen();

    await submitNewPassword();

    expect(await screen.findByLabelText("Codice di autenticazione")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Autenticazione a due fattori" }),
    ).toBeTruthy();
  });

  it("renders the enrollment step when the re-login answers with an enroll factor", async () => {
    mockFetch({
      login: () =>
        response({
          mfaRequired: true,
          factor: "enroll",
          enrollmentToken: "en-1",
          expiresAt: "2099-01-01T00:00:00.000Z",
        }),
    });
    renderScreen();

    await submitNewPassword();

    expect(
      await screen.findByRole("button", { name: "Configura l'autenticazione a due fattori" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Autenticazione a due fattori richiesta" }),
    ).toBeTruthy();
  });

  it("clears the revoked session when the re-login answers with a plugin-gated arm", async () => {
    setToken("revoked-token");
    mockFetch({
      login: () =>
        response({
          mfaRequired: true,
          challengeId: "ch-plugin",
          expiresAt: "2099-01-01T00:00:00.000Z",
          uiUrl: "/assets/plugin-gate.js",
        }),
    });
    renderScreen();

    await submitNewPassword();

    await waitFor(() => expect(getToken()).toBeNull());
    expect(screen.queryByLabelText("Codice di autenticazione")).toBeNull();
  });

  it("signs in and stores the session on a plain success (no MFA policy)", async () => {
    mockFetch({
      login: () =>
        response({
          user: { id: "u1", username: "admin", mustChangePassword: false },
          token: "jwt-new",
        }),
    });
    renderScreen();

    await submitNewPassword();

    await waitFor(() => expect(getToken()).toBe("jwt-new"));
    expect(screen.queryByLabelText("Codice di autenticazione")).toBeNull();
  });
});
