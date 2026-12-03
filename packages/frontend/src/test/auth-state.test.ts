// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  resolveAuthPhase,
  routeFromPathname,
  type AuthStateInput,
} from "@/lib/auth-state";

const base: AuthStateInput = {
  mounted: true,
  hasToken: false,
  route: "other",
  setupWizardMode: "completed",
  isInitializedError: false,
  meStatus: "pending",
};

describe("routeFromPathname", () => {
  it("maps the four public paths exactly", () => {
    expect(routeFromPathname("/login")).toBe("login");
    expect(routeFromPathname("/setup")).toBe("setup");
    expect(routeFromPathname("/register")).toBe("register");
    expect(routeFromPathname("/reset-password")).toBe("reset-password");
  });

  it("maps everything else to other", () => {
    expect(routeFromPathname("/")).toBe("other");
    expect(routeFromPathname("/login/extra")).toBe("other");
    expect(routeFromPathname("/chats")).toBe("other");
  });
});

describe("resolveAuthPhase", () => {
  it("waits for mount", () =>
    expect(resolveAuthPhase({ ...base, mounted: false })).toBe("loading"));

  it("shows login on an app route without a token", () =>
    expect(resolveAuthPhase(base)).toBe("login"));

  it("shows login on /login with the wizard completed", () =>
    expect(resolveAuthPhase({ ...base, route: "login" })).toBe("login"));

  it("sends /login to the wizard while it is active", () =>
    expect(resolveAuthPhase({ ...base, route: "login", setupWizardMode: "active" })).toBe(
      "setup",
    ));

  it("renders the wizard on /setup while active", () =>
    expect(resolveAuthPhase({ ...base, route: "setup", setupWizardMode: "active" })).toBe(
      "setup",
    ));

  it("sends /setup to login once the wizard is completed", () =>
    expect(resolveAuthPhase({ ...base, route: "setup" })).toBe("login"));

  it("renders /register without a token", () =>
    expect(resolveAuthPhase({ ...base, route: "register" })).toBe("public"));

  it("renders /reset-password without a token", () =>
    expect(resolveAuthPhase({ ...base, route: "reset-password" })).toBe("public"));

  // The pending arm must cover BOTH routes: the login form never flashes
  // before the wizard decision settles.
  it("stays loading on /setup while is-initialized is pending", () =>
    expect(
      resolveAuthPhase({ ...base, route: "setup", setupWizardMode: undefined, isInitializedError: false }),
    ).toBe("loading"));

  it("stays loading on /login while is-initialized is pending", () =>
    expect(
      resolveAuthPhase({ ...base, route: "login", setupWizardMode: undefined, isInitializedError: false }),
    ).toBe("loading"));

  // Fail-open: a failed is-initialized query must not pin either surface.
  it("fails open to the wizard on /setup when is-initialized errors", () =>
    expect(
      resolveAuthPhase({ ...base, route: "setup", setupWizardMode: undefined, isInitializedError: true }),
    ).toBe("setup"));

  it("fails open to login on /login when is-initialized errors", () =>
    expect(
      resolveAuthPhase({ ...base, route: "login", setupWizardMode: undefined, isInitializedError: true }),
    ).toBe("login"));

  it("redirects home when a token visits /login", () =>
    expect(resolveAuthPhase({ ...base, hasToken: true, route: "login" })).toBe("redirect-home"));

  it("redirects home when a token visits /register", () =>
    expect(resolveAuthPhase({ ...base, hasToken: true, route: "register" })).toBe(
      "redirect-home",
    ));

  it("redirects home when a token visits /setup", () =>
    expect(resolveAuthPhase({ ...base, hasToken: true, route: "setup" })).toBe("redirect-home"));

  it("still renders /reset-password with a token", () =>
    expect(resolveAuthPhase({ ...base, hasToken: true, route: "reset-password" })).toBe("public"));

  it("waits for /auth/me while pending", () =>
    expect(
      resolveAuthPhase({ ...base, hasToken: true, setupWizardMode: undefined }),
    ).toBe("loading"));

  it("expires on 401", () =>
    expect(
      resolveAuthPhase({
        ...base,
        hasToken: true,
        setupWizardMode: undefined,
        meStatus: "error",
        meErrorStatus: 401,
      }),
    ).toBe("expired"));

  it("reports other errors", () =>
    expect(
      resolveAuthPhase({
        ...base,
        hasToken: true,
        setupWizardMode: undefined,
        meStatus: "error",
        meErrorStatus: 500,
      }),
    ).toBe("error"));

  it("renders the app on success", () =>
    expect(
      resolveAuthPhase({ ...base, hasToken: true, setupWizardMode: undefined, meStatus: "success" }),
    ).toBe("app"));
});
