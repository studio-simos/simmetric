// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 195 (MCPO-01): oauthTokenLifecycle unit tests — exchange/refresh
 * request shapes over a stubbed globalThis.fetch (dlpDocumentMasking pattern;
 * CI runs NETWORK_EGRESS_BLOCKED=1 so no test may touch the network), blob
 * encrypt/decrypt round-trip, and the rotation-chain re-encrypt arm (spec
 * §9-5: refresh decrypts via the LEGACY_PREVIOUS_ENCRYPTION_KEYS chain and
 * the refreshed blob is re-encrypted with the CURRENT key).
 */

import "./helpers/setupEnv";
import {
  exchangeAuthorizationCode,
  refreshAccessToken,
  encryptTokenBlob,
  decryptTokenBlob,
  revokeProviderToken,
  OAuthTokenBlob,
} from "../services/oauthTokenLifecycle";
import { resolveProvider } from "../services/oauthProviderRegistry";
import { encrypt, decrypt, resetEncryptionKeyCache } from "../services/encryptionService";
import { logger } from "../utils/logger";

const googleDef = resolveProvider("google")!;
const microsoftDef = resolveProvider("microsoft")!;
const slackDef = resolveProvider("slack")!;
const canvaDef = resolveProvider("canva")!;
const lovableDef = resolveProvider("lovable")!;
const higgsfieldDef = resolveProvider("higgsfield")!;

// fetch capture (stub pattern: dlpDocumentMasking.test.ts:38-44,95-99).
let fetchCalls: Array<{ url: string; init: RequestInit }> = [];
const originalFetch = globalThis.fetch;

/** Non-null accessor for the Nth captured call (typecheck-safe in strict TS). */
function callAt(index: number): { url: string; init: RequestInit } {
  const call = fetchCalls[index];
  if (!call) throw new Error(`expected a fetch call at index ${index}`);
  return call;
}

function stubFetch(respond: () => Response): void {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), init: init ?? {} });
    return respond();
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  fetchCalls = [];
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

function makeBlob(overrides: Partial<OAuthTokenBlob> = {}): OAuthTokenBlob {
  return {
    accessToken: "at-123",
    refreshToken: "rt-123",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    obtainedAt: new Date("2026-09-22T09:00:00Z").toISOString(),
    ...overrides,
  };
}

