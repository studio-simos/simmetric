// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it, beforeEach, vi } from "vitest";

import { readActiveModel, writeActiveModel } from "@/lib/model-preference";

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("model preference", () => {
  it("scrive e rilegge la scelta", () => {
    writeActiveModel({ providerId: "p1", model: "m1" });
    expect(readActiveModel()).toEqual({ providerId: "p1", model: "m1" });
  });

  it("assenza o JSON rotto valgono null", () => {
    expect(readActiveModel()).toBeNull();
    window.localStorage.setItem("simmetric.activeModel", "{rotto");
    expect(readActiveModel()).toBeNull();
    window.localStorage.setItem("simmetric.activeModel", '{"providerId":""}');
    expect(readActiveModel()).toBeNull();
  });

  it("cancellare riporta al predefinito", () => {
    writeActiveModel({ providerId: "p1", model: "m1" });
    writeActiveModel(null);
    expect(readActiveModel()).toBeNull();
  });

  it("uno storage che rifiuta non lancia", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(() => writeActiveModel({ providerId: "p1", model: "m1" })).not.toThrow();
  });
});
