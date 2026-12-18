// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeSpendResponse } from "@/lib/analytics-normalize";
import { queryKeys } from "@/lib/query-keys";

function zeroBuckets() {
  return {
    unpriced: 0,
    nullCurrency: 0,
    orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
  };
}

describe("normalizeSpendResponse", () => {
  it("accetta un payload valido con defaultOrg null e preserva il billed null", () => {
    const payload = {
      days: 30,
      currencies: [
        {
          currency: "USD",
          original: 10.5,
          billed: 9.25,
          principals: [
            {
              type: "widget",
              id: "w1",
              name: "Bot",
              runs: 3,
              tokens: 120,
              original: 10.5,
              billed: null,
            },
          ],
        },
      ],
      buckets: { ...zeroBuckets(), unpriced: 2, nullCurrency: 1 },
      defaultOrg: null,
    };
    expect(normalizeSpendResponse(payload)).toEqual(payload);
  });

  it("accetta defaultOrg esplicito e softDeletedMessage quando fornito", () => {
    const payload = {
      days: 7,
      currencies: [],
      buckets: {
        unpriced: 0,
        nullCurrency: 0,
        orphans: { chatless: 1, danglingChat: 0, softDeletedChat: 2, softDeletedMessage: 4 },
      },
      defaultOrg: { bucket: "default-org", rows: 5 },
    };
    expect(normalizeSpendResponse(payload)).toEqual(payload);
  });

  it("distingue illeggibile da vuoto: array vuoto e bucket a zero è valido", () => {
    expect(
      normalizeSpendResponse({
        days: 30,
        currencies: [],
        buckets: zeroBuckets(),
        defaultOrg: null,
      }),
    ).toEqual({
      days: 30,
      currencies: [],
      buckets: zeroBuckets(),
      defaultOrg: null,
    });
    expect(normalizeSpendResponse({ nope: true })).toBeNull();
    expect(normalizeSpendResponse(null)).toBeNull();
    expect(normalizeSpendResponse([])).toBeNull();
    expect(normalizeSpendResponse("x")).toBeNull();
  });

  it("rifiuta i contenitori malformati", () => {
    const base = { days: 30, currencies: [], buckets: zeroBuckets(), defaultOrg: null };
    expect(normalizeSpendResponse({ ...base, days: "30" })).toBeNull();
    expect(normalizeSpendResponse({ ...base, currencies: {} })).toBeNull();
    expect(normalizeSpendResponse({ ...base, buckets: { unpriced: 0 } })).toBeNull();
    expect(
      normalizeSpendResponse({
        ...base,
        buckets: { ...zeroBuckets(), orphans: { chatless: 0, danglingChat: 0 } },
      }),
    ).toBeNull();
    expect(normalizeSpendResponse({ ...base, defaultOrg: { bucket: "other", rows: 1 } })).toBeNull();
    expect(normalizeSpendResponse({ ...base, defaultOrg: { bucket: "default-org" } })).toBeNull();
    expect(
      normalizeSpendResponse({
        ...base,
        currencies: [
          { currency: "", original: 1, billed: null, principals: [] },
        ],
      }),
    ).toBeNull();
    expect(
      normalizeSpendResponse({
        ...base,
        currencies: [
          { currency: "USD", original: 1, billed: null, principals: "nope" },
        ],
      }),
    ).toBeNull();
    expect(
      normalizeSpendResponse({
        ...base,
        currencies: [
          { currency: "USD", original: 1, billed: "bad", principals: [] },
        ],
      }),
    ).toBeNull();
  });

  it("collassa i nomi vuoti a null e scarta le righe principal invalide", () => {
    const payload = {
      days: 30,
      currencies: [
        {
          currency: "EUR",
          original: 3,
          billed: 2,
          principals: [
            { type: "user", id: "u1", name: "   ", runs: 1, tokens: 5, original: 3, billed: 2 },
            { type: "unknown", id: "x", name: "X", runs: 1, tokens: 1, original: 1, billed: 1 },
            { type: "user", name: "senza-id", runs: 1, tokens: 1, original: 1, billed: 1 },
            { type: "widget", id: 42, name: "id-non-string", runs: 1, tokens: 1, original: 1, billed: 1 },
            { type: "user", id: "u-null-original", name: "null-original", runs: 1, tokens: 1, original: null, billed: 2 },
            { type: "user", id: "u-missing-tokens", name: "missing-tokens", runs: 1, original: 1, billed: 2 },
            { type: "user", id: "u-bad-runs", name: "bad-runs", runs: "1", tokens: 1, original: 1, billed: 2 },
            { type: "unattributed", id: "", name: null, runs: 1, tokens: 2, original: 1, billed: null },
          ],
        },
      ],
      buckets: zeroBuckets(),
      defaultOrg: null,
    };
    expect(normalizeSpendResponse(payload)).toEqual({
      days: 30,
      currencies: [
        {
          currency: "EUR",
          original: 3,
          billed: 2,
          principals: [
            { type: "user", id: "u1", name: null, runs: 1, tokens: 5, original: 3, billed: 2 },
            { type: "unattributed", id: "", name: null, runs: 1, tokens: 2, original: 1, billed: null },
          ],
        },
      ],
      buckets: zeroBuckets(),
      defaultOrg: null,
    });
  });
});

describe("queryKeys.analytics.spend", () => {
  it("include il periodo nella chiave", () => {
    expect(queryKeys.analytics.spend(30)).toEqual(["analytics", "spend", 30]);
    expect(queryKeys.analytics.spend(7)).toEqual(["analytics", "spend", 7]);
  });
});
