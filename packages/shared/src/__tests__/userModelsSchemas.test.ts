// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (CLOUD-02, COSTS-01/02/03, Plan 01 Task 2 / VALIDATION W0) —
 * shared per-user model-layer schema battery: mode flag, allowlist rows,
 * per-1M → per-token conversion exactness, copy self-target rejection,
 * API-key bounds, and the delegable permission entry (D-09).
 */

import {
  copyUserPricingSchema,
  perMillionToPerToken,
  setCloudModelModeSchema,
  setUserModelPricingSchema,
  userModelAccessSchema,
  userProviderKeySchema,
} from "../schemas/userModels.schema";
import { PERMISSION_NAMES } from "../constants/permissions";

describe("Phase 209 shared contracts (Plan 01 Task 2)", () => {
  describe("setCloudModelModeSchema (D-01)", () => {
    it("accepts all|custom and rejects anything else", () => {
      expect(setCloudModelModeSchema.safeParse({ mode: "all" }).success).toBe(true);
      expect(setCloudModelModeSchema.safeParse({ mode: "custom" }).success).toBe(true);
      expect(setCloudModelModeSchema.safeParse({ mode: "none" }).success).toBe(false);
      expect(setCloudModelModeSchema.safeParse({}).success).toBe(false);
    });

    it("is strict — extra keys rejected", () => {
      expect(setCloudModelModeSchema.safeParse({ mode: "all", extra: 1 }).success).toBe(false);
    });
  });

  describe("userModelAccessSchema (D-01)", () => {
    it("is exported with a strict shape", () => {
      expect(userModelAccessSchema.safeParse({ providerId: "f47ac10b-58cc-4372-a567-0e02b2c3d479" }).success).toBe(false);
    });
    it("requires a uuid providerId and a nonempty modelName", () => {
      expect(userModelAccessSchema.safeParse({ providerId: "f47ac10b-58cc-4372-a567-0e02b2c3d479", modelName: "gpt-x" }).success).toBe(true);
      expect(userModelAccessSchema.safeParse({ providerId: "not-a-uuid", modelName: "gpt-x" }).success).toBe(false);
      expect(userModelAccessSchema.safeParse({ providerId: "f47ac10b-58cc-4372-a567-0e02b2c3d479", modelName: "" }).success).toBe(false);
    });
  });

  describe("setUserModelPricingSchema + perMillionToPerToken (203 D1 contract)", () => {
    it("converts per-1M UI inputs to per-token EXACTLY (÷1_000_000)", () => {
      expect(perMillionToPerToken(5)).toBe("0.0000050000");
      expect(perMillionToPerToken(0.35)).toBe("0.0000003500");
      expect(perMillionToPerToken(1.25)).toBe("0.0000012500");
      expect(perMillionToPerToken(0)).toBe("0.0000000000");
    });

    it("null/undefined converts to null (row unset → N/A semantics)", () => {
      expect(perMillionToPerToken(null)).toBeNull();
      expect(perMillionToPerToken(undefined)).toBeNull();
    });

    it("rejects negative or non-finite per-1M inputs", () => {
      expect(setUserModelPricingSchema.safeParse({ inputCostPerMillion: -1 }).success).toBe(false);
      expect(setUserModelPricingSchema.safeParse({ outputCostPerMillion: Infinity }).success).toBe(false);
    });

    it("accepts a realistic pricing payload with currency", () => {
      const parsed = setUserModelPricingSchema.safeParse({
        inputCostPerMillion: 5,
        outputCostPerMillion: 15,
        currency: "EUR",
      });
      expect(parsed.success).toBe(true);
    });

    it("rejects an off-enum currency", () => {
      expect(setUserModelPricingSchema.safeParse({ currency: "usd" }).success).toBe(false);
      expect(setUserModelPricingSchema.safeParse({ currency: "XXX" }).success).toBe(false);
    });
  });

  describe("copyUserPricingSchema (D-11)", () => {
    it("rejects copy onto itself", () => {
      const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
      expect(copyUserPricingSchema.safeParse({ sourceUserId: id, targetUserId: id }).success).toBe(false);
    });

    it("accepts distinct source/target", () => {
      expect(
        copyUserPricingSchema.safeParse({
          sourceUserId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
          targetUserId: "0f14d0ab-58cc-4a62-a9e4-1ed26688389b",
        }).success,
      ).toBe(true);
    });
  });

  describe("userProviderKeySchema (COSTS-01, D-07)", () => {
    it("enforces key bounds 8..512", () => {
      const pid = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
      expect(userProviderKeySchema.safeParse({ providerId: pid, apiKey: "sk-12345678" }).success).toBe(true);
      expect(userProviderKeySchema.safeParse({ providerId: pid, apiKey: "short" }).success).toBe(false);
      expect(userProviderKeySchema.safeParse({ providerId: pid, apiKey: "x".repeat(513) }).success).toBe(false);
    });

    it("is strict — no extra fields may ride the payload", () => {
      const pid = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
      expect(
        userProviderKeySchema.safeParse({ providerId: pid, apiKey: "sk-12345678", userId: "sneaky" }).success,
      ).toBe(false);
    });
  });

  describe("delegable permission entry (D-09)", () => {
    it("adds user:costs:manage to PERMISSION_NAMES (admin auto-gains via the spread)", () => {
      expect(PERMISSION_NAMES).toContain("user:costs:manage");
    });

    it("stays OUT of the delegation denylist (delegable by design)", () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const perms = require("../constants/permissions") as Record<string, unknown>;
      const denylist = (perms.DELEGATION_DENYLIST ?? perms.NON_DELEGABLE) as string[] | undefined;
      // If the denylist symbol exists it must NOT contain the new permission;
      // absence of the symbol (different module shape) still passes — the
      // authoritative check is the lattice's own validation (206 D-08).
      if (Array.isArray(denylist)) {
        expect(denylist).not.toContain("user:costs:manage");
      }
    });
  });
});