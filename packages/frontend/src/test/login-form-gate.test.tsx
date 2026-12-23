// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 12 plan 10 (D-10) — the login form hosts the plugin gate.
 *
 * A challenge, a lockout, an unavailable guard and the `saas_verify` marker all
 * mount the SAME props-driven chunk; only `kind: "success"` navigates. The
 * challenge id arrives through props only — never from the URL.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import "@/i18n";
import { LoginForm } from "@/components/auth/login-form";
import { clearToken, getToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

/**
 * A fixture, not a pin: the chunk URL is owned by the plugin and arrives in
 * the login response or the verification redirect's `ui` param. A test file is
 * never bundled, so the literal here is safe (unlike a source literal).
 */
const GATE_URL = "/api/plugin-assets/saas/saas-login-gate.js";
const VALID_URI =
  "otpauth://totp/Simmetric%20Chat:alice?secret=JBSWY3DPEHPK3PXP&issuer=Simmetric%20Chat&algorithm=SHA1&digits=6&period=30";
const VALID_START = {
  otpauthUri: VALID_URI,
  manualKey: "JBSWY3DPEHPK3PXP",
  expiresAt: "2026-12-23T18:45:00.000Z",
};
const RECOVERY_CODES = Array.from(
  { length: 10 },
  (_, index) => `ABCDE-${String(index + 1).padStart(5, "0")}`,
);
const QR_NAME = "Codice QR per aggiungere questo account alla tua app di autenticazione";
const CONTINUE_LABEL = "Continua per accedere";
const CHECKBOX_LABEL = "Ho salvato i miei codici di recupero";
const TOTP_CHALLENGE = {
  mfaRequired: true,
  factor: "totp",
  challengeId: "core-ch-1",
  expiresAt: "2026-12-23T18:40:00.000Z",
};
const ENROLL_CHALLENGE = {
  mfaRequired: true,
  factor: "enroll",
  enrollmentToken: "enroll-tok-1",
  expiresAt: "2026-12-23T18:50:00.000Z",
};

const { importPluginModuleMock } = vi.hoisted(() => ({ importPluginModuleMock: vi.fn() }));

vi.mock("@/components/plugin/plugin-frontend-entry", () => ({
  importPluginModule: importPluginModuleMock,
}));

// The policy links use the router's Link; this suite renders the form without
// a RouterProvider, so the anchor is stubbed (same idiom as login-form.test).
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

interface FakeGateProps {
  view: {
    kind: string;
    challengeId?: string;
    retryAfterSeconds?: number;
    outcome?: string;
  };
  onCompleted(payload: { user: unknown; token: string }): void;
  onDismiss(): void;
}

function FakeGate(props: FakeGateProps) {
  return (
    <div data-testid="fake-gate">
      <span data-testid="fake-gate-kind">{props.view.kind}</span>
      {props.view.kind === "mfa" ? (
        <span data-testid="fake-gate-challenge">{props.view.challengeId}</span>
      ) : null}
      {props.view.kind === "locked" ? (
        <span data-testid="fake-gate-seconds">{String(props.view.retryAfterSeconds)}</span>
      ) : null}
      {props.view.kind === "verify" ? (
        <span data-testid="fake-gate-outcome">{props.view.outcome}</span>
      ) : null}
      <button
        type="button"
        onClick={() => props.onCompleted({ user: { id: "u1" }, token: "jwt-9" })}
      >
        gate-complete
      </button>
      <button type="button" onClick={() => props.onDismiss()}>
        gate-dismiss
      </button>
    </div>
  );
}

const response = (
  body: unknown,
  init: { ok?: boolean; status?: number; statusText?: string } = {},
) =>
  ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: init.statusText ?? "OK",
    json: async () => body,
  }) as Response;

const CONFIG = { resetViaEmail: true, allowSelfRegistration: true, maxUploadBytes: 10485760 };

const fetchMock = vi.fn();

