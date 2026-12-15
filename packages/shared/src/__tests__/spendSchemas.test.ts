// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { spendResponseSchema } from "../schemas/spend.schema";
import { spendResponseSchema as barrelSpendResponseSchema } from "../schemas";

const widgetRow = {
  type: "widget" as const,
  id: "widget-1",
  name: "Support bot",
  runs: 12,
  tokens: 4200,
  original: 1.25,
  billed: 1.5,
};

const userRow = {
  type: "user" as const,
  id: "user-1",
  name: null,
  runs: 3,
  tokens: 900,
  original: 2.5,
  billed: null,
};

const validPayload = {
  days: 30,
  currencies: [
    { currency: "USD", original: 1.25, billed: 1.5, principals: [widgetRow] },
    { currency: "EUR", original: 2.5, billed: null, principals: [userRow] },
  ],
  buckets: {
    unpriced: 2,
    nullCurrency: 1,
    orphans: {
      chatless: 0,
      danglingChat: 1,
      softDeletedChat: 0,
    },
  },
  defaultOrg: null,
};

describe("spendResponseSchema", () => {
  it("accepts a two-currency payload with nullable defaultOrg", () => {
    const result = spendResponseSchema.safeParse(validPayload);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.currencies).toHaveLength(2);
      expect(result.data.defaultOrg).toBeNull();
    }
  });

  it("accepts a defaultOrg object", () => {
    const result = spendResponseSchema.safeParse({
      ...validPayload,
      defaultOrg: { bucket: "default-org", rows: 5 },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.defaultOrg).toEqual({ bucket: "default-org", rows: 5 });
    }
  });

  it("accepts softDeletedMessage when absent or non-negative", () => {
    expect(spendResponseSchema.safeParse(validPayload).success).toBe(true);

    const withCount = spendResponseSchema.safeParse({
      ...validPayload,
      buckets: {
        ...validPayload.buckets,
        orphans: { ...validPayload.buckets.orphans, softDeletedMessage: 4 },
      },
    });
    expect(withCount.success).toBe(true);

    const negative = spendResponseSchema.safeParse({
      ...validPayload,
      buckets: {
        ...validPayload.buckets,
        orphans: { ...validPayload.buckets.orphans, softDeletedMessage: -1 },
      },
    });
    expect(negative.success).toBe(false);
    if (!negative.success) {
      expect(
        negative.error.issues.some(
          (issue) => issue.path.join(".") === "buckets.orphans.softDeletedMessage",
        ),
      ).toBe(true);
    }
  });

  it("rejects a payload missing currencies", () => {
    const { currencies: _currencies, ...withoutCurrencies } = validPayload;
    const result = spendResponseSchema.safeParse(withoutCurrencies);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "currencies")).toBe(
        true,
      );
    }
  });

  it("rejects negative counters", () => {
    const result = spendResponseSchema.safeParse({
      ...validPayload,
      buckets: { ...validPayload.buckets, unpriced: -1 },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "buckets.unpriced")).toBe(
        true,
      );
    }
  });

  it("rejects an unknown principal type", () => {
    const result = spendResponseSchema.safeParse({
      ...validPayload,
      currencies: [
        {
          ...validPayload.currencies[0],
          principals: [{ ...widgetRow, type: "team" }],
        },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) => issue.path.join(".") === "currencies.0.principals.0.type",
        ),
      ).toBe(true);
    }
  });

  it("rejects days outside 1..365", () => {
    for (const days of [0, 366]) {
      const result = spendResponseSchema.safeParse({ ...validPayload, days });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((issue) => issue.path.join(".") === "days")).toBe(true);
      }
    }
  });

  it("is reachable through the schemas barrel", () => {
    expect(barrelSpendResponseSchema).toBe(spendResponseSchema);
    expect(barrelSpendResponseSchema.safeParse(validPayload).success).toBe(true);
  });
});
