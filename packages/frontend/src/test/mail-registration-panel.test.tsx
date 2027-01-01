// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { MailRegistrationPanel } from "@/components/settings/mail-registration-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
  envOverridden?: boolean;
}

interface Overrides {
  permissions?: string[];
  entries?: Entry[];
  putReply?: unknown;
  putStatus?: number;
  mailReply?: unknown;
  mailStatus?: number;
  settingsStatus?: number;
  meStatus?: number;
}

const DEFAULT_ENTRIES: Entry[] = [
  { key: "SMTP_HOST", value: "smtp.example.com" },
  { key: "SMTP_PORT", value: "587" },
  { key: "SMTP_SECURE", value: "false" },
  { key: "SMTP_USER", value: "posta@example.com" },
  { key: "SMTP_PASS", value: "enc:secret" },
  { key: "SMTP_FROM", value: "noreply@example.com" },
  { key: "AUTH_RESET_VIA_EMAIL", value: "false" },
  { key: "ALLOW_REGISTRATION", value: "true" },
  { key: "ORG_USER_CEILING", value: "" },
];

function meBody(permissions: string[]) {
  return {
    id: "u1",
    username: "anna",
    email: "a@b.it",
    firstName: "Anna",
    lastName: "Rossi",
    avatar: null,
    customInstructions: null,
    textSize: null,
    mustChangePassword: false,
    hasOnboarded: true,
    roles: [],
    permissions,
  };
}

function stubFetch(overrides: Overrides = {}) {
  const entries = overrides.entries ?? DEFAULT_ENTRIES;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json(meBody(overrides.permissions ?? ["admin:settings"]), overrides.meStatus ?? 200),
      );
    }
    if (url.includes("/system/settings/mail-test") && method === "POST") {
      return Promise.resolve(
        json(
          overrides.mailReply ?? { delivered: true, carrier: "smtp" },
          overrides.mailStatus ?? 200,
        ),
      );
    }
    if (url.includes("/system/settings") && method === "GET") {
      return Promise.resolve(json(entries, overrides.settingsStatus ?? 200));
    }
    if (url.includes("/system/settings") && method === "PUT") {
      return Promise.resolve(
        json(overrides.putReply ?? { updated: [], rejected: [] }, overrides.putStatus ?? 200),
      );
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel(): { container: HTMLElement; client: QueryClient } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { container } = render(<MailRegistrationPanel />, { wrapper });
  return { container, client };
}

function puts() {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  );
}

function posts() {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "POST",
  );
}

function putConfigs(index = 0): { key: string; value: string }[] {
  const call = puts()[index];
  if (!call) throw new Error("nessun PUT registrato");
  const [, init] = call as [string, RequestInit];
  const body = JSON.parse(String(init.body)) as { configs: { key: string; value: string }[] };
  return body.configs;
}

