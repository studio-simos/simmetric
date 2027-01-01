// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response, type NextFunction } from "express";
import bcrypt from "bcryptjs";
import {
  register,
  login,
  invalidateAuthCache,
  verifyToken,
  getCachedUserWithRoles,
  isTokenBeforeCredentialEpoch,
  // Phase 12 (AUTH-04/06 — D-02/D-03/D-04): the typed MFA arms.
  MfaChallengeRequiredError,
  MfaLockedError,
  MfaUnavailableError,
  MFA_UNAVAILABLE_UI_URL,
  // Phase 279 (SEC-02, D-04/D-05/D-07/D-09): core TOTP arms + pipeline.
  CoreMfaChallengeRequiredError,
  CoreMfaEnrollRequiredError,
  CoreMfaLockedError,
  CoreMfaUnavailableError,
  completeCoreMfaLogin,
  // Phase 279 (SEC-04, D-18): purpose-scoped enrollment token lifecycle.
  verifyEnrollmentToken,
  consumeEnrollmentToken,
} from "../services/authService";
import { isTokenRevoked, revokeToken } from "../services/tokenRevocation";
import { AgencyError } from "../services/agencyUserService";
import { RequestValidationError } from "../utils/requestValidation";
import { authMiddleware, sendAccountDisabled, sendPasswordRotationRequired } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import { authRateLimiter } from "../middleware/rateLimit";
// Phase 208 (AUTH-01, D-08): dedicated reset limiter + policy helpers
import { resetLimiter } from "../middleware/rateLimit";
// Phase 279 (SEC-02/SEC-03, D-15): dedicated MFA limiter on verify + management.
import { mfaRateLimiter } from "../middleware/rateLimit";
import {
  isResetViaEmailEnabled,
  resolveSelfRegistrationOpen,
} from "../services/systemConfigService";
// Phase 255 (LANG-03, D-14): the public auth-config seam adds the resolved
// instance language policy, fail-open and per-request.
import { safeGetUiLanguagePolicy } from "../services/uiLanguagePolicyService";
// Phase 259 (PROF-01): the public auth-config seam adds the effective avatar
// byte cap, fail-open and per-request (DB > ENV > 512 KB).
import { safeGetAvatarMaxBytes } from "../services/avatarPolicyService";
import { requestPasswordReset, confirmPasswordReset } from "../services/authService";
// Phase 279 (SEC-01, D-10/D-21): core TOTP enrollment/status + content-free audit.
import {
  getMfaStatus,
  startEnrollment,
  confirmEnrollment,
  verifyReauth,
  disableMfa,
  regenerateRecoveryCodes,
} from "../services/mfaService";
// Phase 279 (SEC-02, D-07/D-08/D-09/D-12/D-13/D-14): login challenge verify.
import { verifyChallenge } from "../services/mfaChallengeService";
import { logEvent } from "../services/eventLogService";
import { getEnv } from "../config/env";
import {
  adminRegisterSchema,
  adminResetPasswordSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaEnrollStartRequestSchema,
  mfaEnrollConfirmRequestSchema,
  mfaVerifyRequestSchema,
  mfaDisableRequestSchema,
  mfaRegenerateRecoveryCodesRequestSchema,
  resetPasswordSchema,
  setInitialPasswordSchema,
  getOidcProviderFromDiscoveryUrl,
  DEFAULT_UPLOAD_SIZE_MB,
  // Phase 12 (R1): the shared asset-credential spelling — core mint sites and
  // the plugin's verification redirect must never drift.
  PLUGIN_ASSET_COOKIE_NAME,
  PLUGIN_ASSET_COOKIE_PATH,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { getVisibilityScope } from "../services/visibilityScopeService";

// Phase 185 (T-185-10, Pitfall-2 grep-gate): the findUnique site(s) in this
// file target User — a GLOBAL identity model per Phase-182 D-01 (identity-
// pure, no org column). Not in TENANT_READ_MODELS — exempt from the
// org-assertion gate by design.
import { isAdmin } from "../utils/auth";
import { sendInternalServerError } from "../utils/httpError";
// Phase 143 (EPA-03): `services/ssoService.ts` + `services/oidcClient.ts`
// moved to the enterprise package (Plans 01 + 02). The community
// `/api/auth/sso/status` endpoint stays in community (public, no auth — the
// LoginPage reads it to decide whether to show the SSO button). It inlines
// `getSsoConfig` as a thin wrapper over `prisma.ssoConfig.findFirst()`
// (returns SsoConfigResponse | null) and imports `getOidcProviderFromDiscoveryUrl`
// from `@simmetric-chat/shared` (Plan 03 — single source of truth; the pure
// string-match function lives in the shared kernel, same precedent as
// `normalizeSource()` in types/index.ts).

const router = Router();

// ─── Phase 12 (R1): sign-in asset credential ────────────────────────────────
// The public login page cannot load a plugin chunk from /api/plugin-assets:
// that route accepts only a signed `plugin_assets` cookie or a Bearer, and the
// manifest that normally mints the cookie is protected. Mint a SHORT-LIVED,
// signed, HttpOnly, path-scoped credential on the challenge/deny/unavailable
// arms only (T-12-02). `u` is null — the caller has not authenticated — and is
// informational: pluginAssets.ts authorizes on `e` alone.
const MFA_ASSET_TTL_MS = 10 * 60 * 1000;

function mintMfaAssetCredential(req: Request, res: Response): void {
  res.cookie(
    PLUGIN_ASSET_COOKIE_NAME,
    JSON.stringify({ u: null, e: Date.now() + MFA_ASSET_TTL_MS }),
    {
      signed: true,
      httpOnly: true,
      sameSite: "strict",
      path: PLUGIN_ASSET_COOKIE_PATH,
      maxAge: MFA_ASSET_TTL_MS,
      secure: req.secure,
    },
  );
}

// ─── Phase 143 inlined helper (ssoService moved to enterprise) ──

/**
 * Inlined replica of `getSsoConfig` (was in `services/ssoService.ts`, which
 * moved to the enterprise package in Plan 02 — `saveSsoConfig` +
 * `testSsoConnection` move; `getSsoConfig` stays in community via this inline).
 * Returns the singleton SsoConfig (first record) with the encrypted client
 * secret NEVER exposed (only a `clientSecretConfigured` boolean, T-113-01-01).
 * Returns null when no config exists.
 *
 * D-07 guard note (RESEARCH Finding 3 — Plan 03 finalized): the guard
 * `if (!prisma.ssoConfig)` would NEVER trigger, because `schema-enterprise.prisma`
 * lives in the COMMUNITY `prisma/` dir (Phase 141 verdict (a) — D-04). The
 * `prismaSchemaFolder` feature (GA in 7.9.1, directory mode in `prisma.config.ts`
 * per Phase 142 D-08) merges that fragment with `schema.prisma` at
 * `prisma generate` time, so the generated client ALWAYS has the
 * `prisma.ssoConfig` delegate — even in a pure community build with NO
 * enterprise plugin loaded. The real community code path is the empty-table
 * path: `prisma.ssoConfig.findFirst()` returns `null` when no SsoConfig row
 * exists → the handler below returns the empty-shape response
 * `{ enabled: false, provider: null, oidcProvider: null }`. The guard is kept
 * as documentation of intent; the empty-table path is the actual behavior.
 *
 * Downgrade edge case (acceptable for Phase 143): a stale SsoConfig row left
 * in the DB after the enterprise plugin is removed → the LoginPage shows the
 * SSO button but `/api/auth/saml/*` + `/api/auth/oidc/*` return 404 in
 * community. Phase 147 reworks the frontend with proper conditional
 * lazy-loading of enterprise UI chunks.
 */
async function getSsoConfigInlined(): Promise<{
  id: string;
  // Phase 193: widened additively — the provider column also carries "ldap"
  // (the composite route's DB arm keys on it); the cast below mirrors it.
  provider: "saml" | "oidc" | "ldap";
  enabled: boolean;
  clientId: string | null;
  discoveryUrl: string | null;
  entryPoint: string | null;
  cert: string | null;
  entityId: string | null;
  redirectUri: string | null;
  createdAt: string;
  updatedAt: string;
  clientSecretConfigured: boolean;
} | null> {
  const config = await prisma.ssoConfig.findFirst();
  if (!config) return null;

  return {
    id: config.id,
    provider: config.provider as "saml" | "oidc" | "ldap",
    enabled: config.enabled,
    clientId: config.clientId,
    discoveryUrl: config.discoveryUrl,
    entryPoint: config.entryPoint,
    cert: config.cert,
    entityId: config.entityId,
    redirectUri: config.redirectUri,
    createdAt: config.createdAt.toISOString(),
    updatedAt: config.updatedAt.toISOString(),
    clientSecretConfigured: !!config.clientSecretEncrypted,
  };
}

/**
 * @openapi
 * /auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Register a new user
 *     description: Open registration when ALLOW_REGISTRATION=true, otherwise admin-only via Bearer token.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [username, email, password]
 *             properties:
 *               username: { type: string, example: jdoe }
 *               email: { type: string, format: email, example: jdoe@example.com }
 *               password: { type: string, format: password, minLength: 8 }
 *     responses:
 *       201: { description: User created }
 *       400: { description: Validation error }
 *       403: { description: Registration disabled }
 */
// POST /api/auth/register — open when ALLOW_REGISTRATION=true, admin-only otherwise
router.post("/register", authRateLimiter, async (req, res) => {
  // Phase 288 (REG-01, D-01): the single resolver (env present wins, else DB,
  // else shared default false) governs both this route and /auth-config.
  // The informative 403 contract below is byte-identical (D-04).
  const selfRegistrationOpen = await resolveSelfRegistrationOpen();

  if (!selfRegistrationOpen) {
    // Registration is closed — require admin auth. The 403-not-401 for a
    // missing header is deliberate UX: it tells the frontend "registration
    // is disabled" instead of "your token is bad" (informative contract).
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(403).json({ error: "Registration is disabled. Only admins can create users." });
      return;
    }

    try {
      const token = authHeader.substring(7); // safe: startsWith("Bearer ") passed above
      const payload = verifyToken(token);
      // TEC-03b: a revoked admin token must not mint users (privilege-escalation
      // surface). The `payload.jti &&` guard keeps pre-deploy tokens working (D-04).
      if (payload.jti && (await isTokenRevoked(payload.jti))) {
        res.status(401).json({ error: "Token revoked" });
        return;
      }
      const user = await getCachedUserWithRoles(payload.userId);

      if (!user) {
        res.status(401).json({ error: "Invalid token" });
        return;
      }

      // Fail-closed disabled gate: this branch authenticates outside
      // authMiddleware, so it must refuse a disabled admin itself.
      if (user.disabledAt) {
        sendAccountDisabled(res);
        return;
      }

      // quick 261117-jwt-epoch: this admin branch authenticates a user JWT
      // outside authMiddleware, so it must enforce the credential epoch too —
      // otherwise a token minted under a rotated password still creates users.
      if (isTokenBeforeCredentialEpoch(user, payload.iat)) {
        res.status(401).json({ error: "Token issued before credential rotation" });
        return;
      }

      // Forced rotation applies here too: an admin still holding the temporary
      // password may not mint users. Same refusal as authMiddleware.
      if (user.mustChangePassword) {
        sendPasswordRotationRequired(res);
        return;
      }

      if (!isAdmin(user)) {
        res.status(403).json({ error: "Only admins can create users when registration is disabled" });
        return;
      }
    } catch {
      res.status(401).json({ error: "Invalid token" });
      return;
    }
  }

  try {
    // Phase 208 (CLOUD-05, D-11/D-12): open policy → self-registration
    // (Utente Cloud landing, mustChangePassword=false); closed policy +
    // admin token → trusted creation (legacy contract, admin bypasses the
    // ceiling per 206 D-12).
    const result = await register(req.body, { selfRegistration: selfRegistrationOpen });
    res.status(201).json(result);
  } catch (err: unknown) {
    // Phase 252 (S-251-15): a body that fails registerSchema is a CLIENT error
    // with field details — never a 500 with a stack in the logs.
    if (err instanceof RequestValidationError) {
      res.status(400).json({ error: "Invalid request body", details: err.details });
      return;
    }
    // Phase 208 (CLOUD-05, D-14): ceiling breach carries the structured 409
    // family — map it by type, everything else stays the 400 catch-all.
    if (err instanceof AgencyError) {
      res.status(err.status).json(err.payload);
      return;
    }
    if (err instanceof CoreMfaUnavailableError) {
      res.status(503).json({ code: "mfa_unavailable" });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// POST /api/auth/admin-register — admin-only user creation (always requires auth)
router.post("/admin-register", authMiddleware, tenantContextMiddleware, requireAdmin, async (req, res) => {
  try {
    const parsed = adminRegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { username, email, password, role } = parsed.data;
    // WR-01: the requested role is assigned inside register() so the MFA
    // policy gate evaluates the final role set.
    const result = await register({ username, email, password }, { role });

    res.status(201).json(result);
  } catch (err: unknown) {
    // quick 261001-wgv: AgencyError (the license seat-limit 402 register()
    // throws via checkUserSeatLimit) maps by type — byte-identical contract
    // to the /register route's Phase 208 mapping; without this arm the 402
    // would degrade to the 400 catch-all below.
    if (err instanceof AgencyError) {
      res.status(err.status).json(err.payload);
      return;
    }
  const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

/**
 * @openapi
 * /auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Login and obtain JWT token
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [username, password]
 *             properties:
 *               username: { type: string, example: jdoe }
 *               password: { type: string, format: password }
 *     responses:
 *       200:
 *         description: JWT token and user info
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string }
 *                 user: { type: object }
 *       401: { description: Invalid credentials }
 */
// POST /api/auth/login
router.post("/login", authRateLimiter, async (req, res) => {
  // G-4 (T-DRD-04): route-level safeParse — an invalid body is a 400
  // { error, details } like every other auth route, NOT a 401 with a raw
  // Zod message leaked from the service-level parse (which stays as inner
  // defense for direct service callers).
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const result = await login(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    // Phase 279 (SEC-02, D-07): core TOTP arms map BEFORE the plugin arms.
    // No `uiUrl`, no plugin asset cookie, no token — the native login step
    // never loads a plugin chunk.
    if (err instanceof CoreMfaChallengeRequiredError) {
      res.status(200).json({
        mfaRequired: true,
        factor: "totp",
        challengeId: err.challengeId,
        expiresAt: err.expiresAt,
      });
      return;
    }
    if (err instanceof CoreMfaEnrollRequiredError) {
      res.status(200).json({
        mfaRequired: true,
        factor: "enroll",
        enrollmentToken: err.enrollmentToken,
        expiresAt: err.expiresAt,
      });
      return;
    }
    if (err instanceof CoreMfaLockedError) {
      res.status(403).json({
        code: "mfa_locked",
        retryAfterSeconds: err.retryAfterSeconds,
      });
      return;
    }
    if (err instanceof CoreMfaUnavailableError) {
      res.status(503).json({ code: "mfa_unavailable" });
      return;
    }

    // Phase 12 (AUTH-04/06 — D-02/D-03/D-04): the typed MFA arms map BEFORE
    // the generic 401. The challenge body is a 200 with NO token (the
    // password was accepted; a second factor is owed). Every arm mints the
    // short-lived asset credential so the plugin gate chunk can load.
    if (err instanceof MfaChallengeRequiredError) {
      mintMfaAssetCredential(req, res);
      res.status(200).json({
        mfaRequired: true,
        challengeId: err.challengeId,
        expiresAt: err.expiresAt,
        uiUrl: err.uiUrl,
      });
      return;
    }
    if (err instanceof MfaLockedError) {
      mintMfaAssetCredential(req, res);
      res.status(403).json({
        code: "mfa_locked",
        retryAfterSeconds: err.retryAfterSeconds,
        uiUrl: err.uiUrl,
      });
      return;
    }
    if (err instanceof MfaUnavailableError) {
      mintMfaAssetCredential(req, res);
      res.status(503).json({ code: "mfa_unavailable", uiUrl: MFA_UNAVAILABLE_UI_URL });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    res.status(401).json({ error: message });
  }
});

/**
 * @openapi
 * /auth/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Revoke the caller's own JWT
 *     description: >
 *       Writes the presented token's `jti` to the Redis revocation blacklist
 *       with the token's REMAINING lifetime, so the logged-out token is
 *       rejected at every enforcement site. Revocation takes effect only where
 *       Redis is configured (`REDIS_URL`); the response reports the actual
 *       write outcome instead of claiming a success that did not happen.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: >
 *           `{ revoked: true }` when the revocation was written;
 *           `{ revoked: false, reason }` with `reason` one of
 *           `redis-unavailable` | `redis-error` | `no-jti` otherwise.
 *       401: { description: Missing or invalid token }
 */
// POST /api/auth/logout — revoke the caller's OWN jti with its remaining TTL.
// Deliberately NOT rate-limited: logout has to stay reachable during a
// rate-limit burst (the client degrades safely either way, but the server-side
// revocation is the goal). The jti comes ONLY from the re-verified Bearer
// token — never from req.body — so a caller can revoke nobody but itself.
router.post("/logout", authMiddleware, async (req, res) => {
  // authMiddleware guarantees a `Bearer ` header, so the slice is safe.
  const token = req.headers.authorization!.substring(7);

  let payload: { userId: string; jti?: string; exp?: number };
  try {
    payload = verifyToken(token);
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  if (!payload.jti) {
    // Pre-deploy tokens carry no jti (D-04) — there is nothing to revoke.
    res.status(200).json({ revoked: false, reason: "no-jti" });
    return;
  }

  // I61: size the blacklist entry to the token's own remaining lifetime, so it
  // expires with the token. exp is always present on minted tokens; the
  // service default applies only if a hand-signed token omits it.
  const remainingTtl =
    typeof payload.exp === "number"
      ? Math.max(1, Math.floor(payload.exp - Date.now() / 1000))
      : undefined;

  // Authenticated callers ALWAYS get HTTP 200: a Redis failure is reported in
  // the body, never as a 500 — the client treats this call as best-effort.
  res.json(await revokeToken(payload.jti, remainingTtl));
});

/**
 * @openapi
 * /auth/sso/status:
 *   get:
 *     tags: [Auth]
 *     summary: Public SSO availability status (no auth required)
 *     description: >
 *       Lets the unauthenticated login page discover whether SSO is enabled
 *       and which provider is configured. Returns booleans/enums ONLY —
 *       never clientId, discoveryUrl, cert, entityId, redirectUri, or any
 *       secret (T-260808-p5y-01). The admin-gated GET /api/sso/config remains
 *       the only source of configuration details.
 *     responses:
 *       200:
 *         description: SSO status (public)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 enabled: { type: boolean }
 *                 provider: { type: string, enum: [saml, oidc, ldap], nullable: true }
 *                 oidcProvider: { type: string, enum: [google, github, microsoft, oidc], nullable: true }
 *       500: { description: Internal server error }
 */
// GET /api/auth/sso/status — public SSO availability for the login page.
// NO authMiddleware / requireAdmin / requireFeature: the frontend already
// gates the button on useFeature("sso_enabled") via the public license info.
// Phase 143: getSsoConfig + getOidcProviderFromDiscoveryUrl inlined above
// (ssoService.ts + oidcClient.ts move to the enterprise package).
//
// Env-over-DB (260817-kfi): when OIDC_* env vars are set, the env layer is
// active and overrides the DB SsoConfig row for this response. The response
// shape stays identical to ssoStatusResponseSchema — booleans/enums ONLY,
// never clientId/discoveryUrl/secret (T-260808-p5y-01). When no OIDC_* env
// vars are set, the existing DB-only fallthrough runs unchanged (additive).
// Phase 193 (D-18): the same env-over-DB precedence extends to LDAP — the
// LDAP arm sits between the OIDC env arm and the DB fallthrough.
router.get("/sso/status", async (_req, res) => {
  try {
    const env = getEnv();
    const envOidcActive =
      env.OIDC_ENABLED !== undefined ||
      !!env.OIDC_CLIENT_ID ||
      !!env.OIDC_DISCOVERY_URL ||
      !!env.OIDC_PROVIDER;

    if (envOidcActive) {
      // Env-driven OIDC: read the DB row only to fall back on its enabled
      // flag / discoveryUrl when the corresponding env var is unset. The env
      // layer is the source of truth; DB fills the gaps.
      const dbConfig = await prisma.ssoConfig.findFirst();
      const enabled =
        env.OIDC_ENABLED ??
        (dbConfig?.provider === "oidc" && dbConfig.enabled) ??
        false;
      const oidcProvider =
        env.OIDC_PROVIDER && env.OIDC_PROVIDER !== "oidc"
          ? env.OIDC_PROVIDER
          : getOidcProviderFromDiscoveryUrl(
              env.OIDC_DISCOVERY_URL ?? dbConfig?.discoveryUrl ?? null,
            );
      res.json({
        enabled,
        provider: "oidc" as const,
        oidcProvider: enabled ? oidcProvider : null,
      });
      return;
    }

    // Phase 193 (LDAP-01, D-18) — the LDAP arm, ADDITIVE after the OIDC env
    // block. envLdapActive = any of the 10 LDAP_* env keys set (the same
    // predicate the enterprise resolveLdapConfig uses). When active, the env
    // layer is the source of truth; the DB row only fills the enabled gap.
    // Response stays booleans/enums ONLY — never URL/DN/secret (the
    // T-260808-p5y-01 posture; parses against the widened
    // ssoStatusResponseSchema from Plan 01).
    const envLdapActive =
      env.LDAP_URL !== undefined ||
      env.LDAP_BIND_DN !== undefined ||
      env.LDAP_BIND_PASSWORD !== undefined ||
      env.LDAP_SEARCH_BASE !== undefined ||
      env.LDAP_SEARCH_FILTER !== undefined ||
      env.LDAP_GROUP_SEARCH_BASE !== undefined ||
      env.LDAP_GROUP_SEARCH_FILTER !== undefined ||
      env.LDAP_USE_TLS !== undefined ||
      env.LDAP_ACCEPT_CERT !== undefined ||
      env.LDAP_FALLBACK_TO_LOCAL !== undefined;

    if (envLdapActive) {
      const dbConfig = await prisma.ssoConfig.findFirst();
      // Singleton-provider posture (D-17): the response carries ONE provider
      // value — env-active LDAP wins the whole arm (no oidcProvider field
      // semantics; the enum field is null).
      const enabled = env.LDAP_URL !== undefined || (dbConfig?.provider === "ldap" && dbConfig.enabled) || false;
      res.json({
        enabled,
        provider: "ldap" as const,
        oidcProvider: null,
      });
      return;
    }

    // DB-only fallthrough (env unset) — pre-existing behavior, unchanged
    // EXCEPT the additive provider-"ldap" answer (Phase 193 D-18): an
    // operator who staged the LDAP config via the admin panel gets the ldap
    // provider signal here (the LoginPage renders the same username/password
    // form posting to /api/auth/ldap/login).
    const config = await getSsoConfigInlined();
    if (!config) {
      // Mirror the empty-shape convention at sso.ts:65.
      res.json({ enabled: false, provider: null, oidcProvider: null });
      return;
    }
    if (config.provider === "ldap") {
      res.json({ enabled: config.enabled, provider: "ldap" as const, oidcProvider: null });
      return;
    }
    res.json({
      enabled: config.enabled,
      provider: config.provider,
      oidcProvider:
        config.provider === "oidc" && config.enabled
          ? getOidcProviderFromDiscoveryUrl(config.discoveryUrl)
          : null,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Get current authenticated user
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Current user with roles and permissions
 *       401: { description: Missing or invalid token }
 */
// GET /api/auth/me — get current user with roles/permissions
// Phase 185 D-02 EXCEPTION (auth tier, not tenant tier): /me is the identity
// bootstrap endpoint — no tenant slot (documented in the index.ts exception
// inventory).
router.get("/me", authMiddleware, async (req, res) => {
  const user = req.user!;
  const permissions = new Set<string>();

  for (const userRole of user.roles) {
    for (const rp of userRole.role.permissions) {
      permissions.add(rp.permissionName);
    }
  }
  // Delegated grants (permissionOverrides) are part of the effective set the
  // server authorizes (getEffectivePermissions) — the UI gates on this list.
  for (const override of user.permissionOverrides ?? []) {
    permissions.add(override.permissionName);
  }

  res.json({
    id: user.id,
    username: user.username,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    avatar: user.avatar,
    customInstructions: user.customInstructions,
    textSize: user.textSize,
    mustChangePassword: user.mustChangePassword,
    // Phase 189 (WSIS-01, D-03): the personal-workspace empty-state gate
    // reads this scalar — req.user comes from getUserWithRoles' full-row
    // include, so the column is already loaded (A4).
    hasOnboarded: user.hasOnboarded,
    roles: user.roles.map((ur) => ({
      id: ur.role.id,
      name: ur.role.name,
      isDefault: ur.role.isDefault,
    })),
    permissions: Array.from(permissions),
  });
});

// GET /api/auth/users — list users, visibility-scoped per role (Phase 213
// D-10): admin = whole org (unfiltered — the SettingsUsers.tsx:119 consumer
// keeps its exact admin payload); agency = self + sub-users; user semplice
// = self only. include/orderBy/response mapping byte-identical; only the
// non-admin where-clause is additive. The seeded SYSTEM service account
// (widget-service — the api-key seam identity, ZERO roles, no interactive
// login) never rides this list: every consumer is a picker/list surface
// (users management, workspace-access grant pickers, quota/models rows) that
// must not offer or badge the seam account — hiding it here is display
// policy, the account row/data stays untouched (the widget api-key path
// resolves it via apiKeyMiddleware, never via this endpoint).
router.get("/users", authMiddleware, tenantContextMiddleware, async (req, res) => {
  try {
    const scope = await getVisibilityScope(req.userId!, req.user);
    const users = await prisma.user.findMany({
      // Phase 213 (D-10): non-admin → self ∪ sub-users; admin (null scope)
      // → unfiltered findMany, zero behavior change for every existing
      // consumer (SettingsUsers.tsx:119, SettingsWorkspaceAccess.tsx:99,
      // WorkspaceAccessDialog.tsx:88) — MERGED with the service-account
      // exclusion (users-badge quick): a SINGLE where literal, never two
      // keys (a duplicate where would silently overwrite the scoped arm).
      where: {
        ...(scope.visibleUserIds !== null ? { id: { in: scope.visibleUserIds } } : {}),
        // users-badge quick (2026-10-06): the seed service account does not
        // surface in interactive pickers (it has no roles, no quota, and must
        // never receive workspace access).
        NOT: { OR: [{ email: "widget-service@system" }, { username: "widget-service" }] },
      },
      include: {
        roles: {
          include: {
            role: {
              include: {
                permissions: { include: { permission: true } },
              },
            },
          },
        },
        permissionOverrides: { select: { permissionName: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const result = users.map((user) => {
      const permissions = new Set<string>();
      for (const userRole of user.roles) {
        for (const rp of userRole.role.permissions) {
          permissions.add(rp.permissionName);
        }
      }
      for (const override of user.permissionOverrides ?? []) {
        permissions.add(override.permissionName);
      }
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        createdAt: user.createdAt,
        roles: user.roles.map((ur) => ({
          id: ur.role.id,
          name: ur.role.name,
          isDefault: ur.role.isDefault,
        })),
        permissions: Array.from(permissions),
        // 2026-10-23 agency-ceiling provisioning fix: the admin edit arm needs
        // the current value to prefill the ceiling input (Phase 206 D-11 —
        // NULL = fail-closed 0). Own-value exposure is harmless: non-admin
        // scope already exposes it via GET /agency/ceiling.
        maxSponsoredUsers: user.maxSponsoredUsers ?? null,
      };
    });

    res.json(result);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/auth/change-password — change own password (requires current password)
// Phase 185 D-02 EXCEPTION (auth tier, not tenant tier): credential
// management runs outside tenant scoping — no tenant slot (documented in the
// index.ts exception inventory).
router.post("/change-password", authMiddleware, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { currentPassword, newPassword } = parsed.data;
  const userId = req.userId!;

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const passwordValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!passwordValid) {
      res.status(401).json({ error: "Current password is incorrect" });
      return;
    }

    const SALT_ROUNDS = 12;
    const salt = await bcrypt.genSalt(SALT_ROUNDS);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    await prisma.user.update({
      where: { id: userId },
      // Credential epoch stamped in the SAME update as the hash: there is no
      // window where the new password is live but the epoch is stale.
      // Clearing mustChangePassword too: this endpoint is allowed during forced
      // rotation, and without the clear every subsequent request stayed 403.
      data: { passwordHash, salt, mustChangePassword: false, tokensValidAfter: new Date() },
    });

    // T-104-01: invalidate auth cache on password change
    invalidateAuthCache(userId).catch(() => {});

    res.json({ message: "Password changed successfully" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

/**
 * @openapi
 * /auth/set-initial-password:
 *   post:
 *     tags: [Auth]
 *     summary: Set a new password during the forced first-login change
 *     description: >
 *       Authenticated endpoint (no current password required) used by users whose
 *       account has mustChangePassword=true. Saves the new password hash and clears
 *       the flag atomically in a single update.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [newPassword]
 *             properties:
 *               newPassword: { type: string, format: password, minLength: 8 }
 *     responses:
 *       200: { description: Password set successfully }
 *       400: { description: Validation error }
 *       401: { description: Missing or invalid token }
 *       404: { description: User not found }
 */
// POST /api/auth/set-initial-password — set new password + clear mustChangePassword flag atomically
// Phase 185 D-02 EXCEPTION (auth tier, not tenant tier): forced-first-login
// credential setup — no tenant slot (documented in the index.ts inventory).
router.post("/set-initial-password", authMiddleware, async (req, res) => {
  const parsed = setInitialPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { newPassword } = parsed.data;
  const userId = req.userId!;

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    // Security: this endpoint bypasses the current-password check, so it must
    // only be usable during a forced first-login rotation. Once the flag is
    // cleared, password changes must go through /change-password (which verifies
    // the current password). Without this gate, a stolen session token alone
    // would be enough to take over the account.
    if (!user.mustChangePassword) {
      res.status(403).json({ error: "This endpoint is only available when a password change is required" });
      return;
    }

    const SALT_ROUNDS = 12;
    const salt = await bcrypt.genSalt(SALT_ROUNDS);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    // Persist the new hash AND clear the forced-change flag in one update (T-v4e-02).
    // The credential epoch is stamped in that same update (revokes the
    // pre-rotation token used for this request — the user signs in again).
    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash, salt, mustChangePassword: false, tokensValidAfter: new Date() },
    });

    // T-104-01: invalidate auth cache on password change
    invalidateAuthCache(userId).catch(() => {});

    res.json({ message: "Password set successfully" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/auth/admin-reset-password — admin resets a user's password
router.post("/admin-reset-password", authMiddleware, tenantContextMiddleware, requireAdmin, async (req, res) => {
  // G-6 (T-DRD-05): shared adminResetPasswordSchema (safeParse) replaces the
  // ad-hoc destructure + manual length check — no unvalidated field reaches
  // Prisma, and the error shape matches the { error, details } convention.
  const parsed = adminResetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { userId, newPassword } = parsed.data;

  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const SALT_ROUNDS = 12;
    const salt = await bcrypt.genSalt(SALT_ROUNDS);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash, salt, tokensValidAfter: new Date() },
    });

    // T-104-01: invalidate auth cache on password reset
    invalidateAuthCache(userId).catch(() => {});

    res.json({ message: "Password reset successfully" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// ===== Phase 279 (SEC-01, D-10/D-21) — core TOTP enrollment/status =====

// GET /api/auth/mfa/status — authenticated caller's MFA state (no secrets).
router.get("/mfa/status", mfaRateLimiter, authMiddleware, async (req, res) => {
  try {
    const status = await getMfaStatus(req.userId!);
    res.json(status);
  } catch {
    res.status(503).json({ code: "mfa_unavailable" });
  }
});

// Phase 279 (SEC-04, D-18): enroll start/confirm accept EITHER a session
// Bearer (authMiddleware) OR a purpose-scoped enrollmentToken in the body —
// never any other protected route. A non-empty string enrollmentToken routes
// past authMiddleware; the handler validates it with verifyEnrollmentToken.
function enrollmentTokenOrSessionAuth(req: Request, res: Response, next: NextFunction): void {
  const body = req.body as Record<string, unknown> | undefined;
  if (typeof body?.enrollmentToken === "string" && body.enrollmentToken.length > 0) {
    next();
    return;
  }
  void authMiddleware(req, res, next);
}

// POST /api/auth/mfa/enroll/start — lockout-checked re-auth (password, plus a
// current TOTP/recovery code when already enrolled), then a one-time secret
// candidate stored only as encrypted pending state.
router.post("/mfa/enroll/start", mfaRateLimiter, enrollmentTokenOrSessionAuth, async (req, res) => {
  const parsed = mfaEnrollStartRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const now = new Date();
  const enrollmentToken = parsed.data.enrollmentToken;
  const tokenPath = typeof enrollmentToken === "string" && enrollmentToken.length > 0;
  let userId: string;
  if (tokenPath) {
    const verified = await verifyEnrollmentToken(enrollmentToken, now);
    if (!verified.ok) {
      res.status(400).json({ code: "invalid_enrollment_token" });
      return;
    }
    userId = verified.userId;
  } else {
    userId = req.userId!;
  }

  try {
    const reauth = await verifyReauth(
      userId,
      parsed.data.password,
      parsed.data.code,
      now,
    );
    if (!reauth.ok) {
      if (reauth.code === "mfa_locked") {
        res.status(403).json({ code: "mfa_locked", retryAfterSeconds: reauth.retryAfterSeconds });
        return;
      }
      res.status(400).json({ code: reauth.code });
      return;
    }

    let label: string;
    if (tokenPath) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { username: true },
      });
      label = user?.username ?? userId;
    } else {
      label = req.user?.username ?? userId;
    }

    // The enrollment token is validated but NOT consumed on start, so a
    // reload can restart setup before confirm.
    const result = await startEnrollment(userId, label);
    res.json(result);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/auth/mfa/enroll/confirm — validates the 6-digit code and promotes
// the pending candidate to active, returning 10 one-time recovery codes.
router.post("/mfa/enroll/confirm", mfaRateLimiter, enrollmentTokenOrSessionAuth, async (req, res) => {
  const parsed = mfaEnrollConfirmRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const now = new Date();
  const enrollmentToken = parsed.data.enrollmentToken;
  const tokenPath = typeof enrollmentToken === "string" && enrollmentToken.length > 0;
  let userId: string;
  let enrollmentIdHash: string | null = null;
  if (tokenPath) {
    const verified = await verifyEnrollmentToken(enrollmentToken, now);
    if (!verified.ok) {
      res.status(400).json({ code: "invalid_enrollment_token" });
      return;
    }
    userId = verified.userId;
    enrollmentIdHash = verified.idHash;
  } else {
    userId = req.userId!;
  }

  try {
    const result = await confirmEnrollment(userId, parsed.data.code);
    if (!result.ok) {
      if (result.code === "mfa_locked") {
        res.status(403).json({ code: "mfa_locked", retryAfterSeconds: result.retryAfterSeconds });
        return;
      }
      res.status(400).json({ code: result.code });
      return;
    }

    // D-18: consume before ANY code or session is delivered; a concurrent
    // confirm loses the atomic conditional update and gets no recovery codes.
    if (tokenPath && enrollmentIdHash !== null) {
      const consumed = await consumeEnrollmentToken(enrollmentIdHash, now);
      if (!consumed) {
        res.status(400).json({ code: "invalid_enrollment_token" });
        return;
      }
    }

    await logEvent("user", userId, "mfa.enrolled", null, {});

    // Session-Bearer path: unchanged 279-01 contract — recovery codes only,
    // never consults the plugin LoginGuard.
    if (!tokenPath) {
      res.json({ recoveryCodes: result.recoveryCodes });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(400).json({ code: "invalid_enrollment_token" });
      return;
    }
    if (user.disabledAt) {
      res.status(401).json({ error: "Account is disabled" });
      return;
    }

    // Token path (login enroll flow): complete the normal session pipeline
    // (plugin LoginGuard after the core factor). Every guard outcome still
    // delivers the one-time recovery codes.
    try {
      const session = await completeCoreMfaLogin(user);
      res.status(200).json({ recoveryCodes: result.recoveryCodes, ...session });
    } catch (err: unknown) {
      if (err instanceof MfaChallengeRequiredError) {
        mintMfaAssetCredential(req, res);
        res.status(200).json({
          mfaRequired: true,
          challengeId: err.challengeId,
          expiresAt: err.expiresAt,
          uiUrl: err.uiUrl,
          recoveryCodes: result.recoveryCodes,
        });
        return;
      }
      if (err instanceof MfaLockedError) {
        mintMfaAssetCredential(req, res);
        res.status(403).json({
          code: "mfa_locked",
          retryAfterSeconds: err.retryAfterSeconds,
          uiUrl: err.uiUrl,
          recoveryCodes: result.recoveryCodes,
        });
        return;
      }
      if (err instanceof MfaUnavailableError) {
        mintMfaAssetCredential(req, res);
        res.status(503).json({
          code: "mfa_unavailable",
          uiUrl: MFA_UNAVAILABLE_UI_URL,
          recoveryCodes: result.recoveryCodes,
        });
        return;
      }
      throw err;
    }
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// ===== Phase 279 (SEC-03, D-10/D-12/D-13/D-21) — re-authenticated management =====

/**
 * Shared re-auth + refusal mapping for the management mutations: password
 * plus a current TOTP or unused recovery code, lockout checked first, shared
 * lockout counters. Never logs password, code, secret or recovery codes.
 */
async function reauthForManagement(
  res: Response,
  userId: string,
  password: string,
  code: string,
): Promise<boolean> {
  const reauth = await verifyReauth(userId, password, code, new Date(), {
    requireEnabled: true,
  });
  if (reauth.ok) return true;
  if (reauth.code === "mfa_locked") {
    res.status(403).json({ code: "mfa_locked", retryAfterSeconds: reauth.retryAfterSeconds });
    return false;
  }
  res.status(400).json({ code: reauth.code });
  return false;
}

// POST /api/auth/mfa/disable — password + current code, then one transaction
// clears every secret/activation/lockout/counter column and recovery codes.
router.post("/mfa/disable", mfaRateLimiter, authMiddleware, async (req, res) => {
  const parsed = mfaDisableRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const userId = req.userId!;
    if (!(await reauthForManagement(res, userId, parsed.data.password, parsed.data.code))) {
      return;
    }
    await disableMfa(userId);
    await logEvent("user", userId, "mfa.disabled", null, {});
    res.json({ ok: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/auth/mfa/recovery-codes/regenerate — password + current code,
// then one transaction replaces all recovery codes with 10 new hashed codes.
router.post("/mfa/recovery-codes/regenerate", mfaRateLimiter, authMiddleware, async (req, res) => {
  const parsed = mfaRegenerateRecoveryCodesRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const userId = req.userId!;
    if (!(await reauthForManagement(res, userId, parsed.data.password, parsed.data.code))) {
      return;
    }
    const result = await regenerateRecoveryCodes(userId);
    await logEvent("user", userId, "mfa.recovery_regenerated", null, {});
    res.json({ recoveryCodes: result.recoveryCodes });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/auth/mfa/verify — public core TOTP challenge verification
// (Phase 279, SEC-02, D-09). Strict body, typed flat refusals and session
// continuation only after the core factor + optional plugin guard pass. Never
// logs the challenge id, code or secret.
router.post("/mfa/verify", mfaRateLimiter, async (req, res) => {
  const parsed = mfaVerifyRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const result = await verifyChallenge({
      challengeId: parsed.data.challengeId,
      code: parsed.data.code,
    });
    if (!result.ok) {
      if (result.code === "mfa_locked") {
        res.status(403).json({ code: "mfa_locked", retryAfterSeconds: result.retryAfterSeconds });
        return;
      }
      if (result.code === "mfa_unavailable") {
        res.status(503).json({ code: "mfa_unavailable" });
        return;
      }
      res.status(400).json({ code: result.code });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: result.userId } });
    if (!user) {
      res.status(400).json({ code: "invalid_challenge" });
      return;
    }
    if (user.disabledAt) {
      res.status(401).json({ error: "Account is disabled" });
      return;
    }

    try {
      const session = await completeCoreMfaLogin(user);
      res.json(session);
    } catch (err: unknown) {
      // Plugin LoginGuard arms after the core factor — byte-identical to /login.
      if (err instanceof MfaChallengeRequiredError) {
        mintMfaAssetCredential(req, res);
        res.status(200).json({
          mfaRequired: true,
          challengeId: err.challengeId,
          expiresAt: err.expiresAt,
          uiUrl: err.uiUrl,
        });
        return;
      }
      if (err instanceof MfaLockedError) {
        mintMfaAssetCredential(req, res);
        res.status(403).json({
          code: "mfa_locked",
          retryAfterSeconds: err.retryAfterSeconds,
          uiUrl: err.uiUrl,
        });
        return;
      }
      if (err instanceof MfaUnavailableError) {
        mintMfaAssetCredential(req, res);
        res.status(503).json({ code: "mfa_unavailable", uiUrl: MFA_UNAVAILABLE_UI_URL });
        return;
      }
      throw err;
    }
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
// ===== Phase 208 (AUTH-01/02, D-05..D-09) — password reset endpoints =====

// D-08: the non-enumerating response copy — IDENTICAL for existing,
// non-existent, and disabled accounts (OWASP Forgot Password Cheat Sheet).
const FORGOT_RESPONSE_MESSAGE =
  "If that email address is in our database, we will send you an email to reset your password.";

// D-08: ONE uniform invalid-link verdict for expired/used/unknown tokens.
const INVALID_LINK_MESSAGE = "This link is invalid or has expired. Request a new one.";

// POST /api/auth/forgot-password — public, resetLimiter-gated, policy-gated.
// D-15/AUTH-02: with AUTH_RESET_VIA_EMAIL off, the route answers 404 — the
// surface is ABSENT, not disabled (no account-state information either way).
// D-08: the response is uniform for hit and miss (the service owns the arms;
// the route owns the constant). Per-account flood defense = in-memory
// identifier window (5/15min) layered beneath the per-IP resetLimiter.
//
// MEMORY BOUND (security fix, CONCERNS): the window map is keyed by an
// ATTACKER-SUPPLIED identifier, so it must never grow without bound. It is
// capped at FORGOT_ATTEMPTS_MAX_ENTRIES. Expiry is the only eviction trigger:
// each write re-inserts its key, so Map iteration order is last-write order
// and fully-expired entries form an ordered frontier at the HEAD. That makes
// the reclaim O(1) when the head is still live (no full-map scan per request,
// no timer, no Redis — the in-process degrade doctrine is unchanged):
//   - a bounded sweep (FORGOT_ATTEMPTS_SWEEP_SLICE) runs every
//     FORGOT_ATTEMPTS_SWEEP_EVERY_WRITES recorded attempts, so entries whose
//     window lapsed are reclaimed even if that identifier is never re-hit;
//   - at the cap, the same bounded head sweep runs before the write.
// TRADE-OFF (fail closed): if the cap is reached and no expired entry can be
// reclaimed (i.e. FORGOT_ATTEMPTS_MAX_ENTRIES distinct identifiers were all
// active inside the window), a NEW identifier is refused with the same 429 as
// the flood arm. The map may never exceed the cap, and silently admitting
// unlimited distinct identifiers would defeat the per-account window. An
// identifier whose entry was reclaimed simply starts a fresh window if it
// returns later; identifiers already in the map keep their exact 5/15min
// semantics regardless of saturation.
export const FORGOT_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const FORGOT_ATTEMPTS_MAX_ENTRIES = 10_000;
const FORGOT_ATTEMPT_MAX = 5;
// Bounded opportunistic sweep: both values keep per-request work amortized
// O(1). The slice caps how many expired head entries one request may delete.
const FORGOT_ATTEMPTS_SWEEP_EVERY_WRITES = 256;
const FORGOT_ATTEMPTS_SWEEP_SLICE = 128;

const forgotAttempts = new Map<string, number[]>();
let forgotAttemptsSinceSweep = 0;

/**
 * Deletes up to `maxEntries` expired entries from the head of the map.
 * The head is the least-recently-written key (see the write path), so once
 * its last attempt is still inside the window no later entry can have fully
 * expired — the loop stops immediately. Returns the number of keys removed.
 */
function reclaimExpiredForgotAttempts(now: number, maxEntries: number): number {
  let reclaimed = 0;
  for (const [key, timestamps] of forgotAttempts) {
    const last = timestamps[timestamps.length - 1];
    if (last === undefined || now - last < FORGOT_ATTEMPT_WINDOW_MS) break;
    forgotAttempts.delete(key);
    reclaimed += 1;
    if (reclaimed >= maxEntries) break;
  }
  return reclaimed;
}

/**
 * Records one forgot-password attempt for `identifier` and returns whether it
 * may proceed. Mirrors the original inline window exactly: the first 5
 * attempts inside 15 minutes are allowed, the 6th answers 429. Adds the
 * FORGOT_ATTEMPTS_MAX_ENTRIES capacity bound (fail closed, see above).
 * Exported for the focused unit test; the route is the only production caller.
 */
export function registerForgotAttempt(identifier: string, now: number = Date.now()): boolean {
  const key = identifier.toLowerCase();
  const existing = forgotAttempts.get(key);
  const attempts = (existing ?? []).filter((t) => now - t < FORGOT_ATTEMPT_WINDOW_MS);
  if (attempts.length >= FORGOT_ATTEMPT_MAX) {
    return false;
  }
  if (!existing && forgotAttempts.size >= FORGOT_ATTEMPTS_MAX_ENTRIES) {
    reclaimExpiredForgotAttempts(now, FORGOT_ATTEMPTS_SWEEP_SLICE);
    if (forgotAttempts.size >= FORGOT_ATTEMPTS_MAX_ENTRIES) {
      return false;
    }
  }
  attempts.push(now);
  // Delete + set moves the key to the tail: iteration order must stay
  // last-write order for the head-frontier eviction invariant above.
  forgotAttempts.delete(key);
  forgotAttempts.set(key, attempts);

  forgotAttemptsSinceSweep += 1;
  if (forgotAttemptsSinceSweep >= FORGOT_ATTEMPTS_SWEEP_EVERY_WRITES) {
    forgotAttemptsSinceSweep = 0;
    reclaimExpiredForgotAttempts(now, FORGOT_ATTEMPTS_SWEEP_SLICE);
  }
  return true;
}

// TEST ONLY — observability for the bounded-map unit test (no HTTP needed).
export function __forgotAttemptsSizeForTest(): number {
  return forgotAttempts.size;
}
export function __forgotAttemptsHasForTest(identifier: string): boolean {
  return forgotAttempts.has(identifier.toLowerCase());
}
export function __clearForgotAttemptsForTest(): void {
  forgotAttempts.clear();
  forgotAttemptsSinceSweep = 0;
}

router.post("/forgot-password", resetLimiter, async (req, res) => {
  try {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    // D-15/AUTH-02: toggled off → the surface is absent (404, never 403 —
    // no account-state leak either way).
    if (!(await isResetViaEmailEnabled())) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    // Per-account counter (D-08, bounded): identifier-keyed sliding window in
    // memory (degrade doctrine — no Redis dependency; jest/harness-safe).
    if (!registerForgotAttempt(parsed.data.identifier)) {
      res.status(429).json({ error: "Too many password-reset requests, please try again later" });
      return;
    }

    // The service arms the token/email internally; the response is uniform.
    await requestPasswordReset(parsed.data.identifier);
    res.status(200).json({ message: FORGOT_RESPONSE_MESSAGE });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    // D-08: delivery failures NEVER shape the response — uniform 200 either
    // way would leak nothing; but an internal throw must still answer the
    // uniform message (fail-soft, D-04).
    res.status(200).json({ message: FORGOT_RESPONSE_MESSAGE });
    void message;
  }
});

// POST /api/auth/reset-password — consume-on-read + set new password. ONE
// uniform 400 invalid-link verdict for expired/used/unknown tokens (D-08);
// the miss arm pays the equalization compare (no timing enumeration of live
// tokens). No auto-login: the user signs in normally (D-09).
router.post("/reset-password", resetLimiter, async (req, res) => {
  try {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const result = await confirmPasswordReset(parsed.data.token, parsed.data.password);
    if (!result.ok) {
      res.status(400).json({ error: INVALID_LINK_MESSAGE });
      return;
    }
    res.status(200).json({ message: "Password updated. You can now sign in." });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: INVALID_LINK_MESSAGE });
    void message;
  }
});

// GET /api/auth/auth-config — public bootstrap contract (Plan 208-04 renders
// the login-page links from these booleans; a single public payload, NO
// separate probes). Per-request getSetting reads: toggles take effect
// without reboot. Shape: booleans + the upload-cap NUMBER (maxUploadBytes;
// the frontend sizes its client-side walls from it — no Vite rebuild needed
// when MAX_UPLOAD_SIZE_MB changes; the number is the configured cap, not a
// config value leak).
router.get("/auth-config", async (_req, res) => {
  try {
    const [resetViaEmail, allowSelfRegistration, languagePolicy, maxAvatarBytes] = await Promise.all([
      isResetViaEmailEnabled(),
      resolveSelfRegistrationOpen(),
      // Phase 255 (LANG-03, D-14): resolved per-request and never throws, so a
      // config-read failure can only come from the two booleans below.
      safeGetUiLanguagePolicy(),
      // Phase 259 (PROF-01): resolved per-request and never throws; the number
      // is the effective cap, never the raw ENV/DB provenance string.
      safeGetAvatarMaxBytes(),
    ]);
    res.json({
      resetViaEmail,
      allowSelfRegistration,
      maxUploadBytes: (getEnv().MAX_UPLOAD_SIZE_MB ?? DEFAULT_UPLOAD_SIZE_MB) * 1024 * 1024,
      maxAvatarBytes,
      ...languagePolicy,
    });
  } catch (err: unknown) {
    // Fail-closed visibility: config-read failure hides both surfaces (D-15).
    const message = err instanceof Error ? err.message : String(err);
    // maxUploadBytes falls back to the shared default (the 100 MB D-04 cap)
    // — the upload-wall contract must never read undefined on the client.
    // Phase 255 (LANG-03): the catch stays 200 and still carries the fail-open
    // language policy (all 8 / "it"), never a missing field — safeGet itself
    // never throws, so this arm is reached only by the two booleans above.
    res.status(200).json({
      resetViaEmail: false,
      allowSelfRegistration: false,
      maxUploadBytes: DEFAULT_UPLOAD_SIZE_MB * 1024 * 1024,
      // Phase 259 (PROF-01): the catch arm still carries the effective avatar
      // cap — safeGet never throws, so the public payload never reads undefined.
      maxAvatarBytes: await safeGetAvatarMaxBytes(),
      ...(await safeGetUiLanguagePolicy()),
    });
    void message;
  }
});