function mockFetchByUrl({
  config = () => response(CONFIG),
  login = () => response({ user: {}, token: "jwt-1" }),
  verify = () => response({ user: {}, token: "jwt-verify" }),
  enrollStart = () => response(VALID_START),
  enrollConfirm = () =>
    response({ recoveryCodes: RECOVERY_CODES, user: {}, token: "jwt-enroll" }),
}: {
  config?: () => Promise<Response> | Response;
  login?: () => Promise<Response> | Response;
  verify?: () => Promise<Response> | Response;
  enrollStart?: () => Promise<Response> | Response;
  enrollConfirm?: () => Promise<Response> | Response;
} = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/auth-config")) return Promise.resolve(config());
    if (url.endsWith("/auth/login")) return Promise.resolve(login());
    if (url.endsWith("/auth/mfa/verify")) return Promise.resolve(verify());
    if (url.endsWith("/auth/mfa/enroll/start")) return Promise.resolve(enrollStart());
    if (url.endsWith("/auth/mfa/enroll/confirm")) return Promise.resolve(enrollConfirm());
    return Promise.resolve(response({}));
  });
}

function lastBody(suffix: string): unknown {
  const call = fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith(suffix))
    .map(([, init]) => init as RequestInit | undefined)
    .at(-1);
  return call?.body !== undefined ? JSON.parse(String(call.body)) : undefined;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
  importPluginModuleMock.mockReset();
  importPluginModuleMock.mockResolvedValue({ default: FakeGate });
  window.history.replaceState({}, "", "/login");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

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

const challengeBody = {
  mfaRequired: true,
  challengeId: "ch-1",
  expiresAt: "2026-11-19T16:00:00.000Z",
  uiUrl: GATE_URL,
};

