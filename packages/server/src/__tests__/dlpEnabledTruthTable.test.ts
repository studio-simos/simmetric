// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 (DLP-02, D-05/D-07/D-08) — pins the single DLP_ENABLED resolver
 * end to end on the shared/server layers:
 *   - resolveDlpEnabledValue is the shared truth table (false only for
 *     "false", "0", "no", "off", "" after trim+lowercase; absent/null false;
 *     every other value true — fail-safe toward masking);
 *   - isDlpEnabled() reads getSetting("DLP_ENABLED") per request through the
 *     shared truth table;
 *   - a config read failure resolves true and logs a metadata-only warn
 *     carrying code=dlp.enabled_read + class, never the error message/secret;
 *   - a DLP_ENABLED write invalidates config:DLP_ENABLED and the next read
 *     observes the new row value;
 *   - the chat route and dlp plugin gate through isDlpEnabled() with no inline
 *     DLP_ENABLED comparison left, and systemConfigService exports no wrapper.
 *
 * Mock scaffolding follows showServerErrors.test.ts (fresh module +
 * prisma/redis/logger mocks).
 */

import "./helpers/setupEnv";

import fs from "fs";
import path from "path";
import {
  CONFIG_DEFAULTS,
  resolveDlpEnabledValue,
} from "@simmetric-chat/shared";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const scMockRedis = {
  on: jest.fn(),
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue("OK"),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  eval: jest.fn().mockResolvedValue(1),
  ping: jest.fn().mockResolvedValue("PONG"),
  disconnect: jest.fn(),
  sadd: jest.fn().mockResolvedValue(1),
  smembers: jest.fn().mockResolvedValue([]),
};

const scMockGetRedis = jest.fn();

jest.mock("../services/redisService", () => ({
  getRedis: scMockGetRedis,
  isRedisAvailable: jest.fn(() => scMockGetRedis() !== null),
}));

const scMockFindUnique = jest.fn();
const scMockFindFirst = jest.fn();
const scMockFindMany = jest.fn();
const scMockUpsert = jest.fn();
const scMockCreate = jest.fn();
const scMockUpdate = jest.fn();

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    systemConfig: {
      findUnique: scMockFindUnique,
      findFirst: scMockFindFirst,
      findMany: scMockFindMany,
      upsert: scMockUpsert,
      create: scMockCreate,
      update: scMockUpdate,
    },
  },
}));

jest.mock("../services/licenseService", () => ({
  getLicenseInfo: jest.fn(() => ({
    tier: "community",
    licensee: "Test",
    expiresAt: null,
    features: {},
    valid: true,
  })),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function freshServices() {
  jest.resetModules();
  const dlpEnabledService = require("../services/dlpEnabledService");
  const systemConfig = require("../services/systemConfigService");
  const { logger } = require("../utils/logger");
  return { dlpEnabledService, systemConfig, logger };
}

function findRepoRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, "packages", "server", "src"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error("repo root not found from process.cwd()");
    }
    dir = parent;
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
  scMockRedis.get.mockResolvedValue(null);
  scMockGetRedis.mockReturnValue(scMockRedis);
  scMockFindUnique.mockResolvedValue(null);
  scMockFindFirst.mockResolvedValue(null);
  scMockFindMany.mockResolvedValue([]);
  scMockUpsert.mockResolvedValue({});
  scMockCreate.mockImplementation(
    async ({ data }: { data: { key: string; value: string } }) => data,
  );
  scMockUpdate.mockImplementation(
    async ({ data }: { data: { value: string } }) => data,
  );
  delete process.env.DLP_ENABLED;
});

// ─── Truth table ─────────────────────────────────────────────────────────────

describe("resolveDlpEnabledValue — truth table (D-07)", () => {
  it.each([
    ["true", true],
    ["TRUE", true],
    ["1", true],
    ["yes", true],
    ["on", true],
    ["true ", true],
    ["anything-else", true],
    ["false", false],
    ["FALSE", false],
    [" 0 ", false],
    ["no", false],
    ["OFF", false],
    ["", false],
    ["   ", false],
    [null, false],
    [undefined, false],
  ] as const)("resolveDlpEnabledValue(%j) === %s", (raw, expected) => {
    expect(resolveDlpEnabledValue(raw)).toBe(expected);
  });
});

// ─── Per-request resolver ────────────────────────────────────────────────────