describe("oauthTokenLifecycle — exchangeAuthorizationCode", () => {
  it("POSTs the exchange shape (form body keys, code_verifier present) to the token URL", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({
          access_token: "google-at",
          refresh_token: "google-rt",
          token_type: "Bearer",
          expires_in: 3920,
          scope: "https://www.googleapis.com/auth/drive.readonly",
        }),
        { status: 200 },
      ),
    );
    const result = await exchangeAuthorizationCode(googleDef, {
      code: "the-code",
      clientId: "cid",
      clientSecret: "csec",
      redirectUri: "https://app.example.com/callback",
      verifier: "the-verifier",
      scopes: ["https://www.googleapis.com/auth/drive.readonly"],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.blob.accessToken).toBe("google-at");
      expect(result.blob.refreshToken).toBe("google-rt");
      expect(result.blob.obtainedAt).toBeTruthy();
    }
    expect(fetchCalls).toHaveLength(1);
    expect(callAt(0).url).toBe("https://oauth2.googleapis.com/token");
    expect(callAt(0).init.method).toBe("POST");
    const body = String(callAt(0).init.body);
    expect(body).toContain("grant_type=authorization_code");
    expect(body).toContain("code=the-code");
    expect(body).toContain("client_id=cid");
    expect(body).toContain("client_secret=csec");
    expect(body).toContain("code_verifier=the-verifier");
    expect(body).toContain("redirect_uri=");
    // Phase 293 (MCP-02, D-07): client_secret_post bytes and headers stay
    // byte-identical to the pre-change Google exchange.
    expect(body).toBe(
      new URLSearchParams({
        grant_type: "authorization_code",
        code: "the-code",
        client_id: "cid",
        client_secret: "csec",
        redirect_uri: "https://app.example.com/callback",
        code_verifier: "the-verifier",
      }).toString(),
    );
    expect(callAt(0).init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });

  it("carries scope for microsoft on the exchange (Pitfall 4) and the MS secret is URL-encoded", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ access_token: "ms-at", refresh_token: "ms-rt", scope: "offline_access" }),
        { status: 200 },
      ),
    );
    await exchangeAuthorizationCode(microsoftDef, {
      code: "the-code",
      clientId: "cid",
      clientSecret: "sec+/=",
      redirectUri: "https://app.example.com/callback",
      verifier: "the-verifier",
      scopes: microsoftDef.defaultScopes,
    });
    const body = String(callAt(0).init.body);
    expect(body).toContain("scope=offline_access");
    // URLSearchParams auto-encoding of the secret (RESEARCH Microsoft gotcha):
    expect(body).toContain("client_secret=sec%2B%2F%3D");
    // Phase 293 (D-07): sendScopeOnToken reproduces the former MS-only branch
    // with byte-identical body + post headers.
    expect(body).toBe(
      new URLSearchParams({
        grant_type: "authorization_code",
        code: "the-code",
        client_id: "cid",
        client_secret: "sec+/=",
        redirect_uri: "https://app.example.com/callback",
        code_verifier: "the-verifier",
        scope: microsoftDef.defaultScopes.join(" "),
      }).toString(),
    );
    expect(callAt(0).init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });

  it("returns a structured failure carrying error_description (no token fields) on provider 400", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ error: "invalid_grant", error_description: "Code was already redeemed." }),
        { status: 400 },
      ),
    );
    const result = await exchangeAuthorizationCode(googleDef, {
      code: "the-code",
      clientId: "cid",
      clientSecret: "csec",
      redirectUri: "https://app.example.com/callback",
      verifier: "v",
      scopes: ["x"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorDescription).toBe("Code was already redeemed.");
      expect(JSON.stringify(result)).not.toContain("access_token");
      expect(JSON.stringify(result)).not.toContain("accessToken");
    }
  });

  it("returns a structured failure on network throw (never throws)", async () => {
    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const result = await exchangeAuthorizationCode(googleDef, {
      code: "c",
      clientId: "cid",
      clientSecret: "csec",
      redirectUri: "r",
      verifier: "v",
      scopes: ["x"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errorDescription).toContain("unreachable");
  });

  it("treats a 200 response without access_token as a failure", async () => {
    stubFetch(() => new Response(JSON.stringify({ token_type: "Bearer" }), { status: 200 }));
    const result = await exchangeAuthorizationCode(googleDef, {
      code: "c",
      clientId: "cid",
      clientSecret: "csec",
      redirectUri: "r",
      verifier: "v",
      scopes: ["x"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errorDescription).toContain("missing access_token");
  });

  // ─── Phase 270 (CONN-05, D-09): Slack non-PKCE exchange ─────────────────

  it("omits code_verifier when the def does not use PKCE (Slack)", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ ok: true, access_token: "slack-at", token_type: "Bearer", scope: "chat:write" }),
        { status: 200 },
      ),
    );
    const result = await exchangeAuthorizationCode(slackDef, {
      code: "slack-code",
      clientId: "slack-cid",
      clientSecret: "slack-csec",
      redirectUri: "https://app.example.com/callback",
      verifier: "should-not-be-sent",
      scopes: ["chat:write"],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.blob.accessToken).toBe("slack-at");
      // Slack tokens do not expire and carry no refresh token.
      expect(result.blob.expires_in).toBeUndefined();
      expect(result.blob.refreshToken).toBeUndefined();
    }
    expect(callAt(0).url).toBe("https://slack.com/api/oauth.v2.access");
    const body = String(callAt(0).init.body);
    expect(body).toContain("grant_type=authorization_code");
    expect(body).toContain("code=slack-code");
    expect(body).toContain("client_id=slack-cid");
    // usesPkce false → NO code_verifier in the token body:
    expect(body).not.toContain("code_verifier");
    expect(body).not.toContain("should-not-be-sent");
    // Phase 293 (D-07): Slack connector exchange bytes/headers are unchanged
    // (client_secret_post, no scope-on-token, no Authorization header).
    expect(body).toBe(
      new URLSearchParams({
        grant_type: "authorization_code",
        code: "slack-code",
        client_id: "slack-cid",
        client_secret: "slack-csec",
        redirect_uri: "https://app.example.com/callback",
      }).toString(),
    );
    expect(callAt(0).init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });

  it("maps a Slack ok:false 200 response error text into errorDescription without leaking tokens", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ ok: false, error: "invalid_auth", access_token: "leaky-slack-at" }),
        { status: 200 },
      ),
    );
    const result = await exchangeAuthorizationCode(slackDef, {
      code: "slack-code",
      clientId: "slack-cid",
      clientSecret: "slack-csec",
      redirectUri: "https://app.example.com/callback",
      verifier: "v",
      scopes: ["chat:write"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorDescription).toBe("invalid_auth");
    }
    expect(JSON.stringify(result)).not.toContain("leaky-slack-at");
  });
});

