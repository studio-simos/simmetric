// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeAuthorizeUrl,
  normalizeMcpConnection,
  normalizeMcpConnectionList,
  normalizeMcpConnectionListDetailed,
  normalizeMcpOauthProviders,
  normalizeMcpTestResult,
} from "@/lib/mcp-normalize";

const row = {
  id: "c1",
  name: "Documenti",
  url: "https://mcp.example/sse",
  transportType: "sse",
  enabled: true,
  projectId: "p1",
  workspaceId: null,
  liveStatus: "connected",
  toolCount: 7,
  lastError: null,
  headers: { Authorization: "Bearer x" },
  authType: "static",
  hasCredential: true,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
};

describe("normalizeMcpConnection", () => {
  it("legge una connessione con stato e strumenti", () => {
    expect(normalizeMcpConnection(row)).toEqual({
      id: "c1",
      name: "Documenti",
      url: "https://mcp.example/sse",
      transportType: "sse",
      enabled: true,
      projectId: "p1",
      workspaceId: null,
      liveStatus: "connected",
      toolCount: 7,
      lastError: null,
      lastErrorCode: null,
      lastErrorAt: null,
      headers: { Authorization: "Bearer x" },
      authType: "static",
      hasCredential: true,
      authHeaderName: "Authorization",
      authValuePrefix: "Bearer ",
      oauthProvider: null,
      oauthStatus: "none",
      oauthErrorSummary: null,
      tokenExpiresAt: null,
      oauthScopes: [],
      oauthClientId: null,
      clientConfigured: false,
      hasOAuthClientSecret: false,
      updatedAt: null,
    });
  });

  // Phase 270 (CONN-02, D-03): full OAuth projection without secret material.
  it("legge la proiezione OAuth completa senza segreti", () => {
    const normalized = normalizeMcpConnection({
      ...row,
      authType: "oauth",
      oauthProvider: "google",
      oauthStatus: "authorized",
      oauthErrorSummary: "  provider said no  ",
      tokenExpiresAt: "2026-12-15T12:00:00.000Z",
      oauthScopes: "drive.readonly gmail.readonly",
      updatedAt: "2026-12-15T11:00:00.000Z",
      credentialsEncrypted: "iv:tag:secret-blob",
      oauthError: "raw provider error",
      accessToken: "access-token-secret",
      refreshToken: "refresh-token-secret",
    });

    expect(normalized).toEqual({
      ...normalizeMcpConnection({ ...row, authType: "oauth", oauthProvider: "google" }),
      oauthStatus: "authorized",
      oauthErrorSummary: "provider said no",
      tokenExpiresAt: "2026-12-15T12:00:00.000Z",
      oauthScopes: ["drive.readonly", "gmail.readonly"],
      updatedAt: "2026-12-15T11:00:00.000Z",
    });
    const serialized = JSON.stringify(normalized);
    expect(serialized).not.toContain("credentialsEncrypted");
    expect(serialized).not.toContain("oauthError\"");
    expect(serialized).not.toContain("accessToken");
    expect(serialized).not.toContain("refreshToken");
    expect(normalized && "credentialsEncrypted" in normalized).toBe(false);
    expect(normalized && "oauthError" in normalized).toBe(false);
    expect(normalized && "accessToken" in normalized).toBe(false);
    expect(normalized && "refreshToken" in normalized).toBe(false);
  });

  it("normalizza oauthScopes da array, stringa separata da spazi e degrada i malformati a []", () => {
    expect(normalizeMcpConnection({ ...row, oauthScopes: ["a", " b ", "", 3] })?.oauthScopes).toEqual([
      "a",
      "b",
    ]);
    expect(normalizeMcpConnection({ ...row, oauthScopes: "a  b\tc" })?.oauthScopes).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(normalizeMcpConnection({ ...row, oauthScopes: null })?.oauthScopes).toEqual([]);
    expect(normalizeMcpConnection({ ...row, oauthScopes: 42 })?.oauthScopes).toEqual([]);
    expect(normalizeMcpConnection({ ...row, oauthScopes: { a: "b" } })?.oauthScopes).toEqual([]);
  });

  it("degrada fail-safe stato sconosciuto, timestamp invalidi e riepilogo errore", () => {
    expect(normalizeMcpConnection({ ...row, oauthStatus: "boh" })?.oauthStatus).toBe("none");
    expect(normalizeMcpConnection({ ...row, oauthStatus: "connecting" })?.oauthStatus).toBe("none");
    expect(normalizeMcpConnection({ ...row, oauthStatus: "expiring" })?.oauthStatus).toBe("expiring");
    expect(normalizeMcpConnection({ ...row, tokenExpiresAt: "not-a-date" })?.tokenExpiresAt).toBeNull();
    expect(normalizeMcpConnection({ ...row, tokenExpiresAt: 42 })?.tokenExpiresAt).toBeNull();
    expect(normalizeMcpConnection({ ...row, updatedAt: "nope" })?.updatedAt).toBeNull();
    expect(normalizeMcpConnection({ ...row, oauthErrorSummary: "   " })?.oauthErrorSummary).toBeNull();
    expect(normalizeMcpConnection({ ...row, oauthErrorSummary: 7 })?.oauthErrorSummary).toBeNull();
    expect(normalizeMcpConnection({ ...row, oauthProvider: "  " })?.oauthProvider).toBeNull();
  });

  // quick 261117-stu: the credential shape is non-secret and defaults cleanly.
  it("legge hasCredential e la forma non segreta, con i default", () => {
    const configured = normalizeMcpConnection({
      ...row,
      hasCredential: true,
      authHeaderName: "X-Api-Key",
      authValuePrefix: "",
    });
    expect(configured?.hasCredential).toBe(true);
    expect(configured?.authHeaderName).toBe("X-Api-Key");
    expect(configured?.authValuePrefix).toBe("");

    const bare = normalizeMcpConnection({ id: "c2", name: "N", url: "https://x" });
    expect(bare?.hasCredential).toBe(false);
    expect(bare?.authHeaderName).toBe("Authorization");
    expect(bare?.authValuePrefix).toBe("Bearer ");
  });

  it("scarta le connessioni senza id o senza nome", () => {
    expect(normalizeMcpConnection({ ...row, id: "" })).toBeNull();
    expect(normalizeMcpConnection({ ...row, name: "  " })).toBeNull();
    expect(normalizeMcpConnectionList([row, { url: "x" }, null])).toHaveLength(1);
  });

  it("tratta uno stato sconosciuto come disconnesso", () => {
    expect(normalizeMcpConnection({ ...row, liveStatus: "boh" })?.liveStatus).toBe("disconnected");
  });

  it("tratta header malformati come vuoti, senza scartare la riga", () => {
    const broken = normalizeMcpConnection({ ...row, headers: "non un dizionario" });
    expect(broken).not.toBeNull();
    expect(broken?.headers).toEqual({});
    expect(normalizeMcpConnection({ ...row, headers: { a: 1 } })?.headers).toEqual({});
  });

  it("distingue una lista illeggibile da una vuota", () => {
    expect(normalizeMcpConnectionListDetailed({})).toBeNull();
    expect(normalizeMcpConnectionListDetailed("nope")).toBeNull();
    expect(normalizeMcpConnectionListDetailed([])).toEqual({ connections: [], skipped: 0 });
  });

  it("conta le righe che non è riuscita a leggere", () => {
    expect(normalizeMcpConnectionListDetailed([row, { url: "x" }, null])).toEqual({
      connections: [normalizeMcpConnection(row)],
      skipped: 2,
    });
  });

  it("legge l'esito di una prova", () => {
    expect(normalizeMcpTestResult({ success: true, toolCount: 3 })).toEqual({
      success: true,
      toolCount: 3,
      error: null,
      code: null,
    });
    expect(normalizeMcpTestResult({ success: false, error: "boom" })).toEqual({
      success: false,
      toolCount: null,
      error: "boom",
      code: null,
    });
  });

  // Phase 290 (DIAG-02, D-10): closed-enum error classification + timestamp.
  it("accetta lastErrorCode solo dall'enum chiuso e lastErrorAt solo se parsabile", () => {
    expect(
      normalizeMcpConnection({
        ...row,
        lastErrorCode: "dns",
        lastErrorAt: "2026-12-15T12:00:00.000Z",
      }),
    ).toMatchObject({
      lastErrorCode: "dns",
      lastErrorAt: "2026-12-15T12:00:00.000Z",
    });
    expect(
      normalizeMcpConnection({
        ...row,
        lastErrorCode: "connect_refused",
      })?.lastErrorCode,
    ).toBe("connect_refused");
    expect(
      normalizeMcpConnection({ ...row, lastErrorCode: "http_5xx" })?.lastErrorCode,
    ).toBe("http_5xx");
    expect(
      normalizeMcpConnection({ ...row, lastErrorCode: "oauth_refresh_failed" })?.lastErrorCode,
    ).toBe("oauth_refresh_failed");
    expect(normalizeMcpConnection({ ...row, lastErrorCode: "not-a-code" })?.lastErrorCode).toBeNull();
    expect(normalizeMcpConnection({ ...row, lastErrorCode: 42 })?.lastErrorCode).toBeNull();
    expect(normalizeMcpConnection({ ...row, lastErrorCode: "" })?.lastErrorCode).toBeNull();
    expect(
      normalizeMcpConnection({ ...row, lastErrorAt: "not-a-date" })?.lastErrorAt,
    ).toBeNull();
    expect(normalizeMcpConnection({ ...row, lastErrorAt: 42 })?.lastErrorAt).toBeNull();
    expect(normalizeMcpConnection({ ...row, lastErrorAt: "  " })?.lastErrorAt).toBeNull();
  });

  it("valida il code dell'esito prova con lo stesso enum chiuso", () => {
    expect(normalizeMcpTestResult({ success: false, code: "timeout" }).code).toBe("timeout");
    expect(normalizeMcpTestResult({ success: true, code: "empty_tools" }).code).toBe("empty_tools");
    expect(normalizeMcpTestResult({ success: false, code: "unknown" }).code).toBe("unknown");
    expect(normalizeMcpTestResult({ success: false, code: "bogus-code" }).code).toBeNull();
    expect(normalizeMcpTestResult({ success: false, code: 99 }).code).toBeNull();
    expect(normalizeMcpTestResult(null)).toEqual({
      success: false,
      toolCount: null,
      error: null,
      code: null,
    });
  });

  it("non copia chiavi ignote né segreti con i nuovi campi errore", () => {
    const normalized = normalizeMcpConnection({
      ...row,
      lastErrorCode: "timeout",
      lastErrorAt: "2026-12-15T12:00:00.000Z",
      hintKey: "settings.mcp.errorHint.timeout",
      rawError: "SECRET-RAW-ERROR",
    });
    expect(normalized).not.toBeNull();
    expect(JSON.stringify(normalized)).not.toContain("SECRET-RAW-ERROR");
    expect(normalized && "hintKey" in normalized).toBe(false);
    expect(normalized && "rawError" in normalized).toBe(false);
  });

  // Phase 293 (MCP-01, D-05): non-secret per-connection credential projection.
  it("legge oauthClientId trimato e i booleani solo su true letterale", () => {
    const configured = normalizeMcpConnection({
      ...row,
      authType: "oauth",
      oauthClientId: "  client-abc  ",
      clientConfigured: true,
      hasOAuthClientSecret: true,
    });
    expect(configured?.oauthClientId).toBe("client-abc");
    expect(configured?.clientConfigured).toBe(true);
    expect(configured?.hasOAuthClientSecret).toBe(true);

    const empty = normalizeMcpConnection({
      ...row,
      oauthClientId: "   ",
      clientConfigured: "yes",
      hasOAuthClientSecret: 1,
    });
    expect(empty?.oauthClientId).toBeNull();
    expect(empty?.clientConfigured).toBe(false);
    expect(empty?.hasOAuthClientSecret).toBe(false);
    expect(normalizeMcpConnection({ ...row, oauthClientId: 42 })?.oauthClientId).toBeNull();
  });

  it("non copia mai il segreto client né il blob cifrato", () => {
    const normalized = normalizeMcpConnection({
      ...row,
      authType: "oauth",
      oauthClientId: "client-abc",
      clientConfigured: true,
      hasOAuthClientSecret: true,
      oauthClientSecret: "SENTINEL-CLIENT-SECRET",
      oauthClientSecretEncrypted: "iv:tag:client-secret-blob",
      unknownKey: "ignored",
    });
    expect(normalized).not.toBeNull();
    const serialized = JSON.stringify(normalized);
    expect(serialized).not.toContain("SENTINEL-CLIENT-SECRET");
    expect(serialized).not.toContain("client-secret-blob");
    expect(serialized).not.toContain("oauthClientSecret");
    expect(serialized).not.toContain("oauthClientSecretEncrypted");
    expect(normalized && "oauthClientSecret" in normalized).toBe(false);
    expect(normalized && "oauthClientSecretEncrypted" in normalized).toBe(false);
    expect(normalized && "unknownKey" in normalized).toBe(false);
  });
});

