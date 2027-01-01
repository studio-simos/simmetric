// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 270 (CONN-02/CONN-09, D-03/D-04/D-18) — client OAuth contract suite.
 *
 * Pins the fail-safe normalizer contract for all five OAuth states and
 * malformed rows without ever materializing secret keys, provider
 * normalization stripping unknown/secret keys, and authorize-URL validation.
 */
import { describe, expect, it } from "vitest";

import {
  normalizeAuthorizeUrl,
  normalizeMcpConnection,
  normalizeMcpOauthProviders,
} from "@/lib/mcp-normalize";
import { MCP_OAUTH_STATUSES } from "@/lib/mcp-types";

const baseRow = {
  id: "c1",
  name: "OAuth MCP",
  url: "https://mcp.example/sse",
  transportType: "sse",
  enabled: true,
  projectId: "p1",
  workspaceId: null,
  liveStatus: "connected",
  toolCount: 3,
  lastError: null,
  headers: {},
  authType: "oauth",
  hasCredential: true,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
  oauthProvider: "google",
  oauthErrorSummary: null,
  tokenExpiresAt: null,
  oauthScopes: [],
};

const SECRET_KEYS = [
  "credentialsEncrypted",
  "oauthError",
  "accessToken",
  "refreshToken",
] as const;

function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item) => collectKeys(item, out));
    return out;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out.push(key);
      collectKeys(child, out);
    }
  }
  return out;
}

function assertNoSecretKeys(normalized: unknown) {
  const keys = collectKeys(normalized);
  for (const secretKey of SECRET_KEYS) {
    expect(keys).not.toContain(secretKey);
  }
  const serialized = JSON.stringify(normalized);
  for (const secretValue of [
    "iv:tag:secret-blob",
    "raw provider error",
    "access-token-secret",
    "refresh-token-secret",
  ]) {
    expect(serialized).not.toContain(secretValue);
  }
}

describe("McpConnection OAuth contract", () => {
  it("exposes the closed five-value OAuth status enum", () => {
    expect([...MCP_OAUTH_STATUSES]).toEqual([
      "none",
      "pending",
      "authorized",
      "expiring",
      "error",
    ]);
  });

  it.each([...MCP_OAUTH_STATUSES])(
    "keeps OAuth state %s and never materializes secret keys",
    (status) => {
      const normalized = normalizeMcpConnection({
        ...baseRow,
        oauthStatus: status,
        credentialsEncrypted: "iv:tag:secret-blob",
        oauthError: "raw provider error",
        accessToken: "access-token-secret",
        refreshToken: "refresh-token-secret",
      });

      expect(normalized).not.toBeNull();
      expect(normalized?.oauthStatus).toBe(status);
      assertNoSecretKeys(normalized);
    },
  );

  it.each([
    undefined,
    null,
    "",
    "authorized ",
    "AUTHORIZED",
    "unknown",
    "connecting",
    42,
    {},
  ])("normalizes malformed/unknown status %p to none (never authorized)", (badStatus) => {
    const normalized = normalizeMcpConnection({
      ...baseRow,
      oauthStatus: badStatus,
      credentialsEncrypted: "iv:tag:secret-blob",
      oauthError: "raw provider error",
      accessToken: "access-token-secret",
      refreshToken: "refresh-token-secret",
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.oauthStatus).toBe("none");
    assertNoSecretKeys(normalized);
  });
});

describe("normalizeMcpOauthProviders contract", () => {
  it("accepts a full server payload and strips unknown/secret keys", () => {
    const result = normalizeMcpOauthProviders({
      providers: [
        {
          id: "google",
          configured: true,
          clientSecret: "google-client-secret",
          client_id: "google-client-id",
          redirect_uri: "https://evil.example/callback",
        },
        { id: "microsoft", configured: true },
        { id: "slack", configured: false },
      ],
      scopeOptions: {
        google: ["openid", "email"],
        microsoft: ["User.Read"],
        slack: ["chat:write"],
        broken: "not-an-array",
      },
      desktop: {
        redirectUriConfigured: true,
        redirectUri: "http://127.0.0.1:17421/api/mcp-connections/oauth/callback",
      },
      accessToken: "top-level-access-token",
      refreshToken: "top-level-refresh-token",
    });

    expect(result).toEqual({
      providers: [
        { id: "google", configured: true, requiresSecret: true },
        { id: "microsoft", configured: true, requiresSecret: true },
        { id: "slack", configured: false, requiresSecret: true },
      ],
      scopeOptions: {
        google: ["openid", "email"],
        microsoft: ["User.Read"],
        slack: ["chat:write"],
      },
      desktop: { redirectUriConfigured: true },
    });
    for (const provider of result.providers) {
      expect(Object.keys(provider).sort()).toEqual(["configured", "id", "requiresSecret"]);
    }
    const serialized = JSON.stringify(result);
    for (const needle of [
      "clientSecret",
      "client_id",
      "redirect_uri",
      "google-client-secret",
      "google-client-id",
      "127.0.0.1",
      "accessToken",
      "refreshToken",
    ]) {
      expect(serialized).not.toContain(needle);
    }
  });
});

describe("normalizeAuthorizeUrl contract", () => {
  it("accepts only non-empty http(s) authorize URLs", () => {
    expect(
      normalizeAuthorizeUrl({
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=x",
      }),
    ).toBe("https://accounts.google.com/o/oauth2/v2/auth?state=x");
    expect(normalizeAuthorizeUrl({ authorizeUrl: "http://localhost/cb" })).toBe(
      "http://localhost/cb",
    );
  });

  it.each([
    "",
    "   ",
    "not-a-url",
    "javascript:alert(1)",
    "data:text/html,hi",
    "ftp://example.com/callback",
    "file:///etc/passwd",
  ])("rejects %p", (value) => {
    expect(normalizeAuthorizeUrl({ authorizeUrl: value })).toBeNull();
  });

  it("rejects missing or malformed payloads", () => {
    expect(normalizeAuthorizeUrl({})).toBeNull();
    expect(normalizeAuthorizeUrl(null)).toBeNull();
    expect(normalizeAuthorizeUrl("https://example.com")).toBeNull();
  });
});
