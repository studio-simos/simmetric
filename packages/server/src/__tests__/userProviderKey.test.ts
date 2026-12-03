// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (COSTS-01, Plan 02 Task 2 / VALIDATION W0) — per-user API key
 * battery: three-touch secret discipline (encrypt-at-write / decrypt-per-call
 * / masked-on-read), cross-user isolation (other user's key → null), audit
 * without key material, never-in-logs grep gate, and the resolver override
 * chain (user key > org key > null) at the provider seam.
 */

import "./helpers/setupEnv";

jest.mock("../services/encryptionService", () => ({
  encrypt: jest.fn((val: string) => `encrypted:${val}`),
  decrypt: jest.fn((val: string) => val.replace(/^encrypted:/, "")),
  maskApiKey: jest.fn((val: string | null) => (val ? `masked:${val.slice(-4)}` : null)),
}));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    userProviderKey: {
      upsert: jest.fn(),
      deleteMany: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    // resolver-integration mocks
    provider: { findUnique: jest.fn(), findFirst: jest.fn() },
    // quick 261116-oxn: sponsor inheritance one level down
    userSponsorship: { findFirst: jest.fn() },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});

import prisma from "../utils/prisma";
import { encrypt, decrypt, maskApiKey } from "../services/encryptionService";
import { logEvent } from "../services/eventLogService";
import {
  setUserProviderKey,
  deleteUserProviderKey,
  listUserProviderKeys,
  resolveUserProviderKey,
  resolveOwnUserProviderKey,
  revokeUserProviderKeysForProvider,
} from "../services/userProviderKeyService";
import { resolveProviderConfig } from "../services/providerService";
import { readFileSync } from "node:fs";
import path from "node:path";

const mockedUpsert = prisma.userProviderKey.upsert as jest.Mock;
const mockedDeleteMany = prisma.userProviderKey.deleteMany as jest.Mock;
const mockedFindMany = prisma.userProviderKey.findMany as jest.Mock;
const mockedFindUnique = prisma.userProviderKey.findUnique as jest.Mock;
const mockedSponsorshipFindFirst = prisma.userSponsorship.findFirst as jest.Mock;

const USER_A = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const USER_B = "0f14d0ab-58cc-4a62-a9e4-1ed26688389b";
const PROVIDER_ID = "prov-openai-001";

beforeEach(() => {
  jest.clearAllMocks();
  // clearAllMocks keeps implementations/return values — each case starts with
  // NO active sponsorship so a stale sponsor row cannot leak across cases.
  mockedSponsorshipFindFirst.mockReset();
});

describe("setUserProviderKey (D-05/D-07)", () => {
  test("encrypts at write and upserts scoped to (userId, providerId)", async () => {
    await setUserProviderKey(USER_A, PROVIDER_ID, "sk-live-secret");
    expect(encrypt).toHaveBeenCalledWith("sk-live-secret");
    expect(mockedUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_providerId: { userId: USER_A, providerId: PROVIDER_ID } },
        update: { apiKeyEncrypted: "encrypted:sk-live-secret" },
        create: { userId: USER_A, providerId: PROVIDER_ID, apiKeyEncrypted: "encrypted:sk-live-secret" },
      }),
    );
  });

  test("audit logs carry NO key material", async () => {
    await setUserProviderKey(USER_A, PROVIDER_ID, "sk-live-secret");
    expect(logEvent).toHaveBeenCalledWith("user", USER_A, "user.apiKey.updated", USER_A, {
      providerId: PROVIDER_ID,
    });
    const logged = JSON.stringify((logEvent as jest.Mock).mock.calls);
    expect(logged).not.toContain("sk-live-secret");
    expect(logged).not.toContain("encrypted:sk-live-secret");
  });
});