describe("oauthTokenLifecycle — refreshAccessToken", () => {
  it("POSTs grant_type=refresh_token (+ scope for microsoft) and keeps the existing refreshToken when the provider omits one", async () => {
    stubFetch(() =>
      new Response(
        // Google refresh: refresh_token OMITTED in the response.
        JSON.stringify({ access_token: "google-at2", expires_in: 3920, scope: "https://www.googleapis.com/auth/drive.readonly" }),
        { status: 200 },
      ),
    );
    const result = await refreshAccessToken(googleDef, {
      refreshToken: "google-rt-old",
      clientId: "cid",
      clientSecret: "csec",
      scopes: ["https://www.googleapis.com/auth/drive.readonly"],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.blob.accessToken).toBe("google-at2");
      // The existing refreshToken rides forward (RESEARCH refresh example):
      expect(result.blob.refreshToken).toBe("google-rt-old");
    }
    const body = String(callAt(0).init.body);
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=google-rt-old");
    // Google does not require scope on refresh; the body omits it here:
    expect(body).not.toContain("scope=");
    expect(body).toBe(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: "cid",
        client_secret: "csec",
        refresh_token: "google-rt-old",
      }).toString(),
    );
    expect(callAt(0).init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });

  it("sends scope for microsoft on refresh (Pitfall 4)", async () => {
    stubFetch(() =>
      new Response(JSON.stringify({ access_token: "ms-at2", refresh_token: "ms-rt2", scope: "offline_access" }), { status: 200 }),
    );
    await refreshAccessToken(microsoftDef, {
      refreshToken: "ms-rt-old",
      clientId: "cid",
      clientSecret: "csec",
      scopes: microsoftDef.defaultScopes,
    });
    const body = String(callAt(0).init.body);
    expect(body).toContain("scope=");
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toBe(
      new URLSearchParams({
        grant_type: "refresh_token",
        client_id: "cid",
        client_secret: "csec",
        refresh_token: "ms-rt-old",
        scope: microsoftDef.defaultScopes.join(" "),
      }).toString(),
    );
    expect(callAt(0).init.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });

  it("returns a structured failure on provider error", async () => {
    stubFetch(() =>
      new Response(JSON.stringify({ error: "invalid_grant", error_description: "token expired" }), { status: 400 }),
    );
    const result = await refreshAccessToken(googleDef, {
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "csec",
      scopes: ["x"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorDescription).toContain("expired");
    }
  });
});

// ─── Phase 293 (MCP-02, D-07): data-driven client authentication methods ────

describe("oauthTokenLifecycle — tokenAuthMethod client authentication (D-07)", () => {
  it("client_secret_basic exchange sends a Basic Authorization header and drops client_id/client_secret from the body", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ access_token: "canva-at", refresh_token: "canva-rt", expires_in: 14400 }),
        { status: 200 },
      ),
    );
    const result = await exchangeAuthorizationCode(canvaDef, {
      code: "canva-code",
      clientId: "canva-cid",
      clientSecret: "canva-secret",
      redirectUri: "https://app.example.com/callback",
      verifier: "canva-verifier",
      scopes: ["profile:read"],
    });
    expect(result.ok).toBe(true);
    const headers = callAt(0).init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(
      `Basic ${Buffer.from("canva-cid:canva-secret").toString("base64")}`,
    );
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const body = String(callAt(0).init.body);
    expect(body).not.toContain("client_id=");
    expect(body).not.toContain("client_secret=");
    expect(body).not.toContain("canva-secret");
    expect(body).not.toContain("canva-cid");
    expect(body).not.toContain("scope=");
    expect(body).toContain("grant_type=authorization_code");
    expect(body).toContain("code=canva-code");
    expect(body).toContain("code_verifier=canva-verifier");
  });

  it("client_secret_basic refresh uses the Basic header and keeps client credentials out of the body", async () => {
    stubFetch(() =>
      new Response(JSON.stringify({ access_token: "canva-at2", expires_in: 14400 }), { status: 200 }),
    );
    const result = await refreshAccessToken(canvaDef, {
      refreshToken: "canva-rt-old",
      clientId: "canva-cid",
      clientSecret: "canva-secret",
      scopes: ["profile:read"],
    });
    expect(result.ok).toBe(true);
    const headers = callAt(0).init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(
      `Basic ${Buffer.from("canva-cid:canva-secret").toString("base64")}`,
    );
    const body = String(callAt(0).init.body);
    expect(body).not.toContain("client_id=");
    expect(body).not.toContain("client_secret=");
    expect(body).toContain("refresh_token=canva-rt-old");
    expect(body).not.toContain("scope=");
  });

  it("tokenAuthMethod none (public client) keeps client_id, omits client_secret and sends no Authorization header", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({ access_token: "lovable-at", refresh_token: "lovable-rt", expires_in: 3600 }),
        { status: 200 },
      ),
    );
    const result = await exchangeAuthorizationCode(lovableDef, {
      code: "lovable-code",
      clientId: "lovable-cid",
      clientSecret: "",
      redirectUri: "https://app.example.com/callback",
      verifier: "lovable-verifier",
      scopes: lovableDef.defaultScopes,
    });
    expect(result.ok).toBe(true);
    const headers = callAt(0).init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBeUndefined();
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const body = String(callAt(0).init.body);
    expect(body).toContain("client_id=lovable-cid");
    expect(body).not.toContain("client_secret=");
    expect(body).toContain("code_verifier=lovable-verifier");
    expect(body).not.toContain("scope=");
  });

  it("tokenAuthMethod none refresh keeps client_id with no secret and no Authorization header", async () => {
    stubFetch(() =>
      new Response(JSON.stringify({ access_token: "hgf-at2", expires_in: 3600 }), { status: 200 }),
    );
    const result = await refreshAccessToken(higgsfieldDef, {
      refreshToken: "hgf-rt-old",
      clientId: "hgf-cid",
      clientSecret: "",
      scopes: higgsfieldDef.defaultScopes,
    });
    expect(result.ok).toBe(true);
    const headers = callAt(0).init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBeUndefined();
    const body = String(callAt(0).init.body);
    expect(body).toContain("client_id=hgf-cid");
    expect(body).not.toContain("client_secret=");
    expect(body).toContain("refresh_token=hgf-rt-old");
    expect(body).not.toContain("scope=");
  });

  it("never logs client secrets, Authorization headers or response token fields (T-293-04)", async () => {
    const errorSpy = jest.spyOn(logger, "error").mockImplementation(() => logger);
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => logger);
    try {
      stubFetch(() =>
        new Response(
          JSON.stringify({
            access_token: "sentinel-access-token",
            refresh_token: "sentinel-refresh-token",
            expires_in: 3600,
          }),
          { status: 200 },
        ),
      );
      await exchangeAuthorizationCode(canvaDef, {
        code: "c",
        clientId: "cid",
        clientSecret: "sentinel-client-secret",
        redirectUri: "r",
        verifier: "v",
        scopes: canvaDef.defaultScopes,
      });
      stubFetch(() =>
        new Response(
          JSON.stringify({ error: "invalid_grant", error_description: "bad code" }),
          { status: 400 },
        ),
      );
      await exchangeAuthorizationCode(canvaDef, {
        code: "c",
        clientId: "cid",
        clientSecret: "sentinel-client-secret",
        redirectUri: "r",
        verifier: "v",
        scopes: canvaDef.defaultScopes,
      });
      const base64 = Buffer.from("cid:sentinel-client-secret").toString("base64");
      const logged = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
      expect(logged).not.toContain("sentinel-client-secret");
      expect(logged).not.toContain(base64);
      expect(logged).not.toContain("sentinel-access-token");
      expect(logged).not.toContain("sentinel-refresh-token");
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe("oauthTokenLifecycle — blob encrypt/decrypt round-trip (T-195-01)", () => {
  afterEach(() => {
    // Restore the .env.test posture for later suites.
    delete process.env.ENCRYPTION_KEY;
    delete process.env.LEGACY_PREVIOUS_ENCRYPTION_KEYS;
    resetEncryptionKeyCache();
  });

  it("encryptTokenBlob → decryptTokenBlob round-trips the blob fields exactly", () => {
    const blob = makeBlob();
    const encoded = encryptTokenBlob(blob);
    expect(encoded).not.toContain("at-123"); // ciphertext, not plaintext
    const decoded = decryptTokenBlob(encoded);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.blob).toEqual(blob);
    }
  });

  it("round-trips a blob without refreshToken (optional field)", () => {
    const blob = makeBlob({ refreshToken: undefined });
    const decoded = decryptTokenBlob(encryptTokenBlob(blob));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.blob.refreshToken).toBeUndefined();
  });

  it("round-trips expires_in when present (WR-05)", () => {
    const blob = makeBlob({ expires_in: 240 });
    const decoded = decryptTokenBlob(encryptTokenBlob(blob));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.blob.expires_in).toBe(240);
  });

  it("decrypt failure discloses only that decryption failed (never the blob)", () => {
    // Encrypt under explicit key A, then rotate to key B with a DIFFERENT key
    // in the legacy chain — the chain [B, C, scrypt-tail] contains neither A,
    // so GCM auth fails on every candidate.
    const KEY_A = Buffer.alloc(32, 0xaa).toString("base64");
    const KEY_B = Buffer.alloc(32, 0xbb).toString("base64");
    const KEY_C = Buffer.alloc(32, 0xcc).toString("base64");
    process.env.ENCRYPTION_KEY = KEY_A;
    resetEncryptionKeyCache();
    const encoded = encryptTokenBlob(makeBlob());
    process.env.ENCRYPTION_KEY = KEY_B;
    process.env.LEGACY_PREVIOUS_ENCRYPTION_KEYS = KEY_C;
    resetEncryptionKeyCache();
    const decoded = decryptTokenBlob(encoded);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.errorDescription).toBe("OAuth credential blob could not be decrypted");
    }
  });

  it("rotation arm (spec §9-5): refresh decrypts via the LEGACY chain and re-encrypts with the CURRENT key", async () => {
    // Phase 1: encrypt under key A.
    const KEY_A = Buffer.alloc(32, 0xaa).toString("base64");
    const KEY_B = Buffer.alloc(32, 0xbb).toString("base64");
    process.env.ENCRYPTION_KEY = KEY_A;
    resetEncryptionKeyCache();
    const original = {
      accessToken: "rt-old-at",
      refreshToken: "rt-old",
      scope: "s",
      obtainedAt: new Date("2026-09-22T08:00:00Z").toISOString(),
    };
    const encodedOld = encryptTokenBlob(original);
    expect(decryptTokenBlob(encodedOld)).toMatchObject({ ok: true, blob: original });

    // Phase 2: rotate to key B, old key A in the legacy chain.
    process.env.ENCRYPTION_KEY = KEY_B;
    process.env.LEGACY_PREVIOUS_ENCRYPTION_KEYS = KEY_A;
    resetEncryptionKeyCache();
    expect(decryptTokenBlob(encodedOld).ok).toBe(true); // chain decrypt works

    // Phase 3: refresh → re-encrypt with the CURRENT key (B).
    stubFetch(() =>
      new Response(JSON.stringify({ access_token: "new-at", expires_in: 3920, scope: "s" }), { status: 200 }),
    );
    const refreshed = await refreshAccessToken(googleDef, {
      refreshToken: "rt-old",
      clientId: "cid",
      clientSecret: "csec",
      scopes: ["s"],
    });
    expect(refreshed.ok).toBe(true);
    if (refreshed.ok) {
      const encodedNew = encryptTokenBlob(refreshed.blob);
      // Decrypting WITHOUT the legacy chain (only B set) must succeed — the
      // refreshed blob was re-encrypted with the current key.
      delete process.env.LEGACY_PREVIOUS_ENCRYPTION_KEYS;
      resetEncryptionKeyCache();
      const decodedNew = decryptTokenBlob(encodedNew);
      expect(decodedNew.ok).toBe(true);
      if (decodedNew.ok) expect(decodedNew.blob.refreshToken).toBe("rt-old");
    }
  });
});

