// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ChatRetentionPanel } from "@/components/settings/chat-retention-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
}

interface Overrides {
  permissions?: string[];
  entries?: Entry[];
  putReply?: unknown;
  putStatus?: number;
  settingsStatus?: number;
  meStatus?: number;
}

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
  const entries = overrides.entries ?? [{ key: "chat_message_retention_days", value: "" }];
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json(meBody(overrides.permissions ?? ["admin:settings"]), overrides.meStatus ?? 200),
      );
    }
    if (url.includes("/system/chat-retention") && method === "PUT") {
      return Promise.resolve(
        json(overrides.putReply ?? { message: "ok", retentionDays: 7 }, overrides.putStatus ?? 200),
      );
    }
    if (url.includes("/system/settings") && method === "GET") {
      return Promise.resolve(json(entries, overrides.settingsStatus ?? 200));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ChatRetentionPanel />, { wrapper });
}

function puts() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/system/chat-retention") && method === "PUT";
  });
}

function putBody(index = 0): unknown {
  const call = puts()[index];
  if (!call) throw new Error("nessun PUT registrato");
  const [, init] = call as [string, RequestInit];
  return JSON.parse(String(init.body));
}

function getSettingsCalls() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/system/settings") && method === "GET";
  });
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

describe("ChatRetentionPanel", () => {
  it("senza admin:settings la sezione è riservata e non legge né scrive", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(getSettingsCalls()).toHaveLength(0);
    expect(puts()).toHaveLength(0);
  });

  it("con la ritenzione spenta dice che nessun messaggio viene eliminato", async () => {
    stubFetch();
    renderPanel();

    expect(
      await screen.findByText(/nessun messaggio viene eliminato automaticamente/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Eliminazione automatica" })).not.toBeChecked();
  });

  it("con una finestra salvata mostra i giorni e il loro effetto", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "30" }] });
    renderPanel();

    expect(await screen.findByLabelText("Giorni di conservazione")).toHaveValue("30");
    expect(screen.getByRole("switch", { name: "Eliminazione automatica" })).toBeChecked();
    expect(screen.getByText(/più vecchi di 30 giorni/i)).toBeInTheDocument();
  });

  it("accendere senza conferma non scrive e lo dice", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Eliminazione automatica" }));
    fireEvent.change(screen.getByLabelText("Giorni di conservazione"), {
      target: { value: "7" },
    });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/conferma l'eliminazione/i);
    expect(puts()).toHaveLength(0);
  });

  it("accendere con la conferma scrive i giorni e rilegge le impostazioni", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Eliminazione automatica" }));
    fireEvent.change(screen.getByLabelText("Giorni di conservazione"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putBody()).toEqual({ retentionDays: 7, confirmDataLoss: true });
    await waitFor(() => expect(getSettingsCalls().length).toBeGreaterThanOrEqual(2));
  });

  it("un numero di giorni non positivo con l'interruttore acceso è un errore", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "30" }] });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Giorni di conservazione"), {
      target: { value: "0" },
    });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /numero intero di giorni maggiore di zero/i,
    );
    expect(puts()).toHaveLength(0);
  });

  it("accorciare la finestra chiede la conferma, allungarla no", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "30" }] });
    renderPanel();

    const days = await screen.findByLabelText("Giorni di conservazione");
    fireEvent.change(days, { target: { value: "10" } });
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(/conferma l'eliminazione/i);
    expect(puts()).toHaveLength(0);

    fireEvent.change(days, { target: { value: "60" } });
    expect(screen.queryByRole("checkbox")).toBeNull();
    await save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putBody()).toEqual({ retentionDays: 60, confirmDataLoss: true });
  });

  it("spegnere la ritenzione scrive null e non chiede conferma", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "30" }] });
    renderPanel();

    fireEvent.click(await screen.findByRole("switch", { name: "Eliminazione automatica" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putBody()).toEqual({ retentionDays: null, confirmDataLoss: true });
  });

  it("senza modifiche non scrive e lo dice", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "30" }] });
    renderPanel();

    await screen.findByLabelText("Giorni di conservazione");
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/Non c'è nulla da salvare/i);
    expect(puts()).toHaveLength(0);
  });

  it("un permesso perso sul salvataggio si legge come tale", async () => {
    stubFetch({
      entries: [{ key: "chat_message_retention_days", value: "30" }],
      putReply: { error: "Insufficient permissions" },
      putStatus: 403,
    });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Giorni di conservazione"), {
      target: { value: "60" },
    });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha più il permesso/i);
  });

  it("un errore del server sul salvataggio si legge", async () => {
    stubFetch({
      entries: [{ key: "chat_message_retention_days", value: "30" }],
      putReply: { error: "boom" },
      putStatus: 500,
    });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Giorni di conservazione"), {
      target: { value: "60" },
    });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Non è stato possibile salvare la ritenzione/i,
    );
  });

  it("dice quando gira la pulizia, a chi si applica e cosa succede ai tombstone", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByText(/03:00 UTC/)).toBeInTheDocument();
    expect(screen.getByText(/solo le chat attive/i)).toBeInTheDocument();
    expect(screen.getByText(/dopo 7 giorni/i)).toBeInTheDocument();
  });

  it("il salvataggio non parte due volte e, durante l'invio, i campi non si toccano", async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["admin:settings"])));
      }
      if (url.includes("/system/settings") && method === "GET") {
        return Promise.resolve(json([{ key: "chat_message_retention_days", value: "30" }]));
      }
      if (url.includes("/system/chat-retention") && method === "PUT") {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Giorni di conservazione"), {
      target: { value: "60" },
    });
    const button = screen.getByRole("button", { name: "Salva" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByRole("switch", { name: "Eliminazione automatica" })).toBeDisabled();
    expect(screen.getByLabelText("Giorni di conservazione")).toBeDisabled();
    fireEvent.click(button);
    expect(puts()).toHaveLength(1);

    release?.(json({ message: "ok", retentionDays: 60 }));
    await waitFor(() => expect(button).not.toBeDisabled());
  });

  it("una risposta persa non lascia il riepilogo sul valore vecchio né aggira la conferma", async () => {
    let serverValue = "30";
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(json(meBody(["admin:settings"])));
      }
      if (url.includes("/system/settings") && method === "GET") {
        return Promise.resolve(json([{ key: "chat_message_retention_days", value: serverValue }]));
      }
      if (url.includes("/system/chat-retention") && method === "PUT") {
        serverValue = "60"; // the write landed, the response did not
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      return Promise.resolve(json({}));
    });
    renderPanel();

    const days = await screen.findByLabelText("Giorni di conservazione");
    fireEvent.change(days, { target: { value: "60" } });
    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Non è stato possibile salvare la ritenzione/i,
    );
    await waitFor(() =>
      expect(
        screen.getByText(
          /Con la configurazione salvata, il server elimina i messaggi più vecchi di 60 giorni/i,
        ),
      ).toBeInTheDocument(),
    );

    // 40 is shorter than the server's 60: before the re-read this looked like
    // an extension and would have been written without confirmation.
    fireEvent.change(days, { target: { value: "40" } });
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    await save();
    expect(puts()).toHaveLength(1);
    expect(await screen.findByRole("alert")).toHaveTextContent(/conferma l'eliminazione/i);
  });

  it("un valore salvato non positivo è spento, non una finestra", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "0" }] });
    renderPanel();

    expect(
      await screen.findByText(/nessun messaggio viene eliminato automaticamente/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Eliminazione automatica" })).not.toBeChecked();
  });

  it("un giorno si legge al singolare", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "1" }] });
    renderPanel();

    expect(await screen.findByText(/più vecchi di 1 giorno\./i)).toBeInTheDocument();
  });

  it("cambiare i giorni dopo la conferma la disarma", async () => {
    stubFetch({ entries: [{ key: "chat_message_retention_days", value: "30" }] });
    renderPanel();

    const days = await screen.findByLabelText("Giorni di conservazione");
    fireEvent.change(days, { target: { value: "10" } });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toBeChecked();

    fireEvent.change(days, { target: { value: "5" } });
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(/conferma l'eliminazione/i);
    expect(puts()).toHaveLength(0);
  });

  it("un errore di lettura offre di riprovare", async () => {
    stubFetch({ settingsStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere la ritenzione/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un profilo in errore non si confonde con un problema della ritenzione", async () => {
    stubFetch({ meStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere il tuo profilo/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(/ritenzione dei messaggi/i)).toBeNull();
  });
});
