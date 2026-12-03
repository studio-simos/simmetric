// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeModel } from "@/lib/provider-normalize";

describe("normalizeModel — pricing fields", () => {
  it("legge i Decimal del server serializzati come stringa", () => {
    const model = normalizeModel({
      id: "m1",
      name: "claude-sonnet-5",
      inputCostPerToken: "0.0000015",
      outputCostPerToken: "0.000006",
      currency: "EUR",
      lastCostUpdated: "2026-01-01T00:00:00.000Z",
    });

    expect(model).toMatchObject({
      inputCostPerToken: 0.0000015,
      outputCostPerToken: 0.000006,
      currency: "EUR",
      lastCostUpdated: "2026-01-01T00:00:00.000Z",
    });
  });

  it("accetta anche numeri già tipizzati", () => {
    const model = normalizeModel({
      id: "m1",
      name: "claude-sonnet-5",
      inputCostPerToken: 0.0000015,
      outputCostPerToken: 0,
      currency: "USD",
    });

    expect(model?.inputCostPerToken).toBe(0.0000015);
    expect(model?.outputCostPerToken).toBe(0);
    expect(model?.currency).toBe("USD");
  });

  it("normalizza a null i campi assenti", () => {
    const model = normalizeModel({ id: "m1", name: "claude-sonnet-5" });

    expect(model?.inputCostPerToken).toBeNull();
    expect(model?.outputCostPerToken).toBeNull();
    expect(model?.currency).toBeNull();
    expect(model?.lastCostUpdated).toBeNull();
  });

  it("normalizza a null valori null, vuoti o non numerici", () => {
    const model = normalizeModel({
      id: "m1",
      name: "claude-sonnet-5",
      inputCostPerToken: "abc",
      outputCostPerToken: "",
      currency: "",
      lastCostUpdated: 42,
    });

    expect(model?.inputCostPerToken).toBeNull();
    expect(model?.outputCostPerToken).toBeNull();
    expect(model?.currency).toBeNull();
    expect(model?.lastCostUpdated).toBeNull();
  });

  it("rifiuta i numeri non finiti", () => {
    const model = normalizeModel({
      id: "m1",
      name: "claude-sonnet-5",
      inputCostPerToken: "Infinity",
      outputCostPerToken: Number.NaN,
    });

    expect(model?.inputCostPerToken).toBeNull();
    expect(model?.outputCostPerToken).toBeNull();
  });
});