describe("oauthTokenLifecycle — revokeProviderToken (D-14)", () => {
  it("skips microsoft (no revokeUrl) with ok+skipped, no fetch", async () => {
    const result = await revokeProviderToken(microsoftDef, "any-token");
    expect(result).toEqual({ ok: true, skipped: true });
    expect(fetchCalls).toHaveLength(0);
  });

  it("POSTs the google revoke endpoint with the encoded token", async () => {
    stubFetch(() => new Response("", { status: 200 }));
    const result = await revokeProviderToken(googleDef, "tok en&special");
    expect(result.ok).toBe(true);
    expect(fetchCalls).toHaveLength(1);
    expect(callAt(0).url).toBe("https://oauth2.googleapis.com/revoke?token=tok%20en%26special");
    expect(callAt(0).init.method).toBe("POST");
  });

  it("never throws on network failure (best-effort; local wipe is primary)", async () => {
    globalThis.fetch = (async () => {
      throw new Error("unreachable");
    }) as unknown as typeof fetch;
    const result = await revokeProviderToken(googleDef, "token");
    expect(result.ok).toBe(true);
  });

  it("treats a non-200 revoke as a warn (ok: true — local wipe still stands)", async () => {
    stubFetch(() => new Response("", { status: 400 }));
    const result = await revokeProviderToken(googleDef, "token");
    expect(result.ok).toBe(true);
  });
});

describe("oauthTokenLifecycle — encryptionService integration", () => {
  it("blob rides the raw encrypt/decrypt primitives (AES-256-GCM iv:tag:ct)", () => {
    const blob = makeBlob();
    const encoded = encrypt(JSON.stringify(blob));
    expect(encoded.split(":")).toHaveLength(3);
    expect(decrypt(encoded)).toBe(JSON.stringify(blob));
  });
});