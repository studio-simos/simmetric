// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 221 (INSTLIC) — instance-license slot service battery.
 *
 * Covers the THREE consumers of the instance-slot contract:
 *  1. `resolveInstanceLicenseFromDB` slot arm (boot + paste-apply) — priority
 *     over the plugin-row arm, fall-through parity on every unusable slot
 *     arm (missing / invalid ciphertext / plugin_bound / community_tier /
 *     expired),
 *  2. `verifyInstanceLicenseKey` — the closed-enum reject matrix the paste
 *     route consumes,
 *  3. `getInstanceLicenseStatus` — the source-precedence status (the GET
 *     route shape), including the slot reason pass-through.
 *
 * Test idiom (license.test.ts / pluginLicense.test.ts): the EMBEDDED
 * production public key is jest-mocked onto the ephemeral licenseTestKeys
 * pair — no env override, no committed secrets. The encryptionService stays
 * REAL (JWT_SECRET in .env.test drives the deterministic legacy scrypt
 * derivation). The prisma singleton + redisService + config/env are module
 * mocks; getSetting's global-resolution arm rides the prisma mock.
 */

jest.mock("../services/license-public-key", () => {
  const { getTestPublicKey } = jest.requireActual("./helpers/licenseTestKeys");
  return { __esModule: true, LICENSE_PUBLIC_KEY_PEM: getTestPublicKey() };
});

jest.mock("../config/env", () => {
  const state: Record<string, unknown> = {
    LICENSE_KEY: undefined as string | undefined,
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://test:test@localhost:5432/test",
  };
  return {
    __esModule: true,
    getEnv: jest.fn(() => state),
    // mutation handle for the env arm tests (status: env arm)
    __setState: (patch: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(patch)) state[k] = v;
    },
    ENV_PATH: "/fake/path/.env",
    clearEnvCache: jest.fn(),
  };
});

jest.mock("../services/redisService", () => ({
  __esModule: true,
  getRedis: jest.fn(() => null),
}));

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    pluginInstall: {
      findFirst: jest.fn(),
    },
    systemConfig: {
      findFirst: jest.fn(),
      deleteMany: jest.fn(),
    },
    organizationMember: {
      findFirst: jest.fn().mockResolvedValue({ organizationId: "org-default" }),
    },
  },
}));

import prisma from "../utils/prisma";
import { encrypt, decrypt } from "../services/encryptionService";
import {
  resolveInstanceLicenseFromDB,
  verifyInstanceLicenseKey,
  getInstanceLicenseStatus,
} from "../services/pluginLicenseService";
import {
  initLicense,
  getLicenseInfo,
  setLimitOverride,
  clearLimitOverrides,
} from "../services/licenseService";
import { signTestLicense } from "./helpers/licenseTestKeys";
import { getEnv } from "../config/env";

const prismaMock = prisma as unknown as {
  pluginInstall: { findFirst: jest.Mock };
  systemConfig: { findFirst: jest.Mock; deleteMany: jest.Mock };
};

/** The slot license JWT (unclaimed instance contract, test keypair). */
function mintInstanceJwt(opts: { tier?: string; plugin?: string; expiresIn?: number } = {}) {
  const payload: Record<string, unknown> = {
    tier: opts.tier ?? "enterprise",
    sub: "ACME SpA",
  };
  if (opts.plugin !== undefined) payload.plugin = opts.plugin;
  return signTestLicense(payload, { expiresIn: opts.expiresIn ?? 365 * 24 * 3600 });
}

/** Point the slot read at a ciphertext (or unset it). */
function slotValue(cipher: string | null) {
  (prismaMock.systemConfig.findFirst as jest.Mock).mockResolvedValue(
    cipher ? { key: "INSTANCE_LICENSE", value: cipher, organizationId: null } : null,
  );
}

/** A verified platform-row arm fixture (rows win when the slot misses). */
function rowValue(jwt: string | null) {
  (prismaMock.pluginInstall.findFirst as jest.Mock).mockResolvedValue(
    jwt
      ? {
          id: "row-1",
          licenseKeyEncrypted: encrypt(jwt),
          licenseStatus: "verified",
          packageName: "@simmetric-chat/foo-plugin",
        }
      : null,
  );
}

beforeAll(() => {
  process.env.JWT_SECRET = "test-jwt-secret-for-unit-tests-32ch";
});

beforeEach(() => {
  jest.clearAllMocks();
  clearLimitOverrides();
  // Fresh Community cache per test: initLicense clears the overrides map +
  // rebuilds from the env mock (LICENSE_KEY undefined by default).
  initLicense();
});

