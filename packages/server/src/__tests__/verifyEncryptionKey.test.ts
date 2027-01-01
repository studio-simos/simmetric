// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";
import crypto from "crypto";
import fs from "fs";
import path from "path";

// Mock prisma BEFORE importing the verify module — the script imports the real
// prisma singleton, which would try to connect to Postgres otherwise. Every
// delegate the complete registry touches is declared; only `findMany` (plus the
// systemConfig `count` for the scope disclosure) is provided, so any write
// attempt would throw at runtime (read-only by construction).
jest.mock("../utils/prisma", () => {
  const mock = {
    provider: { findMany: jest.fn() },
    userProviderKey: { findMany: jest.fn() },
    mCPConnection: { findMany: jest.fn() },
    chatConnector: { findMany: jest.fn() },
    pluginInstall: { findMany: jest.fn() },
    dlpEntity: { findMany: jest.fn() },
    chatSecret: { findMany: jest.fn() },
    ssoConfig: { findMany: jest.fn() },
    mfaCredential: { findMany: jest.fn() },
    totpCredential: { findMany: jest.fn() },
    backupDestination: { findMany: jest.fn() },
    systemConfig: { findMany: jest.fn(), count: jest.fn() },
    $disconnect: jest.fn(),
  };
  return { __esModule: true, default: mock, prisma: mock };
});

// Mock commander so importing the script does not parse process.argv.
jest.mock("commander", () => ({
  program: {
    option: jest.fn().mockReturnThis(),
    parse: jest.fn().mockReturnThis(),
    opts: jest.fn().mockReturnThis(),
  },
}));

import { encrypt, resetEncryptionKeyCache, getDecryptKeyChain } from "../services/encryptionService";
import { runVerification, ENCRYPTED_COLUMNS, classify } from "../../scripts/verify-encryption-key";
import prisma from "../utils/prisma";

// Deterministic 32-byte test keys (base64-encoded).
const KEY_A = Buffer.alloc(32, 0xaa).toString("base64");
const KEY_B = Buffer.alloc(32, 0xbb).toString("base64");
const KEY_C = Buffer.alloc(32, 0xcc).toString("base64");

// The ordered, complete registry. A drift here is a deliberate review event.
const EXPECTED_IDS = [
  "provider.apiKey",
  "backupDestination.config",
  "userProviderKey.apiKeyEncrypted",
  "mCPConnection.credentialsEncrypted",
  "mCPConnection.oauthClientSecretEncrypted",
  "chatConnector.botTokenEncrypted",
  "chatConnector.configEncrypted",
  "pluginInstall.licenseKeyEncrypted",
  "dlpEntity.originalEncrypted",
  "chatSecret.originalEncrypted",
  "ssoConfig.clientSecretEncrypted",
  "ssoConfig.ldapBindPasswordEncrypted",
  "mfaCredential.secretEncrypted",
  "mfaCredential.pendingSecretEncrypted",
  "totpCredential.secretEncrypted",
  "totpCredential.pendingSecretEncrypted",
  "systemConfig.value",
];

const SWEEP_DELEGATES = [
  "provider",
  "userProviderKey",
  "mCPConnection",
  "chatConnector",
  "pluginInstall",
  "dlpEntity",
  "chatSecret",
  "ssoConfig",
  "backupDestination",
  "mfaCredential",
  "totpCredential",
  "systemConfig",
] as const;

function setKeyEnv(opts: { current?: string; previous?: string[] }) {
  delete process.env.ENCRYPTION_KEY;
  delete process.env.LEGACY_PREVIOUS_ENCRYPTION_KEYS;
  if (opts.current !== undefined) process.env.ENCRYPTION_KEY = opts.current;
  if (opts.previous && opts.previous.length)
    process.env.LEGACY_PREVIOUS_ENCRYPTION_KEYS = opts.previous.join(",");
  resetEncryptionKeyCache();
}

