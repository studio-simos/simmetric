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
export type OAuthTokenAuthMethod =
  | "client_secret_post"
  | "client_secret_basic"
  | "none";

export type OAuthProviderDef = {
  id: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  defaultScopes: string[];
  usesPkce: boolean;
  scopesAreRestricted?: boolean;
  extraAuthParams: Record<string, string>;
  /** Client-authentication strategy for the token endpoint (Phase 293 D-07):
   * - client_secret_post: client_id + client_secret in the form body (legacy
   *   Google/Microsoft/Slack bytes unchanged);
   * - client_secret_basic: Authorization Basic header, both fields removed
   *   from the form body;
   * - none: public-client PKCE flow — client_id stays in the body, no secret,
   *   no Authorization header. */
  tokenAuthMethod: OAuthTokenAuthMethod;
  /** Whether the provider requires a client secret (Phase 293 D-02/D-07):
   * false exactly when tokenAuthMethod is "none" (public-client carve-out). */
  requiresSecret: boolean;
  /** Send the resolved scope list on the token exchange/refresh body (Phase
   * 293 D-07 — Microsoft's v2 platform requires it; data flag replacing the
   * former `def.id === "microsoft"` flow branch). */
  sendScopeOnToken?: boolean;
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
    // Phase 293 (MCP-02, D-08): Google Workspace family — the existing Drive
    // + Gmail read-only scopes plus Docs, Sheets, Slides and Calendar
    // read-only (exact URIs verified against developers.google.com/workspace
    // 2027-01-01). resolveScopes stays reduce-only, so this is the maximum
    // grantable set and the admin can only reduce it.
    defaultScopes: [
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/documents.readonly",
      "https://www.googleapis.com/auth/spreadsheets.readonly",
      "https://www.googleapis.com/auth/presentations.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
    ],
    usesPkce: true,
    scopesAreRestricted: true,
    extraAuthParams: { access_type: "offline", prompt: "consent" },
    tokenAuthMethod: "client_secret_post",
    requiresSecret: true,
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
    tokenAuthMethod: "client_secret_post",
    requiresSecret: true,
    // Phase 293 (MCP-02, D-07): the MS v2 platform requires scope on token
    // exchange/refresh — expressed as data instead of a provider-id branch.
    sendScopeOnToken: true,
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
    tokenAuthMethod: "client_secret_post",
    requiresSecret: true,
  },
  // Phase 293 (MCP-02, D-08): the Slack MCP server is a DISTINCT provider id —
  // the connector `slack` def above stays byte-identical. Endpoints,
  // client_secret_post, PKCE S256 and the user-token scope list were verified
  // against https://mcp.slack.com/.well-known/oauth-authorization-server and
  // https://docs.slack.dev/ai/slack-mcp-server.md (2027-01-01). Slack user
  // tokens do not expire unless token rotation is enabled, so non-refreshable
  // and non-expiring match the connector posture.
  slack_mcp: {
    id: "slack_mcp",
    authUrl: "https://slack.com/oauth/v2_user/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.user.access",
    defaultScopes: [
      "search:read.public",
      "search:read.private",
      "search:read.mpim",
      "search:read.im",
      "search:read.files",
      "files:read",
      "emoji:read",
      "search:read.users",
      "chat:write",
      "channels:history",
      "groups:history",
      "mpim:history",
      "im:history",
      "channels:write",
      "groups:write",
      "im:write",
      "mpim:write",
      "reactions:write",
      "reactions:read",
      "pins:write",
      "pins:read",
      "canvases:read",
      "canvases:write",
      "users:read",
      "users:read.email",
      "channels:read",
      "groups:read",
      "mpim:read",
      "im:read",
      "lists:read",
      "lists:write",
      "todos:read",
      "todos:write",
      "files:write",
    ],
    usesPkce: true,
    extraAuthParams: {},
    scopeSeparator: ",",
    refreshable: false,
    tokensExpire: false,
    tokenAuthMethod: "client_secret_post",
    requiresSecret: true,
  },
  // Phase 293 (MCP-02, D-08): Dropbox auth-code provider — endpoints,
  // scopes and accepted client-auth methods verified against
  // https://www.dropbox.com/.well-known/oauth-authorization-server (2027-01-01);
  // token_access_type=offline is the documented authorize parameter required
  // for a refresh token (developers.dropbox.com/oauth-guide). Provider-side
  // revoke stays local-only (its revoke endpoint takes a Bearer header, not
  // the registry's ?token= shape).
  dropbox: {
    id: "dropbox",
    authUrl: "https://www.dropbox.com/oauth2/authorize",
    tokenUrl: "https://api.dropboxapi.com/oauth2/token",
    defaultScopes: [
      "files.content.read",
      "files.metadata.read",
      "account_info.read",
    ],
    usesPkce: true,
    extraAuthParams: { token_access_type: "offline" },
    refreshable: true,
    tokensExpire: true,
    tokenAuthMethod: "client_secret_post",
    requiresSecret: true,
  },
  // Phase 293 (MCP-02, D-08): Canva auth-code provider — authorize endpoint
  // from https://www.canva.com/.well-known/oauth-authorization-server (2027-01-01),
  // token endpoint from the official authentication reference
  // (https://www.canva.dev/docs/apps/rest-apis/reference/authentication/generate-access-token/),
  // Basic auth recommended, PKCE S256 required, scopes from the Canva MCP
  // protected-resource metadata (connect/v1/mcp).
  canva: {
    id: "canva",
    authUrl: "https://www.canva.com/api/oauth/authorize",
    tokenUrl: "https://api.canva.com/rest/v1/oauth/token",
    defaultScopes: [
      "profile:read",
      "design:meta:read",
      "design:content:read",
      "design:content:write",
      "folder:read",
      "folder:write",
      "brandtemplate:meta:read",
      "brandtemplate:content:read",
      "brandtemplate:content:write",
      "comment:read",
      "comment:write",
      "asset:read",
      "asset:write",
      "brandkit:read",
      "help:answers:read",
      "help:answers:write",
    ],
    usesPkce: true,
    extraAuthParams: {},
    refreshable: true,
    tokensExpire: true,
    tokenAuthMethod: "client_secret_basic",
    requiresSecret: true,
  },
  // Phase 293 (MCP-02, D-08): Zoom auth-code provider — endpoints and
  // client_secret_basic/PKCE verified against
  // https://zoom.us/.well-known/oauth-authorization-server, revoke endpoint
  // and ?token= shape from developers.zoom.us/docs/integrations/oauth, scopes
  // from the official Zoom MCP server documentation (2027-01-01).
  zoom: {
    id: "zoom",
    authUrl: "https://zoom.us/oauth/authorize",
    tokenUrl: "https://zoom.us/oauth/token",
    revokeUrl: "https://zoom.us/oauth/revoke",
    defaultScopes: [
      "agentic_search:read:ask",
      "agentic_search:read:search",
      "cloud_recording:read:content",
      "cloud_recording:read:list_user_recordings",
      "docs:delete:collaborator",
      "docs:read:export",
      "docs:read:list_file_collaborators",
      "docs:update:collaborator",
      "docs:write:collaborator",
      "docs:write:import",
      "hub:read:content",
      "hub:write:content",
      "meeting:delete:meeting",
      "meeting:read:assets",
      "meeting:read:search",
      "meeting:update:in_meeting_controls",
      "meeting:update:meeting",
      "meeting:write:meeting",
      "my_notes:read:content",
      "workflow:read:definition",
      "workflow:read:list_definitions",
      "workflow:write:definition",
    ],
    usesPkce: true,
    extraAuthParams: {},
    refreshable: true,
    tokensExpire: true,
    tokenAuthMethod: "client_secret_basic",
    requiresSecret: true,
  },
  // Phase 293 (MCP-02, D-08): Higgsfield auth-code provider — endpoints,
  // PKCE S256, scopes and the public-client `none` token auth method
  // (client_id_metadata_document_supported, no secret) verified against
  // https://mcp.higgsfield.ai/.well-known/oauth-authorization-server (2027-01-01).
  higgsfield: {
    id: "higgsfield",
    authUrl: "https://mcp.higgsfield.ai/oauth2/authorize",
    tokenUrl: "https://mcp.higgsfield.ai/oauth2/token",
    defaultScopes: ["openid", "email", "offline_access"],
    usesPkce: true,
    extraAuthParams: {},
    refreshable: true,
    tokensExpire: true,
    tokenAuthMethod: "none",
    requiresSecret: false,
  },
  // Phase 293 (MCP-02, D-08): Lovable auth-code provider — issuer endpoints,
  // PKCE S256, `none` token auth method (client_id_metadata_document_supported)
  // and scopes verified against https://lovable.dev/.well-known/oauth-authorization-server/oauth,
  // https://mcp.lovable.dev/.well-known/oauth-protected-resource and
  // https://docs.lovable.dev/integrations/lovable-mcp-server.md (2027-01-01).
  // Provider-side revoke is local-only (RFC 7009 endpoint, not the ?token= shape).
  lovable: {
    id: "lovable",
    authUrl: "https://lovable.dev/oauth/authorize",
    tokenUrl: "https://lovable.dev/oauth/token",
    defaultScopes: [
      "offline",
      "projects:read",
      "projects:write",
      "workspaces:read",
      "workspaces:write",
      "lovable:mcp",
    ],
    usesPkce: true,
    extraAuthParams: {},
    refreshable: true,
    tokensExpire: true,
    tokenAuthMethod: "none",
    requiresSecret: false,
  },
};