describe("normalizeMcpOauthProviders", () => {
  it("normalizza providers, scopeOptions e desktop scartando chiavi ignote", () => {
    const result = normalizeMcpOauthProviders({
      providers: [
        { id: "google", configured: true, clientId: "secret-client" },
        { id: "microsoft", configured: false },
        { id: "", configured: true },
        "bad",
      ],
      scopeOptions: {
        google: ["scope.one", "scope.two"],
        microsoft: ["scope.three"],
        broken: "not-an-array",
        mixed: ["ok", 3],
        emptyStrings: ["", "  "],
      },
      desktop: { redirectUriConfigured: true, redirectUri: "http://127.0.0.1:17421/callback" },
      secrets: "top-level-secret",
    });

    expect(result).toEqual({
      providers: [
        { id: "google", configured: true, requiresSecret: true },
        { id: "microsoft", configured: false, requiresSecret: true },
      ],
      scopeOptions: {
        google: ["scope.one", "scope.two"],
        microsoft: ["scope.three"],
        emptyStrings: [],
      },
      desktop: { redirectUriConfigured: true },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("secret-client");
    expect(serialized).not.toContain("top-level-secret");
    expect(serialized).not.toContain("redirectUri\"");
  });

  it("gestisce payload mancanti o malformati con default fail-safe", () => {
    expect(normalizeMcpOauthProviders(null)).toEqual({ providers: [], scopeOptions: {} });
    expect(normalizeMcpOauthProviders({})).toEqual({ providers: [], scopeOptions: {} });
    expect(normalizeMcpOauthProviders({ desktop: {} })).toEqual({
      providers: [],
      scopeOptions: {},
      desktop: { redirectUriConfigured: false },
    });
    expect(normalizeMcpOauthProviders({ desktop: "bad" })).toEqual({ providers: [], scopeOptions: {} });
    expect(
      normalizeMcpOauthProviders({ desktop: { redirectUriConfigured: "yes" } }).desktop,
    ).toEqual({ redirectUriConfigured: false });
  });

  // Phase 293 (MCP-02, D-09): requiresSecret passes through when boolean and
  // defaults to true (fail-safe) when missing or non-boolean.
  it("copia requiresSecret solo quando booleano e default a true", () => {
    const result = normalizeMcpOauthProviders({
      providers: [
        { id: "google", configured: true, requiresSecret: true },
        { id: "slack_mcp", configured: false, requiresSecret: false },
        { id: "dropbox", configured: true },
        { id: "zoom", configured: true, requiresSecret: "false" },
        { id: "canva", configured: true, requiresSecret: 0 },
      ],
      scopeOptions: {},
    });
    expect(result.providers).toEqual([
      { id: "google", configured: true, requiresSecret: true },
      { id: "slack_mcp", configured: false, requiresSecret: false },
      { id: "dropbox", configured: true, requiresSecret: true },
      { id: "zoom", configured: true, requiresSecret: true },
      { id: "canva", configured: true, requiresSecret: true },
    ]);
  });
});

describe("normalizeAuthorizeUrl", () => {
  it("accetta solo URL http/https non vuoti", () => {
    expect(
      normalizeAuthorizeUrl({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=x" }),
    ).toBe("https://accounts.google.com/o/oauth2/v2/auth?state=x");
    expect(normalizeAuthorizeUrl({ authorizeUrl: "  http://localhost/cb  " })).toBe(
      "http://localhost/cb",
    );
    expect(normalizeAuthorizeUrl({ authorizeUrl: "javascript:alert(1)" })).toBeNull();
    expect(normalizeAuthorizeUrl({ authorizeUrl: "ftp://example.com/x" })).toBeNull();
    expect(normalizeAuthorizeUrl({ authorizeUrl: "not-a-url" })).toBeNull();
    expect(normalizeAuthorizeUrl({ authorizeUrl: "" })).toBeNull();
    expect(normalizeAuthorizeUrl({})).toBeNull();
    expect(normalizeAuthorizeUrl(null)).toBeNull();
  });
});
