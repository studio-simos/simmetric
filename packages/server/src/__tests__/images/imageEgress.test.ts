// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-06, D-08) — the destination-keyed egress proof (F4).
 *
 * The guard reads an injected env object, so both arms are pinned without
 * mutating the process environment (CI's air-gap job runs the whole suite
 * with NETWORK_EGRESS_BLOCKED=1). The decision keys on the RESOLVED
 * destination: a provider labelled `a1111` that points at a public host is
 * blocked, a loopback/private one is not, and a cloud-metadata IP is refused
 * unconditionally. IP literals keep the suite network-free.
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

describe("assertImageEgressAllowed (destination-keyed)", () => {
  const blocked = { NETWORK_EGRESS_BLOCKED: "1" };

  it("blocks a provider labelled a1111 when it points at a public destination", async () => {
    // 203.0.113.10 is TEST-NET-3, a public (non-private) literal: no DNS.
    await expect(
      assertImageEgressAllowed("http://203.0.113.10:7860", blocked),
    ).rejects.toMatchObject({ code: "image.egress_blocked" });
  });

  it("permits loopback and RFC1918 destinations even under the switch", async () => {
    await expect(
      assertImageEgressAllowed("http://127.0.0.1:7860", blocked),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertImageEgressAllowed("http://192.168.1.10:7860", blocked),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertImageEgressAllowed("http://10.0.0.5:7860", blocked),
    ).resolves.toBeInstanceOf(URL);
  });

  it("permits a public destination when the switch is off", async () => {
    await expect(
      assertImageEgressAllowed("http://203.0.113.10:7860", {
        NETWORK_EGRESS_BLOCKED: "false",
      }),
    ).resolves.toBeInstanceOf(URL);
  });

  it("always refuses a cloud-metadata IP regardless of the switch", async () => {
    await expect(
      assertImageEgressAllowed("http://169.254.169.254", {}),
    ).rejects.toThrow();
    await expect(
      assertImageEgressAllowed("http://169.254.169.254", blocked),
    ).rejects.toThrow();
  });
});

describe("ambient NETWORK_EGRESS_BLOCKED (the named CI air-gap step)", () => {
  // IN-03 (Phase 263 review): the CI "Image egress proof" step exports the
  // switch but every in-suite call passed an explicit env, so the step proved
  // nothing about the production read of process.env. This case calls the
  // guard with NO env object: it exercises the ambient switch when the job
  // sets it and skips in an ordinary local run.
  const ambientBlocked = isImageEgressBlocked(process.env);

  (ambientBlocked ? it : it.skip)(
    "applies the ambient process.env switch when no env object is passed",
    async () => {
      await expect(
        assertImageEgressAllowed("http://203.0.113.10:7860"),
      ).rejects.toMatchObject({ code: "image.egress_blocked" });
    },
  );
});