describe("resolveInstanceSlotLicense (via resolveInstanceLicenseFromDB)", () => {
  it("slot verified + enterprise + unclaimed → applied, plugin-row arm NOT consulted", async () => {
    const jwt = mintInstanceJwt();
    slotValue(encrypt(jwt));
    // A row arm payload that MUST NOT run: the spy proves the early return.
    rowValue(signTestLicense({ tier: "enterprise", sub: "ShouldNotApply", plugin: "@simmetric-chat/foo-plugin" }));

    (prismaMock.pluginInstall.findFirst as jest.Mock).mockClear();
    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().tier).toBe("enterprise");
    expect(getLicenseInfo().licensee).toBe("ACME SpA");
    // The row arm never consulted — the slot won the priority.
    expect(prismaMock.pluginInstall.findFirst as jest.Mock).not.toHaveBeenCalled();
  });

  it("slot MISSING (no row) → plugin-row fallback arm runs (pre-221 behavior parity)", async () => {
    slotValue(null);
    rowValue(signTestLicense({ tier: "enterprise", sub: "Row Licensee", plugin: "@simmetric-chat/foo-plugin" }));

    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().tier).toBe("enterprise");
    expect(getLicenseInfo().licensee).toBe("Row Licensee");
  });

  it("slot ciphertext corrupt → invalid → falls through to the row arm", async () => {
    slotValue("not-even-ciphertext");
    rowValue(signTestLicense({ tier: "enterprise", sub: "Row Licensee", plugin: "@simmetric-chat/foo-plugin" }));

    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().licensee).toBe("Row Licensee");
  });

  it("slot JWT plugin-BOUND → plugin_bound → falls through to the row arm", async () => {
    slotValue(encrypt(mintInstanceJwt({ plugin: "@simmetric-chat/foo-plugin" })));
    rowValue(signTestLicense({ tier: "enterprise", sub: "Row Licensee", plugin: "@simmetric-chat/foo-plugin" }));

    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().licensee).toBe("Row Licensee");
  });

  it("slot JWT community tier → community_tier → falls through (no instance elevation)", async () => {
    slotValue(encrypt(mintInstanceJwt({ tier: "community" })));
    rowValue(null);

    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().tier).toBe("community");
  });

  it("slot JWT expired → expired → falls through; empty row arm keeps the env state", async () => {
    slotValue(encrypt(mintInstanceJwt({ expiresIn: -3600 })));
    rowValue(null);

    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().tier).toBe("community");
  });

  it("slot with tampered signature (other key) → bad-signature folds to invalid → falls through", async () => {
    // Signature surgery: flip one byte of the signature segment + extend it —
    // the RS256 check MUST fail.
    const base = signTestLicense({ tier: "enterprise", sub: "Forged" });
    const parts = base.split(".");
    const sig = (parts[2] as string);
    slotValue(encrypt(`${parts[0]}.${parts[1]}.${"A" + sig.slice(1) + "z"}`));
    rowValue(null);

    await resolveInstanceLicenseFromDB();

    expect(getLicenseInfo().tier).toBe("community");
  });
});

describe("verifyInstanceLicenseKey — paste-route closed-enum matrix", () => {
  it("ok: enterprise + unclaimed", () => {
    const verdict = verifyInstanceLicenseKey(mintInstanceJwt());
    expect(verdict).toMatchObject({ ok: true, payload: { tier: "enterprise", sub: "ACME SpA" } });
    expect(verdict.ok ? verdict.payload.plugin : undefined).toBeUndefined();
  });

  it("plugin_bound: RS256-valid but carries a plugin claim", () => {
    const verdict = verifyInstanceLicenseKey(mintInstanceJwt({ plugin: "any/pkg" }));
    expect(verdict).toEqual({ ok: false, reason: "plugin_bound" });
  });

  it("community_tier: RS256-valid, unclaimed, tier=community", () => {
    const verdict = verifyInstanceLicenseKey(mintInstanceJwt({ tier: "community" }));
    expect(verdict).toEqual({ ok: false, reason: "community_tier" });
  });

  it("expired", () => {
    const verdict = verifyInstanceLicenseKey(mintInstanceJwt({ expiresIn: -3600 }));
    expect(verdict).toEqual({ ok: false, reason: "expired" });
  });

  it("invalid: malformed JWT string", () => {
    expect(verifyInstanceLicenseKey("not.a.jwt")).toEqual({ ok: false, reason: "invalid" });
  });

  it("invalid: bad signature (unrelated keypair)", () => {
    const jwt = jwtSignWithOtherKey();
    expect(verifyInstanceLicenseKey(jwt)).toEqual({ ok: false, reason: "invalid" });
  });

  it("empty string never reaches verify (route-side trim + min(1))", () => {
    expect(verifyInstanceLicenseKey("")).toEqual({ ok: false, reason: "invalid" });
  });

  function jwtSignWithOtherKey(): string {
    // sign with a DIFFERENT key than the mocked test keypair: flip the
    // signature segment's last characters so verification must fail.
    const base = signTestLicense({ tier: "enterprise", sub: "X" });
    const parts = base.split(".");
    const last = parts[2] as string;
    const flipped = (last[last.length - 1] === "A" ? "B" : "A") + last.slice(1) + "z";
    return `${parts[0]}.${parts[1]}.${flipped}`;
  }
});

