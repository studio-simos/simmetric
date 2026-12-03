#!/usr/bin/env node

/**
 * Prisma 7 client factory for standalone scripts (quick 261027-k1a).
 *
 * WHY NOT `src/utils/prisma.ts` — that module is TypeScript and is also the
 * app's tenant-scoped singleton (ALS-backed read scoping, withSoftDelete
 * passthrough). A one-shot CLI has no request store and must not inherit the
 * scope extension, so it cannot import the singleton.
 *
 * WHY AN ADAPTER — Prisma 7.10.0 rejects `new PrismaClient()` at construction:
 * "A driver adapter is required to connect to your database." This mirrors
 * src/utils/prisma.ts:10-16 and scripts/smoke-multi-instance.ts:237.
 *
 * WHY THE CONNECTION STRING — `new PrismaPg(databaseUrl)` makes the adapter own
 * its pool, so `$disconnect()` ends it and the process exits. Passing an
 * external `pg.Pool` only detaches it (unless disposeExternalPool is set), which
 * leaves idle sockets alive and hangs the CLI after its work is done.
 */

"use strict";

const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");

/**
 * Construct a Prisma client for a standalone script. Reads DATABASE_URL at call
 * time (never at module load) so the caller's dotenv has already populated it.
 *
 * @returns {import("@prisma/client").PrismaClient}
 */
function createScriptPrismaClient() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required to run this script. " +
        "Set it in the root .env (see .env.example) and retry.",
    );
  }
  return new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
}

module.exports = { createScriptPrismaClient };
