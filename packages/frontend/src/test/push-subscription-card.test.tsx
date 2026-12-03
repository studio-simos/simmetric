// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { PushSubscriptionCard } from "@/components/settings/push-subscription-card";

/**
 * A valid-shaped VAPID key: 87 base64url chars starting with `B` (the shape
 * `normalizeVapidKey` accepts).
 */
const VAPID_KEY = `B${"A".repeat(86)}`;

const SUBSCRIPTION_JSON = {
  endpoint: "https://push.example/ep1",
  expirationTime: null,
  keys: { p256dh: "p256dh-value", auth: "auth-value" },
};

const fetchMock = vi.fn();
const requestPermission = vi.fn<() => Promise<NotificationPermission>>();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface FakeSubscription {
  endpoint: string;
  toJSON: () => unknown;
  unsubscribe: () => Promise<boolean>;
}

function makeSubscription(endpoint = SUBSCRIPTION_JSON.endpoint): FakeSubscription {
  return {
    endpoint,
    toJSON: () => ({ ...SUBSCRIPTION_JSON, endpoint }),
    unsubscribe: vi.fn(async () => true),
  };
}

interface FakeRegistration {
  active: object;
  installing: null;
  waiting: null;
  pushManager: {
    getSubscription: () => Promise<FakeSubscription | null>;
    subscribe: ReturnType<typeof vi.fn>;
    __existing: FakeSubscription | null;
  };
}

function makeRegistration(existing: FakeSubscription | null): FakeRegistration {
  const pushManager = {
    getSubscription: vi.fn(async () => pushManager.__existing),
    subscribe: vi.fn(async () => makeSubscription()),
    __existing: existing,
  };
  return { active: {}, installing: null, waiting: null, pushManager };
}

let existingSubscription: FakeSubscription | null = null;
let registered: FakeRegistration | null = null;
let getRegistrationMock: ReturnType<typeof vi.fn>;
let registerMock: ReturnType<typeof vi.fn>;

function stubServiceWorker() {
  existingSubscription = null;
  registered = makeRegistration(null);
  getRegistrationMock = vi.fn(async () => {
    if (existingSubscription === null) return undefined;
    return makeRegistration(existingSubscription);
  });
  registerMock = vi.fn(async () => registered);
  Object.defineProperty(navigator, "serviceWorker", {
    value: { getRegistration: getRegistrationMock, register: registerMock },
    configurable: true,
  });
}

function stubPushGlobals(permission: NotificationPermission = "granted") {
  requestPermission.mockResolvedValue(permission);
  vi.stubGlobal("Notification", { permission, requestPermission });
  Object.defineProperty(window, "PushManager", {
    value: class PushManager {},
    configurable: true,
    writable: true,
  });
}

function stubFetch() {
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith("/system/push/vapid-key")) {
      return Promise.resolve(json({ publicKey: VAPID_KEY }));
    }
    return Promise.resolve(json({ message: "ok" }));
  });
}

function renderCard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<PushSubscriptionCard />, { wrapper });
}

function calls(method: string) {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === method,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  requestPermission.mockReset();
  stubServiceWorker();
  stubPushGlobals();
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(window, "PushManager");
});

describe("PushSubscriptionCard", () => {
  it("un browser già iscritto mostra il badge attivo e l'azione di disattivazione", async () => {
    existingSubscription = makeSubscription();
    renderCard();

    expect(await screen.findByText("Attive")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disattiva le notifiche" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attiva le notifiche" })).toBeNull();
  });

  it("l'attivazione registra il worker con scope dedicato e invia l'iscrizione", async () => {
    renderCard();

    fireEvent.click(await screen.findByRole("button", { name: "Attiva le notifiche" }));

    await waitFor(() => expect(calls("POST")).toHaveLength(1));
    expect(registerMock).toHaveBeenCalledWith("/push-sw.js", { scope: "/push-sw/" });
    expect(registered?.pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    const [url, init] = calls("POST")[0] as [string, RequestInit];
    expect(url).toContain("/system/push/subscribe");
    expect(JSON.parse(String(init.body))).toEqual(SUBSCRIPTION_JSON);
    expect(await screen.findByText("Attive")).toBeInTheDocument();
  });

  it("un permesso negato non registra nulla e disabilita l'attivazione", async () => {
    requestPermission.mockResolvedValue("denied");
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    renderCard();

    fireEvent.click(await screen.findByRole("button", { name: "Attiva le notifiche" }));

    expect(
      await screen.findByText(/Le notifiche sono bloccate dal browser/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Attiva le notifiche" })).toBeDisabled();
    expect(registerMock).not.toHaveBeenCalled();
    expect(calls("POST")).toHaveLength(0);
  });

  it("la disattivazione cancella l'iscrizione sul server con l'endpoint", async () => {
    existingSubscription = makeSubscription("https://push.example/ep9");
    renderCard();

    fireEvent.click(await screen.findByRole("button", { name: "Disattiva le notifiche" }));

    await waitFor(() => expect(calls("DELETE")).toHaveLength(1));
    const [url, init] = calls("DELETE")[0] as [string, RequestInit];
    expect(url).toContain("/system/push/subscribe");
    expect(JSON.parse(String(init.body))).toEqual({ endpoint: "https://push.example/ep9" });
    expect(await screen.findByRole("button", { name: "Attiva le notifiche" })).toBeInTheDocument();
  });

  it("senza PushManager dice che il browser non è supportato e non chiede nulla", async () => {
    Reflect.deleteProperty(window, "PushManager");
    renderCard();

    expect(
      await screen.findByText("Questo browser non supporta le notifiche push."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attiva le notifiche" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("non chiede il permesso al montaggio", async () => {
    renderCard();

    await screen.findByRole("button", { name: "Attiva le notifiche" });
    expect(requestPermission).not.toHaveBeenCalled();
  });
});