describe("LoginForm — plugin gate host slot", () => {
  it("mounts the mfa view from the outcome's uiUrl and never calls onSuccess", async () => {
    mockFetchByUrl({ login: () => response(challengeBody) });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByTestId("fake-gate")).toBeInTheDocument();
    expect(screen.getByTestId("fake-gate-kind")).toHaveTextContent("mfa");
    expect(screen.getByTestId("fake-gate-challenge")).toHaveTextContent("ch-1");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(importPluginModuleMock).toHaveBeenCalledWith(GATE_URL);
  });

  it("mounts the locked panel with its retry window and no generic error", async () => {
    mockFetchByUrl({
      login: () =>
        response(
          { code: "mfa_locked", retryAfterSeconds: 60, uiUrl: GATE_URL },
          { ok: false, status: 403, statusText: "Forbidden" },
        ),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByTestId("fake-gate")).toBeInTheDocument();
    expect(screen.getByTestId("fake-gate-kind")).toHaveTextContent("locked");
    expect(screen.getByTestId("fake-gate-seconds")).toHaveTextContent("60");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("mounts the unavailable panel and no generic error", async () => {
    mockFetchByUrl({
      login: () =>
        response(
          { code: "mfa_unavailable", uiUrl: GATE_URL },
          { ok: false, status: 503, statusText: "Service Unavailable" },
        ),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByTestId("fake-gate")).toBeInTheDocument();
    expect(screen.getByTestId("fake-gate-kind")).toHaveTextContent("unavailable");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it.each([
    ["ok", "ok"],
    ["expired", "expired"],
    ["used", "used"],
    ["invalid", "invalid"],
    ["banana", "invalid"],
  ])("mounts the verify view for saas_verify=%s (expected %s)", async (marker, expected) => {
    // The plugin's redirect carries the chunk URL; the landing has no login
    // body to read it from.
    window.history.replaceState(
      {},
      "",
      `/login?saas_verify=${marker}&ui=${encodeURIComponent(GATE_URL)}`,
    );
    mockFetchByUrl();
    renderForm();

    expect(await screen.findByTestId("fake-gate-kind")).toHaveTextContent("verify");
    expect(screen.getByTestId("fake-gate-outcome")).toHaveTextContent(expected);
    // The host imports the canonical ABSOLUTE href it validated, never a
    // reconstructed relative string `import()` could re-resolve.
    expect(importPluginModuleMock).toHaveBeenCalledWith(
      new URL(GATE_URL, window.location.origin).href,
    );
  });

  it("mounts no gate for a verification landing with no ui param", async () => {
    window.history.replaceState({}, "", "/login?saas_verify=ok");
    mockFetchByUrl();
    renderForm();

    await waitFor(() => expect(screen.getByRole("button", { name: "Accedi" })).toBeInTheDocument());
    expect(screen.queryByTestId("fake-gate-kind")).toBeNull();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it.each([
    // Network-path reference: origin check alone already rejects it.
    "//evil.example/x.js",
    // Dot-segment normalization: these parse to origin=self with the PATHNAME
    // `//evil.example/x.js`, which `import()` would read as an authority
    // (parser differential — the reason the parsed pathname is checked).
    "/..//evil.example/x.js",
    "/%2e%2e//evil.example/x.js",
    "/..\\/evil.example/x.js",
    // Not a `.js` module: nothing to import.
    "/index.html",
  ])("rejects an unsafe ui param (%s) instead of importing it", async (unsafe) => {
    window.history.replaceState(
      {},
      "",
      `/login?saas_verify=ok&ui=${encodeURIComponent(unsafe)}`,
    );
    mockFetchByUrl();
    renderForm();

    await waitFor(() => expect(screen.getByRole("button", { name: "Accedi" })).toBeInTheDocument());
    expect(screen.queryByTestId("fake-gate-kind")).toBeNull();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("completes through completeLogin (token stored once) and onSuccess once", async () => {
    mockFetchByUrl({ login: () => response(challengeBody) });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await screen.findByTestId("fake-gate");

    fireEvent.click(screen.getByRole("button", { name: "gate-complete" }));

    expect(getToken()).toBe("jwt-9");
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("onDismiss returns to the password form and focuses the username", async () => {
    mockFetchByUrl({ login: () => response(challengeBody) });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await screen.findByTestId("fake-gate");

    fireEvent.click(screen.getByRole("button", { name: "gate-dismiss" }));

    await waitFor(() => expect(screen.queryByTestId("fake-gate")).toBeNull());
    expect(screen.getByLabelText("Nome utente")).toHaveFocus();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("never reads the challenge id from the URL", async () => {
    window.history.replaceState({}, "", "/login?challengeId=from-url");
    mockFetchByUrl({ login: () => response(challengeBody) });
    renderForm();

    // No marker means no gate before the submit.
    expect(screen.queryByTestId("fake-gate")).toBeNull();

    await fillAndSubmit();

    expect(await screen.findByTestId("fake-gate-challenge")).toHaveTextContent("ch-1");
  });

  it("calls onSuccess exactly once for a success outcome and mounts no gate", async () => {
    mockFetchByUrl();
    const onSuccess = renderForm();

    await fillAndSubmit();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("fake-gate")).toBeNull();
  });

  it("rejects a plain 401 into the existing error string and mounts no gate", async () => {
    mockFetchByUrl({
      login: () =>
        response(
          { error: { code: "AUTH", message: "Credenziali non valide" } },
          { ok: false, status: 401, statusText: "Unauthorized" },
        ),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent("Credenziali non valide");
    expect(screen.queryByTestId("fake-gate")).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("renders mfa_sso_deferred as the existing error and mounts no gate", async () => {
    mockFetchByUrl({
      login: () =>
        response(
          { error: { code: "mfa_sso_deferred", message: "SSO MFA non disponibile" } },
          { ok: false, status: 403, statusText: "Forbidden" },
        ),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent("SSO MFA non disponibile");
    expect(screen.queryByTestId("fake-gate")).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("clears the gate and shows the error string when the chunk fails to load", async () => {
    importPluginModuleMock.mockRejectedValue(new Error("chunk unavailable"));
    mockFetchByUrl({ login: () => response(challengeBody) });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByTestId("fake-gate")).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

async function submitTotp(code = "123456"): Promise<void> {
  fireEvent.change(screen.getByLabelText("Codice di autenticazione"), {
    target: { value: code },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verifica codice" }));
}

async function goThroughEnrollSetup(): Promise<void> {
  await screen.findByRole("heading", { name: "Autenticazione a due fattori richiesta" });
  fireEvent.click(
    screen.getByRole("button", { name: "Configura l'autenticazione a due fattori" }),
  );
  await screen.findByRole("img", { name: QR_NAME });
  fireEvent.change(screen.getByLabelText("Codice a 6 cifre"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verifica e attiva" }));
  await screen.findByRole("heading", { name: "Codici di recupero" });
}

async function acknowledgeAndContinue(): Promise<void> {
  fireEvent.click(screen.getByRole("checkbox", { name: CHECKBOX_LABEL }));
  const button = screen.getByRole("button", { name: CONTINUE_LABEL });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

describe("LoginForm — native core 2FA steps", () => {
  it("renders the native TOTP step for a factor totp outcome without importing a plugin chunk", async () => {
    mockFetchByUrl({ login: () => response(TOTP_CHALLENGE) });
    renderForm();

    await fillAndSubmit();

    expect(
      await screen.findByRole("heading", { name: "Autenticazione a due fattori" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Codice di autenticazione")).toBeInTheDocument();
    expect(screen.queryByTestId("fake-gate-kind")).toBeNull();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("Back returns to the password form with cleared values and focuses username", async () => {
    mockFetchByUrl({ login: () => response(TOTP_CHALLENGE) });
    renderForm();

    await fillAndSubmit();
    await screen.findByRole("heading", { name: "Autenticazione a due fattori" });
    fireEvent.click(screen.getByRole("button", { name: "Torna all'accesso" }));

    await waitFor(() => expect(screen.getByLabelText("Nome utente")).toHaveFocus());
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.queryByLabelText("Codice di autenticazione")).toBeNull();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("completes a core TOTP verify through completeLogin and onSuccess once", async () => {
    mockFetchByUrl({
      login: () => response(TOTP_CHALLENGE),
      verify: () => response({ user: {}, token: "jwt-totp" }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await screen.findByLabelText("Codice di autenticazione");
    await submitTotp();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(getToken()).toBe("jwt-totp");
    expect(lastBody("/auth/mfa/verify")).toEqual({
      challengeId: "core-ch-1",
      code: "123456",
    });
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("mounts PluginLoginGate unchanged when core verify returns a plugin challenge", async () => {
    mockFetchByUrl({
      login: () => response(TOTP_CHALLENGE),
      verify: () =>
        response({
          mfaRequired: true,
          challengeId: "plugin-ch-9",
          expiresAt: "2026-12-23T18:58:00.000Z",
          uiUrl: GATE_URL,
        }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await screen.findByLabelText("Codice di autenticazione");
    await submitTotp();

    expect(await screen.findByTestId("fake-gate")).toBeInTheDocument();
    expect(screen.getByTestId("fake-gate-kind")).toHaveTextContent("mfa");
    expect(screen.getByTestId("fake-gate-challenge")).toHaveTextContent("plugin-ch-9");
    expect(importPluginModuleMock).toHaveBeenCalledWith(GATE_URL);
    expect(getToken()).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("keeps the native step with fixed refusal copy and no plugin chunk", async () => {
    mockFetchByUrl({
      login: () => response(TOTP_CHALLENGE),
      verify: () => response({ code: "invalid_code" }, { ok: false, status: 400 }),
    });
    renderForm();

    await fillAndSubmit();
    await screen.findByLabelText("Codice di autenticazione");
    await submitTotp();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Quel codice non è valido. Controlla la tua app di autenticazione e riprova.",
    );
    expect(screen.getByRole("button", { name: "Torna all'accesso" })).toBeInTheDocument();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("shows the inline core lockout alert without mounting a gate", async () => {
    mockFetchByUrl({
      login: () =>
        response({ code: "mfa_locked", retryAfterSeconds: 120 }, { ok: false, status: 403 }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Troppi tentativi falliti. Riprova tra 2 minuti.",
    );
    expect(screen.queryByTestId("fake-gate-kind")).toBeNull();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("shows the inline core unavailable alert without mounting a gate", async () => {
    mockFetchByUrl({
      login: () => response({ code: "mfa_unavailable" }, { ok: false, status: 503 }),
    });
    renderForm();

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "La password è stata accettata, ma il controllo di sicurezza non è stato completato, quindi nessuna sessione è stata creata. Riprova tra qualche minuto.",
    );
    expect(screen.queryByTestId("fake-gate-kind")).toBeNull();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("renders the enroll-required landing and sends the in-memory password + token on Start", async () => {
    mockFetchByUrl({ login: () => response(ENROLL_CHALLENGE) });
    const onSuccess = renderForm();

    await fillAndSubmit();

    expect(
      await screen.findByRole("heading", { name: "Autenticazione a due fattori richiesta" }),
    ).toBeInTheDocument();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Configura l'autenticazione a due fattori" }),
    );
    expect(await screen.findByRole("img", { name: QR_NAME })).toBeInTheDocument();
    expect(lastBody("/auth/mfa/enroll/start")).toEqual({
      password: "pw",
      enrollmentToken: "enroll-tok-1",
    });
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("completes the enroll session only after the recovery-code acknowledgement", async () => {
    mockFetchByUrl({
      login: () => response(ENROLL_CHALLENGE),
      enrollConfirm: () =>
        response({ recoveryCodes: RECOVERY_CODES, user: {}, token: "jwt-enroll" }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await goThroughEnrollSetup();
    expect(getToken()).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(importPluginModuleMock).not.toHaveBeenCalled();

    await acknowledgeAndContinue();

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(getToken()).toBe("jwt-enroll");
    expect(lastBody("/auth/mfa/enroll/confirm")).toEqual({
      code: "123456",
      enrollmentToken: "enroll-tok-1",
    });
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("mounts PluginLoginGate with the server uiUrl after pluginChallenge without calling completeLogin first", async () => {
    mockFetchByUrl({
      login: () => response(ENROLL_CHALLENGE),
      enrollConfirm: () =>
        response({
          recoveryCodes: RECOVERY_CODES,
          mfaRequired: true,
          challengeId: "plugin-enroll-ch",
          expiresAt: "2026-12-23T19:05:00.000Z",
          uiUrl: GATE_URL,
        }),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await goThroughEnrollSetup();
    await acknowledgeAndContinue();

    expect(await screen.findByTestId("fake-gate")).toBeInTheDocument();
    expect(screen.getByTestId("fake-gate-kind")).toHaveTextContent("mfa");
    expect(screen.getByTestId("fake-gate-challenge")).toHaveTextContent("plugin-enroll-ch");
    expect(importPluginModuleMock).toHaveBeenCalledWith(GATE_URL);
    expect(getToken()).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "gate-complete" }));
    expect(getToken()).toBe("jwt-9");
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("Cancel during enroll setup returns to the password step with cleared state", async () => {
    mockFetchByUrl({ login: () => response(ENROLL_CHALLENGE) });
    renderForm();

    await fillAndSubmit();
    await screen.findByRole("heading", { name: "Autenticazione a due fattori richiesta" });
    fireEvent.click(
      screen.getByRole("button", { name: "Configura l'autenticazione a due fattori" }),
    );
    await screen.findByRole("img", { name: QR_NAME });
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));

    await waitFor(() => expect(screen.getByLabelText("Nome utente")).toBeInTheDocument());
    expect(screen.getByLabelText("Nome utente")).toHaveFocus();
    expect(screen.queryByRole("img", { name: QR_NAME })).toBeNull();
    expect(lastBody("/auth/mfa/enroll/start")).toEqual({
      password: "pw",
      enrollmentToken: "enroll-tok-1",
    });
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });

  it("shows fixed locked copy and returns to the password step for a gated enroll outcome", async () => {
    mockFetchByUrl({
      login: () => response(ENROLL_CHALLENGE),
      enrollConfirm: () =>
        response(
          { code: "mfa_locked", retryAfterSeconds: 120, recoveryCodes: RECOVERY_CODES },
          { ok: false, status: 403 },
        ),
    });
    const onSuccess = renderForm();

    await fillAndSubmit();
    await goThroughEnrollSetup();
    await acknowledgeAndContinue();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Troppi tentativi falliti. Riprova tra 2 minuti.",
    );
    expect(screen.getByLabelText("Nome utente")).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    expect(getToken()).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(importPluginModuleMock).not.toHaveBeenCalled();
  });
});
