// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 plan 13 (SEC-01/SEC-02/SEC-04; D-05/D-10/D-11/D-18/D-22) — the
 * native TOTP/recovery login step and the login-enroll flow: fixed localized
 * refusal copy, one-time recovery codes gated by acknowledgement, and no
 * session or plugin handoff before the user confirms the saved codes.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { MfaEnrollRequiredStep } from "@/components/auth/mfa-enroll-required-step";
import { MfaLoginStep } from "@/components/auth/mfa-login-step";
import { i18n } from "@/i18n";
import { clearToken, getToken } from "@/lib/auth-token";

const GATE_URL = "/api/plugin-assets/saas/saas-login-gate.js";
const VALID_URI =
  "otpauth://totp/Simmetric%20Chat:alice?secret=JBSWY3DPEHPK3PXP&issuer=Simmetric%20Chat&algorithm=SHA1&digits=6&period=30";
const VALID_KEY = "JBSWY3DPEHPK3PXP";
const VALID_START = {
  otpauthUri: VALID_URI,
  manualKey: VALID_KEY,
  expiresAt: "2026-12-23T18:45:00.000Z",
};
const RECOVERY_CODES = Array.from(
  { length: 10 },
  (_, index) => `ABCDE-${String(index + 1).padStart(5, "0")}`,
);
const USER = {
  id: "u1",
  username: "alice",
  email: "alice@example.com",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [],
};

const QR_NAME = "Codice QR per aggiungere questo account alla tua app di autenticazione";
const VERIFY_LABEL = "Verifica codice";
const VERIFY_PENDING = "Verifica in corso…";
const START_LABEL = "Configura l'autenticazione a due fattori";
const START_PENDING = "Avvio della configurazione…";
const CONFIRM_LABEL = "Verifica e attiva";
const CONTINUE_LABEL = "Continua per accedere";
const CHECKBOX_LABEL = "Ho salvato i miei codici di recupero";

function json(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status < 400 ? "OK" : "Error",
    json: async () => body,
  } as Response;
}

type Handler = (body: unknown) => Response | Promise<Response>;

interface Api {
  verify?: Handler;
  start?: Handler;
  confirm?: Handler;
}

const fetchMock = vi.fn();

function stubApi(api: Api = {}): void {
  fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body =
      init?.body !== undefined ? (JSON.parse(String(init.body)) as unknown) : undefined;
    if (url.endsWith("/auth/mfa/verify")) {
      return Promise.resolve(
        api.verify ? api.verify(body) : json({ user: USER, token: "jwt-verify" }),
      );
    }
    if (url.endsWith("/auth/mfa/enroll/start")) {
      return Promise.resolve(api.start ? api.start(body) : json(VALID_START));
    }
    if (url.endsWith("/auth/mfa/enroll/confirm")) {
      return Promise.resolve(
        api.confirm
          ? api.confirm(body)
          : json({ recoveryCodes: RECOVERY_CODES, user: USER, token: "jwt-session" }),
      );
    }
    return Promise.resolve(json({}));
  });
}

function lastBody(suffix: string): unknown {
  const call = fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith(suffix))
    .map(([, init]) => init as RequestInit | undefined)
    .at(-1);
  return call?.body !== undefined ? JSON.parse(String(call.body)) : undefined;
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderLoginStep(overrides: Partial<ComponentProps<typeof MfaLoginStep>> = {}) {
  const props: ComponentProps<typeof MfaLoginStep> = {
    challengeId: "ch-1",
    expiresAt: "2026-12-23T18:40:00.000Z",
    onSuccess: vi.fn(),
    onPluginChallenge: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  render(
    <QueryClientProvider client={newClient()}>
      <MfaLoginStep {...props} />
    </QueryClientProvider>,
  );
  return props;
}

function renderEnrollStep(
  overrides: Partial<ComponentProps<typeof MfaEnrollRequiredStep>> = {},
) {
  const props: ComponentProps<typeof MfaEnrollRequiredStep> = {
    enrollmentToken: "tok-1",
    expiresAt: "2026-12-23T18:50:00.000Z",
    password: "pw",
    onSuccess: vi.fn(),
    onPluginChallenge: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  render(
    <QueryClientProvider client={newClient()}>
      <MfaEnrollRequiredStep {...props} />
    </QueryClientProvider>,
  );
  return props;
}

function typeOtp(value: string): void {
  const input = screen.getByLabelText("Codice di autenticazione") as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
}

async function goToSetup(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: START_LABEL }));
  await screen.findByRole("img", { name: QR_NAME });
}

