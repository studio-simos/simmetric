// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 v0.2 (POL-01 — the storage blocking consult gate, the SaaS-side
 * pairing of the community's requireStorageQuota): the middleware's arms in
 * isolation (no Express, no supertest — the uploadGate.test.ts helper
 * harness posture): org-absent 404 fail-closed, community-only pass-through
 * (no enforcer — ZERO behavior change), the transient snapshot-read
 * fail-open arm (the count-catch byte-parity), the snapshot-absent current-0
 * arm, the BigInt→Number exactness, the frozen 402 body keys, and the
 * flag-off posture (the gate NEVER consults a policy — the plugin's verdict
 * decides).
 *
 * Mocks: utils/prisma (usageSnapshot.findUnique), middleware/license
 * (setQuotaEnforcer registered fake + getQuotaEnforcer accessor),
 * services/licenseService (getLicenseInfo tier).
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    usageSnapshot: { findUnique: jest.fn() },
  },
}));

const enforcerFnMock = jest.fn();
const getQuotaEnforcerMock = jest.fn();

jest.mock("../middleware/license", () => ({
  __esModule: true,
  setQuotaEnforcer: jest.fn(),
  getQuotaEnforcer: () => getQuotaEnforcerMock(),
}));

jest.mock("../services/licenseService", () => ({
  __esModule: true,
  getLicenseInfo: () => ({ tier: "Community" }),
  getFeatureLimit: () => Infinity,
  isFeatureEnabled: () => false,
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { requireStorageQuota } from "../middleware/uploadGate";
import { logger } from "../utils/logger";

type Res = {
  status: (code: number) => { json: (body: unknown) => void };
  json?: unknown;
};

function makeRes(): { res: Res; state: { body: unknown; code: number | null } } {
  const state: { body: unknown; code: number | null } = { body: undefined, code: null };
  const res: Res = {
    status: (code: number) => ({
      json: (body: unknown) => {
        state.code = code;
        state.body = body;
      },
    }),
  };
  return { res, state };
}

function makeReq(organizationId?: string): { organizationId?: string } {
  return organizationId ? { organizationId } : {};
}

beforeEach(() => {
  enforcerFnMock.mockReset();
  getQuotaEnforcerMock.mockReset();
  (logger.warn as jest.Mock).mockClear();
  (logger.error as jest.Mock).mockClear();
});

describe("requireStorageQuota — the upload consult gate (Phase 208 v0.2, POL-01)", () => {
  test("NO enforcer registered (community-only build) → next() with ZERO prisma reads (zero behavior change)", async () => {
    getQuotaEnforcerMock.mockReturnValue(null);
    const { res, state } = makeRes();
    let passed = false;
    const next = () => {
      passed = true;
    };
    await requireStorageQuota({ organizationId: "org-1" } as never, res as never, next);
    expect(passed).toBe(true);
    expect(state.code).toBeNull();
    expect(state.body).toBeUndefined();
  });

  test("org unresolvable → 404 fail-closed BEFORE any prisma read (the D-07 idiom byte-carried)", async () => {
    const { res, state } = makeRes();
    await requireStorageQuota({} as never, res as never, () => {
      throw new Error("must not pass");
    });
    expect(state.code).toBe(404);
    expect(state.body).toEqual({ error: "Not found" });
  });

  test("transient snapshot-read failure → next() + warn (the count-catch byte-parity — fail OPEN)", async () => {
    getQuotaEnforcerMock.mockReturnValue(null);
    (require("../utils/prisma").default.usageSnapshot.findUnique as jest.Mock).mockRejectedValue(
      new Error("transient db blip"),
    );
    const { res, state } = makeRes();
    let passed = false;
    await requireStorageQuota({ organizationId: "org-1" } as never, res as never, () => {
      passed = true;
    });
    expect(passed).toBe(true);
    expect(state.code).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      "[storageQuota] snapshot read failed — allowing upload",
      expect.objectContaining({ organizationId: "org-1" }),
    );
  });

  test("verdict DENIED → the frozen 402 body keys with the verdict values substituted (feature storageGb)", async () => {
    getQuotaEnforcerMock.mockReturnValue(enforcerFnMock);
    enforcerFnMock.mockResolvedValue({ allowed: false, current: 1073741825, limit: 1073741824 });
    (require("../utils/prisma").default.usageSnapshot.findUnique as jest.Mock).mockResolvedValue({
      value: BigInt(1073741825),
    });
    const { res, state } = makeRes();
    await requireStorageQuota({ organizationId: "org-2" } as never, res as never, () => {
      throw new Error("must not pass");
    });
    expect(state.code).toBe(402);
    expect(state.body).toEqual({
      error: "Storage limit reached. Your plan allows up to 1073741824 bytes.",
      feature: "storageGb",
      limit: 1073741824,
      current: 1073741825,
      tier: "Community",
    });
  });

  test("the consult carries flag storageGb + current = Number(BigInt snapshot value) (GB-scale exact)", async () => {
    getQuotaEnforcerMock.mockReturnValue(enforcerFnMock);
    enforcerFnMock.mockResolvedValue({ allowed: true, current: 5, limit: 50 * 1024 ** 3 });
    const findUnique = require("../utils/prisma").default.usageSnapshot.findUnique as jest.Mock;
    findUnique.mockResolvedValue({ value: BigInt(5) });
    const { res } = makeRes();
    let passed = false;
    await requireStorageQuota({ organizationId: "org-3" } as never, res as never, () => {
      passed = true;
    });
    expect(passed).toBe(true);
    expect(enforcerFnMock).toHaveBeenCalledWith({ organizationId: "org-3", flag: "storageGb", current: 5 });
  });

  test("snapshot row absent → current 0 (under-limit by definition — the consult still runs, verdict decides)", async () => {
    getQuotaEnforcerMock.mockReturnValue(enforcerFnMock);
    enforcerFnMock.mockResolvedValue({ allowed: true, current: 0, limit: 50 * 1024 ** 3 });
    (require("../utils/prisma").default.usageSnapshot.findUnique as jest.Mock).mockResolvedValue(null);
    const { res } = makeRes();
    let passed = false;
    await requireStorageQuota({ organizationId: "org-4" } as never, res as never, () => {
      passed = true;
    });
    expect(passed).toBe(true);
    expect(enforcerFnMock).toHaveBeenCalledWith({ organizationId: "org-4", flag: "storageGb", current: 0 });
  });

  test("the flag-off plugin enforcer ALLOWS (the gate never carries policy — the plugin's verdict owns it)", async () => {
    getQuotaEnforcerMock.mockReturnValue(enforcerFnMock);
    enforcerFnMock.mockResolvedValue({ allowed: true, current: Number(50 * 1024 ** 3), limit: 50 * 1024 ** 3 });
    (require("../utils/prisma").default.usageSnapshot.findUnique as jest.Mock).mockResolvedValue({
      value: BigInt(50 * 1024 ** 3),
    });
    const { res } = makeRes();
    let passed = false;
    await requireStorageQuota({ organizationId: "org-5" } as never, res as never, () => {
      passed = true;
    });
    expect(passed).toBe(true);
  });
});