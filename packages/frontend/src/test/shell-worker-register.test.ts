// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Spy = ReturnType<typeof vi.fn>;

interface FakeWorker {
  state: string;
  postMessage: Spy;
  addEventListener: (type: string, handler: () => void) => void;
}

function makeRegistration() {
  const regListeners = new Map<string, () => void>();
  const workerListeners = new Map<string, () => void>();
  const waiting = { postMessage: vi.fn() };
  const installing: FakeWorker = {
    state: "installing",
    postMessage: vi.fn(),
    addEventListener: (type, handler) => {
      workerListeners.set(type, handler);
    },
  };
  const registration = {
    waiting: null as { postMessage: Spy } | null,
    installing: installing as FakeWorker | null,
    addEventListener: (type: string, handler: () => void) => {
      regListeners.set(type, handler);
    },
  };
  return { registration, waiting, installing, regListeners, workerListeners };
}

function installServiceWorkerStub(registration: unknown) {
  const swListeners = new Map<string, () => void>();
  const register = vi.fn(async () => registration);
  const serviceWorker = {
    register,
    controller: null as object | null,
    addEventListener: (type: string, handler: () => void) => {
      swListeners.set(type, handler);
    },
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: serviceWorker,
  });
  return { register, serviceWorker, swListeners };
}

/**
 * The module holds registration and listener state at module scope, so every
 * case boots a fresh copy: a leaked registration would make ordering matter.
 */
async function loadShellWorker() {
  vi.resetModules();
  return import("@/lib/shell-worker");
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.resetModules();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("shell worker URL and scope", () => {
  it("derives the URL and scope from both bases", async () => {
    const shell = await loadShellWorker();

    expect(shell.shellWorkerUrl("/")).toBe("/sw.js");
    expect(shell.shellWorkerUrl("/next/")).toBe("/next/sw.js");
    expect(shell.shellWorkerScope("/")).toBe("/");
    expect(shell.shellWorkerScope("/next/")).toBe("/next/");
  });
});

describe("shell worker registration", () => {
  it("registers at the base with updateViaCache none", async () => {
    const shell = await loadShellWorker();
    const { registration } = makeRegistration();
    const { register } = installServiceWorkerStub(registration);

    await shell.registerShellWorker("/", { isDev: false });

    expect(register).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  });

  it("registers under a non-root base path", async () => {
    const shell = await loadShellWorker();
    const { registration } = makeRegistration();
    const { register } = installServiceWorkerStub(registration);

    await shell.registerShellWorker("/next/", { isDev: false });

    expect(register).toHaveBeenCalledWith("/next/sw.js", {
      scope: "/next/",
      updateViaCache: "none",
    });
  });

  it("never registers in dev", async () => {
    const shell = await loadShellWorker();
    const { registration } = makeRegistration();
    const { register } = installServiceWorkerStub(registration);

    await shell.registerShellWorker("/", { isDev: true });

    expect(register).not.toHaveBeenCalled();
    expect(shell.getShellWorkerSnapshot()).toEqual({ updateReady: false });
  });
});

describe("shell worker update store", () => {
  it("publishes an existing waiting worker and posts SKIP_WAITING on apply", async () => {
    const shell = await loadShellWorker();
    const harness = makeRegistration();
    harness.registration.waiting = harness.waiting;
    const { serviceWorker } = installServiceWorkerStub(harness.registration);
    // A controlled page: the waiting worker is an update, not a first install.
    serviceWorker.controller = {};

    await shell.registerShellWorker("/", { isDev: false });

    expect(shell.getShellWorkerSnapshot()).toEqual({ updateReady: true });
    expect(shell.applyShellUpdate()).toBe(true);
    expect(harness.waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });

    shell.dismissShellUpdate();
    expect(shell.getShellWorkerSnapshot()).toEqual({ updateReady: false });
  });

  it("does not announce a worker that is still installing", async () => {
    const shell = await loadShellWorker();
    const harness = makeRegistration();
    const { serviceWorker } = installServiceWorkerStub(harness.registration);
    serviceWorker.controller = {};

    await shell.registerShellWorker("/", { isDev: false });
    expect(shell.getShellWorkerSnapshot()).toEqual({ updateReady: false });

    // updatefound fires while the worker is installing and nothing waits yet.
    harness.regListeners.get("updatefound")?.();
    expect(shell.getShellWorkerSnapshot()).toEqual({ updateReady: false });

    // The same worker reaches installed and a waiting registration appears.
    harness.registration.waiting = harness.waiting;
    harness.installing.state = "installed";
    harness.workerListeners.get("statechange")?.();
    expect(shell.getShellWorkerSnapshot()).toEqual({ updateReady: true });
  });

  it("refuses to apply without a waiting worker", async () => {
    const shell = await loadShellWorker();
    const harness = makeRegistration();
    installServiceWorkerStub(harness.registration);

    await shell.registerShellWorker("/", { isDev: false });

    expect(shell.applyShellUpdate()).toBe(false);
    expect(harness.waiting.postMessage).not.toHaveBeenCalled();
  });
});

describe("shell worker reload guard", () => {
  it("reloads immediately on an update controllerchange when no stream is active", async () => {
    const shell = await loadShellWorker();
    const reload = vi.fn();
    shell.setShellWorkerReloadHandler(reload);
    const harness = makeRegistration();
    const { swListeners, serviceWorker } = installServiceWorkerStub(harness.registration);
    // A controlled page: this is an UPDATE, not the first install.
    serviceWorker.controller = {};

    await shell.registerShellWorker("/", { isDev: false });
    swListeners.get("controllerchange")?.();

    expect(reload).toHaveBeenCalledTimes(1);

    // A second controllerchange must not reload twice.
    swListeners.get("controllerchange")?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload on the first-install controllerchange (no prior controller)", async () => {
    const shell = await loadShellWorker();
    const reload = vi.fn();
    shell.setShellWorkerReloadHandler(reload);
    const harness = makeRegistration();
    const { swListeners } = installServiceWorkerStub(harness.registration);
    // `controller` stays null: this page was never controlled before.

    await shell.registerShellWorker("/", { isDev: false });
    swListeners.get("controllerchange")?.();
    expect(reload).not.toHaveBeenCalled();

    // Once claimed, a later update transition does reload.
    swListeners.get("controllerchange")?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("defers the reload until every active stream ends", async () => {
    const shell = await loadShellWorker();
    const activity = await import("@/lib/stream-activity");
    const first = activity.beginStreamActivity();
    const second = activity.beginStreamActivity();
    const reload = vi.fn();
    shell.setShellWorkerReloadHandler(reload);
    const harness = makeRegistration();
    const { swListeners, serviceWorker } = installServiceWorkerStub(harness.registration);
    // Controlled page: an update, so the reload guard is in play.
    serviceWorker.controller = {};

    await shell.registerShellWorker("/", { isDev: false });
    swListeners.get("controllerchange")?.();
    expect(reload).not.toHaveBeenCalled();

    first();
    expect(reload).not.toHaveBeenCalled();

    second();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
