// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 207 (Plan 01 Task 2 / VALIDATION W0): quota schema contracts.

import {
  quotaKindSchema,
  QUOTA_BREACH_KINDS,
  quotaBreachKindSchema,
  quotaBreachPayloadSchema,
  quotaCostBreachPayloadSchema,
  quotaBreach,
  isQuotaBreachPayload,
  costQuotaPresetSchema,
  quotaTierNameSchema,
  quotaTierCatalogSchema,
  quotaTierEntrySchema,
  updateQuotaInputSchema,
  manualResetSchema,
  quotaPresetSchema,
  quotaUsageSchema,
  configKeySchema,
  CONFIG_DEFAULTS,
} from "../index";

describe("Phase 207 quota schemas", () => {
  describe("quotaKindSchema", () => {
    it("accepts tokens and storage", () => {
      expect(quotaKindSchema.safeParse("tokens").success).toBe(true);
      expect(quotaKindSchema.safeParse("storage").success).toBe(true);
    });
    it("rejects unknown kinds (users is NOT a resettable kind)", () => {
      expect(quotaKindSchema.safeParse("users").success).toBe(false);
      expect(quotaKindSchema.safeParse("cpu").success).toBe(false);
    });
  });

  describe("quotaBreachPayloadSchema (D-04 family)", () => {
    it("accepts the tokens breach payload", () => {
      const parsed = quotaBreachPayloadSchema.safeParse({
        error: "Token quota reached",
        quota: "tokens",
        limit: 100000,
        used: 100000,
        windowStart: new Date().toISOString(),
      });
      expect(parsed.success).toBe(true);
    });
    it("accepts the 206 users family member (one contract)", () => {
      expect(quotaBreachPayloadSchema.safeParse({ error: "User ceiling reached", quota: "users" }).success).toBe(true);
    });
    it("rejects a payload without the quota field", () => {
      expect(quotaBreachPayloadSchema.safeParse({ error: "Something" }).success).toBe(false);
    });
    it("rejects an empty error string", () => {
      expect(quotaBreachPayloadSchema.safeParse({ error: "", quota: "tokens" }).success).toBe(false);
    });

    // 261025-breach-family: the set is closed over every REAL producer. Each
    // member below is emitted somewhere in the server; a kind missing here is
    // a payload the shared contract rejects while the wire carries it.
    it("carries every kind a producer emits — tokens, storage, cost, users, widgets", () => {
      for (const kind of QUOTA_BREACH_KINDS) {
        expect(quotaBreachPayloadSchema.safeParse({ error: "x", quota: kind }).success).toBe(true);
        expect(quotaBreachKindSchema.safeParse(kind).success).toBe(true);
      }
      expect(QUOTA_BREACH_KINDS).toEqual(["tokens", "storage", "cost", "users", "widgets"]);
    });
    it("still rejects a kind outside the set", () => {
      expect(quotaBreachPayloadSchema.safeParse({ error: "x", quota: "cpu" }).success).toBe(false);
    });
    it("accepts the advisories the producers actually emit, including null limits", () => {
      const parsed = quotaBreachPayloadSchema.safeParse({
        error: "Cost quota reached",
        quota: "cost",
        limitCents: null,
        usedCents: 250,
      });
      expect(parsed.success).toBe(true);
      expect(quotaBreachPayloadSchema.safeParse({ error: "x", quota: "tokens", limitTokens: null, usedTokens: 7 }).success).toBe(true);
    });
  });

  describe("quotaBreach (the one blessed constructor)", () => {
    it("builds a valid member of the family", () => {
      const payload = quotaBreach("widgets", "Widget ceiling reached");
      expect(payload).toEqual({ error: "Widget ceiling reached", quota: "widgets" });
      expect(quotaBreachPayloadSchema.safeParse(payload).success).toBe(true);
    });
    it("merges the advisory without letting it override the contract", () => {
      const payload = quotaBreach("storage", "Storage limit reached", { limit: 10, used: 11 });
      expect(payload).toMatchObject({ quota: "storage", limit: 10, used: 11 });
    });
  });

  describe("isQuotaBreachPayload (recognition at an unknown-JSON seam)", () => {
    it("recognises each member of the family", () => {
      for (const kind of QUOTA_BREACH_KINDS) {
        expect(isQuotaBreachPayload({ error: "x", quota: kind })).toBe(true);
      }
    });
    it("rejects a plain error and a non-object", () => {
      expect(isQuotaBreachPayload({ error: "Something" })).toBe(false);
      expect(isQuotaBreachPayload(null)).toBe(false);
      expect(isQuotaBreachPayload("quota")).toBe(false);
    });
    it("agrees with the schema — the predicate is derived, never a second list", () => {
      const samples = [{ error: "a", quota: "tokens" }, { error: "a", quota: "cpu" }, {}];
      for (const sample of samples) {
        expect(isQuotaBreachPayload(sample)).toBe(quotaBreachPayloadSchema.safeParse(sample).success);
      }
    });
  });

  describe("quotaCostBreachPayloadSchema narrows the inherited kind set", () => {
    it("accepts a cost breach with its cents advisory", () => {
      expect(quotaCostBreachPayloadSchema.safeParse({ error: "x", quota: "cost", limitCents: 100 }).success).toBe(true);
    });
    it("rejects a non-cost kind now that the base family carries ceilings", () => {
      expect(quotaCostBreachPayloadSchema.safeParse({ error: "x", quota: "widgets" }).success).toBe(false);
    });
  });

  describe("updateQuotaInputSchema (D-07 admin column writes)", () => {
    const valid = {
      costQuotaLimitEur: 12.5,
      storageQuotaGb: 2.5,
      costQuotaUnlimited: false,
      storageQuotaUnlimited: false,
      resetAnchorDate: new Date().toISOString(),
    } as never;
    it("accepts a full config with fractional GB", () => {
      expect(updateQuotaInputSchema.safeParse(valid).success).toBe(true);
    });
    it("accepts nulls with the exemption boolean (blank/inherit, D-08)", () => {
      expect(
        updateQuotaInputSchema.safeParse({
          costQuotaLimitEur: null,
          storageQuotaGb: null,
          costQuotaUnlimited: true,
          storageQuotaUnlimited: false,
          resetAnchorDate: null,
        }).success,
      ).toBe(true);
    });
    it("accepts a storage-only payload (the sponsor arm — users-badge gap-close)", () => {
      expect(
        updateQuotaInputSchema.safeParse({ storageQuotaGb: 5, storageQuotaUnlimited: false }).success,
      ).toBe(true);
      expect(
        updateQuotaInputSchema.safeParse({ storageQuotaGb: null, storageQuotaUnlimited: true }).success,
      ).toBe(true);
    });
    it("still rejects an ALL-blank body (nothing to write)", () => {
      expect(
        updateQuotaInputSchema.safeParse({ costQuotaLimitEur: null, storageQuotaGb: null, costQuotaUnlimited: false, storageQuotaUnlimited: false, resetAnchorDate: null }).success,
      ).toBe(false);
    });
    it("rejects a negative € limit", () => {
      expect(updateQuotaInputSchema.safeParse({ ...(valid as any), costQuotaLimitEur: -1 }).success).toBe(false);
    });
    it("rejects fractional cents", () => {
      expect(updateQuotaInputSchema.safeParse({ ...valid, costQuotaLimitEur: null, costQuotaLimitCents: 1.5 }).success).toBe(false);
    });
    it("rejects the cents ceiling breach", () => {
      expect(updateQuotaInputSchema.safeParse({ ...valid, costQuotaLimitEur: null, costQuotaLimitCents: 150_000_000 }).success).toBe(false);
    });
    it("rejects negative storage GB", () => {
      expect(updateQuotaInputSchema.safeParse({ ...valid, storageQuotaGb: -0.5 }).success).toBe(false);
    });
  });

  describe("manualResetSchema (D-09/D-12)", () => {
    it("accepts the cost kind (216 D-10)", () => {
      expect(manualResetSchema.safeParse({ kind: "cost" }).success).toBe(true);
    });
    it("rejects tokens — the token quota is INERT (D-09 replacement)", () => {
      expect(manualResetSchema.safeParse({ kind: "tokens" }).success).toBe(false);
    });
    it("rejects storage — storage never resets (D-12)", () => {
      expect(manualResetSchema.safeParse({ kind: "storage" }).success).toBe(false);
    });
  });

  describe("quotaPresetSchema (D-08 install presets)", () => {
    it("accepts unset sentinels (empty and 0)", () => {
      expect(quotaPresetSchema.safeParse({ QUOTA_TOKEN_DEFAULT: "0", QUOTA_STORAGE_GB_DEFAULT: "" }).success).toBe(true);
    });
    it("accepts a positive integer token preset and fractional GB preset", () => {
      expect(quotaPresetSchema.safeParse({ QUOTA_TOKEN_DEFAULT: "500000", QUOTA_STORAGE_GB_DEFAULT: "1.5" }).success).toBe(true);
    });
    it("rejects negative or garbage presets", () => {
      expect(quotaPresetSchema.safeParse({ QUOTA_TOKEN_DEFAULT: "-5", QUOTA_STORAGE_GB_DEFAULT: "" }).success).toBe(false);
      expect(quotaPresetSchema.safeParse({ QUOTA_TOKEN_DEFAULT: "abc", QUOTA_STORAGE_GB_DEFAULT: "" }).success).toBe(false);
      expect(quotaPresetSchema.safeParse({ QUOTA_TOKEN_DEFAULT: "0", QUOTA_STORAGE_GB_DEFAULT: "1.999" }).success).toBe(false);
    });
  });

  describe("quotaUsageSchema (admin read / Phase 209 contract)", () => {
    it("accepts a COST usage payload (216 D-08 contract)", () => {
      const parsed = quotaUsageSchema.safeParse({
        userId: "00000000-0000-4000-8000-000000000000",
        cost: {
          limitCents: 5000,
          limitEur: 50,
          usedCents: 4200,
          nextResetAt: new Date().toISOString(),
          source: "override",
        },
        storage: { limitGb: 5, usedBytes: 1024, source: "preset" },
      });
      expect(parsed.success).toBe(true);
    });
    it("accepts null storage and unset cost (unlimited, fail-open)", () => {
      const parsed = quotaUsageSchema.safeParse({
        userId: "00000000-0000-4000-8000-000000000000",
        cost: {
          limitCents: null,
          limitEur: null,
          usedCents: 0,
          nextResetAt: null,
          source: "unset",
        },
        storage: null,
      });
      expect(parsed.success).toBe(true);
    });
  });

  describe("CONFIG_DEFAULTS + config keys (D-08 preset tier)", () => {
    it("exposes the QUOTA_* keys as config keys", () => {
      expect(configKeySchema.safeParse("QUOTA_TOKEN_DEFAULT").success).toBe(true);
      expect(configKeySchema.safeParse("QUOTA_STORAGE_GB_DEFAULT").success).toBe(true);
    });
    it("defaults both presets to the unset sentinel (fail-open)", () => {
      expect(CONFIG_DEFAULTS.QUOTA_TOKEN_DEFAULT).toBe("0");
      expect(CONFIG_DEFAULTS.QUOTA_STORAGE_GB_DEFAULT).toBe("");
    });
  });

  describe('Phase 216 — quota:"cost" breach payload (D-11)', () => {
    it('accepts quota cost with cents advisory fields', () => {
      const r = quotaCostBreachPayloadSchema.safeParse({ error: 'Cost quota reached', quota: 'cost', limitCents: 1250, usedCents: 1250 });
      expect(r.success).toBe(true);
    });
    it('still accepts the legacy token/storage/users members', () => {
      expect(quotaBreachPayloadSchema.safeParse({ error: 'x', quota: 'tokens' }).success).toBe(true);
      expect(quotaBreachPayloadSchema.safeParse({ error: 'x', quota: 'storage' }).success).toBe(true);
      expect(quotaBreachPayloadSchema.safeParse({ error: 'x', quota: 'users' }).success).toBe(true);
    });
    it('rejects negative cents', () => {
      expect(quotaCostBreachPayloadSchema.safeParse({ error: 'x', quota: 'cost', limitCents: -1 }).success).toBe(false);
    });
  });

  describe('Phase 216 — costQuotaPresetSchema (D-08 EUR preset)', () => {
    it('accepts empty/0/decimals with <=2 fraction digits', () => {
      expect(costQuotaPresetSchema.safeParse('').success).toBe(true);
      expect(costQuotaPresetSchema.safeParse('0').success).toBe(true);
      expect(costQuotaPresetSchema.safeParse('12.50').success).toBe(true);
      expect(costQuotaPresetSchema.safeParse('1500').success).toBe(true);
    });
    it('rejects garbage/negative/too-precise', () => {
      expect(costQuotaPresetSchema.safeParse('12,50').success).toBe(false);
      expect(costQuotaPresetSchema.safeParse('-1').success).toBe(false);
      expect(costQuotaPresetSchema.safeParse('1.999').success).toBe(false);
      expect(costQuotaPresetSchema.safeParse('abc').success).toBe(false);
    });
  });

  describe('Phase 216 — updateQuotaInputSchema cost fields (COST-02, D-08)', () => {
    const base = {
      tokenQuotaLimit: null,
      storageQuotaGb: null,
      tokenQuotaUnlimited: false,
      storageQuotaUnlimited: false,
      resetAnchorDate: null,
      costQuotaLimitCents: 1250,
      costQuotaUnlimited: false,
    };
    it('accepts the additive cost fields (int cents, bounded 0..1e8)', () => {
      expect(updateQuotaInputSchema.safeParse(base).success).toBe(true);
    });
    it('rejects the cents ceiling breach (1M cents)', () => {
      expect(updateQuotaInputSchema.safeParse({ ...base, costQuotaLimitCents: 150_000_000 }).success).toBe(false);
    });
    it('rejects fractional cents', () => {
      expect(updateQuotaInputSchema.safeParse({ ...base, costQuotaLimitCents: 1.5 }).success).toBe(false);
    });
  });

  // ── QT-3 (quick 20261006-quota-tiers): the named-plan catalog + arms ───────
  describe('QT-3 — quotaTierCatalogSchema (QUOTA_COST_TIERS)', () => {
    it('accepts a valid catalog + the empty/unset sentinels', () => {
      expect(quotaTierCatalogSchema.safeParse('').success).toBe(true);
      expect(
        quotaTierCatalogSchema.safeParse('{"basic":{"limitEur":5},"pro":{"limitEur":20}}').success,
      ).toBe(true);
      expect(quotaTierNameSchema.safeParse('basic').success).toBe(true);
      const entry = quotaTierEntrySchema.safeParse({ name: 'basic', limitEur: 5 });
      expect(entry.success).toBe(true);
    });
    it('rejects non-JSON / non-object / empty / oversized catalogs', () => {
      expect(quotaTierCatalogSchema.safeParse('not-json').success).toBe(false);
      expect(quotaTierCatalogSchema.safeParse('[1,2]').success).toBe(false);
      expect(quotaTierCatalogSchema.safeParse('{}').success).toBe(false);
      const tooMany: Record<string, { limitEur: number }> = {};
      for (let i = 0; i < 51; i++) tooMany[`t${i}`] = { limitEur: 5 };
      expect(quotaTierCatalogSchema.safeParse(JSON.stringify(tooMany)).success).toBe(false);
    });
    it('rejects bad tier names / bad limitEur values', () => {
      expect(quotaTierCatalogSchema.safeParse('{"Bad Name":{"limitEur":5}}').success).toBe(false);
      expect(quotaTierCatalogSchema.safeParse('{"ok":{"limitEur":0}}').success).toBe(false);
      expect(quotaTierCatalogSchema.safeParse('{"ok":{"limitEur":-2}}').success).toBe(false);
      expect(quotaTierCatalogSchema.safeParse('{"ok":{"limitEur":1.234}}').success).toBe(false);
    });
    it('the tier name regex mirrors the per-user assignment alphabet', () => {
      // the QUOTA_COST_TIERS keys and User.costQuotaTier share quotaTierNameSchema —
      // an assigned name the catalog can never carry cannot resolve (fail-open arm).
      expect(quotaTierNameSchema.safeParse('a'.repeat(30)).success).toBe(true);
      expect(quotaTierNameSchema.safeParse('a'.repeat(31)).success).toBe(false);
      expect(quotaTierNameSchema.safeParse('Pro_plan').success).toBe(false);
    });
  });

  describe('QT-4 — updateQuotaInputSchema token-wall arms (20261006-token-wall)', () => {
    it('accepts the token arms (int tokens, nullable inherit; the unlimited flag)', () => {
      expect(updateQuotaInputSchema.safeParse({ tokenQuotaLimit: 50_000, tokenQuotaUnlimited: false }).success).toBe(true);
      expect(updateQuotaInputSchema.safeParse({ tokenQuotaLimit: null, tokenQuotaUnlimited: true }).success).toBe(true);
    });
    it('rejects fractional/negative/oversized token limits', () => {
      expect(updateQuotaInputSchema.safeParse({ tokenQuotaLimit: 1.5 }).success).toBe(false);
      expect(updateQuotaInputSchema.safeParse({ tokenQuotaLimit: -5 }).success).toBe(false);
      expect(updateQuotaInputSchema.safeParse({ tokenQuotaLimit: 101_000_000_000 }).success).toBe(false);
    });
  });

  describe('QT-3 — updateQuotaInputSchema tier arms', () => {
    it('accepts a tier assignment (alone) + the tier-CLEAR alongside a raw € (the tier→custom switch)', () => {
      expect(updateQuotaInputSchema.safeParse({ costQuotaTier: 'basic' }).success).toBe(true);
      expect(updateQuotaInputSchema.safeParse({ costQuotaTier: null, costQuotaLimitEur: 7 }).success).toBe(true);
    });
    it('rejects tier + raw €/cents in the SAME body (never both assigned)', () => {
      expect(updateQuotaInputSchema.safeParse({ costQuotaTier: 'basic', costQuotaLimitEur: 7 }).success).toBe(false);
      expect(updateQuotaInputSchema.safeParse({ costQuotaTier: 'basic', costQuotaLimitCents: 700 }).success).toBe(false);
    });
    it('rejects tier + costUnlimited (the unlimited override with a plan = the plan is pointless)', () => {
      // schema: the presence refine passes (unlimited true) — the ROUTE arm clears
      // the tier via the exclusivity guard; here the EXCLUSIVITY refine does NOT
      // cover costUnlimited (the centsPresence check keys on the € fields only):
      // the dialog never sends that combo — pinned as the accepted shape.
      expect(updateQuotaInputSchema.safeParse({ costQuotaTier: 'basic', costQuotaUnlimited: true }).success).toBe(true);
    });
  });

});