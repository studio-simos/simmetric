// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";
import crypto from "crypto";
import fs from "fs";
import path from "path";

// Mock prisma BEFORE importing the rotation module — the script imports the
// real prisma singleton, which would try to connect to Postgres otherwise.
// Every delegate the registry touches is declared so the complete sweep can run
// against empty defaults after each reset.
jest.mock("../utils/prisma", () => {
  const mock = {
    systemConfig: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    provider: { findMany: jest.fn(), update: jest.fn() },
    userProviderKey: { findMany: jest.fn(), update: jest.fn() },
    mCPConnection: { findMany: jest.fn(), update: jest.fn() },
    chatConnector: { findMany: jest.fn(), update: jest.fn() },
    pluginInstall: { findMany: jest.fn(), update: jest.fn() },
    dlpEntity: { findMany: jest.fn(), update: jest.fn() },
    chatSecret: { findMany: jest.fn(), update: jest.fn() },
    ssoConfig: { findMany: jest.fn(), update: jest.fn() },
    mfaCredential: { findMany: jest.fn(), update: jest.fn() },
    totpCredential: { findMany: jest.fn(), update: jest.fn() },
    backupDestination: { findMany: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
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

import { encrypt, decrypt, resetEncryptionKeyCache, getDecryptKeyChain } from "../services/encryptionService";
import { runRotation, ENCRYPTED_COLUMNS, classify, keyFingerprint } from "../../scripts/rotate-encryption-key";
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
// the sweep walks needs an explicit empty default after each reset.
function stubEmptySweeps() {
  for (const name of SWEEP_DELEGATES) {
    ((prisma as unknown as Record<string, { findMany: jest.Mock }>)[name]!.findMany)
      .mockResolvedValue([]);
  }
  (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.systemConfig.create as jest.Mock).mockResolvedValue({});
  (prisma.systemConfig.update as jest.Mock).mockResolvedValue({});
  (prisma.systemConfig.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
}

describe("rotate-encryption-key — ENCRYPTED_COLUMNS registry", () => {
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

  it("the systemConfig sweep passes the key filter and no deletedAt predicate", async () => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    await runRotation({ dryRun: false, resume: false });

    const sysCall = (prisma.systemConfig.findMany as jest.Mock).mock.calls[0]?.[0];
    expect(sysCall.where).toEqual({ key: { in: ["SMTP_PASS", "INSTANCE_LICENSE"] } });
    expect(JSON.stringify(sysCall)).not.toContain("deletedAt");
  });
});

describe("rotate-encryption-key — classify helper", () => {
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

describe("rotate-encryption-key — rotation skip-already-new (idempotent)", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
    setKeyEnv({ current: KEY_B });
  });

  it("does NOT re-write a row whose ciphertext already decrypts with the new key", async () => {
    const activeCiphertext = encrypt("already-rotated");
    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: activeCiphertext }])
      .mockResolvedValueOnce([]);
    (prisma.$transaction as jest.Mock).mockImplementation(async (cb: any) => cb({
      provider: { findUnique: jest.fn().mockResolvedValue({ apiKey: activeCiphertext }), update: jest.fn() },
    }));

    const result = await runRotation({ dryRun: false, resume: false });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(result.perColumn["provider.apiKey"]!.skipped).toBe(1);
    expect(result.perColumn["provider.apiKey"]!.reEncrypted).toBe(0);
  });
});

