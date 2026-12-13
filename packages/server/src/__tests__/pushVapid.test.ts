// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * T-267-12 / D-03: the VAPID resolution fail-loud contract.
 *
 * Production with either key unset must throw (an ephemeral generated pair
 * would invalidate every stored subscription on restart); development with
 * no keys generates a pair and warns. The pure `resolveVapidKeys` export is
 * tested directly, so the module-load `initVapid()` side effect is not the
 * only exercisable path.
 */
import "./helpers/setupEnv";

jest.mock("web-push", () => ({
  __esModule: true,
  default: {
    generateVAPIDKeys: jest.fn(() => ({
      publicKey: "generated-public",
      privateKey: "generated-private",
    })),
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn(),
  },
}));

import webpush from "web-push";
import { resolveVapidKeys } from "../routes/push";

const generateVAPIDKeys = webpush.generateVAPIDKeys as jest.Mock;

describe("resolveVapidKeys (VAPID fail-loud)", () => {
  beforeEach(() => {
    generateVAPIDKeys.mockClear();
  });

  it("production + both keys → returns the env pair (no generation)", () => {
    const keys = resolveVapidKeys({
      NODE_ENV: "production",
      VAPID_PUBLIC_KEY: "pub",
      VAPID_PRIVATE_KEY: "priv",
    });
    expect(keys).toEqual({ publicKey: "pub", privateKey: "priv" });
    expect(generateVAPIDKeys).not.toHaveBeenCalled();
  });

  it("production + both keys missing → throws an actionable error", () => {
    expect(() => resolveVapidKeys({ NODE_ENV: "production" })).toThrow(
      /VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set in production/,
    );
    expect(generateVAPIDKeys).not.toHaveBeenCalled();
  });

  it("production + only one key missing → throws naming the missing key", () => {
    expect(() =>
      resolveVapidKeys({
        NODE_ENV: "production",
        VAPID_PUBLIC_KEY: "pub",
      }),
    ).toThrow(/VAPID_PRIVATE_KEY must be set in production/);
  });

  it("development + no keys → generates an ephemeral pair", () => {
    const keys = resolveVapidKeys({ NODE_ENV: "development" });
    expect(keys).toEqual({ publicKey: "generated-public", privateKey: "generated-private" });
    expect(generateVAPIDKeys).toHaveBeenCalledTimes(1);
  });
});
