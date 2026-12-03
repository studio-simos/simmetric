#!/usr/bin/env node

/**
 * Mint a GENERAL USER-SCOPED API key (HMAC-SHA256) — quick 261027-k1a.
 *
 * This is NOT the widget runtime key. The widget authenticates with
 * `WIDGET_API_KEY` (root .env), whose `api_keys` row is registered at server
 * boot by `seedWidgetApiKey()`. Both paths write the same kind of row (an
 * HMAC-SHA256 `key_hash`), but they serve different purposes — this CLI exists
 * for operator-minted, user-scoped keys, and it does not replace the seeder.
 *
 * Usage (run from packages/server/):
 *   node scripts/generate-widget-apikey.js                    # interactive
 *   node scripts/generate-widget-apikey.js --name "My Key"    # with name
 *   node scripts/generate-widget-apikey.js --list             # list existing keys
 *   node scripts/generate-widget-apikey.js --revoke <keyId>   # revoke a key
 *   node scripts/generate-widget-apikey.js --expires 30       # expires in 30 days
 *
 * Requirements:
 *   - DATABASE_URL in the root .env (Prisma 7 driver adapter — see lib/prismaClient.js)
 *   - an admin/superuser user (the key is owned by that user)
 *   - API_KEY_HMAC_SECRET in the root .env — a base64 32-byte secret
 *     (`openssl rand -base64 32`). Missing/wrong-sized → the create path exits
 *     non-zero BEFORE any DB call; no placeholder digest is ever written.
 *
 * The digest is computed by lib/apiKeyDigest.js and parity-tested against
 * `hmacSha256()` in src/services/apiKeyService.ts (the running verifier).
 */

"use strict";

const { v4: uuidv4 } = require("uuid");
const path = require("path");

// Load the repo-root .env (marker-walk via ../../..; cwd-adjacent fallback).
require("dotenv").config({ path: path.resolve(__dirname, "../../../.env") });

const { buildApiKeyFields } = require("./lib/apiKeyDigest");
const { createScriptPrismaClient } = require("./lib/prismaClient");

/**
 * @param {string[]} [argv] defaults to process.argv.slice(2) — injectable for tests
 */
function parseArgs(argv = process.argv.slice(2)) {
  const opts = { name: "", list: false, revoke: "", expiresDays: 0 };

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--name" && argv[i + 1]) opts.name = argv[++i];
    if (argv[i] === "--list") opts.list = true;
    if (argv[i] === "--revoke" && argv[i + 1]) opts.revoke = argv[++i];
    if (argv[i] === "--expires" && argv[i + 1]) opts.expiresDays = parseInt(argv[++i], 10);
  }

  return opts;
}

/**
 * Find the admin/superuser who will own the key.
 * Throws (never exits) so the function is unit-testable; main maps it to a
 * non-zero exit code.
 *
 * @param {any} prisma
 */
