#!/usr/bin/env node

/**
 * Keyed-HMAC digest helper for the standalone scripts (quick 261027-k1a).
 *
 * WHY THIS FILE EXISTS — `src/services/apiKeyService.ts` computes the digest the
 * running server verifies, but it is TypeScript and `scripts/` is CommonJS, so
 * the CLI cannot import it (and requiring the compiled `dist/` would let a stale
 * build mint a digest the live service rejects). The digest is therefore
 * recomputed inline here with node:crypto.
 *
 * DRIFT GUARD — `scripts/__tests__/generateWidgetApiKey.test.ts` imports BOTH
 * this module and `hmacSha256()`/`getHmacSecret()` from the service and asserts
 * identical output for the same raw key + secret. Any change to either side
 * turns that test red; the CLI cannot silently drift from the verifier again.
 *
 * CONTRACT (mirrors apiKeyService.ts:41-67 exactly):
 *   - the HMAC key is Buffer.from(raw, "base64"), NEVER the raw base64 string
 *     (a string key produces a different digest — RESEARCH Pitfall 2);
 *   - a missing or non-32-byte secret throws the actionable
 *     `openssl rand -base64 32` message before any DB work;
 *   - `buildApiKeyFields` uses the PLAINTEXT first 8 chars as the display
 *     prefix (schema comment + createApiKey), NOT the digest-derived prefix
 *     `seedWidgetApiKey()` uses for boot-key idempotency.
 */

"use strict";

const crypto = require("node:crypto");

/**
 * Read + validate API_KEY_HMAC_SECRET. Throws a named Error when unset or when
 * the decoded value is not exactly 32 bytes — same wording as getHmacSecret()
 * so operators see one instruction, not two.
 *
 * @returns {Buffer} the 32-byte signing key
 */
function getApiKeyHmacSecret() {
  const raw = process.env.API_KEY_HMAC_SECRET;
  if (!raw) {
    throw new Error(
      "API_KEY_HMAC_SECRET is required when API keys are used. " +
        "Generate a base64 32-byte key with: openssl rand -base64 32, " +
        "set it in the root .env, and restart.",
    );
  }
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length !== 32) {
    throw new Error(
      `API_KEY_HMAC_SECRET must decode to exactly 32 bytes (got ${decoded.length}). ` +
        "Generate with: openssl rand -base64 32",
    );
  }
  return decoded;
}

/**
 * HMAC-SHA256 hex digest (64 lowercase chars) — the value stored in
 * api_keys.key_hash and recomputed by validateApiKey().
 *
 * @param {string} rawKey
 * @returns {string}
 */
function hmacSha256Hex(rawKey) {
  return crypto.createHmac("sha256", getApiKeyHmacSecret()).update(rawKey).digest("hex");
}

/**
 * Build the schema-valid create payload fields for a freshly minted raw key.
 * Validates the secret first (fail-loud before any DB call).
 *
 * @param {string} rawKey the one-time plaintext key (`sk-<uuid hex>`)
 * @returns {{ prefix: string, key_hash: string }}
 */
function buildApiKeyFields(rawKey) {
  return {
    prefix: rawKey.substring(0, 8),
    key_hash: hmacSha256Hex(rawKey),
  };
}

module.exports = {
  getApiKeyHmacSecret,
  hmacSha256Hex,
  buildApiKeyFields,
};
