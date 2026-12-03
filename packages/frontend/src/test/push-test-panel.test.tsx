// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { PushTestPanel } from "@/components/settings/push-test-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function stubFetch(
  reply: unknown = { message: "Test push sent", succeeded: 2, failed: 1 },
  status = 200,
) {
  fetchMock.mockImplementation((url: string) => {
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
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
          permissions: ["admin:settings"],
        }),
      );
    }
    return Promise.resolve(json(reply, status));
  });
}

function stubFetchAsNonAdmin() {
  fetchMock.mockImplementation((url: string) => {
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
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
          permissions: [],
        }),
      );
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
  return render(<PushTestPanel />, { wrapper });
}

const requestPermission = vi.fn(async () => "granted" as NotificationPermission);

/**
 * The section now always renders the self-service card. These stubs make it
 * deterministic: a supported browser with permission already granted, no
 * subscription installed.
 */
function stubPushSupport() {
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  Object.defineProperty(window, "PushManager", {
    value: class PushManager {},
    configurable: true,
    writable: true,
  });
  Object.defineProperty(navigator, "serviceWorker", {
    value: {
      getRegistration: vi.fn(async () => ({
        active: {},
        installing: null,
        waiting: null,
        pushManager: { getSubscription: vi.fn(async () => null), subscribe: vi.fn() },
      })),
      register: vi.fn(),
    },
    configurable: true,
  });
}

function posts() {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "POST",
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  stubPushSupport();
  setToken("jwt");
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(window, "PushManager");
});

describe("PushTestPanel", () => {
  it("senza admin:settings mostra la scheda self-service e mai quella di prova", async () => {
    stubFetchAsNonAdmin();
    renderPanel();

    expect(await screen.findByRole("heading", { name: "Notifiche push" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Invia notifica di prova" })).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("dice a chi arriva la notifica prima che si prema il pulsante", async () => {
    stubFetch();
    renderPanel();

    expect(
      await screen.findByText(/ogni dispositivo iscritto a questa istanza/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Invia notifica di prova" })).toBeInTheDocument();
  });

  it("l'invio chiama la rotta di prova e riferisce l'esito in numeri", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia notifica di prova" }));

    expect(await screen.findByText(/Accettate dal servizio push: 2/i)).toBeInTheDocument();
    expect(screen.getByText(/Rifiutate: 1/i)).toBeInTheDocument();
    const [url] = posts()[0] as [string, RequestInit];
    expect(url).toContain("/system/push/test");
  });

  it("zero dispositivi iscritti è uno stato, non un successo", async () => {
    stubFetch({ message: "Test push sent", succeeded: 0, failed: 0 });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia notifica di prova" }));

    expect(await screen.findByText(/nessun dispositivo iscritto/i)).toBeInTheDocument();
  });

  it("un errore del server si legge, senza fingere un invio", async () => {
    stubFetch({ error: "boom" }, 500);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia notifica di prova" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/non è riuscito/i);
    expect(screen.queryByText(/Accettate dal servizio push/i)).toBeNull();
  });

  it("un permesso perso non viene raccontato come problema di configurazione", async () => {
    stubFetch({ error: "Forbidden" }, 403);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia notifica di prova" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non ha più il permesso/i);
  });

  it("una risposta che non si sa leggere non è «nessun dispositivo iscritto»", async () => {
    stubFetch({ message: "Test push sent" });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Invia notifica di prova" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non so leggere/i);
    expect(screen.queryByText(/nessun dispositivo iscritto/i)).toBeNull();
  });

  it("dice anche cosa contiene la notifica, prima di inviarla", async () => {
    stubFetch();
    renderPanel();

    expect(await screen.findByText(/Push notifications are working!/i)).toBeInTheDocument();
  });

  it("il pulsante non si preme due volte durante l'invio", async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith("/auth/me")) {
        return Promise.resolve(
          json({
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
            permissions: ["admin:settings"],
          }),
        );
      }
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    renderPanel();

    const button = await screen.findByRole("button", { name: "Invia notifica di prova" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(posts()).toHaveLength(1);

    release?.(json({ message: "ok", succeeded: 1, failed: 0 }));
    await waitFor(() => expect(button).not.toBeDisabled());
  });
});