// jest.resetAllMocks() clears the factory implementations, so every delegate
// the pass walks needs an explicit empty default after each reset.
function stubEmptySweeps() {
  for (const name of SWEEP_DELEGATES) {
    ((prisma as unknown as Record<string, { findMany: jest.Mock }>)[name]!.findMany)
      .mockResolvedValue([]);
  }
  (prisma.systemConfig.count as jest.Mock).mockResolvedValue(0);
}

// runVerification returns the exit code in summary.exitCode and does NOT call
// process.exit — process.exit lives in main() so tests can assert the gate
// decision without a sentinel-throw interrupting the return value.
async function runVerify(opts?: { json?: boolean }): Promise<{ summary: Awaited<ReturnType<typeof runVerification>>; exitCode: number }> {
  const summary = await runVerification({ json: opts?.json ?? false });
  return { summary, exitCode: summary.exitCode };
}

describe("verify-encryption-key — ENCRYPTED_COLUMNS registry", () => {
  it("pins the complete ordered registry and fails when a *Encrypted schema column is absent", () => {
    expect(ENCRYPTED_COLUMNS.map((c) => c.id)).toEqual(EXPECTED_IDS);
    expect(new Set(ENCRYPTED_COLUMNS.map((c) => c.id)).size).toBe(EXPECTED_IDS.length);
    expect(ENCRYPTED_COLUMNS).toHaveLength(17);

    // Drift guard: every *Encrypted schema field must be registered. Limitation:
    // columns whose name does not end in `Encrypted` (provider.apiKey,
    // backupDestination.config, systemConfig.value) are covered only by the
    // explicit expected-id list above, not inferred from the schema.
    const prismaDir = path.join(__dirname, "..", "..", "prisma");
    const schemaEncryptedColumns = new Set<string>();
    for (const file of fs.readdirSync(prismaDir).filter((f) => f.endsWith(".prisma"))) {
      const text = fs.readFileSync(path.join(prismaDir, file), "utf8");
      for (const line of text.split("\n")) {
        const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)Encrypted\b/.exec(line);
        if (match) schemaEncryptedColumns.add(`${match[1]}Encrypted`);
      }
    }
    expect(schemaEncryptedColumns.size).toBe(11);
    const registryColumns = new Set(ENCRYPTED_COLUMNS.map((c) => c.column));
    for (const column of schemaEncryptedColumns) {
      expect(registryColumns.has(column)).toBe(true);
    }
  });

  it("pins both originalEncrypted entries in registry order (dlpEntity then chatSecret)", () => {
    expect(
      ENCRYPTED_COLUMNS.filter((c) => c.column === "originalEncrypted").map(
        (c) => c.id,
      ),
    ).toEqual(["dlpEntity.originalEncrypted", "chatSecret.originalEncrypted"]);
  });

  it("backupDestination entry has includeDeleted: true (Pitfall 4)", () => {
    const bd = ENCRYPTED_COLUMNS.find((c) => c.id === "backupDestination.config");
    expect(bd?.includeDeleted).toBe(true);
  });

  it("provider entry has includeDeleted: false (no deletedAt field)", () => {
    const p = ENCRYPTED_COLUMNS.find((c) => c.id === "provider.apiKey");
    expect(p?.includeDeleted).toBe(false);
  });

  it("systemConfig.value is key-scoped to SMTP_PASS + INSTANCE_LICENSE and never the marker", () => {
    const sc = ENCRYPTED_COLUMNS.find((c) => c.id === "systemConfig.value");
    expect(sc?.where).toEqual({ key: { in: ["SMTP_PASS", "INSTANCE_LICENSE"] } });
    expect(typeof sc?.scopeNote).toBe("string");
    expect(sc?.scopeNote?.length ?? 0).toBeGreaterThan(0);
    expect(JSON.stringify(sc?.where)).not.toContain("encryption_key_rotation_progress");
  });

  it("the systemConfig verify pass passes the key filter and no deletedAt predicate", async () => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B });

    const { summary } = await runVerify();

    const sysCall = (prisma.systemConfig.findMany as jest.Mock).mock.calls[0]?.[0];
    expect(sysCall.where).toEqual({ key: { in: ["SMTP_PASS", "INSTANCE_LICENSE"] } });
    expect(JSON.stringify(sysCall)).not.toContain("deletedAt");
    expect(summary.perColumn["systemConfig.value"]!.scoped).toBe(true);
  });
});