describe("rotate-encryption-key — rotation re-encrypts legacy row", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("re-encrypts a legacy row inside a prisma.$transaction; after, it decrypts with the new key", async () => {
    // Encrypt with KEY_A (legacy), then switch to KEY_B with KEY_A as previous.
    setKeyEnv({ current: KEY_A });
    const legacyCiphertext = encrypt("legacy-secret-value");
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: legacyCiphertext }])
      .mockResolvedValueOnce([]);

    let capturedUpdate: any = null;
    (prisma.$transaction as jest.Mock).mockImplementation(async (cb: any) => {
      const tx = {
        provider: {
          findUnique: jest.fn().mockResolvedValue({ apiKey: legacyCiphertext }),
          update: jest.fn((args: any) => {
            capturedUpdate = args;
            return {};
          }),
        },
      };
      return cb(tx);
    });

    const result = await runRotation({ dryRun: false, resume: false });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(result.perColumn["provider.apiKey"]!.reEncrypted).toBe(1);
    expect(capturedUpdate).not.toBeNull();
    // The re-encrypted value must decrypt with the new key (chain[0] = KEY_B).
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    expect(decrypt(capturedUpdate.data.apiKey)).toBe("legacy-secret-value");
  });

  it("re-encrypts a ChatConnector bot token — a column the old two-entry registry never touched", async () => {
    setKeyEnv({ current: KEY_A });
    const legacyBotToken = encrypt("bot-token-secret");
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    (prisma.chatConnector.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "cc1", botTokenEncrypted: legacyBotToken }])
      .mockResolvedValueOnce([]);

    let capturedUpdate: any = null;
    (prisma.$transaction as jest.Mock).mockImplementation(async (cb: any) => {
      const tx = {
        chatConnector: {
          findUnique: jest.fn().mockResolvedValue({ botTokenEncrypted: legacyBotToken }),
          update: jest.fn((args: any) => {
            capturedUpdate = args;
            return {};
          }),
        },
      };
      return cb(tx);
    });

    const result = await runRotation({ dryRun: false, resume: false });

    expect(result.perColumn["chatConnector.botTokenEncrypted"]!.reEncrypted).toBe(1);
    expect(capturedUpdate).not.toBeNull();
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    expect(decrypt(capturedUpdate.data.botTokenEncrypted)).toBe("bot-token-secret");
  });
});

describe("rotate-encryption-key — fail-closed undecryptable (D-07)", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("throws an Error naming {table, id} and aborts the sweep — no later row touched", async () => {
    setKeyEnv({ current: KEY_A });
    const undecryptableCt = encrypt("will-be-undecryptable");
    setKeyEnv({ current: KEY_C }); // KEY_A not in chain → undecryptable

    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([
        { id: "p-first", apiKey: undecryptableCt },
        { id: "p-second", apiKey: undecryptableCt },
      ])
      .mockResolvedValueOnce([]);
    (prisma.$transaction as jest.Mock).mockResolvedValue({});

    await expect(
      runRotation({ dryRun: false, resume: false }),
    ).rejects.toThrow(/Fail-closed: cannot decrypt provider\.id=p-first/);

    // No $transaction should have been invoked — the sweep aborts before writing.
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("rotate-encryption-key — resume marker (D-08)", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("writes the marker via direct find-first-then-write (NOT updateSettings)", async () => {
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    await runRotation({ dryRun: false, resume: false });

    // Phase 183 (SAAS-02): the script's inline shape — findFirst with the
    // MARKER_KEY + explicit null-org filter, then a fresh create (id-anchored
    // update when the row already exists). Doctrine unchanged: no
    // updateSettings, no settings-service import.
    expect(prisma.systemConfig.findFirst).toHaveBeenCalledWith({
      where: { key: "encryption_key_rotation_progress", organizationId: null },
    });
    expect(prisma.systemConfig.create).toHaveBeenCalled();
    const createArgs = (prisma.systemConfig.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data.key).toBe("encryption_key_rotation_progress");
    // Marker stores a sha256 fingerprint prefix, never the key itself.
    const parsed = JSON.parse(createArgs.data.value);
    expect(parsed.toKeyFingerprint).toBe(keyFingerprint(Buffer.from(KEY_B, "base64")));
    expect(JSON.stringify(createArgs.data.value)).not.toContain(KEY_B);
    // A fresh marker starts at the first entry id (table.column), not a model name.
    expect(parsed.lastTable).toBe("provider.apiKey");
  });

  it("--resume skips entries completed before the marker entry and resumes the rest in-entry", async () => {
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    const chain = getDecryptKeyChain();
    const marker = {
      fromKeyFingerprint: keyFingerprint(Buffer.from(KEY_A, "base64")),
      toKeyFingerprint: keyFingerprint(chain[0]!),
      startedAt: new Date().toISOString(),
      lastTable: "backupDestination.config",
      lastId: "bd-done",
      status: "in_progress",
    };
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue({
      key: "encryption_key_rotation_progress",
      value: JSON.stringify(marker),
    });

    const result = await runRotation({ dryRun: false, resume: true });

    // provider.apiKey precedes the marker entry → skipped entirely.
    expect(prisma.provider.findMany).not.toHaveBeenCalled();
    expect(result.perColumn["provider.apiKey"]!.visited).toBe(0);
    // The marker entry resumes from lastId (cursor), not from the first row.
    const bdArgs = (prisma.backupDestination.findMany as jest.Mock).mock.calls[0][0];
    expect(bdArgs).toMatchObject({ skip: 1, cursor: { id: "bd-done" } });
    expect(result.resumedFrom).toEqual({ lastTable: "backupDestination.config", lastId: "bd-done" });
  });

  it("a pre-expansion marker holding a bare model name starts a fresh, idempotent sweep", async () => {
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    const chain = getDecryptKeyChain();
    const activeCiphertext = encrypt("already-rotated");
    const legacyMarker = {
      fromKeyFingerprint: keyFingerprint(Buffer.from(KEY_A, "base64")),
      toKeyFingerprint: keyFingerprint(chain[0]!),
      startedAt: new Date().toISOString(),
      lastTable: "provider", // bare model name — matches no registry entry
      lastId: "p-done",
      status: "in_progress",
    };
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue({
      key: "encryption_key_rotation_progress",
      value: JSON.stringify(legacyMarker),
    });
    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: activeCiphertext }])
      .mockResolvedValueOnce([]);

    const result = await runRotation({ dryRun: false, resume: true });

    // Not skipped: the table is swept from the start.
    expect(prisma.provider.findMany).toHaveBeenCalled();
    expect(result.perColumn["provider.apiKey"]!.visited).toBe(1);
  });

  it("a marker with a non-matching toKeyFingerprint is ignored (fresh sweep)", async () => {
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });
    const staleMarker = {
      fromKeyFingerprint: "deadbeef",
      toKeyFingerprint: "cafef00d", // does NOT match KEY_B fingerprint
      startedAt: new Date().toISOString(),
      lastTable: "provider.apiKey",
      lastId: "p-old",
      status: "in_progress",
    };
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue({
      key: "encryption_key_rotation_progress",
      value: JSON.stringify(staleMarker),
    });

    const result = await runRotation({ dryRun: false, resume: true });

    expect(result.resumedFrom).toBeNull();
  });
});