describe("getInstanceLicenseStatus — source precedence status", () => {
  it("slot wins when verified", async () => {
    slotValue(encrypt(mintInstanceJwt()));
    rowValue(signTestLicense({ tier: "enterprise", sub: "Row Licensee", plugin: "@simmetric-chat/foo-plugin" }));

    const status = await getInstanceLicenseStatus();

    expect(status).toMatchObject({
      source: "slot",
      tier: "enterprise",
      licensee: "ACME SpA",
      reason: "ok",
      envLicenseKeyPresent: false,
    });
  });

  it("slot unusable → plugin row wins (same gates as the resolver)", async () => {
    slotValue(encrypt(mintInstanceJwt({ plugin: "@simmetric-chat/foo-plugin" })));
    rowValue(signTestLicense({ tier: "enterprise", sub: "Row Licensee", plugin: "@simmetric-chat/foo-plugin" }));

    const status = await getInstanceLicenseStatus();

    expect(status).toMatchObject({ source: "plugin", tier: "enterprise", licensee: "Row Licensee", reason: "plugin_bound" });
  });

  it("slot + row missing, ENV LICENSE_KEY valid → source env", async () => {
    const envState = (getEnv as jest.Mock);
    // getEnv is mocked above; the env object mutates in place via the same
    // reference the service closure captured — patch LICENSE_KEY for this arm.
    const env = envState() as Record<string, unknown>;
    (env as Record<string, unknown>).LICENSE_KEY = mintInstanceJwt();

    slotValue(null);
    rowValue(null);

    const status = await getInstanceLicenseStatus();

    expect(status).toMatchObject({ source: "env", tier: "enterprise", licensee: "ACME SpA", envLicenseKeyPresent: true });

    // restore
    (env as Record<string, unknown>).LICENSE_KEY = undefined;
  });

  it("nothing configured → community + the slot reason surfaced + env presence flag", async () => {
    slotValue(encrypt(mintInstanceJwt({ expiresIn: -3600 })));
    rowValue(null);

    const status = await getInstanceLicenseStatus();

    expect(status).toMatchObject({
      source: "community",
      tier: "community",
      licensee: null,
      expiresAt: null,
      reason: "expired",
      envLicenseKeyPresent: false,
    });
  });

  it("env key present but INVALID → env arm skipped → community (env key still flagged present)", async () => {
    const envState = getEnv() as unknown as Record<string, unknown>;
    envState.LICENSE_KEY = "not.a.jwt";

    slotValue(null);
    rowValue(null);

    const status = await getInstanceLicenseStatus();

    expect(status).toMatchObject({ source: "community", tier: "community", reason: "missing", envLicenseKeyPresent: true });

    envState.LICENSE_KEY = undefined;
  });
});

describe("runtime paste contract — overrides discipline (INSTLIC-03)", () => {
  it("the apply path NEVER touches the loader-injected overrides map", async () => {
    // Simulate the enterprise loader's boot injection.
    setLimitOverride("max_workspaces", Infinity);
    slotValue(encrypt(mintInstanceJwt()));

    await resolveInstanceLicenseFromDB();

    // setCachedLicense does NOT clear the map (only initLicense /
    // getLicenseInfo runtime-expiry do) — the raised limit survives the
    // runtime paste.
    const { getFeatureLimit } = await import("../services/licenseService");
    expect(getFeatureLimit("max_workspaces")).toBe(Infinity);

  });

  it("after DELETE + rebuild, overrides survive (rebuildLicenseFromEnv ≠ initLicense)", async () => {
    setLimitOverride("max_workspaces", Infinity);
    slotValue(null);
    rowValue(null);

    // The DELETE route's rebuild sequence (route-side parity):
    const { rebuildLicenseFromEnv } = await import("../services/licenseService");
    rebuildLicenseFromEnv();
    await resolveInstanceLicenseFromDB();

    const { getFeatureLimit } = await import("../services/licenseService");
    expect(getFeatureLimit("max_workspaces")).toBe(Infinity);
    expect(getLicenseInfo().tier).toBe("community");
  });
});

describe("slot at-rest shape", () => {
  it("ciphertext decrypts to the minted JWT (round-trip, real AES-256-GCM)", () => {
    const jwt = mintInstanceJwt();
    expect(decrypt(encrypt(jwt))).toBe(jwt);
  });
});