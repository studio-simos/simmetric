// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

/**
 * licenseUserSeat.test.ts — quick 261001-wgv (max_users license seat limit).
 *
 * Covers the checkUserSeatLimit() decision helper in licenseService with the
 * REAL tierFeatures pipeline (same mocks as licenseOverride.test.ts: logger,
 * license-public-key via the ephemeral test keypair, config/env) so the
 * limit values flow from the shared constants / test JWT / override map:
 *
 *   SEAT-a   community (no key) default 5: count 5 >= 5 → denied with the
 *            frozen 402 body (error/feature/limit/current/tier)
 *   SEAT-b   community: count 4 < 5 → allowed
 *   SEAT-c   enterprise tier JWT: in-memory default Infinity → allowed
 *            WITHOUT a count query (skip arm — count mock throws to prove it)
 *   SEAT-d   enterprise JWT carrying the tool's serialized Infinity
 *            (999999): allowed at any practical count (402 never fires)
 *   SEAT-e   JWT feature overlay narrows the limit: community JWT with
 *            features.max_users 2 → count 2 denied, limit 2 in the body
 *   SEAT-f   setLimitOverride("max_users", 10) wins before the JWT/default
 *            pipeline (plugin boot contract); clearLimitOverrides restores
 *            the community default
 *
 * The helper receives the tx client as a structural parameter — NO prisma
 * import is needed (the caller hands the transactional client in, mirroring
 * the ensureDefaultOrgMembership tx-idiom).
 */

jest.mock("../config/env", () => ({
  getEnv: jest.fn(),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/license-public-key", () => {
  const { getTestPublicKey } = jest.requireActual("./helpers/licenseTestKeys") as typeof import("./helpers/licenseTestKeys");
  return {
    __esModule: true,
    LICENSE_PUBLIC_KEY_PEM: getTestPublicKey(),
  };
});

import {
  initLicense,
  getFeatureLimit,
  checkUserSeatLimit,
  setLimitOverride,
  clearLimitOverrides,
} from "../services/licenseService";
import { getEnv } from "../config/env";
import { signTestLicense } from "./helpers/licenseTestKeys";

function envWith(key: string | undefined) {
  return { LICENSE_KEY: key };
}

/** Structural tx client double whose user.count resolves to `count`. */
function makeTx(count: number) {
  return { user: { count: jest.fn(async () => count) } };
}

/** tx whose count() THROWS — proves a test path never queries the count. */
function makeTxCountMustNotRun() {
  return {
    user: {
      count: jest.fn(async () => {
        throw new Error("tx.user.count must not be called on the skip arm");
      }),
    },
  };
}

describe("quick 261001-wgv — checkUserSeatLimit (max_users license seat limit)", () => {
  beforeEach(() => {
    clearLimitOverrides();
    (getEnv as jest.Mock).mockReturnValue(envWith(undefined));
    initLicense();
  });

  it("SEAT-a: community default 5 — count 5 >= 5 denies with the frozen 402 body", async () => {
    const seat = await checkUserSeatLimit(makeTx(5));
    expect(seat.allowed).toBe(false);
    expect(seat.body).toMatchObject({
      error: "User limit reached. Your license allows up to 5 users.",
      feature: "max_users",
      limit: 5,
      current: 5,
      tier: "community",
    });
  });

  it("SEAT-b: community default 5 — count 4 < 5 allows", async () => {
    const seat = await checkUserSeatLimit(makeTx(4));
    expect(seat.allowed).toBe(true);
  });

  it("SEAT-g: the advisory lock runs through $executeRaw (void return cannot deserialize via $queryRaw)", async () => {
    const tx = {
      user: { count: jest.fn(async () => 4) },
      $executeRaw: jest.fn(async () => 1),
      $queryRaw: jest.fn(async () => {
        throw new Error("$queryRaw must not run the void advisory-lock call");
      }),
    };
    const seat = await checkUserSeatLimit(tx);
    expect(seat.allowed).toBe(true);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("SEAT-c: enterprise tier JWT → in-memory Infinity default → allowed WITHOUT a count query", async () => {
    const licenseKey = signTestLicense({ tier: "enterprise", sub: "Enterprise Corp" });
    (getEnv as jest.Mock).mockReturnValue(envWith(licenseKey));
    initLicense();
    expect(getFeatureLimit("max_users")).toBe(Infinity);

    const seat = await checkUserSeatLimit(makeTxCountMustNotRun());
    expect(seat.allowed).toBe(true);
  });

  it("SEAT-d: enterprise JWT carrying the tool's serialized Infinity (999999) → allowed at any practical count", async () => {
    const licenseKey = signTestLicense({ tier: "enterprise", sub: "Tool-Minted Corp", features: { max_users: 999999 } });
    (getEnv as jest.Mock).mockReturnValue(envWith(licenseKey));
    initLicense();
    // The JWT overlay replaces the in-memory Infinity default with 999999.
    expect(getFeatureLimit("max_users")).toBe(999999);

    const seat = await checkUserSeatLimit(makeTx(999998));
    expect(seat.allowed).toBe(true);
  });

  it("SEAT-e: JWT feature overlay narrows the limit — community features.max_users 2 → count 2 denies with limit 2", async () => {
    const licenseKey = signTestLicense({ tier: "community", sub: "Narrow Corp", features: { max_users: 2 } });
    (getEnv as jest.Mock).mockReturnValue(envWith(licenseKey));
    initLicense();

    const seat = await checkUserSeatLimit(makeTx(2));
    expect(seat.allowed).toBe(false);
    expect(seat.body).toMatchObject({ feature: "max_users", limit: 2, current: 2, tier: "community" });
  });

  it("SEAT-f: setLimitOverride wins over the JWT/default pipeline; clearLimitOverrides restores the default", async () => {
    setLimitOverride("max_users", 10);
    let seat = await checkUserSeatLimit(makeTx(5));
    expect(seat.allowed).toBe(true);

    clearLimitOverrides();
    seat = await checkUserSeatLimit(makeTx(6));
    expect(seat.allowed).toBe(false);
    expect((seat as { body: Record<string, unknown> }).body.limit).toBe(5);

    // The skip arm fires only on true Infinity: the deny above proves the
    // community default (5), not the override (10), is back in charge.
    expect(getFeatureLimit("max_users")).toBe(5);
  });
});