function enterSetupCode(value = "123456"): void {
  const input = screen.getByLabelText("Codice a 6 cifre") as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
}

async function acknowledgeAndContinue(): Promise<void> {
  fireEvent.click(screen.getByRole("checkbox", { name: CHECKBOX_LABEL }));
  const continueButton = screen.getByRole("button", { name: CONTINUE_LABEL });
  await waitFor(() => expect(continueButton).toBeEnabled());
  fireEvent.click(continueButton);
}

let setItemSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await i18n.changeLanguage("it");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  clearToken();
  setItemSpy = vi.spyOn(Storage.prototype, "setItem");
});

afterEach(() => {
  setItemSpy.mockRestore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MfaLoginStep", () => {
  it("renders the native six-slot TOTP step and enables Verify only at six digits", () => {
    renderLoginStep();

    expect(screen.getByRole("heading", { name: "Autenticazione a due fattori" })).toBeInTheDocument();
    expect(
      screen.getByText("Inserisci il codice a 6 cifre della tua app di autenticazione."),
    ).toBeInTheDocument();
    const input = screen.getByLabelText("Codice di autenticazione") as HTMLInputElement;
    expect(input).toHaveAttribute("maxlength", "6");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    expect(input).toHaveAttribute("aria-describedby", "mfa-login-description");

    const verify = screen.getByRole("button", { name: VERIFY_LABEL });
    expect(verify).toBeDisabled();
    fireEvent.change(input, { target: { value: "12a345" } });
    expect(input.value).toBe("12345");
    expect(verify).toBeDisabled();
    fireEvent.change(input, { target: { value: "123456" } });
    expect(input.value).toBe("123456");
    expect(verify).toBeEnabled();
  });

  it("caps the TOTP code at six digits", () => {
    renderLoginStep();
    const input = screen.getByLabelText("Codice di autenticazione") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1234567" } });
    expect(input.value).toBe("123456");
  });

  it("toggles to a recovery input that clears the value and error", async () => {
    stubApi({ verify: () => json({ code: "invalid_code" }, 400) });
    renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Usa un codice di recupero" }));

    expect(screen.queryByRole("alert")).toBeNull();
    const recovery = screen.getByLabelText("Codice di recupero") as HTMLInputElement;
    expect(recovery.value).toBe("");
    expect(recovery).toHaveAttribute("placeholder", "XXXXX-XXXXX");
    expect(recovery).toHaveAttribute("autocomplete", "off");
    expect(
      screen.getByText("I codici di recupero hanno il formato XXXXX-XXXXX."),
    ).toBeInTheDocument();
    const verify = screen.getByRole("button", { name: VERIFY_LABEL });
    expect(verify).toBeDisabled();
    fireEvent.change(recovery, { target: { value: "ABCDE-12345" } });
    expect(verify).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Usa un codice dell'autenticatore" }));
    expect(screen.getByLabelText("Codice di autenticazione")).toHaveValue("");
  });

  it("shows the pending copy, disables controls and creates no optimistic session", async () => {
    let resolveVerify: (value: Response) => void = () => {};
    stubApi({
      verify: () =>
        new Promise<Response>((resolve) => {
          resolveVerify = resolve;
        }),
    });
    const props = renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    const pending = await screen.findByRole("button", { name: VERIFY_PENDING });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Codice di autenticazione")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Usa un codice di recupero" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Torna all'accesso" })).toBeDisabled();
    expect(getToken()).toBeNull();
    expect(props.onSuccess).not.toHaveBeenCalled();

    resolveVerify(json({ user: USER, token: "jwt-verify" }));
    await waitFor(() => expect(props.onSuccess).toHaveBeenCalledTimes(1));
    expect(getToken()).toBe("jwt-verify");
    expect(setItemSpy).toHaveBeenCalledTimes(1);
  });

  it("verifies the code, completes login and calls onSuccess once", async () => {
    stubApi();
    const props = renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    await waitFor(() => expect(props.onSuccess).toHaveBeenCalledTimes(1));
    expect(lastBody("/auth/mfa/verify")).toEqual({ challengeId: "ch-1", code: "123456" });
    expect(getToken()).toBe("jwt-verify");
    expect(setItemSpy).toHaveBeenCalledTimes(1);
  });

  it("hands a plugin LoginGuard challenge to onPluginChallenge without completing login", async () => {
    stubApi({
      verify: () =>
        json({
          mfaRequired: true,
          challengeId: "plugin-ch-1",
          expiresAt: "2026-12-23T18:55:00.000Z",
          uiUrl: GATE_URL,
        }),
    });
    const props = renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    await waitFor(() =>
      expect(props.onPluginChallenge).toHaveBeenCalledWith({
        challengeId: "plugin-ch-1",
        expiresAt: "2026-12-23T18:55:00.000Z",
        uiUrl: GATE_URL,
      }),
    );
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
  });

  it.each([
    [
      "invalid_code",
      400,
      { code: "invalid_code", message: "SERVER TEXT NEVER RENDERED" },
      "Quel codice non è valido. Controlla la tua app di autenticazione e riprova.",
    ],
    [
      "invalid_recovery",
      400,
      { code: "invalid_recovery", message: "SERVER TEXT NEVER RENDERED" },
      "Quel codice di recupero non è valido o è già stato usato.",
    ],
    [
      "challenge_expired",
      400,
      { code: "challenge_expired", message: "SERVER TEXT NEVER RENDERED" },
      "Questo tentativo di accesso è scaduto. Accedi di nuovo.",
    ],
    [
      "challenge_used",
      400,
      { code: "challenge_used", message: "SERVER TEXT NEVER RENDERED" },
      "Questa verifica è già stata usata. Accedi di nuovo.",
    ],
    [
      "invalid_challenge",
      400,
      { code: "invalid_challenge", message: "SERVER TEXT NEVER RENDERED" },
      "Questa verifica non è più valida. Accedi di nuovo.",
    ],
    [
      "rate_limited",
      429,
      { code: "rate_limited", message: "SERVER TEXT NEVER RENDERED" },
      "Troppe richieste. Attendi un momento e riprova.",
    ],
  ])("maps the %s refusal to fixed localized copy and keeps the step", async (_code, status, body, copy) => {
    stubApi({ verify: () => json(body, status) });
    const props = renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
    expect(screen.queryByText(/SERVER TEXT NEVER RENDERED/)).toBeNull();
    expect(screen.getByRole("button", { name: "Torna all'accesso" })).toBeInTheDocument();
    expect(props.onSuccess).not.toHaveBeenCalled();
    expect(getToken()).toBeNull();
  });

  it("maps mfa_locked to the localized minutes window", async () => {
    stubApi({ verify: () => json({ code: "mfa_locked", retryAfterSeconds: 125 }, 403) });
    renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Troppi tentativi falliti. Riprova tra 3 minuti.",
    );
  });

  it("maps mfa_unavailable and unknown/network refusals to fixed copy", async () => {
    stubApi({ verify: () => json({ code: "mfa_unavailable" }, 503) });
    const unavailable = renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "La password è stata accettata, ma il controllo di sicurezza non è stato completato, quindi nessuna sessione è stata creata. Riprova tra qualche minuto.",
    );
    expect(unavailable.onBack).not.toHaveBeenCalled();
  });

  it("maps a malformed refusal body to generic copy", async () => {
    stubApi({ verify: () => json({ code: "weird", message: "LEAKED SERVER TEXT" }, 400) });
    renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile completare la richiesta. Riprova.",
    );
    expect(screen.queryByText(/LEAKED SERVER TEXT/)).toBeNull();
  });

  it("maps a network failure to generic copy", async () => {
    stubApi({ verify: () => Promise.reject(new Error("network down")) });
    renderLoginStep();
    typeOtp("123456");
    fireEvent.click(screen.getByRole("button", { name: VERIFY_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile completare la richiesta. Riprova.",
    );
  });

  it("calls onBack from the step", () => {
    const props = renderLoginStep();
    fireEvent.click(screen.getByRole("button", { name: "Torna all'accesso" }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});

describe("MfaEnrollRequiredStep", () => {
  it("renders the required banner, explicit Start and Back", () => {
    stubApi();
    const props = renderEnrollStep();

    expect(
      screen.getByRole("heading", { name: "Autenticazione a due fattori richiesta" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Il tuo amministratore richiede l'autenticazione a due fattori. Configurala ora per completare l'accesso.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: START_LABEL })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Torna all'accesso" }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("sends the in-memory password and enrollmentToken on Start with pending copy", async () => {
    let resolveStart: (value: Response) => void = () => {};
    stubApi({
      start: () =>
        new Promise<Response>((resolve) => {
          resolveStart = resolve;
        }),
    });
    renderEnrollStep();
    fireEvent.click(screen.getByRole("button", { name: START_LABEL }));

    const pending = await screen.findByRole("button", { name: START_PENDING });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Torna all'accesso" })).toBeDisabled();

    resolveStart(json(VALID_START));
    expect(await screen.findByRole("img", { name: QR_NAME })).toBeInTheDocument();
    expect(lastBody("/auth/mfa/enroll/start")).toEqual({
      password: "pw",
      enrollmentToken: "tok-1",
    });
  });

  it.each([
    [
      "invalid_password",
      json({ code: "invalid_password" }, 401),
      "Password errata.",
    ],
    [
      "mfa_locked",
      json({ code: "mfa_locked", retryAfterSeconds: 300 }, 403),
      "Troppi tentativi falliti. Riprova tra 5 minuti.",
    ],
    [
      "rate_limited",
      json({}, 429),
      "Troppe richieste. Attendi un momento e riprova.",
    ],
    [
      "mfa_unavailable",
      json({ code: "mfa_unavailable" }, 503),
      "La password è stata accettata, ma il controllo di sicurezza non è stato completato, quindi nessuna sessione è stata creata. Riprova tra qualche minuto.",
    ],
    [
      "other",
      json({ code: "boom" }, 500),
      "Impossibile completare la richiesta. Riprova.",
    ],
  ])("maps the %s Start error to fixed copy", async (_label, response, copy) => {
    stubApi({ start: () => response });
    renderEnrollStep();
    fireEvent.click(screen.getByRole("button", { name: START_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
  });

  it("confirms the code, shows the one-time codes and completes the session only after acknowledgement", async () => {
    stubApi({
      confirm: () =>
        json({ recoveryCodes: RECOVERY_CODES, user: USER, token: "jwt-enroll" }),
    });
    const props = renderEnrollStep();
    await goToSetup();
    enterSetupCode();
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));

    expect(await screen.findByRole("heading", { name: "Codici di recupero" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(10);
    expect(lastBody("/auth/mfa/enroll/confirm")).toEqual({
      code: "123456",
      enrollmentToken: "tok-1",
    });
    expect(getToken()).toBeNull();
    expect(props.onSuccess).not.toHaveBeenCalled();

    const continueButton = screen.getByRole("button", { name: CONTINUE_LABEL });
    expect(continueButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: CHECKBOX_LABEL }));
    await waitFor(() => expect(continueButton).toBeEnabled());
    fireEvent.click(continueButton);

    expect(getToken()).toBe("jwt-enroll");
    expect(props.onSuccess).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it.each([
    ["locked", 403, { code: "mfa_locked", retryAfterSeconds: 120, recoveryCodes: RECOVERY_CODES }, "Troppi tentativi falliti. Riprova tra 2 minuti."],
    ["unavailable", 503, { code: "mfa_unavailable", uiUrl: GATE_URL, recoveryCodes: RECOVERY_CODES }, "La password è stata accettata, ma il controllo di sicurezza non è stato completato, quindi nessuna sessione è stata creata. Riprova tra qualche minuto."],
  ])(
    "shows the one-time codes for a plugin %s outcome and maps Continue to onBack",
    async (_label, status, body, copy) => {
      stubApi({ confirm: () => json(body, status) });
      const props = renderEnrollStep();
      await goToSetup();
      enterSetupCode();
      fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));

      expect(
        await screen.findByRole("heading", { name: "Codici di recupero" }),
      ).toBeInTheDocument();
      expect(screen.getAllByRole("listitem")).toHaveLength(10);

      await acknowledgeAndContinue();

      expect(props.onBack).toHaveBeenCalledWith(copy);
      expect(screen.getByRole("alert")).toHaveTextContent(copy);
      expect(getToken()).toBeNull();
      expect(props.onSuccess).not.toHaveBeenCalled();
      expect(props.onPluginChallenge).not.toHaveBeenCalled();
    },
  );

  it("passes the plugin challenge to onPluginChallenge without completing login", async () => {
    stubApi({
      confirm: () =>
        json({
          recoveryCodes: RECOVERY_CODES,
          mfaRequired: true,
          challengeId: "plugin-ch-2",
          expiresAt: "2026-12-23T19:00:00.000Z",
          uiUrl: GATE_URL,
        }),
    });
    const props = renderEnrollStep();
    await goToSetup();
    enterSetupCode();
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));
    await screen.findByRole("heading", { name: "Codici di recupero" });

    await acknowledgeAndContinue();

    expect(props.onPluginChallenge).toHaveBeenCalledWith({
      challengeId: "plugin-ch-2",
      expiresAt: "2026-12-23T19:00:00.000Z",
      uiUrl: GATE_URL,
    });
    expect(getToken()).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
  });

  it("never shows recovery codes when the outcome does not carry exactly ten", async () => {
    stubApi({
      confirm: () =>
        json({ recoveryCodes: RECOVERY_CODES.slice(0, 9), user: USER, token: "jwt-bad" }),
    });
    const props = renderEnrollStep();
    await goToSetup();
    enterSetupCode();
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile completare la configurazione. Riprova.",
    );
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Codici di recupero" })).toBeNull();
    expect(getToken()).toBeNull();
    expect(props.onSuccess).not.toHaveBeenCalled();
  });

  it("shows mfa.enroll.confirming and disables controls while confirm is pending", async () => {
    let resolveConfirm: (value: Response) => void = () => {};
    stubApi({
      confirm: () =>
        new Promise<Response>((resolve) => {
          resolveConfirm = resolve;
        }),
    });
    renderEnrollStep();
    await goToSetup();
    enterSetupCode();
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));

    const pending = await screen.findByRole("button", { name: VERIFY_PENDING });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Codice a 6 cifre")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();

    resolveConfirm(json({ recoveryCodes: RECOVERY_CODES, user: USER, token: "jwt-late" }));
    expect(await screen.findByRole("heading", { name: "Codici di recupero" })).toBeInTheDocument();
  });

  it.each([
    [
      "invalid_code",
      json({ code: "invalid_code" }, 400),
      "Quel codice non è valido. Controlla la tua app di autenticazione e riprova.",
    ],
    [
      "mfa_locked",
      json({ code: "mfa_locked", retryAfterSeconds: 60 }, 403),
      "Troppi tentativi falliti. Riprova tra 1 minuti.",
    ],
    ["rate_limited", json({}, 429), "Troppe richieste. Attendi un momento e riprova."],
    [
      "mfa_unavailable",
      json({ code: "mfa_unavailable" }, 503),
      "La password è stata accettata, ma il controllo di sicurezza non è stato completato, quindi nessuna sessione è stata creata. Riprova tra qualche minuto.",
    ],
    [
      "other",
      json({ code: "boom" }, 500),
      "Impossibile completare la configurazione. Riprova.",
    ],
  ])("maps the %s confirm refusal to fixed copy", async (_label, response, copy) => {
    stubApi({ confirm: () => response });
    renderEnrollStep();
    await goToSetup();
    enterSetupCode();
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("offers Start again on setup expiry and clears the stale QR/key", async () => {
    stubApi({ confirm: () => json({ code: "setup_expired" }, 400) });
    renderEnrollStep();
    await goToSetup();
    enterSetupCode();
    fireEvent.click(screen.getByRole("button", { name: CONFIRM_LABEL }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "La configurazione è scaduta. Avvia di nuovo la configurazione.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Ricomincia" }));

    expect(
      screen.getByRole("heading", { name: "Autenticazione a due fattori richiesta" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: QR_NAME })).toBeNull();
    expect(screen.queryByText(VALID_KEY)).toBeNull();
  });

  it("Cancel clears the QR/key and returns to the password step", async () => {
    stubApi();
    const props = renderEnrollStep();
    await goToSetup();
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));

    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Autenticazione a due fattori richiesta" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: QR_NAME })).toBeNull();
  });
});
