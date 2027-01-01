// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * @fileoverview OAuth provider registry (Phase 195, MCPO-01 D-04/D-05/D-06).
 *
 * MCP-AGNOSTIC by design (D-04): no key in this module references
 * MCPConnection — the Phase 200 Slack "Add to Slack" install reuses this same
 * registry as the single OAuth stack of the server. Provider endpoints are
 * hardcoded from the Context7-verified defaults (195-RESEARCH "Provider
 * Registry Defaults" table) and overridable per-environment for air-gap/proxy
 * installs (D-05) — every env read goes through getEnv() (rawEnvReads gate;
 * never raw process.env here).
 *
 * Scope policy (T-195-02, scope-reduce-only): `resolveScopes` intersects the
 * admin-requested scope string with the provider's defaultScopes — unknown
 * scopes are DROPPED, never added. No code path can grant a scope outside the
 * provider def's default list.
 *
 * Zero new dependencies (D-04): jsonwebtoken (existing dep), node crypto, and
 * global fetch only. The Microsoft secret is URL-encoded automatically by the
 * URLSearchParams form body in fetchToken (never hand-build the body string —
 * Pitfall: MS client_secret must be form-urlencoded).
 */

import crypto from "crypto";
import { getEnv, type Env } from "../config/env";
import { logger } from "../utils/logger";
import { decrypt } from "./encryptionService";

/**
 * Provider definition — data-driven per spec §3.3 (D-04).
 * defaultScopes is the MAXIMUM grantable set; admins may only reduce it.
 * usesPkce is true for google/microsoft (S256 challenge on the auth URL).
 * scopesAreRestricted flags providers whose scopes carry a verification
 * burden (gmail.* — surfaced as a UI warning in Phase 196).
 */
export type OAuthProviderDef = {
  id: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  defaultScopes: string[];
  usesPkce: boolean;
  scopesAreRestricted?: boolean;
  extraAuthParams: Record<string, string>;
  /** Scope-join separator for the authorize URL's `scope` param (Phase 200,
   * checker W5 — a per-provider DATA field, NOT a flow-code branch, D-05):
   * Slack's authorize endpoint documents COMMA-separated scopes while
   * Google/Microsoft take space-joined ones. OPTIONAL with NO default on
   * the type — google/microsoft defs carry no field and
   * buildAuthorizeUrl falls back to " " so their output stays byte-identical
   * (pinned by the existing google/microsoft authorize-URL tests). */
  scopeSeparator?: string;
  /** Whether the provider issues refreshable tokens (Phase 270 D-09). OPTIONAL
   * with NO default on the type — google/microsoft omit it (default true
   * behavior, byte-identical) and Slack sets false; the refresh job skips
   * providers whose flag is explicitly false. */
  refreshable?: boolean;
  /** Whether the provider issues expiring access tokens (Phase 270 D-09).
   * OPTIONAL with NO default — google/microsoft omit it (default true) and
   * Slack sets false so the callback stores tokenExpiresAt null. */
  tokensExpire?: boolean;
};

/**
 * Hardcoded provider defaults (Context7-verified 2026-09-22 — 195-RESEARCH
 * table). {tenant} segments in microsoft URLs are substituted by
 * resolveProvider() from OAUTH_MICROSOFT_TENANT (default "common").
 *
 * - google: access_type=offline + prompt=consent are MANDATORY on the auth
 *   URL — without them Google never returns a refresh_token (Pitfall 3).
 * - microsoft: offline_access is MANDATORY in defaultScopes (no refresh_token
 *   without it, Pitfall 4); NO revokeUrl — the MS v2 platform has no
 *   RFC-7009 token-revocation endpoint (RESEARCH A1); local blob wipe is the
 *   primary revocation (D-14). response_mode=query matches the documented
 *   code-flow example.
 */
const PROVIDER_DEFAULTS: Record<string, OAuthProviderDef> = {
  google: {
    id: "google",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    defaultScopes: [
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/gmail.readonly",
    ],
    usesPkce: true,
    scopesAreRestricted: true,
    extraAuthParams: { access_type: "offline", prompt: "consent" },
  },
  microsoft: {
    id: "microsoft",
    authUrl: "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
    // Phase 196 (D-08): Mail.Read + Sites.Read.All added for
    // graph_mail_search / graph_sharepoint_search (full-URL form — MS v2
    // requires resource-prefixed resource scopes, 196-RESEARCH Pitfall 9).
    // Files.Read already covers OneDrive; offline_access/openid/profile/email
    // stay. The scope-reduce-only invariant (resolveScopes) is untouched.
    defaultScopes: [
      "offline_access",
      "https://graph.microsoft.com/Files.Read",
      "openid",
      "profile",
      "email",
      "https://graph.microsoft.com/Mail.Read",
      "https://graph.microsoft.com/Sites.Read.All",
    ],
    usesPkce: true,
    extraAuthParams: { response_mode: "query" },
  },
  // Phase 200 (ECCO-06, D-05): the Slack "Add to Slack" install rides the
  // SAME registry — the def is the ONLY Slack-shaped data here. Slack's
  // authorize endpoint documents COMMA-separated `scope=` (200-RESEARCH.md
  // :186 — hence scopeSeparator ","), takes NO PKCE params (usesPkce false,
  // research A2), and its token response carries NO refresh_token
  // (tokens do not expire — no refresh arm anywhere).
  slack: {
    id: "slack",
    authUrl: "https://slack.com/oauth/v2/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.access",
    defaultScopes: ["chat:write", "im:history"],
    usesPkce: false,
    extraAuthParams: {},
    scopeSeparator: ",",
    // Phase 270 (D-09): Slack tokens carry no refresh_token and do not expire —
    // no refresh arm, and the callback stores tokenExpiresAt null.
    refreshable: false,
    tokensExpire: false,
  },
};

/**
 * Resolve a provider def with env overrides applied (D-05): OAUTH_* URL
 * overrides win over the hardcoded defaults, and the microsoft {tenant}
 * segment is substituted from OAUTH_MICROSOFT_TENANT (default "common").
 * Unknown providerId → null (caller turns it into a 400).
 * Env is read ONLY via getEnv() (rawEnvReads gate).
 */
export function resolveProvider(
  providerId: string,
  env = getEnv(),
): OAuthProviderDef | null {
  const base = PROVIDER_DEFAULTS[providerId];
  if (!base) return null;

  let authUrl = base.authUrl;
  let tokenUrl = base.tokenUrl;
  if (base.id === "google") {
    authUrl = env.OAUTH_GOOGLE_AUTH_URL ?? base.authUrl;
    tokenUrl = env.OAUTH_GOOGLE_TOKEN_URL ?? base.tokenUrl;
  } else if (base.id === "microsoft") {
    const tenant = env.OAUTH_MICROSOFT_TENANT || "common";
    authUrl = (env.OAUTH_MICROSOFT_AUTH_URL ?? base.authUrl).replaceAll("{tenant}", tenant);
    tokenUrl = (env.OAUTH_MICROSOFT_TOKEN_URL ?? base.tokenUrl).replaceAll("{tenant}", tenant);
  } else if (base.id === "slack") {
    // Phase 200 (D-05): the Slack air-gap lever — same override posture as
    // the google/microsoft arms (OAUTH_SLACK_* env keys, P9 parity).
    authUrl = env.OAUTH_SLACK_AUTH_URL ?? base.authUrl;
    tokenUrl = env.OAUTH_SLACK_TOKEN_URL ?? base.tokenUrl;
  }

  return { ...base, authUrl, tokenUrl };
}

/**
 * Fixed redirect URI on the env-sourced SERVER_URL (D-09). SERVER_URL is
 * ALWAYS_READONLY infra config (systemConfigService.ts) — never sourced from
 * DB settings (Pitfall 13).
 */
export function resolveRedirectUri(env = getEnv()): string {
  // Phase 270 (CONN-06, D-14): desktop launches override the redirect URI with
  // the fixed Tauri loopback (MCP_OAUTH_REDIRECT_URI); unset keeps the
  // historical SERVER_URL-derived value byte-identical for web deployments.
  const override = env.MCP_OAUTH_REDIRECT_URI;
  if (typeof override === "string" && override.length > 0) return override;
  return `${env.SERVER_URL}/api/mcp-connections/oauth/callback`;
}

/**
 * Phase 200 (BLOCKER-2): the CONNECTOR-specific redirect URI on the
 * env-sourced SERVER_URL — the ONE constant used by the connector oauth/start
 * route, the connector OAuth callback's token exchange, and the Slack App
 * registration instruction (Slack validates redirect_uri consistency between
 * the authorize and token calls). SERVER_URL is ALWAYS_READONLY infra config
 * (systemConfigService.ts) — never sourced from DB settings (Pitfall 13).
 * `resolveRedirectUri()` above stays BYTE-IDENTICAL for all MCP callers
 * (pinned by oauthProviderRegistry.test.ts + mcpOauthRoutes.test.ts).
 */
export function resolveConnectorRedirectUri(env = getEnv()): string {
  return `${env.SERVER_URL}/api/connectors/oauth/callback`;
}

/**
 * Build the provider authorize URL (D-07): client_id, response_type=code,
 * redirect_uri, REDUCED scope list joined with the def's scopeSeparator
 * (Phase 200 W5 — per-provider DATA field; " " fallback keeps google/
 * microsoft byte-identical), state, PKCE S256 challenge (ONLY when
 * usesPkce — slack's usesPkce false emits no challenge params), then the
 * def's extraAuthParams (google: access_type=offline&prompt=consent;
 * microsoft: response_mode=query).
 */
export function buildAuthorizeUrl(
  def: OAuthProviderDef,
  params: {
    clientId: string;
    redirectUri: string;
    scopes: string[];
    state: string;
    codeVerifier: string;
  },
): string {
  const challenge = crypto.createHash("sha256").update(params.codeVerifier).digest("base64url");
  const url = new URL(def.authUrl);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", params.scopes.join(def.scopeSeparator ?? " "));
  url.searchParams.set("state", params.state);
  if (def.usesPkce) {
    // PKCE S256 (Context7-verified form for both providers).
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  for (const [key, value] of Object.entries(def.extraAuthParams)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * Scope-reduce-only resolution (T-195-02): parse the space-separated
 * requested string, intersect with def.defaultScopes (unknown requested
 * scopes are DROPPED, never added), fall back to the full default list when
 * nothing requested survives. No code path can grant a scope outside
 * defaultScopes.
 */
export function resolveScopes(def: OAuthProviderDef, requested?: string): string[] {
  if (!requested || requested.trim() === "") return [...def.defaultScopes];
  const requestedList = requested
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const allowed = new Set(def.defaultScopes);
  const reduced = requestedList.filter((s) => allowed.has(s));
  return reduced.length > 0 ? reduced : [...def.defaultScopes];
}

/**
 * Phase 293 (MCP-01, D-02/D-03): structural credential bag accepted by the
 * single row→env resolver. Deliberately structural (never the Prisma model
 * type) to keep this module MCP-connection agnostic.
 */
export type McpClientCredentialBag = {
  oauthClientId?: string | null;
  oauthClientSecretEncrypted?: string | null;
};

export type McpClientCredentials = {
  clientId: string;
  clientSecret: string;
  source: "row" | "env" | null;
};

/**
 * Phase 293 (MCP-01, D-02 including the public-client carve-out): a provider
 * requires a secret unless its def declares tokenAuthMethod "none". Unknown
 * providers fail safe (true). Plan 293-02 adds tokenAuthMethod to the defs;
 * the defensive read keeps this plan compiling independently.
 */
export function requiresClientSecret(def: OAuthProviderDef | null): boolean {
  const method = (def as { tokenAuthMethod?: string } | null)?.tokenAuthMethod;
  return method !== "none";
}

/** True iff the provider's registry def requires a client secret. */
export function needsClientSecret(providerId: string): boolean {
  return requiresClientSecret(resolveProvider(providerId));
}

const EMPTY_CLIENT_CREDENTIALS: McpClientCredentials = {
  clientId: "",
  clientSecret: "",
  source: null,
};

function envKeyPrefix(providerId: string): string {
  return providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

function readEnvValue(env: unknown, key: string): string {
  if (!env || typeof env !== "object") return "";
  const value = (env as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

function hasRowClientId(connection?: McpClientCredentialBag): boolean {
  return (
    typeof connection?.oauthClientId === "string" &&
    connection.oauthClientId.trim().length > 0
  );
}

function hasRowClientSecret(connection?: McpClientCredentialBag): boolean {
  return (
    typeof connection?.oauthClientSecretEncrypted === "string" &&
    connection.oauthClientSecretEncrypted.length > 0
  );
}

/** Decrypt the { clientSecret } blob; log provider id only, never ciphertext. */
function decryptRowClientSecret(encoded: string, providerId: string): string | null {
  try {
    const parsed: unknown = JSON.parse(decrypt(encoded));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const clientSecret = (parsed as Record<string, unknown>)["clientSecret"];
      if (typeof clientSecret === "string" && clientSecret.length > 0) return clientSecret;
    }
    logger.warn("[oauth] malformed per-connection OAuth client secret blob", {
      provider: providerId,
    });
    return null;
  } catch {
    logger.warn("[oauth] failed to decrypt per-connection OAuth client secret blob", {
      provider: providerId,
    });
    return null;
  }
}

/**
 * Phase 293 (MCP-01, D-02/D-03): the single row→env resolution path.
 * - any row credential field makes the row authoritative (never mixes a row
 *   client id with an env secret; a partial secret-requiring row yields null);
 * - otherwise the env convention <UPPER_SNAKE(providerId)>_CLIENT_ID/SECRET
 *   is used;
 * - a public client (tokenAuthMethod "none", requiresSecret false) accepts a
 *   lone client id from the row or env.
 * `def` is passed so the resolver stays testable before public-client
 * providers are registered in PROVIDER_DEFAULTS (plan 293-02).
 */
export function resolveMcpClientCredentialsForDef(
  def: OAuthProviderDef | null,
  providerId: string,
  connection?: McpClientCredentialBag,
  env: unknown = getEnv(),
): McpClientCredentials {
  if (!def) return { ...EMPTY_CLIENT_CREDENTIALS };
  const requiresSecret = requiresClientSecret(def);
  const rowIdPresent = hasRowClientId(connection);
  const rowSecretPresent = hasRowClientSecret(connection);

  if (rowIdPresent || rowSecretPresent) {
    // Row authoritative: no env fallback once either row field is set.
    if (!rowIdPresent) return { ...EMPTY_CLIENT_CREDENTIALS };
    const clientId = (connection?.oauthClientId ?? "").trim();
    if (!requiresSecret) return { clientId, clientSecret: "", source: "row" };
    if (!rowSecretPresent) return { ...EMPTY_CLIENT_CREDENTIALS };
    const clientSecret = decryptRowClientSecret(
      connection?.oauthClientSecretEncrypted ?? "",
      providerId,
    );
    if (!clientSecret) return { ...EMPTY_CLIENT_CREDENTIALS };
    return { clientId, clientSecret, source: "row" };
  }

  const prefix = envKeyPrefix(providerId);
  const clientId = readEnvValue(env, `${prefix}_CLIENT_ID`).trim();
  const clientSecret = readEnvValue(env, `${prefix}_CLIENT_SECRET`);
  if (!clientId) return { ...EMPTY_CLIENT_CREDENTIALS };
  if (requiresSecret) {
    if (!clientSecret) return { ...EMPTY_CLIENT_CREDENTIALS };
    return { clientId, clientSecret, source: "env" };
  }
  return { clientId, clientSecret: "", source: "env" };
}

/**
 * Single resolver (D-03): row override wins over provider env. Values flow
 * ONLY into authorize URLs / token calls — never logged, never echoed.
 */
export function resolveMcpClientCredentials(
  providerId: string,
  connection?: McpClientCredentialBag,
  env: unknown = getEnv(),
): McpClientCredentials {
  return resolveMcpClientCredentialsForDef(
    resolveProvider(providerId, env as Env),
    providerId,
    connection,
    env,
  );
}

/** True iff the connection row alone carries a usable override. */
export function hasRowOAuthClientCredentials(
  providerId: string,
  connection?: McpClientCredentialBag,
): boolean {
  if (!hasRowClientId(connection) && !hasRowClientSecret(connection)) return false;
  const def = resolveProvider(providerId);
  if (!def) return false;
  // Row fields are present: the resolver never consults env in this arm.
  return resolveMcpClientCredentialsForDef(def, providerId, connection).source === "row";
}

/**
 * Resolve the env-carried client credentials for a provider (Phase 270 D-06
 * connectors keep calling this env-only arm). Delegates to the single
 * row→env resolver so there is one resolution path. Unknown providers return
 * empty strings.
 */
export function resolveClientCredentials(
  providerId: string,
  env: unknown = getEnv(),
): { clientId: string; clientSecret: string } {
  const resolved = resolveMcpClientCredentials(providerId, undefined, env);
  return { clientId: resolved.clientId, clientSecret: resolved.clientSecret };
}

/**
 * True iff the provider has a usable client configured — the per-connection
 * override when a connection bag is passed, otherwise the provider env
 * (D-03: the one-argument connector call stays env-only). Callers turn false
 * into a clear 400 { error } on the oauth start route.
 */
export function hasClientConfigured(
  providerId: string,
  connection?: McpClientCredentialBag,
  env: unknown = getEnv(),
): boolean {
  return resolveMcpClientCredentials(providerId, connection, env).source !== null;
}

/**
 * The single low-level token-endpoint client (D-04): POST the (possibly
 * overridden) tokenUrl with an application/x-www-form-urlencoded URLSearchParams
 * body — URLSearchParams auto-encodes the Microsoft client_secret (RESEARCH
 * Microsoft gotcha). NEVER logs the body or any response token field
 * (T-195-05: provider id + HTTP status only). Returns parsed JSON or
 * { error } on non-200/network failure.
 */
export async function fetchToken(
  def: OAuthProviderDef,
  body: Record<string, string>,
): Promise<Record<string, unknown> | { error: string; status: number }> {
  try {
    const res = await fetch(def.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
    if (!res.ok) {
      // Pitfall 9: log provider + status only — never the body (it can carry
      // error descriptions with codes, never tokens, but keep the posture).
      logger.error("[oauth] token endpoint failed", {
        provider: def.id,
        status: res.status,
      });
      // error_description text (provider status text) is safe to carry back —
      // it never contains token material; token fields are never echoed.
      let errorDescription = `token endpoint returned ${res.status}`;
      try {
        const parsed = (await res.json()) as Record<string, unknown>;
        if (typeof parsed.error_description === "string") errorDescription = parsed.error_description;
        else if (typeof parsed.error === "string") errorDescription = parsed.error;
      } catch {
        // non-JSON body — keep the generic status text
      }
      return { error: errorDescription, status: res.status };
    }
    const json = (await res.json()) as Record<string, unknown>;
    return json;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[oauth] token endpoint unreachable", { provider: def.id, error: message });
    return { error: `token endpoint unreachable: ${message}`, status: 0 };
  }
}