describe("isDlpEnabled — per-request resolver (D-07)", () => {
  it.each([
    ["true", true],
    ["1", true],
    ["yes", true],
    ["TRUE", true],
    ["off", false],
    [" 0 ", false],
    ["false", false],
    ["", false],
  ] as const)(
    "resolves a stored row value %j through the shared truth table → %s",
    async (stored, expected) => {
      scMockFindFirst.mockResolvedValue({ key: "DLP_ENABLED", value: stored });
      const { dlpEnabledService } = freshServices();

      await expect(dlpEnabledService.isDlpEnabled()).resolves.toBe(expected);
    },
  );

  it("reads the setting through getSetting (default \"true\" when no row exists)", async () => {
    scMockFindFirst.mockResolvedValue(null);
    const { dlpEnabledService } = freshServices();

    expect(CONFIG_DEFAULTS.DLP_ENABLED).toBe("true");
    await expect(dlpEnabledService.isDlpEnabled()).resolves.toBe(true);
  });

  it("fails safe to true on a read error with a metadata-only warn", async () => {
    const SECRET_SENTINEL = "sk-live-SECRETVALUE-1234567890";
    scMockFindFirst.mockRejectedValueOnce(
      new Error(
        `connect failed ${SECRET_SENTINEL} postgresql://user:pass@db.internal/chat`,
      ),
    );
    const { dlpEnabledService, logger } = freshServices();

    await expect(dlpEnabledService.isDlpEnabled()).resolves.toBe(true);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const calls = logger.warn.mock.calls as Array<[string, Record<string, unknown>]>;
    const [message, meta] = calls[0]!;
    const serialized = JSON.stringify({ message, meta });
    expect(serialized).toContain("code=dlp.enabled_read");
    expect(serialized).toContain("class=Error");
    expect(serialized).not.toContain(SECRET_SENTINEL);
    expect(serialized).not.toContain("connect failed");
    expect(serialized).not.toContain("postgresql://");
    expect(serialized).not.toContain("pass");
  });

  it("observes a DLP_ENABLED write on the next read and invalidates config:DLP_ENABLED", async () => {
    let stored: string | null = "false";
    scMockFindFirst.mockImplementation(
      async (args?: { where?: { key?: string } }) =>
        args?.where?.key === "DLP_ENABLED" && stored !== null
          ? { id: "cfg-dlp", key: "DLP_ENABLED", value: stored }
          : null,
    );
    scMockUpdate.mockImplementation(
      async ({ data }: { data: { value: string } }) => {
        stored = data.value;
        return data;
      },
    );
    scMockCreate.mockImplementation(
      async ({ data }: { data: { key: string; value: string } }) => {
        if (data.key === "DLP_ENABLED") stored = data.value;
        return data;
      },
    );
    const { dlpEnabledService, systemConfig } = freshServices();

    await expect(dlpEnabledService.isDlpEnabled()).resolves.toBe(false);

    const result = await systemConfig.updateSettings([
      { key: "DLP_ENABLED", value: "1" },
    ]);
    expect(result.rejected).not.toContain("DLP_ENABLED");
    expect(scMockRedis.del).toHaveBeenCalledWith("config:DLP_ENABLED");

    await expect(dlpEnabledService.isDlpEnabled()).resolves.toBe(true);
  });
});

// ─── No inline residue ───────────────────────────────────────────────────────

describe("DLP_ENABLED — single resolver, no inline residue (D-07)", () => {
  it("gates all six server consumers through isDlpEnabled() with no inline residue and leaves systemConfigService wrapper-free", () => {
    const root = findRepoRoot();
    const consumerSources: Array<{ name: string; source: string; importPattern: RegExp }> = [
      {
        name: "routes/chat.ts",
        source: fs.readFileSync(
          path.join(root, "packages/server/src/routes/chat.ts"),
          "utf8",
        ),
        importPattern:
          /import\s*\{[^}]*\bisDlpEnabled\b[^}]*\}\s*from\s*["']\.\.\/services\/dlpEnabledService["']/,
      },
      {
        name: "filters/plugins/dlp.ts",
        source: fs.readFileSync(
          path.join(root, "packages/server/src/filters/plugins/dlp.ts"),
          "utf8",
        ),
        importPattern:
          /import\s*\{[^}]*\bisDlpEnabled\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/services\/dlpEnabledService["']/,
      },
      {
        name: "routes/chatCrud.ts",
        source: fs.readFileSync(
          path.join(root, "packages/server/src/routes/chatCrud.ts"),
          "utf8",
        ),
        importPattern:
          /import\s*\{[^}]*\bisDlpEnabled\b[^}]*\}\s*from\s*["']\.\.\/services\/dlpEnabledService["']/,
      },
      {
        name: "services/chatSecretAccessService.ts",
        source: fs.readFileSync(
          path.join(root, "packages/server/src/services/chatSecretAccessService.ts"),
          "utf8",
        ),
        importPattern:
          /import\s*\{[^}]*\bisDlpEnabledStrict\b[^}]*\}\s*from\s*["']\.\/dlpEnabledService["']/,
      },
      {
        name: "services/chatImportService.ts",
        source: fs.readFileSync(
          path.join(root, "packages/server/src/services/chatImportService.ts"),
          "utf8",
        ),
        importPattern:
          /import\s*\{[^}]*\bisDlpEnabled\b[^}]*\}\s*from\s*["']\.\/dlpEnabledService["']/,
      },
      {
        name: "services/connectors/connectorChatService.ts",
        source: fs.readFileSync(
          path.join(root, "packages/server/src/services/connectors/connectorChatService.ts"),
          "utf8",
        ),
        importPattern:
          /import\s*\{[^}]*\bisDlpEnabled\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/services\/dlpEnabledService["']/,
      },
    ];
    const systemConfigSource = fs.readFileSync(
      path.join(root, "packages/server/src/services/systemConfigService.ts"),
      "utf8",
    );

    for (const { source, importPattern } of consumerSources) {
      // No direct config read or inline truth comparison left in any consumer.
      expect(source).not.toMatch(/getSetting\(\s*["']DLP_ENABLED["']\s*\)/);
      expect(source).not.toMatch(/DLP_ENABLED[^\n]*(?:===|!==)\s*["']true["']/);
      expect(source).not.toMatch(/DLP_ENABLED[^\n]*(?:===|!==)\s*["']false["']/);
      expect(source).toMatch(importPattern);
      // Import present but still unused would be a silent regression — the
      // wrapper must actually be called somewhere in the file.
      expect(source).toMatch(/\bisDlpEnabled(?:Strict)?\(\)/);
    }

    // The reveal alias stays exported and delegates to the single resolver
    // (WR-07: the strict fail-closed variant).
    const secretAccessSource = consumerSources[3]!.source;
    expect(secretAccessSource).toMatch(
      /export\s+async\s+function\s+isDlpEnabledForChatSecrets\s*\(\s*\)[^{]*\{[\s\S]*?return\s+isDlpEnabledStrict\(\)\s*;/,
    );

    expect(systemConfigSource).not.toMatch(
      /export\s+(?:async\s+)?function\s+isDlpEnabled\b/,
    );
  });
});