describe("verify-encryption-key — classify helper", () => {
  it("classifies a row decryptable with chain[0] as active", () => {
    setKeyEnv({ current: KEY_B });
    const ct = encrypt("hello");
    const chain = getDecryptKeyChain();
    expect(classify(ct, chain)).toBe("active");
  });

  it("classifies a row decryptable only with a previous key as legacy", () => {
    setKeyEnv({ current: KEY_A });
    const ct = encrypt("legacy-secret");
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    const chain = getDecryptKeyChain();
    expect(classify(ct, chain)).toBe("legacy");
  });

  it("classifies a row no key can decrypt as undecryptable", () => {
    setKeyEnv({ current: KEY_A });
    const ct = encrypt("undecryptable");
    setKeyEnv({ current: KEY_C }); // neither current nor previous
    const chain = getDecryptKeyChain();
    expect(classify(ct, chain)).toBe("undecryptable");
  });
});

describe("verify-encryption-key — verify gate below_active=0 pass", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B });
  });

  it("all rows decrypt with chain[0] → below_active === 0 → exit 0", async () => {
    const activeCt = encrypt("already-rotated");
    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: activeCt }])
      .mockResolvedValueOnce([]);

    const { summary, exitCode } = await runVerify();

    expect(exitCode).toBe(0);
    expect(summary?.belowActive).toBe(0);
    expect(summary?.total.active).toBe(1);
    expect(summary?.total.legacy).toBe(0);
    expect(summary?.total.undecryptable).toBe(0);
  });
});

describe("verify-encryption-key — verify gate below_active>0 fails non-zero", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("at least one row decrypts only with a previous/scrypt key → below_active > 0 → exit 1", async () => {
    setKeyEnv({ current: KEY_A });
    const legacyCt = encrypt("legacy-row");
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: legacyCt }])
      .mockResolvedValueOnce([]);

    const { summary, exitCode } = await runVerify();

    expect(exitCode).toBe(1);
    expect(summary?.belowActive).toBe(1);
    expect(summary?.total.legacy).toBe(1);
  });
});

describe("verify-encryption-key — verify includes soft-deleted BackupDestination", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B });
  });

  it("a BackupDestination row with deletedAt IS NOT NULL IS visited and classified", async () => {
    const activeCt = encrypt("active-backup-config");
    const deletedRow = {
      id: "bd-soft-deleted",
      config: activeCt,
      deletedAt: new Date("2026-01-01").toISOString(),
    };

    (prisma.backupDestination.findMany as jest.Mock)
      .mockResolvedValueOnce([deletedRow])
      .mockResolvedValueOnce([]);

    const { summary, exitCode } = await runVerify();

    // The findMany call must NOT include a deletedAt: null filter (Pitfall 4).
    const findArgs = (prisma.backupDestination.findMany as jest.Mock).mock.calls[0][0];
    expect(JSON.stringify(findArgs)).not.toContain("deletedAt");

    expect(exitCode).toBe(0);
    expect(summary?.perColumn["backupDestination.config"]?.visited).toBe(1);
    expect(summary?.perColumn["backupDestination.config"]?.active).toBe(1);
  });
});

