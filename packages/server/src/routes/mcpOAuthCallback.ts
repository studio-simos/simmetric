// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * @fileoverview Public MCP OAuth callback router (Phase 195, MCPO-01 D-07/D-09/D-10).
 *
 * This router contains ONLY `GET /oauth/callback` and carries NO auth,
 * tenant-context, or RBAC middleware ANYWHERE — the IdP browser redirect
 * carries no JWT, and a router-level gate here (or mounting this route inside
 * the admin-gated mcpRoutes, whose `router.use(authMiddleware,
 * tenantContextMiddleware, requireAdmin)` would 401 the browser before any
 * handler ran — Pitfall 2) would kill the flow. It is mounted in createApp()
 * at `/api/mcp-connections` BEFORE mcpRoutes; unmatched paths fall through to
 * the admin router per-path.
 *
 * Security (all fail-closed, D-10):
 * - CSRF: HMAC-signed state (HS256 JWT_SECRET, 10-min exp) — verifyOAuthState
 *   returns null on tamper/expiry, never distinguishing them in the redirect.
 * - Code replay: single-use consumption via `oauthStatus === "pending"` — the
 *   row flips out of pending on the FIRST valid callback, so a replayed
 *   callback hits the error redirect (one valid callback per start).
 * - Multi-tenant IDOR (T-195-10b): the callback is public, so it trusts the
 *   STATE payload's connectionId only to FIND the row, then asserts org and
 *   provider consistency FROM THE ROW (org-from-the-ROW doctrine, Pitfall 8 —
 *   no tenantContextMiddleware here; a fail-closed 404 without a JWT would
 *   kill the browser redirect). A provider mismatch between the row and the
 *   state-authorized def is also fail-closed.
 * - Post-callback response: minimal redirect to the /mcp-connections page
 *   with `?oauth=<status>` — never raw JSON in the browser (D-09). The house
 *   redirect primitive `res.redirect(...)` is used (PATTERNS "No Analog
 *   Found" — prefer it over hand-built HTML).
 * - NO token/secret material is ever logged or carried in a redirect target
 *   (T-195-10): logEvent metadata carries { provider } only; redirect targets
 *   carry the status enum value only.
 */

import { Router, type Request, type Response } from "express";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getEnv } from "../config/env";
import { verifyOAuthState, consumeVerifier } from "../services/oauthStateService";
import { resolveProvider, hasClientConfigured, resolveMcpClientCredentials, resolveScopes, resolveRedirectUri } from "../services/oauthProviderRegistry";
import { exchangeAuthorizationCode, encryptTokenBlob } from "../services/oauthTokenLifecycle";
import { connectMCPServer } from "../agent/mcpClient";
import { logEvent } from "../services/eventLogService";

const router = Router();

/**
 * Build the post-callback redirect target (D-01/D-02). Base-aware through the
 * normalized APP_BASE_PATH env key; root deployments keep the historical
 * `/mcp-connections?oauth=<status>` target. The target is a server constant
 * plus the closed status enum — never derived from request, state or user
 * input, and carries no token/code/state material (T-270-01).
 */
function redirectTarget(status: "authorized" | "error"): string {
  const raw = (getEnv().APP_BASE_PATH ?? "").trim().replace(/\/+$/, "");
  // Defense in depth: env parsing already rejects unsafe prefixes, but an
  // unvalidated value must never turn the Location header into a
  // protocol-relative URL. Fall back to the root path.
  const basePath =
    raw === "" || (!raw.startsWith("//") && /^\/[A-Za-z0-9._~\-/]+$/.test(raw))
      ? raw
      : "";
  return `${basePath}/mcp-connections?oauth=${status}`;
}

// T-195-14/D-10: every failure arm funnels through one redirect — signature/
// expiry are never distinguished from each other in the redirect target.
function failClosed(res: Response, context: string, provider?: string): void {
  logger.warn("[mcp-oauth-callback] fail-closed", { context, provider });
  res.redirect(redirectTarget("error"));
}

