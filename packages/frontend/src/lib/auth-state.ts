// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Pure decision for the root auth gate. Kept free of React so every branch
 * (SSR, missing token, expired session, server error, first-run wizard,
 * public lifecycle routes) is unit-testable.
 */

export type AuthPhase =
  | "loading"
  | "login"
  | "setup"
  | "public"
  | "redirect-home"
  | "app"
  | "expired"
  | "error";

/** The routes the gate must recognise by exact pathname. */
export type AuthRoute = "login" | "setup" | "register" | "reset-password" | "other";

type SetupWizardMode = "active" | "completed";

export interface AuthStateInput {
  mounted: boolean;
  hasToken: boolean;
  route: AuthRoute;
  /** `undefined` while the public is-initialized query is pending or errored. */
  setupWizardMode: SetupWizardMode | undefined;
  /**
   * The is-initialized query finished with an error. When that happens the
   * gate fails open: neither `/login` nor `/setup` may stay pinned on the
   * skeleton, or a backend hiccup would make the first-run wizard unreachable.
   */
  isInitializedError: boolean;
  meStatus: "pending" | "success" | "error";
  meErrorStatus?: number | undefined;
}

/** Exact-match map from pathname to the routes the gate knows. */
export function routeFromPathname(pathname: string): AuthRoute {
  switch (pathname) {
    case "/login":
      return "login";
    case "/setup":
      return "setup";
    case "/register":
      return "register";
    case "/reset-password":
      return "reset-password";
    default:
      return "other";
  }
}

export function resolveAuthPhase(input: AuthStateInput): AuthPhase {
  if (!input.mounted) return "loading";

  if (!input.hasToken) {
    // The wizard decision is server-derived. While it is pending, neither the
    // login form nor the wizard may render: showing the login form first is
    // the flash the old tree's users saw on a fresh install.
    if (
      (input.route === "setup" || input.route === "login") &&
      input.setupWizardMode === undefined &&
      !input.isInitializedError
    ) {
      return "loading";
    }

    if (input.route === "setup") {
      if (input.setupWizardMode === undefined) return "setup"; // fail-open
      return input.setupWizardMode === "active" ? "setup" : "login";
    }

    if (input.route === "login") {
      if (input.setupWizardMode === "active") return "setup";
      // `completed` and the fail-open `undefined` arm both stay on login.
      return "login";
    }

    if (input.route === "register" || input.route === "reset-password") return "public";

    return "login";
  }

  if (input.route === "login" || input.route === "register") return "redirect-home";
  if (input.route === "setup") return "redirect-home";
  if (input.route === "reset-password") return "public";

  if (input.meStatus === "pending") return "loading";
  if (input.meStatus === "error") {
    return input.meErrorStatus === 401 ? "expired" : "error";
  }
  return "app";
}
