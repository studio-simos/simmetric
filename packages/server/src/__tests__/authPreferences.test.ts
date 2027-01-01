// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-02, Plan 02 Task 3 / VALIDATION W0) — auth policy toggle
 * battery: per-request getSetting resolution (DB > ENV > default), the
 * ceiling sentinel, and updateSettings accepting the new keys.
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    systemConfig: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      upsert: jest.fn(async () => ({})),
      create: jest.fn(async (args: { data: { key: string; value: string } }) => args.data),
    },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

import prisma from "../utils/prisma";
import {
  getOrgUserCeiling,
  isResetViaEmailEnabled,
  isSelfRegistrationEnabled,
  updateSettings,
} from "../services/systemConfigService";

const mockedPrisma = prisma as unknown as {
  systemConfig: { findFirst: jest.Mock; findMany: jest.Mock; upsert: jest.Mock; create: jest.Mock };
};

describe("Phase 208 auth policy helpers (AUTH-02/D-13/D-14)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of ["AUTH_RESET_VIA_EMAIL", "ALLOW_REGISTRATION", "ORG_USER_CEILING"]) {
      delete process.env[key];
    }
  });

  describe("isResetViaEmailEnabled (D-15)", () => {
    it("default tier resolves false (feature dark-launches OFF per AUTH-02)", async () => {
      expect(await isResetViaEmailEnabled()).toBe(false);
    });

    it("DB tier wins without reboot (ENV fills only empty chains — repo doctrine)", async () => {
      // DB tier: findFirst resolves a row → the toggle flips without reboot.
      mockedPrisma.systemConfig.findFirst.mockResolvedValueOnce({
        key: "AUTH_RESET_VIA_EMAIL",
        value: "true",
      });
      expect(await isResetViaEmailEnabled()).toBe(true);
      // Back to default when the DB row is absent again.
      expect(await isResetViaEmailEnabled()).toBe(false);
    });
  });

  describe("isSelfRegistrationEnabled (CLOUD-05/D-13)", () => {
    it("default tier resolves false (Phase 288 D-02: shared default flipped to false)", async () => {
      expect(await isSelfRegistrationEnabled()).toBe(false);
    });

    it("DB 'true' opens registration without reboot", async () => {
      delete process.env.ALLOW_REGISTRATION;
      mockedPrisma.systemConfig.findFirst.mockResolvedValueOnce({
        key: "ALLOW_REGISTRATION",
        value: "true",
      });
      expect(await isSelfRegistrationEnabled()).toBe(true);
    });

    it("DB 'false' closes registration without reboot", async () => {
      delete process.env.ALLOW_REGISTRATION;
      mockedPrisma.systemConfig.findFirst.mockResolvedValueOnce({
        key: "ALLOW_REGISTRATION",
        value: "false",
      });
      expect(await isSelfRegistrationEnabled()).toBe(false);
    });
  });

  describe("getOrgUserCeiling (D-14)", () => {
    it("unset → null (unlimited, fail-open for registration)", async () => {
      expect(await getOrgUserCeiling()).toBeNull();
    });

    it("positive integer caps the org member count; invalid values resolve unlimited", async () => {
      mockedPrisma.systemConfig.findFirst.mockResolvedValueOnce({
        key: "ORG_USER_CEILING",
        value: "50",
      });
      expect(await getOrgUserCeiling()).toBe(50);

      mockedPrisma.systemConfig.findFirst.mockResolvedValueOnce({
        key: "ORG_USER_CEILING",
        value: "not-a-number",
      });
      expect(await getOrgUserCeiling()).toBeNull();
    });
  });

  describe("updateSettings accepts the Phase 208 keys", () => {
    it("writes AUTH_RESET_VIA_EMAIL + ORG_USER_CEILING via the existing settings PUT shape", async () => {
      mockedPrisma.systemConfig.upsert.mockResolvedValue({});
      const result = await updateSettings([
        { key: "AUTH_RESET_VIA_EMAIL", value: "true" },
        { key: "ORG_USER_CEILING", value: "100" },
      ]);
      expect(result.rejected).toEqual([]);
      expect(mockedPrisma.systemConfig.create).toHaveBeenCalledTimes(2);
      expect(result.updated.map((s) => s.key).sort()).toEqual(["AUTH_RESET_VIA_EMAIL", "ORG_USER_CEILING"]);
    });

    it("rejects ALWAYS_READONLY keys as before (no relaxation)", async () => {
      const result = await updateSettings([{ key: "JWT_SECRET", value: "x" }]);
      expect(result.rejected).toEqual(["JWT_SECRET"]);
    });
  });
});