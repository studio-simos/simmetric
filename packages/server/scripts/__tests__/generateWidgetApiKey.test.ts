// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck — this suite imports the CommonJS helpers under scripts/lib and the
// CLI itself; package tsconfig has allowJs off, so tsc cannot type those modules.
// AGENTS.md permits @ts-nocheck in __tests__/ only (quick 261027-k1a).

/**
 * Regression guard for `scripts/generate-widget-apikey.js` (quick 261027-k1a).
 *
 * The CLI drifted for an entire schema generation: it kept writing
 * bcrypt.hash() into the removed `hashedKey` column while the service had moved
 * to keyed HMAC-SHA256. Unit tests could not catch it because the script had no
 * tests at all. This suite pins the two things that make the drift impossible
 * to reintroduce silently:
 *
 *   1. DIGEST PARITY — the CLI's CJS digest helper is compared against
 *      hmacSha256() imported from src/services/apiKeyService.ts for the same
 *      raw keys and secret. Both implementations live in this process, so a
 *      change to either side turns the comparison red.
 *   2. CREATE-PATH SHAPE — generateKey() writes `prefix` (first 8 plaintext
 *      chars) and `key_hash` (64-hex HMAC) and never `hashedKey`, validates the
 *      secret BEFORE any DB call, and `--list`/`--revoke` keep working without
 *      ever selecting a digest.
 *
 * The CLI module is required here (not executed — require.main !== module under
 * jest), which also proves it loads without constructing a Prisma client.
 */

// The service imports the Prisma singleton and the logger at module scope;
// neither is exercised by the digest helpers, so stub both before requiring it.
jest.mock("../../src/utils/prisma", () => ({
  __esModule: true,
  default: {},
  withSoftDelete: (w: unknown) => w,
}));

jest.mock("../../src/utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import crypto from "crypto";
import {
  getApiKeyHmacSecret,
  hmacSha256Hex,
  buildApiKeyFields,
} from "../lib/apiKeyDigest.js";
import {
  parseArgs,
  findAdminUser,
  generateKey,
  listKeys,
  revokeKey,
} from "../generate-widget-apikey.js";
import { getHmacSecret, hmacSha256 } from "../../src/services/apiKeyService";

// A real base64 secret that decodes to exactly 32 bytes (same fixture as
// seedWidgetApiKey.test.ts).
const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const RAW_KEYS = [
  "sk-00000000000040008000000000000001",
  "sk-with-dashes-and-ümlaut",
  "plain-key-without-suffix",
];

const ADMIN = { id: "admin-1", username: "admin", email: "admin@example.com" };

function makeMockPrisma() {
  return {
    user: {
      findFirst: jest.fn().mockResolvedValue(ADMIN),
    },
    apiKey: {
      create: jest
        .fn()
        .mockResolvedValue({ id: "key-1", name: "test-key", createdAt: new Date() }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: "key-1", name: "test-key" }),
      delete: jest.fn().mockResolvedValue({}),
    },
    $disconnect: jest.fn().mockResolvedValue(undefined),
  };
}