/**
 * WR-04: error arms compare-and-set on the pending marker, matching the
 * success path. A concurrent callback that already authorized the row (or
 * another failure arm that already flipped it) must never be overwritten.
 */
async function markCallbackError(connectionId: string, oauthError: string): Promise<void> {
  await prisma.mCPConnection.updateMany({
    where: { id: connectionId, oauthStatus: "pending" },
    data: { oauthStatus: "error", oauthError },
  });
}

router.get("/oauth/callback", async (req: Request, res: Response) => {
  // (a) Read state + code from the query — non-string/missing → error
  // redirect (T-195-06). Never log the values themselves.
  const state = req.query.state;
  const code = req.query.code;
  if (typeof state !== "string" || state.length === 0 || typeof code !== "string" || code.length === 0) {
    failClosed(res, "missing or malformed state/code query params");
    return;
  }

  // (b) Verify the signed state — bad signature OR expiry → null → error
  // redirect (D-10 fail-closed; the two cases are never distinguished).
  const verified = verifyOAuthState(state);
  if (!verified) {
    failClosed(res, "state verification failed (signature or expiry)");
    return;
  }
  const connectionId = verified.connectionId;
  // WR-01: the verifier is keyed by the state's nonce — the pairing is bound
  // to THIS state, not to the connection (a second oauth/start issues a new
  // nonce and can never poison an in-flight pairing).
  const stateNonce = verified.nonce;

  // (c) Load the row the state authorizes. Row missing OR oauthStatus !==
  // "pending" → error redirect (single-use replay rejection: one valid
  // callback per start — the first valid callback flips the row out of
  // pending, so a replayed callback lands here, D-10/T-195-07).
  // NO tenantContextMiddleware — org is asserted from the ROW below
  // (org-from-the-ROW doctrine, Pitfall 8; T-195-10b).
  const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
  if (!connection || connection.oauthStatus !== "pending") {
    failClosed(res, "connection missing or not pending (replay or unknown state)", connection?.oauthProvider ?? undefined);
    return;
  }

  const providerId = connection.oauthProvider ?? "";

  // (d) Provider def must resolve and its client must be configured (D-06).
  // Fail-closed too — a pending row whose provider config vanished cannot
  // complete the exchange.
  const def = resolveProvider(providerId);
  if (!def) {
    await markCallbackError(connectionId, "unknown OAuth provider");
    failClosed(res, "unknown provider", providerId);
    return;
  }
  // Phase 293 (MCP-01, D-03): the gate and the exchange credentials both use
  // the single row→env resolver with the connection row — a complete
  // per-connection override completes the flow without provider env; a partial
  // override yields source null and fails closed (never mixes identities).
  if (!hasClientConfigured(providerId, connection)) {
    await markCallbackError(connectionId, "OAuth provider client not configured");
    failClosed(res, "provider client not configured", providerId);
    return;
  }

  // (e) Single-use PKCE verifier consumption (D-08) — expired/missing pair →
  // error redirect. consumeVerifier deletes on read, so a second valid-state
  // callback also lands here even before the pending check would catch it.
  const verifier = consumeVerifier(stateNonce);
  if (!verifier) {
    await markCallbackError(connectionId, "PKCE verifier expired or missing");
    failClosed(res, "PKCE verifier missing or expired", providerId);
    return;
  }

  // (f) Code exchange → encrypt → authorized → reconnect kick → redirect.
  try {
    const clientCredentials = resolveMcpClientCredentials(providerId, connection);
    if (clientCredentials.source === null) {
      await markCallbackError(connectionId, "OAuth provider client not configured");
      failClosed(res, "provider client not configured", providerId);
      return;
    }
    const result = await exchangeAuthorizationCode(def, {
      code,
      clientId: clientCredentials.clientId,
      clientSecret: clientCredentials.clientSecret,
      redirectUri: resolveRedirectUri(),
      verifier,
      // The state-authorized scopes ride the row (set at start time from the
      // registry reduction) — the callback never accepts a scope input, so no
      // route here can amplify (T-195-02 scope-reduce-only backstop).
      scopes: resolveScopes(def, connection.oauthScopes ?? undefined),
    });

    if (!result.ok) {
      // Exchange/validation error arm (g): flip the row to error + clear the
      // pending marker, log provider only (T-195-10 — message text only,
      // never token material), redirect with ?oauth=error.
      await markCallbackError(connectionId, result.errorDescription);
      // WR-05: best-effort audit write — an audit failure must never replace
      // the fail-closed redirect with a 500 (D-09: never raw JSON in browser).
      try {
        await logEvent("mcp_connection", connectionId, "mcp.oauth_error", null, { provider: providerId });
      } catch {
        // Audit write failure is logged nowhere here — the redirect stands.
      }
      failClosed(res, "token exchange failed", providerId);
      return;
    }

    const obtainedAtMs = Date.parse(result.blob.obtainedAt);
    // WR-02: honor the provider-issued expires_in when present (Graph tokens
    // under Conditional Access can be far shorter than 1h); 1h default only
    // when the provider omits it.
    const expiresInMs =
      (typeof result.blob.expires_in === "number" && result.blob.expires_in > 0
        ? result.blob.expires_in
        : 3600) * 1000;
    // Phase 270 (D-09): Slack tokens do not expire — store tokenExpiresAt null
    // so the refresh job does not select the row; google/microsoft keep the
    // obtainedAt + expires_in/1h logic.
    const tokenExpiresAt = def.tokensExpire === false ? null : new Date(obtainedAtMs + expiresInMs);

    // WR-01: compare-and-set on oauthStatus=pending — a replayed callback that
    // lost the single-use race can never overwrite an authorized row (two
    // near-simultaneous valid callbacks otherwise interleave the flips).
    const casResult = await prisma.mCPConnection.updateMany({
      where: { id: connectionId, oauthStatus: "pending" },
      data: {
        credentialsEncrypted: encryptTokenBlob(result.blob),
        tokenExpiresAt,
        oauthStatus: "authorized",
        oauthError: null,
        // D-13: a successful reauthorization re-enables the row (revoke set
        // enabled=false) so the reconnect kick below restores connectivity.
        enabled: true,
      },
    });
    if (casResult.count === 0) {
      failClosed(res, "connection no longer pending (replay race lost)", providerId);
      return;
    }

    // Audit trail (T-195-10): action + provider only — no code/state/token in
    // metadata. The callback has no request principal (public surface), so
    // userId is null — the connection id itself scopes the audit row.
    await logEvent("mcp_connection", connectionId, "mcp.oauth_authorized", null, { provider: providerId });

    // D-09: fire-and-forget reconnect kick so tools appear without a manual
    // toggle (RESEARCH Open Question 2 — mirrors the create/toggle routes).
    connectMCPServer(connectionId).catch((err: unknown) => {
      logger.error("[mcp-oauth-callback] reconnect kick failed", {
        connectionId,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    res.redirect(redirectTarget("authorized"));
  } catch (err: unknown) {
    // Unexpected error (network/DB) — same fail-closed shape: error row +
    // error redirect. Message text only, never token material (T-195-10).
    const message = err instanceof Error ? err.message : String(err);
    try {
      await markCallbackError(connectionId, `callback failed: ${message}`);
    } catch {
      // Best-effort error flip — never mask the redirect with a secondary error.
    }
    // WR-05: best-effort audit write (same fail-closed reasoning as above).
    try {
      await logEvent("mcp_connection", connectionId, "mcp.oauth_error", null, { provider: providerId });
    } catch {
      // Audit write failure never masks the redirect.
    }
    failClosed(res, "unexpected callback error", providerId);
  }
});

export default router;