/** Phase 293 (MCP-02, D-09): the provider roster derives from the registry in
 * insertion order — never a hardcoded route array. */
export function listProviderIds(): string[] {
  return Object.keys(PROVIDER_DEFAULTS);
}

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
  // WR-03: own-property lookup only — inherited Object.prototype keys
  // ("constructor", "toString", "__proto__") must resolve to null, not a
  // malformed non-null def.
  const base = Object.prototype.hasOwnProperty.call(PROVIDER_DEFAULTS, providerId)
    ? PROVIDER_DEFAULTS[providerId]
    : undefined;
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
  // Audit fix: honor the deployment base path (root deployments keep the
  // historical root URL) — mirrors the MCP OAuth callback redirect helper.
  const raw = (env.APP_BASE_PATH ?? "").trim().replace(/\/+$/, "");
  const basePath =
    raw === "" || (!raw.startsWith("//") && /^\/[A-Za-z0-9._~\-/]+$/.test(raw))
      ? raw
      : "";
  return `${env.SERVER_URL}${basePath}/api/connectors/oauth/callback`;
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
 * Phase 293 (MCP-01/MCP-02, D-02 including the public-client carve-out, D-07):
 * the provider def's declared `requiresSecret` is the single source of truth
 * (kept in lockstep with tokenAuthMethod by the registry invariants); unknown
 * providers fail safe (true).
 */
