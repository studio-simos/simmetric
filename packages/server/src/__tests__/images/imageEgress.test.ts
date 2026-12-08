// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-06, D-08) — the egress fail-closed proof.
 *
 * The guard reads an injected env object, so both arms are pinned without
 * mutating the process environment (CI's air-gap job runs the whole suite
 * with NETWORK_EGRESS_BLOCKED=1). A1111 is local and is never blocked.
 */

import "../helpers/setupEnv";

import {
  assertImageEgressAllowed,
  isImageEgressBlocked,
} from "../../services/images/egressGuard";

describe("isImageEgressBlocked", () => {
  it("is false when the switch is absent or a falsy string form", () => {
    expect(isImageEgressBlocked({})).toBe(false);
    for (const value of ["false", "0", "no", "off", "", " FALSE "]) {
      expect(isImageEgressBlocked({ NETWORK_EGRESS_BLOCKED: value })).toBe(false);
    }
  });

  it("is true for a truthy string form", () => {
    for (const value of ["1", "true", "yes", "on", "TRUE"]) {
      expect(isImageEgressBlocked({ NETWORK_EGRESS_BLOCKED: value })).toBe(true);
    }
  });
});

describe("assertImageEgressAllowed", () => {
  it("throws image.egress_blocked for openai and gemini under the air gap", () => {
    const env = { NETWORK_EGRESS_BLOCKED: "1" };
    expect(() => assertImageEgressAllowed("openai", env)).toThrow(
      expect.objectContaining({ code: "image.egress_blocked" }),
    );
    expect(() => assertImageEgressAllowed("gemini", env)).toThrow(
      expect.objectContaining({ code: "image.egress_blocked" }),
    );
  });

  it("permits remote engines when the switch is off", () => {
    expect(() =>
      assertImageEgressAllowed("openai", { NETWORK_EGRESS_BLOCKED: "false" }),
    ).not.toThrow();
    expect(() => assertImageEgressAllowed("gemini", {})).not.toThrow();
  });

  it("never blocks the local A1111 engine", () => {
    expect(() =>
      assertImageEgressAllowed("a1111", { NETWORK_EGRESS_BLOCKED: "1" }),
    ).not.toThrow();
  });
});