async function findAdminUser(prisma) {
  const admin = await prisma.user.findFirst({
    where: {
      roles: {
        some: {
          role: {
            name: { in: ["admin", "superuser"] },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, username: true, email: true },
  });

  if (!admin) {
    throw new Error(
      "No admin user found. Create an admin user first via the setup wizard.",
    );
  }

  return admin;
}

/**
 * Mint a key: schema-valid `prefix` + `key_hash`, no `hashedKey`.
 *
 * The digest (and therefore the secret validation) runs BEFORE findAdminUser:
 * a missing/wrong-sized API_KEY_HMAC_SECRET must fail without touching the DB.
 *
 * @param {any} prisma
 * @param {string} [name]
 * @param {number} [expiresDays]
 * @returns {Promise<{ apiKey: any, rawKey: string }>}
 */
async function generateKey(prisma, name, expiresDays) {
  // Generate the key: sk-<32-hex-chars>
  const rawKey = `sk-${uuidv4().replace(/-/g, "")}`;
  const { prefix, key_hash } = buildApiKeyFields(rawKey);

  const admin = await findAdminUser(prisma);
  const keyName = name || `api-key-${Date.now()}`;

  const expiresAt =
    expiresDays > 0 ? new Date(Date.now() + expiresDays * 24 * 60 * 60 * 1000) : null;

  const apiKey = await prisma.apiKey.create({
    data: {
      name: keyName,
      prefix,
      key_hash,
      createdBy: admin.id,
      expiresAt,
    },
  });

  console.log("\n=== API Key Generated ===\n");
  console.log(`  ID:          ${apiKey.id}`);
  console.log(`  Name:        ${keyName}`);
  console.log(`  Created by:  ${admin.username} (${admin.email})`);
  console.log(`  Expires:     ${expiresAt ? expiresAt.toISOString() : "Never"}`);
  console.log(`  Created at:  ${apiKey.createdAt.toISOString()}`);
  console.log("\n  API Key (save this now — it won't be shown again):");
  console.log(`  ${rawKey}`);
  console.log("\n  Scope: general user-scoped API key (HMAC-SHA256).");
  console.log("  This is NOT the widget runtime key — that one is WIDGET_API_KEY,");
  console.log("  seeded at boot by seedWidgetApiKey().");
  console.log("\n=== Usage ===");
  console.log("  Header:  X-Api-Key: <your-key>");
  console.log(
    "  Example: curl -H 'X-Api-Key: <your-key>' http://localhost:3000/api/internal/widget/<widget-id>/config",
  );
  console.log("");

  return { apiKey, rawKey };
}

/**
 * @param {any} prisma
 */
async function listKeys(prisma) {
  const admin = await findAdminUser(prisma);
  // Digest columns are deliberately NOT selected: listing must never expose
  // key material (the digest is the lookup key — treat it as a credential).
  const keys = await prisma.apiKey.findMany({
    where: { createdBy: admin.id },
    select: {
      id: true,
      name: true,
      lastUsed: true,
      expiresAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  if (keys.length === 0) {
    console.log("\nNo API keys found for admin user.\n");
    return;
  }

  console.log(`\n=== API Keys for ${admin.username} (${keys.length}) ===\n`);
  for (const k of keys) {
    const expired = k.expiresAt && k.expiresAt < new Date() ? " [EXPIRED]" : "";
    const lastUsed = k.lastUsed ? k.lastUsed.toISOString() : "Never";
    console.log(`  ${k.name}${expired}`);
    console.log(`    ID:        ${k.id}`);
    console.log(`    Created:   ${k.createdAt.toISOString()}`);
    console.log(`    Last used: ${lastUsed}`);
    console.log(`    Expires:   ${k.expiresAt ? k.expiresAt.toISOString() : "Never"}`);
    console.log("");
  }
}

/**
 * @param {any} prisma
 * @param {string} keyId
 */
async function revokeKey(prisma, keyId) {
  // Select only non-digest columns — same rule as listKeys.
  const key = await prisma.apiKey.findFirst({
    where: { id: keyId },
    select: { id: true, name: true },
  });
  if (!key) {
    throw new Error(`API key not found: ${keyId}`);
  }

  await prisma.apiKey.delete({ where: { id: keyId } });
  console.log(`\nAPI key revoked: ${key.name} (${keyId})\n`);
}

async function main() {
  const opts = parseArgs();
  let prisma;

  try {
    prisma = createScriptPrismaClient();

    if (opts.revoke) {
      await revokeKey(prisma, opts.revoke);
    } else if (opts.list) {
      await listKeys(prisma);
    } else {
      await generateKey(prisma, opts.name, opts.expiresDays);
    }
  } catch (err) {
    console.error("Error:", err.message);
    // process.exitCode (not process.exit) so the finally below still disconnects
    // the adapter pool and the process exits cleanly.
    process.exitCode = 1;
  } finally {
    if (prisma) await prisma.$disconnect();
  }
}

// Direct-invocation guard (mirrors scripts/check-license.ts): requiring this
// module from a test must not construct a Prisma client or run main().
if (require.main === module) {
  main();
}

module.exports = {
  parseArgs,
  findAdminUser,
  generateKey,
  listKeys,
  revokeKey,
};