describe("deleteUserProviderKey (D-07)", () => {
  test("idempotent deleteMany scoped by userId + providerId", async () => {
    mockedDeleteMany.mockResolvedValue({ count: 1 });
    await deleteUserProviderKey(USER_A, PROVIDER_ID);
    expect(mockedDeleteMany).toHaveBeenCalledWith({ where: { userId: USER_A, providerId: PROVIDER_ID } });
    expect(logEvent).toHaveBeenCalledWith("user", USER_A, "user.apiKey.deleted", USER_A, {
      providerId: PROVIDER_ID,
    });
  });
});

describe("revokeUserProviderKeysForProvider (S-251-07, T-252-34)", () => {
  test("selects, deletes by providerId ONLY, and returns the deleted count", async () => {
    mockedFindMany.mockResolvedValue([
      { userId: USER_A },
      { userId: USER_B },
      { userId: USER_A },
    ]);
    mockedDeleteMany.mockResolvedValue({ count: 3 });

    await expect(
      revokeUserProviderKeysForProvider(PROVIDER_ID, USER_A),
    ).resolves.toBe(3);

    expect(mockedFindMany).toHaveBeenCalledWith({
      where: { providerId: PROVIDER_ID },
      select: { userId: true },
    });
    expect(mockedDeleteMany).toHaveBeenCalledWith({ where: { providerId: PROVIDER_ID } });
    // A whole-provider revocation is not per-user: no userId filter is sent.
    const arg = mockedDeleteMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(Object.keys(arg.where)).toEqual(["providerId"]);
  });

  test("emits one audit event per affected user at delete time, without key material", async () => {
    mockedFindMany.mockResolvedValue([{ userId: USER_A }, { userId: USER_B }]);
    mockedDeleteMany.mockResolvedValue({ count: 2 });

    const count = await revokeUserProviderKeysForProvider(PROVIDER_ID, null);

    // Audit parity: each deleted row is audited by user, independently of any
    // later provider update. Duplicate userIds collapse to one event.
    expect(logEvent).toHaveBeenCalledTimes(2);
    expect(logEvent).toHaveBeenCalledWith(
      "user",
      USER_A,
      "user.apiKey.deleted",
      null,
      { providerId: PROVIDER_ID, reason: "provider.endpoint_changed" },
    );
    expect(logEvent).toHaveBeenCalledWith(
      "user",
      USER_B,
      "user.apiKey.deleted",
      null,
      { providerId: PROVIDER_ID, reason: "provider.endpoint_changed" },
    );
    expect(typeof count).toBe("number");
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toMatch(
      /encrypted|sk-live/,
    );
  });

  test("writes nothing and emits nothing when no personal key exists", async () => {
    mockedFindMany.mockResolvedValue([]);

    await expect(
      revokeUserProviderKeysForProvider(PROVIDER_ID, USER_A),
    ).resolves.toBe(0);
    expect(mockedDeleteMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });
});

describe("listUserProviderKeys — masked-only disclosure (D-07)", () => {
  test("returns maskedKey ONLY — plaintext and ciphertext never leave the service", async () => {
    mockedFindMany.mockResolvedValue([
      { providerId: PROVIDER_ID, apiKeyEncrypted: "encrypted:sk-live-secret", updatedAt: new Date() },
    ]);
    const keys = await listUserProviderKeys(USER_A);
    expect(keys).toHaveLength(1);
    expect(keys[0]?.maskedKey).toBe("masked:cret");
    expect(maskApiKey).toHaveBeenCalledWith("sk-live-secret"); // decrypt-per-call inside the service
    const serialized = JSON.stringify(keys);
    expect(serialized).not.toContain("sk-live-secret");
    expect(serialized).not.toContain("encrypted:");
  });
});

describe("resolveUserProviderKey — generation-seam resolution (D-06)", () => {
  test("own row decrypts PER CALL", async () => {
    mockedFindUnique.mockResolvedValue({ apiKeyEncrypted: "encrypted:sk-own-key" });
    expect(await resolveUserProviderKey(USER_A, PROVIDER_ID)).toBe("sk-own-key");
    expect(decrypt).toHaveBeenCalledWith("encrypted:sk-own-key");
  });

  test("no row (or ANOTHER user's row) → null — cross-user structurally impossible", async () => {
    mockedFindUnique.mockImplementation((args: { where: { userId_providerId: { userId: string } } }) =>
      Promise.resolve(
        args.where.userId_providerId.userId === USER_A ? { apiKeyEncrypted: "encrypted:sk-own-key" } : null,
      ),
    );
    expect(await resolveUserProviderKey(USER_A, PROVIDER_ID)).toBe("sk-own-key");
    // user B's OWN lookup resolves to not-found — never user A's key. The
    // sponsor arm is separate and exercised by the inheritance cases below;
    // the before-beforeEach reset leaves it with no active sponsorship here.
    expect(await resolveUserProviderKey(USER_B, PROVIDER_ID)).toBeNull();
    expect(mockedFindUnique).toHaveBeenCalledWith({
      where: { userId_providerId: { userId: USER_B, providerId: PROVIDER_ID } },
      select: { apiKeyEncrypted: true },
    });
  });

  test("decrypt failure fails OPEN (null → org-key fallback) and logs the PROVIDER only", async () => {
    const { logger } = jest.requireMock("../utils/logger") as { logger: { warn: jest.Mock } };
    mockedFindUnique.mockResolvedValue({ apiKeyEncrypted: "corrupt-ciphertext" });
    (decrypt as jest.Mock).mockImplementationOnce(() => {
      throw new Error("bad decrypt — secret detail");
    });
    expect(await resolveUserProviderKey(USER_A, PROVIDER_ID)).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(PROVIDER_ID));
    // the warn never carries the key material or the error detail
    expect((logger.warn as jest.Mock).mock.calls[0][0]).not.toContain("sk-own-key");
    expect((logger.warn as jest.Mock).mock.calls[0][0]).not.toContain("secret detail");
  });

  test("sub-user with no own key USES the active sponsor's key for the same provider", async () => {
    mockedSponsorshipFindFirst.mockResolvedValue({ sponsorId: USER_A });
    mockedFindUnique.mockImplementation((args: { where: { userId_providerId: { userId: string } } }) =>
      Promise.resolve(
        args.where.userId_providerId.userId === USER_A ? { apiKeyEncrypted: "encrypted:sk-sponsor-key" } : null,
      ),
    );
    expect(await resolveUserProviderKey(USER_B, PROVIDER_ID)).toBe("sk-sponsor-key");
    // deterministic selection: the pair-scoped unique forbids nothing here
    expect(mockedSponsorshipFindFirst).toHaveBeenCalledWith({
      where: { subUserId: USER_B, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { sponsorId: true },
    });
    expect(decrypt).toHaveBeenCalledWith("encrypted:sk-sponsor-key");
  });

  test("own key wins — the sponsorship is never read", async () => {
    mockedFindUnique.mockResolvedValue({ apiKeyEncrypted: "encrypted:sk-own-key" });
    expect(await resolveUserProviderKey(USER_B, PROVIDER_ID)).toBe("sk-own-key");
    expect(mockedSponsorshipFindFirst).not.toHaveBeenCalled();
  });

  test("tombstoned or absent sponsorship → null (org-key fallback)", async () => {
    mockedFindUnique.mockResolvedValue(null);
    mockedSponsorshipFindFirst.mockResolvedValue(null);
    expect(await resolveUserProviderKey(USER_B, PROVIDER_ID)).toBeNull();
  });

  test("active sponsor without a key for this provider → null (org-key fallback)", async () => {
    mockedFindUnique.mockResolvedValue(null);
    mockedSponsorshipFindFirst.mockResolvedValue({ sponsorId: USER_A });
    expect(await resolveUserProviderKey(USER_B, PROVIDER_ID)).toBeNull();
  });

  test("own-row decrypt failure warns and CONTINUES to the sponsor", async () => {
    const { logger } = jest.requireMock("../utils/logger") as { logger: { warn: jest.Mock } };
    mockedFindUnique.mockImplementation((args: { where: { userId_providerId: { userId: string } } }) =>
      Promise.resolve(
        args.where.userId_providerId.userId === USER_A
          ? { apiKeyEncrypted: "encrypted:sk-sponsor-key" }
          : { apiKeyEncrypted: "corrupt-ciphertext" },
      ),
    );
    mockedSponsorshipFindFirst.mockResolvedValue({ sponsorId: USER_A });
    (decrypt as jest.Mock).mockImplementationOnce(() => {
      throw new Error("bad decrypt — secret detail");
    });
    expect(await resolveUserProviderKey(USER_B, PROVIDER_ID)).toBe("sk-sponsor-key");
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(PROVIDER_ID));
    expect((logger.warn as jest.Mock).mock.calls[0][0]).not.toContain("corrupt-ciphertext");
    expect((logger.warn as jest.Mock).mock.calls[0][0]).not.toContain("secret detail");
  });

  test("resolveOwnUserProviderKey is own-only: no sponsor fallback, no sponsorship read", async () => {
    mockedFindUnique.mockResolvedValue(null);
    expect(await resolveOwnUserProviderKey(USER_B, PROVIDER_ID)).toBeNull();
    expect(mockedSponsorshipFindFirst).not.toHaveBeenCalled();
    mockedFindUnique.mockResolvedValue({ apiKeyEncrypted: "encrypted:sk-own-key" });
    expect(await resolveOwnUserProviderKey(USER_B, PROVIDER_ID)).toBe("sk-own-key");
    expect(mockedSponsorshipFindFirst).not.toHaveBeenCalled();
  });
});

