// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeQuotaUsage } from "@/lib/quota-normalize";

const payload = {
  userId: "u1",
  resetAnchorDate: "2026-11-01T00:00:00.000Z",
  tokens: { limit: 100, used: 10, source: "preset" },
  cost: {
    limitCents: 5000,
    limitEur: 50,
    usedCents: 1250,
    nextResetAt: "2026-12-01T00:00:00.000Z",
    source: "tier",
    tier: "Standard",
  },
  storage: { limitGb: 10, usedBytes: 2_500_000_000, source: "preset" },
};

describe("normalizeQuotaUsage", () => {
  it("legge token, costo e spazio con le loro sorgenti", () => {
    expect(normalizeQuotaUsage(payload)).toEqual({
      userId: "u1",
      resetAnchorDate: "2026-11-01T00:00:00.000Z",
      cost: {
        limitCents: 5000,
        limitEur: 50,
        usedCents: 1250,
        nextResetAt: "2026-12-01T00:00:00.000Z",
        source: "tier",
        tier: "Standard",
      },
      tokens: { limit: 100, used: 10, source: "preset" },
      storage: { limitGb: 10, usedBytes: 2_500_000_000, source: "preset" },
    });
  });

  it("un blocco token assente resta null, non zero", () => {
    const { tokens: _tokens, ...withoutTokens } = payload;
    expect(normalizeQuotaUsage(withoutTokens)?.tokens).toBeNull();
  });

  it("un limite token null sopravvive", () => {
    const usage = normalizeQuotaUsage({
      ...payload,
      tokens: { ...payload.tokens, limit: null, source: "unset" },
    });
    expect(usage?.tokens?.limit).toBeNull();
    expect(usage?.tokens?.source).toBe("unset");
  });

  it("un'ancora assente resta null", () => {
    const { resetAnchorDate: _anchor, ...withoutAnchor } = payload;
    expect(normalizeQuotaUsage(withoutAnchor)?.resetAnchorDate).toBeNull();
  });

  it("un limite assente resta null, non zero", () => {
    const usage = normalizeQuotaUsage({
      ...payload,
      cost: { ...payload.cost, limitCents: null, limitEur: null, source: "unset" },
    });
    expect(usage?.cost.limitCents).toBeNull();
    expect(usage?.cost.usedCents).toBe(1250);
  });

  it("una data illeggibile diventa null", () => {
    const usage = normalizeQuotaUsage({
      ...payload,
      cost: { ...payload.cost, nextResetAt: "non una data" },
    });
    expect(usage?.cost.nextResetAt).toBeNull();
  });

  it("un payload senza costo non è una quota", () => {
    expect(normalizeQuotaUsage({ storage: null })).toBeNull();
    expect(normalizeQuotaUsage(null)).toBeNull();
  });

  it("uno spazio assente resta assente, non zero", () => {
    expect(normalizeQuotaUsage({ ...payload, storage: null })?.storage).toBeNull();
  });

  it("un consumo non numerico vale zero", () => {
    const usage = normalizeQuotaUsage({
      ...payload,
      cost: { ...payload.cost, usedCents: "tanto" },
    });
    expect(usage?.cost.usedCents).toBe(0);
  });

  it("una sorgente sconosciuta degrada a unset", () => {
    const usage = normalizeQuotaUsage({
      ...payload,
      cost: { ...payload.cost, source: "boh" },
    });
    expect(usage?.cost.source).toBe("unset");
  });
});
