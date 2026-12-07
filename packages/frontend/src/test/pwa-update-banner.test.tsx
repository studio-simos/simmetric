// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, fireEvent, render, screen } from "@testing-library/react";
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
    controller: {} as object | null,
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
 * The store holds registration, dismissal and snapshot state at module scope,
 * so every case boots a fresh copy. The i18n singleton is loaded from the same
 * fresh registry first, so the dynamically imported component resolves its
 * translations instead of rendering raw keys.
 */
async function loadBanner() {
  vi.resetModules();
  const { i18n } = await import("@/i18n");
  await i18n.changeLanguage("en");
  const shell = await import("@/lib/shell-worker");
  const activity = await import("@/lib/stream-activity");
  const { PwaUpdateBanner } = await import("@/components/pwa/pwa-update-banner");
  return { shell, activity, PwaUpdateBanner };
}

async function boot(options: { controlled?: boolean } = {}) {
  const mods = await loadBanner();
  const harness = makeRegistration();
  const stub = installServiceWorkerStub(harness.registration);
  stub.serviceWorker.controller = options.controlled === false ? null : {};
  const reload = vi.fn();
  mods.shell.setShellWorkerReloadHandler(reload);
  await mods.shell.registerShellWorker("/", { isDev: false });
  return { ...mods, ...harness, ...stub, reload };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.resetModules();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("PwaUpdateBanner", () => {
  it("renders the English prompt once a waiting worker exists on a controlled page", async () => {
    const ctx = await boot();
    const { container } = render(<ctx.PwaUpdateBanner />);
    expect(container.querySelector('[role="status"]')).toBeNull();

    // updatefound fires while the worker is still installing; the store only
    // announces once that worker is installed and actually waiting.
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    expect(await screen.findByText("Update available")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "A new version of Simmetric is ready.",
    );
    expect(screen.getByRole("button", { name: "Apply update" })).toBeTruthy();
  });

  it("never announces a worker that is still installing", async () => {
    const ctx = await boot();
    render(<ctx.PwaUpdateBanner />);

    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    expect(ctx.shell.getShellWorkerSnapshot()).toEqual({ updateReady: false });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not offer the prompt on a first install with no controller", async () => {
    const ctx = await boot({ controlled: false });
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";

    render(<ctx.PwaUpdateBanner />);

    // Uncontrolled page: the store refuses to announce, and the banner guards
    // its own render on an existing controller.
    expect(ctx.shell.getShellWorkerSnapshot()).toEqual({ updateReady: false });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("disables Apply and shows the deferral copy while a stream is active", async () => {
    const ctx = await boot();
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    render(<ctx.PwaUpdateBanner />);
    await screen.findByRole("button", { name: "Apply update" });

    act(() => {
      ctx.activity.beginStreamActivity();
    });

    const apply = screen.getByRole("button", { name: "Apply update" });
    expect(apply.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Available when the current response finishes.")).toBeTruthy();
  });

  it("posts SKIP_WAITING and shows the applying state", async () => {
    const ctx = await boot();
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    render(<ctx.PwaUpdateBanner />);
    fireEvent.click(await screen.findByRole("button", { name: "Apply update" }));

    expect(ctx.waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    const applying = screen.getByRole("button", { name: "Updating…" });
    expect(applying.hasAttribute("disabled")).toBe(true);
    expect(applying.querySelector("svg")).not.toBeNull();
    // Later stays enabled while applying: if activation never fires
    // `controllerchange`, it is the only recovery path out of the banner.
    expect(screen.getByRole("button", { name: "Later" }).hasAttribute("disabled")).toBe(false);
  });

  it("hides on Later and re-shows for a newer waiting worker", async () => {
    const ctx = await boot();
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    render(<ctx.PwaUpdateBanner />);
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).toBeNull();

    // A newer worker reaches "installed" and waits: the store clears the
    // dismissal and re-publishes, so the prompt returns on its own.
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });
    expect(await screen.findByText("Update available")).toBeTruthy();
  });

  it("refuses a stale updateReady when no waiting worker remains", async () => {
    const ctx = await boot();
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    render(<ctx.PwaUpdateBanner />);
    const apply = await screen.findByRole("button", { name: "Apply update" });

    // The waiting worker vanished between the render and the click.
    ctx.registration.waiting = null;
    fireEvent.click(apply);

    expect(ctx.waiting.postMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Updating…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Apply update" }).querySelector("svg")).toBeNull();
  });

  it("reloads only through controllerchange once every stream ends", async () => {
    const ctx = await boot();
    ctx.registration.waiting = ctx.waiting;
    ctx.installing.state = "installed";
    act(() => {
      ctx.regListeners.get("updatefound")?.();
    });

    render(<ctx.PwaUpdateBanner />);
    const end = ctx.activity.beginStreamActivity();
    fireEvent.click(await screen.findByRole("button", { name: "Apply update" }));

    act(() => {
      ctx.swListeners.get("controllerchange")?.();
    });
    expect(ctx.reload).not.toHaveBeenCalled();

    act(() => {
      end();
    });
    expect(ctx.reload).toHaveBeenCalledTimes(1);
  });
});