describe("resolver override chain (D-06) — resolveProviderConfig with principalUserId", () => {
  const PROVIDER_ROW = {
    id: PROVIDER_ID,
    name: "OpenAI",
    type: "openai",
    baseUrl: "https://api.openai.com",
    apiKey: "encrypted:org-key",
    isEnabled: true,
    isDefault: false,
    models: [
      {
        name: "gpt-x",
        isEnabled: true,
        isAvailable: true,
        temperature: null,
        maxTokens: null,
        displayName: null,
        isLocal: false,
        isEmbedding: false,
      },
    ],
  };

  test("user key OVERRIDES the org key when present", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(PROVIDER_ROW);
    mockedFindUnique.mockResolvedValue({ apiKeyEncrypted: "encrypted:user-key" });
    const config = await resolveProviderConfig(PROVIDER_ID, "gpt-x", USER_A);
    expect(config!.apiKey).toBe("user-key"); // decrypted user key
  });

  test("user WITHOUT a key falls back to the org key (zero behavior change)", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(PROVIDER_ROW);
    mockedFindUnique.mockResolvedValue(null);
    const config = await resolveProviderConfig(PROVIDER_ID, "gpt-x", USER_B);
    expect(config!.apiKey).toBe("org-key");
  });

  test("neither user key nor org key → null (cloud model unusable)", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ ...PROVIDER_ROW, apiKey: null });
    mockedFindUnique.mockResolvedValue(null);
    const config = await resolveProviderConfig(PROVIDER_ID, "gpt-x", USER_B);
    expect(config!.apiKey).toBeNull();
  });
});

describe("secret-discipline grep gate (D-07) — source pinned", () => {
  test("no log/error statement in the key service interpolates key material", () => {
    const src = readFileSync(path.resolve(__dirname, "../services/userProviderKeyService.ts"), "utf8");
    const logLines = src.split("\n").filter((l) => /logger\.(warn|info|error)/.test(l));
    expect(logLines.length).toBeGreaterThan(0);
    for (const line of logLines) {
      expect(line).not.toMatch(/plainKey|apiKeyEncrypted|plaintext/);
    }
  });
});