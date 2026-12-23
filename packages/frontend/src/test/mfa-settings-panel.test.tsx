// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { MfaSettingsPanel } from "@/components/settings/mfa-settings-panel";
import { SettingsSectionBody } from "@/components/settings/settings-section-body";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";
import { settingsGroups } from "@/lib/settings-sections";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn(), warning: vi.fn() },
}));

const VALID_URI =
  "otpauth://totp/Simmetric%20Chat:alice?secret=JBSWY3DPEHPK3PXP&issuer=Simmetric%20Chat&algorithm=SHA1&digits=6&period=30";
const VALID_MANUAL_KEY = "JBSWY3DPEHPK3PXP";
const VALID_START = {
  otpauthUri: VALID_URI,
  manualKey: VALID_MANUAL_KEY,
  expiresAt: "2026-12-23T18:40:00.000Z",
};
const RECOVERY_CODES = Array.from(
  { length: 10 },
  (_, index) => `AAAAA-${String(index + 1).padStart(5, "0")}`,
);
const NEW_RECOVERY_CODES = Array.from(
  { length: 10 },
  (_, index) => `BBBBB-${String(index + 1).padStart(5, "0")}`,
);

const INACTIVE_STATUS = {
  enabled: false,
  enabledAt: null,
  pendingEnrollment: false,
  recoveryCodesRemaining: 0,
  lockedUntil: null,
};
const ACTIVE_STATUS = {
  enabled: true,
  enabledAt: "2026-12-20T10:00:00.000Z",
  pendingEnrollment: false,
  recoveryCodesRemaining: 7,
  lockedUntil: null,
};

const QR_NAME = "Codice QR per aggiungere questo account alla tua app di autenticazione";
const PASSWORD_LABEL = "Password";
const CODE_LABEL = "Codice dell'autenticatore o di recupero";
const CODE_HINT = "Inserisci il codice corrente a 6 cifre o un codice di recupero.";
const ENABLE_BUTTON = "Configura l'autenticazione a due fattori";
const DISABLE_BUTTON = "Disattiva l'autenticazione a due fattori";
const REGENERATE_BUTTON = "Rigenera i codici di recupero";
const CONFIRM_REGENERATE = "Rigenera codici";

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
  status?: (attempt: number) => Response | Promise<Response>;
  start?: Handler;
  confirm?: Handler;
  disable?: Handler;
  regenerate?: Handler;
}

const fetchMock = vi.fn();

function stubApi(api: Api = {}): void {
  let statusCalls = 0;
  fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body =
      init?.body !== undefined ? (JSON.parse(String(init.body)) as unknown) : undefined;
    if (url.endsWith("/auth/mfa/status") && method === "GET") {
      statusCalls += 1;
      return Promise.resolve(api.status ? api.status(statusCalls) : json(INACTIVE_STATUS));
    }
    if (url.endsWith("/auth/mfa/enroll/start") && method === "POST") {
      return Promise.resolve(api.start ? api.start(body) : json(VALID_START));
    }
    if (url.endsWith("/auth/mfa/enroll/confirm") && method === "POST") {
      return Promise.resolve(api.confirm ? api.confirm(body) : json({ recoveryCodes: RECOVERY_CODES }));
    }
    if (url.endsWith("/auth/mfa/disable") && method === "POST") {
      return Promise.resolve(api.disable ? api.disable(body) : json({ ok: true }));
    }
    if (url.endsWith("/auth/mfa/recovery-codes/regenerate") && method === "POST") {
      return Promise.resolve(
        api.regenerate ? api.regenerate(body) : json({ recoveryCodes: NEW_RECOVERY_CODES }),
      );
    }
    return Promise.resolve(json({}));
  });
}

function callsTo(suffix: string): Array<{ url: string; init: RequestInit | undefined }> {
  return fetchMock.mock.calls
    .map(([input, init]) => ({ url: String(input), init: init as RequestInit | undefined }))
    .filter((call) => call.url.endsWith(suffix));
}

function lastBody(suffix: string): unknown {
  const call = callsTo(suffix).filter((entry) => entry.init?.method === "POST").at(-1);
  return call?.init?.body !== undefined ? JSON.parse(String(call.init.body)) : undefined;
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderPanel(): { client: QueryClient } {
  const client = newClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<MfaSettingsPanel />, { wrapper });
  return { client };
}