describe("rotate-encryption-key --dry-run no-write", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("decrypts + classifies + reports but NEVER calls prisma.update / $transaction; marker NOT written", async () => {
    setKeyEnv({ current: KEY_A });
    const legacyCiphertext = encrypt("legacy-for-dryrun");
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    (prisma.provider.findMany as jest.Mock)
      .mockResolvedValueOnce([{ id: "p1", apiKey: legacyCiphertext }])
      .mockResolvedValueOnce([]);

    const result = await runRotation({ dryRun: true, resume: false });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.systemConfig.findFirst).not.toHaveBeenCalled();
    expect(prisma.systemConfig.create).not.toHaveBeenCalled();
    expect(prisma.systemConfig.update).not.toHaveBeenCalled();
    expect(prisma.systemConfig.deleteMany).not.toHaveBeenCalled();
    expect(result.perColumn["provider.apiKey"]!.legacyDetected).toBe(1);
    expect(result.perColumn["provider.apiKey"]!.reEncrypted).toBe(0);
  });
});

describe("rotate-encryption-key — sweep includes soft-deleted BackupDestination (Pitfall 4)", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    stubEmptySweeps();
  });

  it("visits a BackupDestination row with deletedAt IS NOT NULL", async () => {
    setKeyEnv({ current: KEY_A });
    const legacyConfig = JSON.stringify({ type: "local", path: "/backups" });
    const legacyCiphertext = encrypt(legacyConfig);
    setKeyEnv({ current: KEY_B, previous: [KEY_A] });

    const deletedRow = {
      id: "bd-soft-deleted",
      config: legacyCiphertext,
      deletedAt: new Date("2026-01-01").toISOString(),
    };

    (prisma.backupDestination.findMany as jest.Mock)
      .mockResolvedValueOnce([deletedRow])
      .mockResolvedValueOnce([]);

    let capturedWhere: any = null;
    (prisma.$transaction as jest.Mock).mockImplementation(async (cb: any) => {
      const tx = {
        backupDestination: {
          findUnique: jest.fn().mockResolvedValue({ config: legacyCiphertext }),
          update: jest.fn((args: any) => {
            capturedWhere = args.where;
            return {};
          }),
        },
      };
      return cb(tx);
    });

    const result = await runRotation({ dryRun: false, resume: false });

    // The findMany call must NOT include a deletedAt: null filter.
    const findArgs = (prisma.backupDestination.findMany as jest.Mock).mock.calls[0][0];
    expect(JSON.stringify(findArgs)).not.toContain("deletedAt");
    expect(result.perColumn["backupDestination.config"]!.reEncrypted).toBe(1);
    expect(capturedWhere.id).toBe("bd-soft-deleted");
  });
});
