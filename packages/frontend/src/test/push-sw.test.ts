// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

/**
 * The push worker is plain JavaScript served as-is from `public/`, so the test
 * evaluates the real file against a fake `self` instead of importing it: the
 * shipped bytes are the subject.
 */
const SOURCE = readFileSync(resolve(process.cwd(), "public/push-sw.js"), "utf8");

type Listener = (event: unknown) => void;

interface NotificationRecord {
  title: string;
  options: Record<string, unknown>;
}

function boot(windows: { url: string; focus: () => Promise<void> }[] = []) {
  const listeners = new Map<string, Listener>();
  const notifications: NotificationRecord[] = [];
  const openWindow = vi.fn(async () => null);

  const fakeSelf = {
    location: { origin: "https://app.example" },
    registration: {
      scope: "https://app.example/push-sw/",
      showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
        notifications.push({ title, options });
      }),
    },
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow,
    },
    addEventListener: (type: string, handler: Listener) => {
      listeners.set(type, handler);
    },
  };

  new Function("self", SOURCE)(fakeSelf);
  return { listeners, notifications, openWindow };
}

function pushWith(data: unknown) {
  const waits: Promise<unknown>[] = [];
  return {
    event: {
      data: {
        json: () => data,
      },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    },
    waits,
  };
}

function pushWithoutData() {
  const waits: Promise<unknown>[] = [];
  return {
    event: { data: undefined, waitUntil: (promise: Promise<unknown>) => waits.push(promise) },
    waits,
  };
}

function pushWithInvalidJson() {
  const waits: Promise<unknown>[] = [];
  return {
    event: {
      data: {
        json: () => {
          throw new Error("not json");
        },
      },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    },
    waits,
  };
}

function clickEvent(url?: string) {
  const waits: Promise<unknown>[] = [];
  const close = vi.fn();
  const notification = url === undefined ? { close } : { close, data: { url } };
  return {
    event: { notification, waitUntil: (promise: Promise<unknown>) => waits.push(promise) },
    waits,
    close,
  };
}

describe("push service worker", () => {
  it("registers only the push and notificationclick listeners", () => {
    const { listeners } = boot();
    expect([...listeners.keys()].sort()).toEqual(["notificationclick", "push"]);
  });

  it("mostra titolo e corpo del payload", async () => {
    const { listeners, notifications } = boot();
    const { event, waits } = pushWith({
      title: "Documento pronto",
      body: "L'indicizzazione è terminata.",
      url: "https://app.example/chat/7",
    });

    listeners.get("push")?.(event);
    await Promise.all(waits);

    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe("Documento pronto");
    expect(notifications[0]?.options).toMatchObject({
      body: "L'indicizzazione è terminata.",
      data: { url: "https://app.example/chat/7" },
    });
  });

  it("senza dati usa il titolo predefinito e un corpo vuoto", async () => {
    const { listeners, notifications } = boot();
    const { event, waits } = pushWithoutData();

    listeners.get("push")?.(event);
    await Promise.all(waits);

    expect(notifications[0]?.title).toBe("Simmetric Chat");
    expect(notifications[0]?.options).toMatchObject({
      body: "",
      data: { url: "https://app.example/" },
    });
  });

  it("un payload illeggibile non fa fallire la notifica", async () => {
    const { listeners, notifications } = boot();
    const { event, waits } = pushWithInvalidJson();

    listeners.get("push")?.(event);
    await Promise.all(waits);

    expect(notifications[0]?.title).toBe("Simmetric Chat");
    expect(notifications[0]?.options).toMatchObject({ body: "" });
  });

  it("un titolo o un corpo non testuali ricadono sui default", async () => {
    const { listeners, notifications } = boot();
    const { event, waits } = pushWith({ title: 42, body: { text: "x" }, url: "" });

    listeners.get("push")?.(event);
    await Promise.all(waits);

    expect(notifications[0]?.title).toBe("Simmetric Chat");
    expect(notifications[0]?.options).toMatchObject({ body: "" });
  });

  it("il click mette a fuoco una finestra già aperta sull'URL", async () => {
    const focus = vi.fn(async () => {});
    const { listeners, openWindow } = boot([
      { url: "https://app.example/chat/7", focus },
    ]);
    const { event, waits, close } = clickEvent("https://app.example/chat/7");

    listeners.get("notificationclick")?.(event);
    await Promise.all(waits);

    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("senza una finestra corrispondente apre l'URL del payload", async () => {
    const { listeners, openWindow } = boot([]);
    const { event, waits } = clickEvent("https://app.example/chat/7");

    listeners.get("notificationclick")?.(event);
    await Promise.all(waits);

    expect(openWindow).toHaveBeenCalledWith("https://app.example/chat/7");
  });

  it("un URL di un'altra origine ricade sulla radice dell'app", async () => {
    const { listeners, openWindow } = boot([]);
    const { event, waits } = clickEvent("https://evil.example/phish");

    listeners.get("notificationclick")?.(event);
    await Promise.all(waits);

    expect(openWindow).toHaveBeenCalledWith("https://app.example/");
  });

  it("un click senza URL apre la radice dell'app", async () => {
    const { listeners, openWindow } = boot([]);
    const { event, waits } = clickEvent();

    listeners.get("notificationclick")?.(event);
    await Promise.all(waits);

    expect(openWindow).toHaveBeenCalledWith("https://app.example/");
  });
});