async function goToEnableSetup(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: ENABLE_BUTTON }));
  fireEvent.change(screen.getByLabelText(PASSWORD_LABEL), { target: { value: "correct-horse" } });
  fireEvent.click(screen.getByRole("button", { name: "Continua" }));
  await screen.findByRole("img", { name: QR_NAME });
}

async function openDisableDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: DISABLE_BUTTON }));
  return screen.findByRole("dialog");
}

async function openRegenerateDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: REGENERATE_BUTTON }));
  return screen.findByRole("dialog");
}

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MfaSettingsPanel — loading and read failures", () => {
  it("renders the loading skeleton with role=status and no actions until status resolves", async () => {
    let release: ((response: Response) => void) | undefined;
    stubApi({
      status: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    renderPanel();

    const loading = screen.getByRole("status");
    expect(loading).toHaveAccessibleName("Caricamento…");
    expect(loading.firstElementChild).toHaveClass("h-32", "w-full");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Autenticazione a due fattori" })).toBeNull();

    await act(async () => {
      release?.(json(INACTIVE_STATUS));
    });
    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
  });

  it("maps a read failure to loadError with Retry and recovers on refetch", async () => {
    stubApi({
      status: (attempt) => (attempt === 1 ? json({ error: "boom" }, 403) : json(INACTIVE_STATUS)),
    });
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Impossibile leggere lo stato dell'autenticazione a due fattori.");
    expect(screen.queryByRole("button", { name: ENABLE_BUTTON })).toBeNull();
    expect(screen.queryByText("Non attiva")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
    expect(callsTo("/auth/mfa/status")).toHaveLength(2);
  });

  it("maps a 401 read failure to auth.expired", async () => {
    stubApi({ status: () => json({ error: "unauthorized" }, 401) });
    renderPanel();

    expect(await screen.findByRole("alert")).toHaveTextContent("Sessione scaduta. Accedi di nuovo.");
  });

  it("never guesses Active for an unreadable payload and does not auto-retry", async () => {
    stubApi({
      status: () =>
        json({
          enabled: "maybe",
          enabledAt: null,
          pendingEnrollment: false,
          recoveryCodesRemaining: 1,
          lockedUntil: null,
        }),
    });
    renderPanel();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile leggere lo stato dell'autenticazione a due fattori.",
    );
    expect(screen.queryByText("Attiva")).toBeNull();
    expect(callsTo("/auth/mfa/status")).toHaveLength(1);
  });
});

describe("MfaSettingsPanel — status states", () => {
  it("shows the inactive state with enable action, description and always-visible warnings", async () => {
    stubApi();
    renderPanel();

    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Autenticazione a due fattori" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Proteggi il tuo account con i codici di un'app di autenticazione."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: ENABLE_BUTTON })).toBeInTheDocument();
    expect(
      screen.getByText("Conferma la password per iniziare la configurazione."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: REGENERATE_BUTTON })).toBeNull();
    expect(screen.queryByRole("button", { name: DISABLE_BUTTON })).toBeNull();

    expect(screen.getByRole("heading", { level: 3, name: "Da sapere" })).toBeInTheDocument();
    const warnings = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(warnings).toEqual([
      "L'autenticazione a due fattori funziona offline se l'orologio del dispositivo è corretto.",
      "I codici di recupero sono la via d'accesso offline: ognuno funziona una volta e rigenerarli li sostituisce tutti.",
      "Gli account che accedono tramite SSO o LDAP non possono completare questa sfida (mfa_sso_deferred).",
    ]);
  });

  it("shows the pending enrollment notice on an inactive account", async () => {
    stubApi({
      status: () =>
        json({ ...INACTIVE_STATUS, pendingEnrollment: true, recoveryCodesRemaining: 10 }),
    });
    renderPanel();

    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
    const notice = screen.getByText(
      "Esiste una configurazione non completata. Ricomincia per sostituirla.",
    );
    expect(notice).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: ENABLE_BUTTON })).toBeInTheDocument();
  });

  it("shows the active badge with icon, remaining codes and regenerate/disable triggers", async () => {
    stubApi({ status: () => json(ACTIVE_STATUS) });
    renderPanel();

    const badge = await screen.findByText("Attiva");
    expect(badge).toHaveClass("gap-1", "text-xs");
    expect(badge.querySelector("svg")).not.toBeNull();
    expect(screen.getByText("Codici di recupero rimanenti: 7")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: REGENERATE_BUTTON })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: DISABLE_BUTTON })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Da sapere" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: ENABLE_BUTTON })).toBeNull();
  });

  it("shows the amber lockout notice for a future lockedUntil without hiding controls", async () => {
    stubApi({
      status: () =>
        json({
          ...INACTIVE_STATUS,
          lockedUntil: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        }),
    });
    renderPanel();

    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Troppi tentativi falliti. I nuovi tentativi sono temporaneamente bloccati.",
    );
    expect(screen.getByRole("button", { name: ENABLE_BUTTON })).toBeInTheDocument();
  });

  it("hides the lockout notice when lockedUntil is in the past", async () => {
    stubApi({
      status: () =>
        json({
          ...INACTIVE_STATUS,
          lockedUntil: new Date(Date.now() - 60 * 1000).toISOString(),
        }),
    });
    renderPanel();

    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
    expect(
      screen.queryByText("Troppi tentativi falliti. I nuovi tentativi sono temporaneamente bloccati."),
    ).toBeNull();
  });
});