describe("apiKeyDigest helper ↔ apiKeyService parity", () => {
  beforeEach(() => {
    process.env.API_KEY_HMAC_SECRET = SECRET;
  });

  afterEach(() => {
    delete process.env.API_KEY_HMAC_SECRET;
  });

  it("returns the same Buffer the service returns for the configured secret", () => {
    expect(getApiKeyHmacSecret()).toEqual(Buffer.from(SECRET, "base64"));
    expect(getApiKeyHmacSecret()).toEqual(getHmacSecret());
  });

  it.each(RAW_KEYS)("produces a digest byte-identical to hmacSha256() for %s", (rawKey) => {
    const helperDigest = hmacSha256Hex(rawKey);
    expect(helperDigest).toBe(hmacSha256(rawKey));
    expect(helperDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("buildApiKeyFields uses the plaintext first-8 prefix, never the digest prefix", () => {
    const fields = buildApiKeyFields(RAW_KEYS[0]);
    expect(fields).toEqual({
      prefix: RAW_KEYS[0].substring(0, 8),
      key_hash: hmacSha256(RAW_KEYS[0]),
    });
    expect(fields.prefix).not.toBe(fields.key_hash.substring(0, 8));
  });

  it("rejects a secret that does not decode to 32 bytes in BOTH implementations", () => {
    process.env.API_KEY_HMAC_SECRET = Buffer.alloc(16).toString("base64");
    expect(() => getApiKeyHmacSecret()).toThrow(/32 bytes/);
    expect(() => getHmacSecret()).toThrow(/32 bytes/);
    expect(() => hmacSha256Hex(RAW_KEYS[0])).toThrow(/32 bytes/);
  });

  it("rejects an unset secret in BOTH implementations with the openssl instruction", () => {
    delete process.env.API_KEY_HMAC_SECRET;
    expect(() => getApiKeyHmacSecret()).toThrow(/openssl rand -base64 32/);
    expect(() => getHmacSecret()).toThrow(/openssl rand -base64 32/);
  });
});

describe("generateKey create path", () => {
  beforeEach(() => {
    process.env.API_KEY_HMAC_SECRET = SECRET;
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.API_KEY_HMAC_SECRET;
  });

  it("writes prefix + key_hash for the minted key and never hashedKey", async () => {
    const prisma = makeMockPrisma();
    const before = Date.now();

    const { apiKey, rawKey } = await generateKey(prisma, "test-key", 30);

    expect(rawKey).toMatch(/^sk-[0-9a-f]{32}$/);
    expect(prisma.user.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.apiKey.create).toHaveBeenCalledTimes(1);

    const { data } = prisma.apiKey.create.mock.calls[0][0];
    expect(data.name).toBe("test-key");
    expect(data.prefix).toBe(rawKey.substring(0, 8));
    expect(data.key_hash).toBe(hmacSha256(rawKey));
    expect(data.key_hash).toHaveLength(64);
    expect(data.createdBy).toBe(ADMIN.id);
    expect(data.hashedKey).toBeUndefined();
    expect(Object.keys(data).sort()).toEqual(
      ["createdBy", "expiresAt", "key_hash", "name", "prefix"].sort(),
    );
    const expiresAt = data.expiresAt as Date;
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * 24 * 3600 * 1000 - 1000);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30 * 24 * 3600 * 1000 + 1000);
    expect(apiKey.id).toBe("key-1");
  });

  it("fails loudly before any DB call when the secret is missing", async () => {
    delete process.env.API_KEY_HMAC_SECRET;
    const prisma = makeMockPrisma();

    await expect(generateKey(prisma, "test-key", 0)).rejects.toThrow(
      /openssl rand -base64 32/,
    );

    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it("fails loudly before any DB call when the secret is the wrong size", async () => {
    process.env.API_KEY_HMAC_SECRET = Buffer.alloc(16).toString("base64");
    const prisma = makeMockPrisma();

    await expect(generateKey(prisma, "test-key", 0)).rejects.toThrow(/32 bytes/);

    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.apiKey.create).not.toHaveBeenCalled();
  });

  it("throws (never exits) when no admin user exists", async () => {
    const prisma = makeMockPrisma();
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(findAdminUser(prisma)).rejects.toThrow(/No admin user found/);
  });
});

describe("list/revoke keep working without reading a digest", () => {
  beforeEach(() => {
    process.env.API_KEY_HMAC_SECRET = SECRET;
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.API_KEY_HMAC_SECRET;
  });

  it("listKeys selects only non-digest columns", async () => {
    const prisma = makeMockPrisma();

    await listKeys(prisma);

    expect(prisma.apiKey.findMany).toHaveBeenCalledTimes(1);
    const { select } = prisma.apiKey.findMany.mock.calls[0][0];
    expect(select).not.toHaveProperty("key_hash");
    expect(select).not.toHaveProperty("hashedKey");
    expect(select).toEqual({
      id: true,
      name: true,
      lastUsed: true,
      expiresAt: true,
      createdAt: true,
    });
  });

  it("revokeKey finds by id then deletes by id", async () => {
    const prisma = makeMockPrisma();
    const keyId = "4f0b3a1f-343d-464b-bd2d-c9d771b1b72c";

    await revokeKey(prisma, keyId);

    expect(prisma.apiKey.findFirst).toHaveBeenCalledWith({
      where: { id: keyId },
      select: { id: true, name: true },
    });
    expect(prisma.apiKey.delete).toHaveBeenCalledWith({ where: { id: keyId } });
  });

  it("revokeKey throws (never exits) for an unknown id", async () => {
    const prisma = makeMockPrisma();
    prisma.apiKey.findFirst.mockResolvedValue(null);

    await expect(revokeKey(prisma, "missing")).rejects.toThrow(/API key not found/);
    expect(prisma.apiKey.delete).not.toHaveBeenCalled();
  });
});

describe("parseArgs", () => {
  it("parses the existing flag surface from an explicit argv", () => {
    expect(parseArgs(["--name", "x", "--expires", "7"])).toEqual({
      name: "x",
      list: false,
      revoke: "",
      expiresDays: 7,
    });
    expect(parseArgs(["--list"])).toMatchObject({ list: true });
    expect(parseArgs(["--revoke", "abc"])).toMatchObject({ revoke: "abc" });
  });
});
