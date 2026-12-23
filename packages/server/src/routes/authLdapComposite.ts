// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 193 (LDAP-01, D-13/D-15) — the community composite login route.
 *
 * This router is the SOLE deliverer of the D-13 local fallback. Mount order
 * (index.ts boot sequence) is the entire mechanism:
 *
 *   1. createApp() mounts community authRoutes        (BEFORE the plugins)
 *   2. loadEnterprisePlugin(app) mounts the enterprise LDAP login route
 *      (POST /api/auth/ldap/login) via ctx.mountPublic
 *   3. loadSaaSPlugin(app)
 *   4. THIS router — app.use("/api/auth", composite)  (AFTER the plugins,
 *      BEFORE mountCatchAlls)
 *   5. mountCatchAlls(app)                            (always last)
 *
 * One handler, one semantic per request — no double-handling is possible:
 *
 *  - Enterprise build: the enterprise LDAP route serves the request itself
 *    on every non-eligible arm. On fallback-eligible arms (stage `config`,
 *    `unreachable` or `bindFailure` with `ldapFallbackToLocal` true) it
 *    calls next() with NO response — the request falls through to THIS
 *    router, which serves local auth. When `ldapFallbackToLocal` is false
 *    the enterprise route answers the uniform 401 and never defers — this
 *    router structurally never sees the request.
 *  - Community build (no enterprise plugin): unmatched
 *    POST /api/auth/ldap/login requests reach this router directly. A
 *    SsoConfig row reporting provider "ldap" (the operator pre-staged the
 *    LDAP config in community mode) serves local auth. When NO row exists,
 *    an env-only LDAP deployment (any LDAP_* key set, mirroring
 *    resolveLdapConfig's env-over-DB rule) also serves local auth while
 *    LDAP_FALLBACK_TO_LOCAL is not explicitly false; a staged saml/oidc row
 *    remains authoritative, and anything else 404s { error: "Not found" } —
 *    preserving today's community-mode contract where the path is absent.
 *
 * Uniform responses (D-15): the response body NEVER reveals which path
 * served. Local-success returns { user, token } identical in shape to the
 * enterprise route's 200; local-fail returns 401 { error: "Invalid
 * credentials" } — the exact body authService.login throws. Which arm ran
 * is audit metadata ONLY (server-side logEvent, never a response field).
 *
 * The fallback arm NEVER replays credentials against a weaker path
 * (T-193-18): it delegates to the SAME bcrypt-validated local login
 * (authService.login) that POST /api/auth/login uses.
 */

import { Router, type Request, type Response, type NextFunction } from "express";
import {
  login as localLogin,
  // Phase 12 (A-04 / Pitfall 1): the typed MFA arms MUST be mapped before the
  // uniform 401 — the enterprise client renders no plugin challenge, so the
  // challenge arm is a loud non-2xx typed error, never a success-shaped body.
  MfaChallengeRequiredError,
  MfaLockedError,
  MfaUnavailableError,
  MFA_SSO_DEFERRED_CODE,
  // Phase 279 (SEC-02/SEC-03, D-23): core TOTP refusal arms.
  CoreMfaChallengeRequiredError,
  CoreMfaEnrollRequiredError,
  CoreMfaLockedError,
  CoreMfaUnavailableError,
} from "../services/authService";
import { authRateLimiter } from "../middleware/rateLimit";
import { logEvent } from "../services/eventLogService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getEnv } from "../config/env";
import { ldapLoginSchema } from "@simmetric-chat/shared";

// The uniform local-failure body — byte-identical to POST /login's 401 and
// to the enterprise route's D-15 LDAP_UNIFORM_FAILURE. One body for every
// failure arm (D-15: no user-existence enumeration, no stage disclosure).
const LOCAL_FALLBACK_FAILURE = "Invalid credentials";

/**
 * The env layer is active when ANY LDAP_* key is set — the exact rule
 * resolveLdapConfig applies upstream (`env ?? db ?? default`). Kept in sync
 * with the enterprise resolver so an env-only deployment (no SsoConfig row)
 * gets the same local-auth fallback the DB-staged deployment gets.
 */
function hasEnvLdapConfig(env: ReturnType<typeof getEnv>): boolean {
  return (
    env.LDAP_URL !== undefined ||
    env.LDAP_BIND_DN !== undefined ||
    env.LDAP_BIND_PASSWORD !== undefined ||
    env.LDAP_SEARCH_BASE !== undefined ||
    env.LDAP_SEARCH_FILTER !== undefined ||
    env.LDAP_GROUP_SEARCH_BASE !== undefined ||
    env.LDAP_GROUP_SEARCH_FILTER !== undefined ||
    env.LDAP_USE_TLS !== undefined ||
    env.LDAP_ACCEPT_CERT !== undefined ||
    env.LDAP_FALLBACK_TO_LOCAL !== undefined
  );
}

/**
 * Router factory. Deliberately dependency-free (the community side has no
 * plugin ctx here — it reads the singleton prisma + local services directly),
 * exported so index.ts mounts it and the test suite can mount it behind a
 * mock enterprise router that mimics the defer-then-serve contract.
 */
export function createAuthLdapCompositeRouter(): Router {
  const router = Router();

  // POST /api/auth/ldap/login — the composite arm.
  // authRateLimiter PRECEDES the handler (the community brute-force surface
  // precedent — mirrors POST /login; 10/min prod per IP, memory/Redis store).
  router.post(
    "/ldap/login",
    authRateLimiter,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      // Route-level safeParse — invalid body is 400 { error, details },
      // byte-identical to POST /login's G-4 arm (never a 401 with a raw
      // Zod message).
      const parsed = ldapLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid request body",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }
      const { username, password } = parsed.data;

      // Serving gate. Two shapes can legitimately serve local auth:
      //
      //  1. a staged SsoConfig row reporting provider "ldap" (the operator
      //     pre-staged LDAP in the admin panel; keyed on provider alone so
      //     the same row behaves identically in both builds); or
      //  2. an env-only LDAP deployment (NO row, any LDAP_* key set) while
      //     LDAP_FALLBACK_TO_LOCAL is not explicitly false. This mirrors
      //     resolveLdapConfig's env-over-DB rule: an env-only deployment has
      //     no SSO switch and stays active, so its unreachable/bindFailure
      //     defer must reach local auth instead of 404ing.
      //
      // A staged saml/oidc row stays authoritative even when LDAP_* env keys
      // are present (the resolver returns null for it), and every other shape
      // 404s like today: the path is simply not a thing in this build.
      let hasRow = false;
      let provider: string | null = null;
      try {
        const config = await prisma.ssoConfig.findFirst();
        hasRow = config !== null && config !== undefined;
        provider = config?.provider ?? null;
      } catch (err: unknown) {
        // DB read failure must NOT turn into a 500 that leaks the composite
        // path's existence in an enterprise build — degrade to the 404 arm
        // (structurally indistinguishable from "not staged").
        logger.warn("[authLdapComposite] SsoConfig read failed — 404 arm", {
          error: err instanceof Error ? err.message : String(err),
        });
        res.status(404).json({ error: "Not found" });
        return;
      }

      const env = getEnv();
      const stagedLdap = hasRow && provider === "ldap";
      const envOnlyLdap =
        !hasRow && hasEnvLdapConfig(env) && env.LDAP_FALLBACK_TO_LOCAL !== false;

      if (!stagedLdap && !envOnlyLdap) {
        res.status(404).json({ error: "Not found" });
        return;
      }

      // Deferred (enterprise build, fallbackToLocal true) or community
      // staged-provider request: serve LOCAL auth. ldapFallbackToLocal needs
      // NO re-check here — false means the enterprise route answered the
      // uniform 401 and never deferred, so the request structurally cannot
      // arrive (true means the defer arrived, or a community build staged
      // the provider deliberately).
      try {
        const result = await localLogin({ username, password });
        // D-15 uniformity: { user, token } identical in shape to the
        // enterprise route's 200 — no servedBy/fallback marker, ever.
        res.json({ user: result.user, token: result.token });
        return;
      } catch (err: unknown) {
        // Phase 12 (A-04, RESEARCH Pitfall 1): map the three typed MFA arms
        // BEFORE the uniform 401. The enterprise LDAP client cannot render a
        // plugin challenge, so an MFA-enrolled user is REFUSED loudly here
        // instead of seeing a silent "Invalid credentials" (or, worse, a
        // password-only success). Fixed literals only — never an interpolated
        // server error, no token, no challenge body, no asset cookie.
        // Security review (2026-11-19): a typed MFA refusal is NOT a failed
        // login (the password was valid), so it must never be audited as
        // `ldap.login.failed` — but it MUST still be alertable. Each arm emits
        // a DISTINCT `ldap.login.mfa_blocked` event with the typed code, so a
        // lockout or a guard outage is observable server-side. Fire-and-forget,
        // exactly like the generic failure arm below.
        if (err instanceof MfaChallengeRequiredError) {
          logEvent("user", username, "ldap.login.mfa_blocked", null, {
            code: MFA_SSO_DEFERRED_CODE,
            servedBy: "local",
          }).catch(() => {
            // log-only failure arm — never blocks the response
          });
          res.status(403).json({
            error:
              "Multi-factor authentication is required for this account and cannot be completed on the LDAP/SSO sign-in path",
            code: MFA_SSO_DEFERRED_CODE,
          });
          return;
        }
        if (err instanceof MfaLockedError) {
          logEvent("user", username, "ldap.login.mfa_blocked", null, {
            code: "mfa_locked",
            retryAfterSeconds: err.retryAfterSeconds,
            servedBy: "local",
          }).catch(() => {
            // log-only failure arm — never blocks the response
          });
          res.status(403).json({
            error: "Sign-in is temporarily locked after too many failed attempts",
            code: "mfa_locked",
            retryAfterSeconds: err.retryAfterSeconds,
          });
          return;
        }
        if (err instanceof MfaUnavailableError) {
          logEvent("user", username, "ldap.login.mfa_blocked", null, {
            code: "mfa_unavailable",
            servedBy: "local",
          }).catch(() => {
            // log-only failure arm — never blocks the response
          });
          res.status(503).json({
            error: "The sign-in security check could not be completed",
            code: "mfa_unavailable",
          });
          return;
        }
        // Phase 279 (SEC-02/SEC-03, D-23): core TOTP refusals. The LDAP/SSO
        // path cannot complete the core factor, so an enrolled user (or a
        // policy-covered unenrolled user) is refused with the documented flat
        // code, content-free audit metadata and no cookie/challenge/token.
        if (
          err instanceof CoreMfaChallengeRequiredError ||
          err instanceof CoreMfaEnrollRequiredError
        ) {
          logEvent("user", username, "ldap.login.mfa_blocked", null, {
            code: MFA_SSO_DEFERRED_CODE,
            servedBy: "local",
          }).catch(() => {
            // log-only failure arm — never blocks the response
          });
          res.status(403).json({
            error:
              "Multi-factor authentication is required for this account and cannot be completed on the LDAP/SSO sign-in path",
            code: MFA_SSO_DEFERRED_CODE,
          });
          return;
        }
        if (err instanceof CoreMfaLockedError) {
          logEvent("user", username, "ldap.login.mfa_blocked", null, {
            code: "mfa_locked",
            retryAfterSeconds: err.retryAfterSeconds,
            servedBy: "local",
          }).catch(() => {
            // log-only failure arm — never blocks the response
          });
          res.status(403).json({
            error: "Sign-in is temporarily locked",
            code: "mfa_locked",
            retryAfterSeconds: err.retryAfterSeconds,
          });
          return;
        }
        if (err instanceof CoreMfaUnavailableError) {
          logEvent("user", username, "ldap.login.mfa_blocked", null, {
            code: "mfa_unavailable",
            servedBy: "local",
          }).catch(() => {
            // log-only failure arm — never blocks the response
          });
          res.status(503).json({
            error: "Sign-in security check unavailable",
            code: "mfa_unavailable",
          });
          return;
        }
        // Local auth failed: audit server-side ONLY (the body is the same
        // uniform 401 for every failure arm — D-15). Metadata names the
        // stage + the serving path for the audit trail; the response never
        // reveals which path served (prohibition: no fallback badge).
        logEvent("user", username, "ldap.login.failed", null, {
          stage: "localFallback",
          servedBy: "local",
        }).catch(() => {
          // log-only failure arm — never blocks the response
        });
        res.status(401).json({ error: LOCAL_FALLBACK_FAILURE });
        return;
      }
    },
  );

  return router;
}