describe("MfaSettingsPanel — enable flow", () => {
  it("opens the password-only re-auth step with bound label and Cancel returning idle", async () => {
    stubApi();
    renderPanel();
    await screen.findByText("Non attiva");

    fireEvent.click(screen.getByRole("button", { name: ENABLE_BUTTON }));
    const input = screen.getByLabelText(PASSWORD_LABEL);
    expect(input).toHaveAttribute("id", "mfa-enable-password");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("autocomplete", "current-password");
    const continueButton = screen.getByRole("button", { name: "Continua" });
    expect(continueButton).toBeDisabled();

    fireEvent.change(input, { target: { value: "pw" } });
    expect(continueButton).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));

    expect(screen.queryByLabelText(PASSWORD_LABEL)).toBeNull();
    expect(screen.getByRole("button", { name: ENABLE_BUTTON })).toBeInTheDocument();
  });

  it("submits the password only, shows pending, then renders the QR step", async () => {
    let release: ((response: Response) => void) | undefined;
    stubApi({ start: () => new Promise<Response>((resolve) => (release = resolve)) });
    renderPanel();
    await screen.findByText("Non attiva");

    fireEvent.click(screen.getByRole("button", { name: ENABLE_BUTTON }));
    fireEvent.change(screen.getByLabelText(PASSWORD_LABEL), { target: { value: "correct-horse" } });
    fireEvent.click(screen.getByRole("button", { name: "Continua" }));

    const pending = await screen.findByRole("button", { name: "Avvio della configurazione…" });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(screen.getByLabelText(PASSWORD_LABEL)).toBeDisabled();
    expect(lastBody("/auth/mfa/enroll/start")).toEqual({ password: "correct-horse" });

    await act(async () => {
      release?.(json(VALID_START));
    });

    expect(await screen.findByRole("img", { name: QR_NAME })).toBeInTheDocument();
    expect(screen.getByText(VALID_MANUAL_KEY)).toBeInTheDocument();
    expect(screen.getByText("Questa configurazione scade tra 5 minuti.")).toBeInTheDocument();
    expect(screen.getByLabelText("Codice a 6 cifre")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Da sapere" })).toBeInTheDocument();
  });

  const startErrorCases: Array<[string, Response, string]> = [
    ["invalid_password", json({ code: "invalid_password" }, 400), "Password errata."],
    ["401", json({ error: "unauthorized" }, 401), "Password errata."],
    [
      "mfa_locked",
      json({ code: "mfa_locked", retryAfterSeconds: 120 }, 403),
      "Troppi tentativi falliti. Riprova tra 2 minuti.",
    ],
    ["429", json({ error: "too many" }, 429), "Troppe richieste. Attendi un momento e riprova."],
    [
      "mfa_unavailable",
      json({ code: "mfa_unavailable" }, 503),
      "La password è stata accettata, ma il controllo di sicurezza non è stato completato, quindi nessuna sessione è stata creata. Riprova tra qualche minuto.",
    ],
    [
      "500",
      json({ error: "server detail secret" }, 500),
      "Impossibile completare la richiesta. Riprova.",
    ],
  ];

  it.each(startErrorCases)("maps enable re-auth error %s and retains the password", async (_label, response, expected) => {
    stubApi({ start: () => response });
    renderPanel();
    await screen.findByText("Non attiva");

    fireEvent.click(screen.getByRole("button", { name: ENABLE_BUTTON }));
    const input = screen.getByLabelText(PASSWORD_LABEL);
    fireEvent.change(input, { target: { value: "correct-horse" } });
    fireEvent.click(screen.getByRole("button", { name: "Continua" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(expected);
    expect(alert.textContent).not.toContain("server detail secret");
    expect(screen.getByLabelText(PASSWORD_LABEL)).toHaveValue("correct-horse");
    expect(screen.queryByRole("img", { name: QR_NAME })).toBeNull();
  });

  it("maps an invalid confirm code and keeps the setup open", async () => {
    stubApi({ confirm: () => json({ code: "invalid_code" }, 400) });
    renderPanel();
    await screen.findByText("Non attiva");
    await goToEnableSetup();

    fireEvent.change(screen.getByLabelText("Codice a 6 cifre"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e attiva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Quel codice non è valido. Controlla la tua app di autenticazione e riprova.",
    );
    expect(screen.getByRole("img", { name: QR_NAME })).toBeInTheDocument();
    expect(lastBody("/auth/mfa/enroll/confirm")).toEqual({ code: "123456" });
  });

  it("maps setup_expired, shows Start again and returns to the password step with setup cleared", async () => {
    stubApi({ confirm: () => json({ code: "setup_expired" }, 400) });
    renderPanel();
    await screen.findByText("Non attiva");
    await goToEnableSetup();

    fireEvent.change(screen.getByLabelText("Codice a 6 cifre"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e attiva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "La configurazione è scaduta. Avvia di nuovo la configurazione.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Ricomincia" }));

    expect(screen.queryByRole("img", { name: QR_NAME })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText(PASSWORD_LABEL)).toHaveValue("");
  });

  it("shows the one-time recovery codes after confirm, clears them on Done and never persists secrets", async () => {
    let enabled = false;
    const storageSpy = vi.spyOn(Storage.prototype, "setItem");
    stubApi({
      status: () => json(enabled ? ACTIVE_STATUS : INACTIVE_STATUS),
      confirm: () => {
        enabled = true;
        return json({ recoveryCodes: RECOVERY_CODES });
      },
    });
    const { client } = renderPanel();
    await screen.findByText("Non attiva");
    await goToEnableSetup();

    fireEvent.change(screen.getByLabelText("Codice a 6 cifre"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifica e attiva" }));

    expect(await screen.findByRole("heading", { name: "Codici di recupero" })).toBeInTheDocument();
    const list = document.querySelector("ol");
    expect(list).not.toBeNull();
    const items = Array.from(list?.querySelectorAll("li") ?? []);
    expect(items).toHaveLength(10);
    expect(items.map((item) => item.textContent)).toEqual(RECOVERY_CODES);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Salva questi codici ora. Non verranno mostrati di nuovo.",
    );
    const done = screen.getByRole("button", { name: "Fine" });
    expect(done).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Ho salvato i miei codici di recupero" }));
    await waitFor(() => expect(done).toBeEnabled());
    fireEvent.click(done);

    expect(await screen.findByText("Attiva")).toBeInTheDocument();
    expect(screen.queryByText(RECOVERY_CODES[0]!)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Codici di recupero" })).toBeNull();
    expect(screen.getByText("Codici di recupero rimanenti: 7")).toBeInTheDocument();

    expect(storageSpy).not.toHaveBeenCalled();
    const cacheDump = JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data));
    expect(cacheDump).not.toContain("otpauth://");
    expect(cacheDump).not.toContain(VALID_MANUAL_KEY);
    for (const code of RECOVERY_CODES) expect(cacheDump).not.toContain(code);
  });
});

const reauthErrorCases: Array<[string, () => Response | Promise<Response>, string]> = [
  ["invalid_code", () => json({ code: "invalid_code" }, 400), "Quel codice non è valido."],
  ["invalid_recovery", () => json({ code: "invalid_recovery" }, 400), "Quel codice non è valido."],
  ["invalid_password", () => json({ code: "invalid_password" }, 400), "Password errata."],
  ["401", () => json({ error: "unauthorized" }, 401), "Password errata."],
  [
    "mfa_locked",
    () => json({ code: "mfa_locked", retryAfterSeconds: 300 }, 403),
    "Troppi tentativi falliti. Riprova tra 5 minuti.",
  ],
  ["429", () => json({ error: "slow" }, 429), "Troppe richieste. Attendi un momento e riprova."],
  [
    "500",
    () => json({ error: "server detail secret" }, 500),
    "Impossibile completare la richiesta. Riprova.",
  ],
  [
    "network",
    () => Promise.reject(new TypeError("Failed to fetch")),
    "Impossibile completare la richiesta. Riprova.",
  ],
];

describe("MfaSettingsPanel — disable dialog", () => {
  it("renders bound fields, hint, overflow classes and gates the confirm button", async () => {
    stubApi({ status: () => json(ACTIVE_STATUS) });
    renderPanel();
    await screen.findByText("Attiva");

    const dialog = await openDisableDialog();
    expect(dialog).toHaveClass("max-h-[85vh]", "overflow-y-auto", "max-w-lg");
    const scope = within(dialog);
    expect(
      scope.getByRole("heading", { name: DISABLE_BUTTON }),
    ).toBeInTheDocument();
    expect(
      scope.getByText(
        "Il tuo account non richiederà più un codice all'accesso. Tutti i codici di recupero verranno eliminati.",
      ),
    ).toBeInTheDocument();
    const password = scope.getByLabelText(PASSWORD_LABEL);
    expect(password).toHaveAttribute("id", "mfa-disable-password");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "current-password");
    const code = scope.getByLabelText(CODE_LABEL);
    expect(code).toHaveAttribute("id", "mfa-disable-code");
    expect(code).toHaveAttribute("aria-describedby", "mfa-disable-code-hint");
    expect(dialog.querySelector("#mfa-disable-code-hint")).toHaveTextContent(CODE_HINT);
    expect(scope.getByRole("button", { name: DISABLE_BUTTON })).toBeDisabled();

    fireEvent.change(password, { target: { value: "pw" } });
    expect(scope.getByRole("button", { name: DISABLE_BUTTON })).toBeDisabled();
    fireEvent.change(code, { target: { value: "123456" } });
    expect(scope.getByRole("button", { name: DISABLE_BUTTON })).toBeEnabled();

    fireEvent.click(scope.getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const reopened = await openDisableDialog();
    expect(within(reopened).getByLabelText(PASSWORD_LABEL)).toHaveValue("");
    expect(within(reopened).getByLabelText(CODE_LABEL)).toHaveValue("");
  });

  it("pins the wrapping classes on the destructive footer button and the DialogFooter stacking", async () => {
    stubApi({ status: () => json(ACTIVE_STATUS) });
    renderPanel();
    await screen.findByText("Attiva");

    const dialog = await openDisableDialog();
    const scope = within(dialog);
    const confirm = scope.getByRole("button", { name: DISABLE_BUTTON });
    expect(confirm).toHaveClass(
      "whitespace-normal",
      "min-w-0",
      "break-words",
      "h-auto",
      "min-h-9",
      "text-center",
    );
    expect(confirm.className).not.toContain("whitespace-nowrap");

    const footer = confirm.parentElement;
    expect(footer).not.toBeNull();
    expect(footer).toHaveClass("flex", "flex-col-reverse", "gap-2");

    const cancel = scope.getByRole("button", { name: "Annulla" });
    expect(cancel).toBeInTheDocument();
    expect(cancel).toBeEnabled();
  });

  it("blocks dismissal while pending, then shows the success toast and refreshes to inactive", async () => {
    let active = true;
    let release: ((response: Response) => void) | undefined;
    stubApi({
      status: () => json(active ? ACTIVE_STATUS : INACTIVE_STATUS),
      disable: () => {
        active = false;
        return new Promise<Response>((resolve) => (release = resolve));
      },
    });
    renderPanel();
    await screen.findByText("Attiva");

    const dialog = await openDisableDialog();
    const scope = within(dialog);
    fireEvent.change(scope.getByLabelText(PASSWORD_LABEL), { target: { value: "pw" } });
    fireEvent.change(scope.getByLabelText(CODE_LABEL), { target: { value: "123456" } });
    fireEvent.click(scope.getByRole("button", { name: DISABLE_BUTTON }));

    const pending = await scope.findByRole("button", { name: "Disattivazione…" });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(scope.getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(scope.getByLabelText(PASSWORD_LABEL)).toHaveValue("pw");
    expect(scope.getByLabelText(CODE_LABEL)).toHaveValue("123456");

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(scope.getByRole("button", { name: "Chiudi" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(lastBody("/auth/mfa/disable")).toEqual({ password: "pw", code: "123456" });

    await act(async () => {
      release?.(json({ ok: true }));
    });

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Autenticazione a due fattori disattivata."),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
  });

  it.each(reauthErrorCases)(
    "maps disable error %s, keeps the dialog open and retains fields",
    async (_label, reply, expected) => {
      stubApi({ status: () => json(ACTIVE_STATUS), disable: () => reply() });
      renderPanel();
      await screen.findByText("Attiva");

      const dialog = await openDisableDialog();
      const scope = within(dialog);
      fireEvent.change(scope.getByLabelText(PASSWORD_LABEL), { target: { value: "pw" } });
      fireEvent.change(scope.getByLabelText(CODE_LABEL), { target: { value: "123456" } });
      fireEvent.click(scope.getByRole("button", { name: DISABLE_BUTTON }));

      const alert = await scope.findByRole("alert");
      expect(alert).toHaveTextContent(expected);
      expect(alert.textContent).not.toContain("server detail secret");
      expect(scope.getByLabelText(PASSWORD_LABEL)).toHaveValue("pw");
      expect(scope.getByLabelText(CODE_LABEL)).toHaveValue("123456");
      expect(scope.getByRole("button", { name: DISABLE_BUTTON })).toBeEnabled();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(toastSuccess).not.toHaveBeenCalled();
    },
  );
});

describe("MfaSettingsPanel — regenerate dialog", () => {
  it("renders bound fields, hint, overflow classes and closes on Escape before success", async () => {
    stubApi({ status: () => json(ACTIVE_STATUS) });
    renderPanel();
    await screen.findByText("Attiva");

    const dialog = await openRegenerateDialog();
    expect(dialog).toHaveClass("max-h-[85vh]", "overflow-y-auto", "max-w-lg");
    const scope = within(dialog);
    expect(scope.getByRole("heading", { name: REGENERATE_BUTTON })).toBeInTheDocument();
    expect(
      scope.getByText(
        "Tutti i codici di recupero esistenti smetteranno di funzionare e verranno sostituiti subito.",
      ),
    ).toBeInTheDocument();
    const password = scope.getByLabelText(PASSWORD_LABEL);
    expect(password).toHaveAttribute("id", "mfa-regenerate-password");
    expect(password).toHaveAttribute("type", "password");
    const code = scope.getByLabelText(CODE_LABEL);
    expect(code).toHaveAttribute("id", "mfa-regenerate-code");
    expect(code).toHaveAttribute("aria-describedby", "mfa-regenerate-code-hint");
    expect(dialog.querySelector("#mfa-regenerate-code-hint")).toHaveTextContent(CODE_HINT);
    expect(scope.getByRole("button", { name: CONFIRM_REGENERATE })).toBeDisabled();

    fireEvent.change(password, { target: { value: "pw" } });
    expect(scope.getByRole("button", { name: CONFIRM_REGENERATE })).toBeDisabled();
    fireEvent.change(code, { target: { value: "654321" } });
    expect(scope.getByRole("button", { name: CONFIRM_REGENERATE })).toBeEnabled();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows pending state during regeneration and blocks dismissal", async () => {
    let release: ((response: Response) => void) | undefined;
    stubApi({
      status: () => json(ACTIVE_STATUS),
      regenerate: () => new Promise<Response>((resolve) => (release = resolve)),
    });
    renderPanel();
    await screen.findByText("Attiva");

    const dialog = await openRegenerateDialog();
    const scope = within(dialog);
    fireEvent.change(scope.getByLabelText(PASSWORD_LABEL), { target: { value: "pw" } });
    fireEvent.change(scope.getByLabelText(CODE_LABEL), { target: { value: "654321" } });
    fireEvent.click(scope.getByRole("button", { name: CONFIRM_REGENERATE }));

    const pending = await scope.findByRole("button", { name: "Rigenerazione…" });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(scope.getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(scope.getByLabelText(PASSWORD_LABEL)).toHaveValue("pw");
    expect(scope.getByLabelText(CODE_LABEL)).toHaveValue("654321");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await act(async () => {
      release?.(json({ recoveryCodes: NEW_RECOVERY_CODES }));
    });
    expect(await scope.findByRole("heading", { name: "Codici di recupero" })).toBeInTheDocument();
  });

  it("switches to the one-time codes view, blocks Escape/overlay/X and closes only after acknowledgement + Done", async () => {
    let remaining = 7;
    stubApi({
      status: () => json({ ...ACTIVE_STATUS, recoveryCodesRemaining: remaining }),
      regenerate: () => {
        remaining = 10;
        return json({ recoveryCodes: NEW_RECOVERY_CODES });
      },
    });
    renderPanel();
    await screen.findByText("Codici di recupero rimanenti: 7");

    const dialog = await openRegenerateDialog();
    const scope = within(dialog);
    fireEvent.change(scope.getByLabelText(PASSWORD_LABEL), { target: { value: "pw" } });
    fireEvent.change(scope.getByLabelText(CODE_LABEL), { target: { value: "654321" } });
    fireEvent.click(scope.getByRole("button", { name: CONFIRM_REGENERATE }));

    expect(await scope.findByRole("heading", { name: "Codici di recupero" })).toBeInTheDocument();
    const items = scope.getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(NEW_RECOVERY_CODES);
    expect(scope.queryByRole("button", { name: "Annulla" })).toBeNull();
    expect(scope.queryByRole("button", { name: CONFIRM_REGENERATE })).toBeNull();
    expect(scope.queryByLabelText(PASSWORD_LABEL)).toBeNull();
    const done = scope.getByRole("button", { name: "Fine" });
    expect(done).toBeDisabled();

    // Escape, the X affordance and an overlay click are all ignored while codes are visible.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(scope.getByRole("button", { name: "Chiudi" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    const overlay = document.querySelector<HTMLElement>('div[data-state="open"].inset-0');
    expect(overlay).not.toBeNull();
    await act(async () => {
      fireEvent.pointerDown(overlay!, { button: 0 });
      fireEvent.click(overlay!);
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(scope.getByRole("checkbox", { name: "Ho salvato i miei codici di recupero" }));
    await waitFor(() => expect(scope.getByRole("button", { name: "Fine" })).toBeEnabled());
    fireEvent.click(scope.getByRole("button", { name: "Fine" }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Codici di recupero rigenerati."),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Codici di recupero rimanenti: 10")).toBeInTheDocument();
    expect(screen.queryByText(NEW_RECOVERY_CODES[0]!)).toBeNull();
  });

  it.each(reauthErrorCases)(
    "maps regenerate error %s, shows no codes and retains fields",
    async (_label, reply, expected) => {
      stubApi({ status: () => json(ACTIVE_STATUS), regenerate: () => reply() });
      renderPanel();
      await screen.findByText("Attiva");

      const dialog = await openRegenerateDialog();
      const scope = within(dialog);
      fireEvent.change(scope.getByLabelText(PASSWORD_LABEL), { target: { value: "pw" } });
      fireEvent.change(scope.getByLabelText(CODE_LABEL), { target: { value: "654321" } });
      fireEvent.click(scope.getByRole("button", { name: CONFIRM_REGENERATE }));

      const alert = await scope.findByRole("alert");
      expect(alert).toHaveTextContent(expected);
      expect(alert.textContent).not.toContain("server detail secret");
      expect(scope.queryByRole("heading", { name: "Codici di recupero" })).toBeNull();
      expect(scope.queryByRole("list")).toBeNull();
      expect(scope.getByLabelText(PASSWORD_LABEL)).toHaveValue("pw");
      expect(scope.getByLabelText(CODE_LABEL)).toHaveValue("654321");
      expect(scope.getByRole("button", { name: CONFIRM_REGENERATE })).toBeEnabled();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(toastSuccess).not.toHaveBeenCalled();
    },
  );
});

describe("sicurezza settings section registration", () => {
  it("lists sicurezza in the profile group between informazioni-personali and lingue", () => {
    const profile = settingsGroups.find((group) => group.titleKey === "settings.groups.profile");
    expect(profile?.items.map((item) => item.slug)).toEqual([
      "informazioni-personali",
      "sicurezza",
      "lingue",
      "aspetto",
      "istruzioni",
    ]);
    const item = profile?.items.find((entry) => entry.slug === "sicurezza");
    expect(item?.labelKey).toBe("settings.sections.sicurezza.label");
    expect(item?.descriptionKey).toBe("settings.sections.sicurezza.description");
  });

  it("maps sicurezza to MfaSettingsPanel through SettingsSectionBody", async () => {
    stubApi();
    const client = newClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<SettingsSectionBody slug="sicurezza" />, { wrapper });

    expect(await screen.findByText("Non attiva")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Autenticazione a due fattori" }),
    ).toBeInTheDocument();
  });
});