describe("verify-encryption-key — verify reports undecryptable", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("a row no key in the chain can decrypt is reported as undecryptable (separate from legacy) and exits non-zero", async () => {
    setKeyEnv({ current: KEY_A });
    const undecryptableCt = encrypt("will-be-undecryptable");
    setKeyEnv({ current: KEY_C }); // KEY_A not in chain

    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: undecryptableCt }])
      .mockResolvedValueOnce([]);

    const { summary, exitCode } = await runVerify();

    expect(exitCode).toBe(1);
    expect(summary?.total.undecryptable).toBe(1);
    expect(summary?.total.legacy).toBe(0);
    expect(summary?.belowActive).toBe(0); // undecryptable is separate from legacy
  });
});

describe("verify-encryption-key — verify pre-rotation audit mode", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("running the pass reports the current active/legacy mix WITHOUT writing (read-only by construction)", async () => {
    setKeyEnv({ current: KEY_A });
    const legacyCt = encrypt("legacy-audit-row");
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    const activeCt = encrypt("active-audit-row");

    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([
        { id: "p1", apiKey: activeCt },
        { id: "p2", apiKey: legacyCt },
      ])
      .mockResolvedValueOnce([]);

    const { summary, exitCode } = await runVerify();

    // Audit reports the mix: 1 active + 1 legacy. Gate fails (below_active=1)
    // because this is a pre-rotation state — that's the audit signal.
    expect(summary?.total.active).toBe(1);
    expect(summary?.total.legacy).toBe(1);
    expect(summary?.belowActive).toBe(1);
    expect(exitCode).toBe(1);

    // Read-only: the verify pass only calls findMany (+ the systemConfig scope
    // count). No $transaction, no update method is even defined on the mocked
    // prisma (the factory omits them) — so any write attempt would throw.
    expect((prisma as unknown as Record<string, unknown>).$transaction).toBeUndefined();
  });
});

describe("verify-encryption-key — systemConfig scope reporting", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B });
  });

  it("reports scoped + excluded + scope_note for the key-filtered systemConfig entry", async () => {
    const activeCt = encrypt("smtp-password");
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { id: "sc1", key: "SMTP_PASS", value: activeCt },
    ]);
    (prisma.systemConfig.count as jest.Mock).mockResolvedValue(42);

    const { summary } = await runVerify();

    const scoped = summary.perColumn["systemConfig.value"]!;
    expect(scoped.scoped).toBe(true);
    expect(scoped.excluded).toBe(42);
    expect(scoped.scopeNote).toBeTruthy();
    expect(scoped.active).toBe(1);
    // The excluded count is read-only: no write API exists on the mock.
    expect((prisma as unknown as Record<string, unknown>).$transaction).toBeUndefined();
  });
});

describe("verify-encryption-key — --json machine-readable output", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B });
  });

  it("emits JSON to stdout when --json is set", async () => {
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const activeCt = encrypt("json-active");
    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: activeCt }])
      .mockResolvedValueOnce([]);

    await runVerify({ json: true });

    // The first console.log call should be a JSON-parseable string.
    expect(logSpy).toHaveBeenCalled();
    const firstCall = logSpy.mock.calls[0]![0] as string;
    const parsed = JSON.parse(firstCall);
    expect(parsed).toHaveProperty("below_active", 0);
    expect(parsed).toHaveProperty("total");
    expect(parsed).toHaveProperty("per_column");

    logSpy.mockRestore();
  });

  it("carries scoped/excluded/scope_note for the key-filtered entry in per_column", async () => {
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    const activeCt = encrypt("json-smtp-password");
    (prisma.systemConfig.findMany as jest.Mock).mockResolvedValue([
      { id: "sc1", key: "SMTP_PASS", value: activeCt },
    ]);
    (prisma.systemConfig.count as jest.Mock).mockResolvedValue(7);

    await runVerify({ json: true });

    const parsed = JSON.parse(logSpy.mock.calls[0]![0] as string);
    const entry = parsed.per_column["systemConfig.value"];
    expect(entry.scoped).toBe(true);
    expect(entry.excluded).toBe(7);
    expect(entry.scope_note).toBeTruthy();
    expect(parsed.below_active).toBe(0);

    logSpy.mockRestore();
  });
});