async function save(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Salva" }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("MailRegistrationPanel", () => {
  it("senza admin:settings la sezione è riservata e non legge le impostazioni", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);
  });

  it("mostra i valori salvati senza mai esporre la password cifrata", async () => {
    stubFetch();
    const { container } = renderPanel();

    expect(await screen.findByLabelText("Host SMTP")).toHaveValue("smtp.example.com");
    expect(screen.getByLabelText("Mittente (From)")).toHaveValue("noreply@example.com");
    const password = screen.getByLabelText("Password SMTP");
    expect(password).toHaveValue("");
    expect(password).toHaveAttribute("type", "password");
    expect(screen.getByText(/Una password è memorizzata/i)).toBeInTheDocument();
    expect(container.textContent).not.toContain("enc:secret");
  });

  it("salvare senza aver toccato nulla non scrive e lo dice", async () => {
    stubFetch();
    renderPanel();

    await screen.findByLabelText("Host SMTP");
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/Non c'è nulla da salvare/i);
    expect(puts()).toHaveLength(0);
  });

  it("salva solo la chiave cambiata e non rispedisce la password", async () => {
    stubFetch({ putReply: { updated: ["SMTP_HOST"], rejected: [] } });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Host SMTP"), {
      target: { value: "smtp.nuovo.it" },
    });
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual([{ key: "SMTP_HOST", value: "smtp.nuovo.it" }]);
  });

  it("una password digitata viene salvata una volta e poi dimenticata", async () => {
    stubFetch({ putReply: { updated: ["SMTP_PASS"], rejected: [] } });
    renderPanel();

    const password = await screen.findByLabelText("Password SMTP");
    fireEvent.change(password, { target: { value: "nuova" } });
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual([{ key: "SMTP_PASS", value: "nuova" }]);
    await waitFor(() => expect(password).toHaveValue(""));
  });

  it("una modifica arrivata dal server non viene riscritta se il campo non è stato toccato", async () => {
    stubFetch({ putReply: { updated: ["SMTP_HOST"], rejected: [] } });
    const { client } = renderPanel();

    fireEvent.change(await screen.findByLabelText("Host SMTP"), {
      target: { value: "smtp.nuovo.it" },
    });
    // Another administrator changes the port: the refetch brings the new value.
    client.setQueryData(
      ["systemSettings"],
      DEFAULT_ENTRIES.map((entry) =>
        entry.key === "SMTP_PORT" ? { ...entry, value: "465" } : entry,
      ),
    );
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual([{ key: "SMTP_HOST", value: "smtp.nuovo.it" }]);
  });

  it("una password digitata mentre il salvataggio è in volo non viene scartata", async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["admin:settings"])));
      }
      if (url.includes("/system/settings") && method === "GET") {
        return Promise.resolve(json(DEFAULT_ENTRIES));
      }
      if (url.includes("/system/settings") && method === "PUT") {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    const password = await screen.findByLabelText("Password SMTP");
    fireEvent.change(password, { target: { value: "prima" } });
    await save();
    await waitFor(() => expect(puts()).toHaveLength(1));

    fireEvent.change(password, { target: { value: "seconda" } });
    release?.(json({ updated: ["SMTP_PASS"], rejected: [] }));

    const saveButton = screen.getByRole("button", { name: "Salva" });
    await waitFor(() => expect(saveButton).not.toBeDisabled());
    expect(password).toHaveValue("seconda");
  });

  it("svuotare porta e tetto scrive la stringa vuota: il vuoto è un valore", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "ORG_USER_CEILING" ? { ...entry, value: "10" } : entry,
      ),
      putReply: { updated: ["SMTP_PORT", "ORG_USER_CEILING"], rejected: [] },
    });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Porta"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Tetto di utenti per organizzazione"), {
      target: { value: "" },
    });
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual(
      expect.arrayContaining([
        { key: "SMTP_PORT", value: "" },
        { key: "ORG_USER_CEILING", value: "" },
      ]),
    );
    expect(putConfigs()).toHaveLength(2);
  });

  it("una porta che non è una porta ferma il salvataggio", async () => {
    stubFetch();
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Porta"), { target: { value: "abc" } });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/La porta deve essere un numero/i);
    expect(puts()).toHaveLength(0);
  });

  it("un tetto utenti negativo ferma il salvataggio", async () => {
    stubFetch();
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Tetto di utenti per organizzazione"), {
      target: { value: "-3" },
    });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /tetto utenti deve essere un numero/i,
    );
    expect(puts()).toHaveLength(0);
  });

  it("con ALLOW_REGISTRATION nell'ambiente non mostra un interruttore che non decide", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "ALLOW_REGISTRATION"
          ? { ...entry, value: "false", envOverridden: true }
          : entry,
      ),
      putReply: { updated: ["SMTP_HOST"], rejected: [] },
    });
    renderPanel();

    expect(
      await screen.findByText(/ALLOW_REGISTRATION è presente nell'ambiente del server/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Consenti la registrazione autonoma" })).toBeNull();
    // The row says "false", the environment decides: claiming registration is
    // closed would be the opposite of what a server with env=true does.
    expect(screen.queryByText(/non può creare un account/i)).toBeNull();

    fireEvent.change(screen.getByLabelText("Host SMTP"), { target: { value: "smtp.nuovo.it" } });
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs().map((config) => config.key)).not.toContain("ALLOW_REGISTRATION");
  });

  it("ALLOW_REGISTRATION con riga vuota (sentinel) ed ENV presente resta un gate d'ambiente (WR-02)", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "ALLOW_REGISTRATION"
          ? { ...entry, value: "", envOverridden: true }
          : entry,
      ),
      putReply: { updated: ["SMTP_HOST"], rejected: [] },
    });
    renderPanel();

    expect(
      await screen.findByText(/ALLOW_REGISTRATION è presente nell'ambiente del server/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Consenti la registrazione autonoma" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Host SMTP"), { target: { value: "smtp.nuovo.it" } });
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs().map((config) => config.key)).not.toContain("ALLOW_REGISTRATION");
  });

  it("senza ENV, ALLOW_REGISTRATION false mostra lo switch spento e salva true", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "ALLOW_REGISTRATION" ? { ...entry, value: "false" } : entry,
      ),
      putReply: { updated: ["ALLOW_REGISTRATION"], rejected: [] },
    });
    renderPanel();

    const toggle = await screen.findByRole("switch", {
      name: "Consenti la registrazione autonoma",
    });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual([{ key: "ALLOW_REGISTRATION", value: "true" }]);
  });

  it("senza ENV, ALLOW_REGISTRATION true mostra lo switch acceso e salva false", async () => {
    stubFetch({ putReply: { updated: ["ALLOW_REGISTRATION"], rejected: [] } });
    renderPanel();

    const toggle = await screen.findByRole("switch", {
      name: "Consenti la registrazione autonoma",
    });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual([{ key: "ALLOW_REGISTRATION", value: "false" }]);
  });

  it("spiega che cosa significano registrazione spenta e recupero spento", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "ALLOW_REGISTRATION" ? { ...entry, value: "false" } : entry,
      ),
    });
    renderPanel();

    expect(await screen.findByText(/non può creare un account/i)).toBeInTheDocument();
    expect(screen.getByText(/il server risponde 404/i)).toBeInTheDocument();
  });

  it("acceso senza SMTP, il recupero finisce nel log del server e lo dice", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "AUTH_RESET_VIA_EMAIL"
          ? { ...entry, value: "true" }
          : entry.key === "SMTP_HOST"
            ? { ...entry, value: "" }
            : entry,
      ),
    });
    renderPanel();

    expect(await screen.findByText(/solo nel log del server/i)).toBeInTheDocument();
    expect(screen.getByText(/posta non configurata/i)).toBeInTheDocument();
  });

  it("se è l'ambiente a fornire host e mittente, non dichiara la posta non configurata", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "SMTP_HOST" || entry.key === "SMTP_FROM"
          ? { ...entry, value: "", envOverridden: true }
          : entry,
      ),
    });
    renderPanel();

    expect(await screen.findByLabelText("Host SMTP")).toHaveValue("");
    expect(screen.queryByText(/posta non configurata/i)).toBeNull();
  });

  it("svuotare l'host senza salvare non dichiara la posta non configurata", async () => {
    stubFetch();
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Host SMTP"), { target: { value: "" } });

    // The test runs on the saved configuration, which still has a host.
    expect(screen.queryByText(/posta non configurata/i)).toBeNull();
  });

  it("se è l'ambiente a fornire il recupero, non dice che la rotta risponde 404", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "AUTH_RESET_VIA_EMAIL" ? { ...entry, value: "", envOverridden: true } : entry,
      ),
    });
    renderPanel();

    expect(await screen.findByLabelText("Host SMTP")).toBeInTheDocument();
    expect(screen.queryByText(/il server risponde 404/i)).toBeNull();
    expect(screen.queryByText(/solo nel log del server/i)).toBeNull();
  });

  it("dice prima del pulsante che la prova usa la configurazione salvata", async () => {
    stubFetch();
    renderPanel();

    expect(
      await screen.findByText(/La prova usa la configurazione già salvata/i),
    ).toBeInTheDocument();
  });

  it("precompila il destinatario col mittente e rifiuta un indirizzo vuoto", async () => {
    stubFetch();
    renderPanel();

    const recipient = await screen.findByLabelText("Destinatario della prova");
    expect(recipient).toHaveValue("noreply@example.com");

    fireEvent.change(recipient, { target: { value: "" } });

    expect(screen.getByText(/Scrivi un indirizzo email valido/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia email di prova" })).toBeDisabled();
  });

  it("il destinatario precompilato estrae l'indirizzo da un mittente con nome", async () => {
    stubFetch({
      entries: DEFAULT_ENTRIES.map((entry) =>
        entry.key === "SMTP_FROM" ? { ...entry, value: "Acme <noreply@acme.com>" } : entry,
      ),
    });
    renderPanel();

    const recipient = await screen.findByLabelText("Destinatario della prova");
    expect(recipient).toHaveValue("noreply@acme.com");
    expect(screen.getByRole("button", { name: "Invia email di prova" })).not.toBeDisabled();
  });

  it("invia la prova al destinatario indicato e legge una consegna riuscita", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    expect(
      await screen.findByText(/Consegnata via SMTP a noreply@example.com/i),
    ).toBeInTheDocument();
    const [url, init] = posts()[0] as [string, RequestInit];
    expect(url).toContain("/system/settings/mail-test");
    expect(JSON.parse(String(init.body))).toEqual({ to: "noreply@example.com" });
  });

  it("SMTP configurato con invio fallito non si racconta come «non configurato»", async () => {
    stubFetch({ mailReply: { delivered: false, carrier: "smtp" } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    expect(await screen.findByText(/SMTP è configurato ma l'invio è fallito/i)).toBeInTheDocument();
    expect(screen.queryByText(/SMTP non configurato/i)).toBeNull();
  });

  it("il carrier operatore dice che nulla è partito perché SMTP non è configurato", async () => {
    stubFetch({ mailReply: { delivered: false, carrier: "log" } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    expect(await screen.findByText(/SMTP non configurato/i)).toBeInTheDocument();
    expect(screen.queryByText(/l'invio è fallito/i)).toBeNull();
  });

  it("una risposta illeggibile non è «SMTP non configurato»", async () => {
    stubFetch({ mailReply: { message: "ok" } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non so leggere l'esito/i);
    expect(screen.queryByText(/SMTP non configurato/i)).toBeNull();
  });

  it("un permesso perso sulla prova non si racconta come problema di configurazione", async () => {
    stubFetch({ mailReply: { error: "Forbidden" }, mailStatus: 403 });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha più il permesso/i);
  });

  it("un errore del server sulla prova si legge", async () => {
    stubFetch({ mailReply: { error: "boom" }, mailStatus: 500 });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/La prova non è riuscita/i);
  });

  it("un 400 della prova non accusa il destinatario", async () => {
    stubFetch({ mailReply: { error: "invalid" }, mailStatus: 400 });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia email di prova" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Il server ha rifiutato la prova/i);
    expect(alert).not.toHaveTextContent(/controlla il destinatario/i);
  });

  it("il pulsante della prova non si preme due volte durante l'invio", async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["admin:settings"])));
      }
      if (url.includes("/system/settings") && url.endsWith("mail-test")) {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(json(DEFAULT_ENTRIES));
    });
    renderPanel();

    const button = await screen.findByRole("button", { name: "Invia email di prova" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(posts()).toHaveLength(1);

    release?.(json({ delivered: true, carrier: "smtp" }));
    await waitFor(() => expect(button).not.toBeDisabled());
  });

  it("un rifiuto del server sul salvataggio si legge", async () => {
    stubFetch({ putReply: { updated: [], rejected: ["SMTP_HOST"] } });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Host SMTP"), { target: { value: "x" } });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/Il server ha rifiutato/i);
  });

  it("un 200 che non ha scritto nulla non è un successo", async () => {
    stubFetch({ putReply: { updated: [], rejected: [] } });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Host SMTP"), { target: { value: "x" } });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha scritto/i);
  });

  it("un errore di salvataggio si legge", async () => {
    stubFetch({ putReply: { error: "boom" }, putStatus: 500 });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Host SMTP"), { target: { value: "x" } });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/Non è stato possibile salvare/i);
  });

  it("un errore di lettura offre di riprovare", async () => {
    stubFetch({ settingsStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere le impostazioni della posta/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un profilo in errore non si confonde con un problema della posta", async () => {
    stubFetch({ meStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere il tuo profilo/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/impostazioni della posta/i)).toBeNull();
  });

  it("la password memorizzata si può dimenticare con un'azione esplicita", async () => {
    stubFetch({ putReply: { updated: ["SMTP_PASS"], rejected: [] } });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Dimentica la password salvata" }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putConfigs()).toEqual([{ key: "SMTP_PASS", value: "" }]);
  });
});
