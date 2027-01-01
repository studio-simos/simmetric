// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Request, Response, NextFunction } from "express";
import {
  verifyToken,
  getUserWithRoles,
  getCachedUserWithRoles,
  isTokenBeforeCredentialEpoch,
} from "../services/authService";
import { isTokenRevoked } from "../services/tokenRevocation";
import { validateApiKey } from "../services/apiKeyService";
import { sendError } from "../utils/httpError";

/**
 * Paths a user with `mustChangePassword=true` may still call: the identity
 * bootstrap (the client needs the flag + username to render the rotation
 * screen), logout, and the two rotation endpoints. Everything else answers
 * 403 until the rotation is done, so the flag is an actual server-side control
 * instead of a UI hint. Matched on the FULL request path because authMiddleware
 * is mounted inside routers whose prefix varies.
 */
const PASSWORD_ROTATION_ALLOWED = new Set([
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "POST /api/auth/change-password",
  "POST /api/auth/set-initial-password",
]);

function isPasswordRotationAllowed(req: Request): boolean {
  const raw = req.originalUrl ?? req.url ?? "";
  const path = (raw.split("?")[0] ?? "").replace(/\/+$/, "");
  return PASSWORD_ROTATION_ALLOWED.has(`${req.method} ${path}`);
}

/**
 * The ONE rotation-refusal response, shared by authMiddleware and the two
 * paths that verify a user JWT outside it (the closed-registration admin
 * branch and the OCR `?token=` route), so the status/code/message can never
 * drift between sites.
 */
export function sendPasswordRotationRequired(res: Response): void {
  sendError(
    res,
    403,
    "password_rotation_required",
    "A password change is required before continuing",
  );
}

/**
 * The ONE disabled-account refusal, shared by authMiddleware and the two paths
 * that verify a user JWT outside it, so the disabled gate cannot be forgotten
 * on a new verification site.
 */
export function sendAccountDisabled(res: Response): void {
  res.status(401).json({ error: "Account is disabled" });
}

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      user?: Awaited<ReturnType<typeof getUserWithRoles>>;
    }
  }
}

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid authorization header" });
    return;
  }

  const token = authHeader.substring(7);

  try {
    const payload = verifyToken(token);
    // TEC-03b: revoked-jti blacklist (D-01/D-03). The `payload.jti &&` guard
    // keeps pre-deploy tokens without jti working (D-04). isTokenRevoked never
    // throws (non-blocking), so this placement is belt-and-braces fail-closed.
    if (payload.jti && (await isTokenRevoked(payload.jti))) {
      res.status(401).json({ error: "Token revoked" });
      return;
    }
    const user = await getCachedUserWithRoles(payload.userId);

    if (!user) {
      res.status(401).json({ error: "User not found" });
      return;
    }

    // Phase 206 (D-05): disabled accounts fail closed at the chain entry —
    // the agency disable arm (subuser.disabled) and admin actions set
    // User.disabledAt; re-enabling clears it.
    if (user.disabledAt) {
      sendAccountDisabled(res);
      return;
    }

    // Credential-epoch gate: every password write stamps User.tokensValidAfter
    // in the same update, so a token whose `iat` predates it was minted under
    // the rotated credential and must die.
    //
    // The decision (second granularity, strictly-before, fail-closed on a
    // missing/non-numeric `iat`, Date-or-ISO cache shape) lives in
    // `isTokenBeforeCredentialEpoch` so the direct `verifyToken` callers (the
    // auth routes and the OCR `?token=` route) enforce the SAME semantics.
    if (isTokenBeforeCredentialEpoch(user, payload.iat)) {
      res.status(401).json({ error: "Token issued before credential rotation" });
      return;
    }

    // Forced first-login rotation: the account is usable ONLY for the identity
    // bootstrap, logout and the two rotation endpoints until the password is
    // changed. Without this gate the flag is advisory (the client could ignore
    // it and keep using the default credential over the API).
    if (user.mustChangePassword && !isPasswordRotationAllowed(req)) {
      sendPasswordRotationRequired(res);
      return;
    }

    req.userId = payload.userId;
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

// API Key authentication (alternative to JWT).
// Phase 163 (SCALE-03): delegates to validateApiKey (HMAC-SHA256 + O(1)
// findUnique). DRY — the middleware is a thin auth-checker; all DB/crypto
// logic lives in apiKeyService. The CSW-05 `take: 10` cap is gone (no loop
// to cap). A missing/invalid API_KEY_HMAC_SECRET makes validateApiKey throw;
// the try/catch returns 500 (fail-loud) so misconfiguration is NOT hidden as
// "Invalid API key" (T-163-02 spoofing vector — a 401 would mask the root
// cause from the operator).
export async function apiKeyMiddleware(req: Request, res: Response, next: NextFunction) {
  const apiKeyHeader = req.headers["x-api-key"] as string | undefined;

  if (!apiKeyHeader) {
    res.status(401).json({ error: "Missing API key" });
    return;
  }

  let keyPrincipal: { createdBy: string; organizationId: string } | null;
  try {
    keyPrincipal = await validateApiKey(apiKeyHeader);
  } catch {
    // Fail-loud on misconfiguration (missing/invalid API_KEY_HMAC_SECRET).
    // 500, NOT 401 — hiding misconfiguration as "invalid key" is a spoofing vector.
    res.status(500).json({ error: "Internal server error" });
    return;
  }

  if (!keyPrincipal) {
    res.status(401).json({ error: "Invalid API key" });
    return;
  }

  const user = await getCachedUserWithRoles(keyPrincipal.createdBy);
  if (!user) {
    res.status(401).json({ error: "API key owner not found" });
    return;
  }

  // quick 261116-pe7 (security review): the JWT arm above has enforced
  // `User.disabledAt` since Phase 206, but this arm did not — a suspended or
  // soft-removed account kept full access through its API keys even though
  // login was refused. Same fail-closed contract as authMiddleware, so the
  // agency disable/remove lifecycle revokes EVERY credential path.
  if (user.disabledAt) {
    res.status(401).json({ error: "Account is disabled" });
    return;
  }

  // Forced-rotation accounts cannot keep using API keys: a reset password
  // (admin reset / agency sub-user reset) sets mustChangePassword + revokes
  // JWTs, and a pre-existing key must not bypass that lockout.
  if (user.mustChangePassword) {
    res.status(401).json({ error: "Password change required" });
    return;
  }

  req.userId = keyPrincipal.createdBy;
  req.user = user;
  // Phase 185 (SAAS-04a, D-08/D-09): seed the mint-time-pinned org candidate
  // BEFORE next() — tenantContextMiddleware consumes it WITHOUT a membership
  // lookup (the key's own organizationId column IS the resolution). This is
  // the D-09 contract: auth variants populate org data before the chain
  // proceeds; requirePermission runs downstream of the tenant slot.
  req.tenantOrgCandidate = keyPrincipal.organizationId;
  next();
}