export function requiresClientSecret(def: OAuthProviderDef | null): boolean {
  return def?.requiresSecret !== false;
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
 * Build the token-endpoint request from `def.tokenAuthMethod` (Phase 293
 * MCP-02, D-07) — the ONLY place client authentication is shaped:
 * - client_secret_post → body unchanged, Content-Type only (byte-identical to
 *   the legacy Google/Microsoft/Slack requests);
 * - client_secret_basic → Authorization Basic header (only when both values
 *   are non-empty) and client_id/client_secret removed from the body;
 * - none → client_id kept, client_secret removed, no Authorization header.
 * The Authorization header is never logged.
 */
function buildTokenRequest(
  def: OAuthProviderDef,
  body: Record<string, string>,
): { headers: Record<string, string>; body: Record<string, string> } {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const params: Record<string, string> = { ...body };
  if (def.tokenAuthMethod === "client_secret_basic") {
    const clientId = params.client_id ?? "";
    const clientSecret = params.client_secret ?? "";
    delete params.client_id;
    delete params.client_secret;
    if (clientId.length > 0 && clientSecret.length > 0) {
      headers["Authorization"] = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
    }
  } else if (def.tokenAuthMethod === "none") {
    delete params.client_secret;
  }
  return { headers, body: params };
}

/**
 * The single low-level token-endpoint client (D-04): POST the (possibly
 * overridden) tokenUrl with an application/x-www-form-urlencoded URLSearchParams
 * body — URLSearchParams auto-encodes the Microsoft client_secret (RESEARCH
 * Microsoft gotcha). Client authentication comes from `def.tokenAuthMethod`
 * (Phase 293). NEVER logs the body, headers or any response token field
 * (T-195-05: provider id + HTTP status only). Returns parsed JSON or
 * { error } on non-200/network failure.
 */
export async function fetchToken(
  def: OAuthProviderDef,
  body: Record<string, string>,
): Promise<Record<string, unknown> | { error: string; status: number }> {
  try {
    const { headers, body: requestBody } = buildTokenRequest(def, body);
    const res = await fetch(def.tokenUrl, {
      method: "POST",
      headers,
      body: new URLSearchParams(requestBody),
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