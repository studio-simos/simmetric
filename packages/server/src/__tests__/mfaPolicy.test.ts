// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-04, D-16/D-18) — MFA policy resolver fail-safe + membership
 * predicate battery.
 *
 * Pins: missing/empty/malformed/unknown/unreadable values resolve to optional
 * without throwing; the empty unconfigured sentinel warns once per process;
 * malformed/read errors warn with the key name only (never the stored value);
 * valid optional/instance/roles values round-trip through mfaPolicySchema; and
 * isUserInPolicy implements exact roleId equality with empty roles matching
 * nobody and optional/instance short-circuiting without a query.
 */

import "./helpers/setupEnv";

const mockGetSetting = jest.fn();
const mockUserRoleFindMany = jest.fn();
const mockLoggerWarn = jest.fn();

jest.mock("../services/systemConfigService", () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
}));

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    userRole: {
      findMany: (...args: unknown[]) => mockUserRoleFindMany(...args),
    },
  },
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

type MfaPolicyModule = typeof import("../services/mfaPolicyService");
type MfaPolicy = import("@simmetric-chat/shared").MfaPolicy;

const ROLE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ROLE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROLE_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER_ID = "user-policy-001";
const DEFAULT_POLICY: MfaPolicy = { requirement: "optional", roleIds: [] };

let service: MfaPolicyModule;

beforeEach(() => {
  mockGetSetting.mockReset();
  mockUserRoleFindMany.mockReset();
  mockLoggerWarn.mockReset();
  mockGetSetting.mockResolvedValue({ key: "MFA_POLICY", value: "", readOnly: false });
  mockUserRoleFindMany.mockResolvedValue([]);
  // Fresh module per test so the module-level warn-once guard is isolated.
  jest.resetModules();
  service = require("../services/mfaPolicyService") as MfaPolicyModule;
});

describe("resolveMfaPolicyFromValue — fail-safe resolution", () => {
  it("returns optional for undefined, null, empty and whitespace raw values without throwing", () => {
    expect(service.resolveMfaPolicyFromValue(undefined)).toEqual(DEFAULT_POLICY);
    expect(service.resolveMfaPolicyFromValue(null)).toEqual(DEFAULT_POLICY);
    expect(service.resolveMfaPolicyFromValue("")).toEqual(DEFAULT_POLICY);
    expect(service.resolveMfaPolicyFromValue("   ")).toEqual(DEFAULT_POLICY);
  });

  it("warns only once per process for the empty unconfigured sentinel", () => {
    const first = service.resolveMfaPolicyFromValue("");
    const second = service.resolveMfaPolicyFromValue("");
    const third = service.resolveMfaPolicyFromValue(undefined);

    expect(first).toEqual(DEFAULT_POLICY);
    expect(second).toEqual(DEFAULT_POLICY);
    expect(third).toEqual(DEFAULT_POLICY);
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      "[config] MFA_POLICY is unconfigured — defaulting to optional",
    );
  });

  it.each([
    ["malformed JSON", "{bad"],
    ["unknown requirement", JSON.stringify({ requirement: "all", roleIds: [] })],
    ["non-uuid roleIds", JSON.stringify({ requirement: "roles", roleIds: ["not-a-uuid"] })],
  ])("warns with key-only metadata and resolves optional on %s", (_name, raw) => {
    const result = service.resolveMfaPolicyFromValue(raw);

    expect(result).toEqual(DEFAULT_POLICY);
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    const [message, metadata] = mockLoggerWarn.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toContain("MFA_POLICY");
    expect(metadata).toEqual({ key: "MFA_POLICY" });
    expect(JSON.stringify(mockLoggerWarn.mock.calls)).not.toContain(raw);
  });

  it("resolves optional and warns on a thrown read error without throwing", async () => {
    mockGetSetting.mockRejectedValue(new Error("redis unavailable"));

    await expect(service.resolveMfaPolicy()).resolves.toEqual(DEFAULT_POLICY);
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    const [message, metadata] = mockLoggerWarn.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toContain("MFA_POLICY");
    expect(metadata).toEqual({ error: "redis unavailable" });
  });

  it("reads only the global MFA_POLICY row (getSetting without organizationId)", async () => {
    mockGetSetting.mockResolvedValue({
      key: "MFA_POLICY",
      value: JSON.stringify({ requirement: "instance", roleIds: [] }),
      readOnly: false,
    });

    await expect(service.resolveMfaPolicy()).resolves.toEqual({
      requirement: "instance",
      roleIds: [],
    });
    expect(mockGetSetting).toHaveBeenCalledTimes(1);
    expect(mockGetSetting.mock.calls[0]).toEqual(["MFA_POLICY"]);
  });
});

describe("resolveMfaPolicyFromValue — valid policy round-trip", () => {
  it("round-trips optional", () => {
    const result = service.resolveMfaPolicyFromValue(
      JSON.stringify({ requirement: "optional", roleIds: [] }),
    );
    expect(result).toEqual({ requirement: "optional", roleIds: [] });
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it("round-trips instance", () => {
    const result = service.resolveMfaPolicyFromValue(
      JSON.stringify({ requirement: "instance", roleIds: [] }),
    );
    expect(result).toEqual({ requirement: "instance", roleIds: [] });
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it("round-trips roles and normalizes roleIds sorted ascending and deduped", () => {
    const result = service.resolveMfaPolicyFromValue(
      JSON.stringify({ requirement: "roles", roleIds: [ROLE_B, ROLE_A, ROLE_A] }),
    );
    expect(result).toEqual({ requirement: "roles", roleIds: [ROLE_A, ROLE_B] });
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });
});

describe("isUserInPolicy — exact roleId membership", () => {
  it("returns false for optional without querying userRole", async () => {
    await expect(
      service.isUserInPolicy({ requirement: "optional", roleIds: [ROLE_A] }, USER_ID),
    ).resolves.toBe(false);
    expect(mockUserRoleFindMany).not.toHaveBeenCalled();
  });

  it("returns true for instance without querying userRole", async () => {
    await expect(
      service.isUserInPolicy({ requirement: "instance", roleIds: [] }, USER_ID),
    ).resolves.toBe(true);
    expect(mockUserRoleFindMany).not.toHaveBeenCalled();
  });

  it("returns false for roles with empty roleIds without querying userRole", async () => {
    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [] }, USER_ID),
    ).resolves.toBe(false);
    expect(mockUserRoleFindMany).not.toHaveBeenCalled();
  });

  it("matches on exact roleId equality and passes a scoped query", async () => {
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_A }]);

    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_A] }, USER_ID),
    ).resolves.toBe(true);
    expect(mockUserRoleFindMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      select: { roleId: true },
    });

    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_B }]);
    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_A] }, USER_ID),
    ).resolves.toBe(false);
  });

  it("does not match prefix, case-variant or near-miss roleIds", async () => {
    mockUserRoleFindMany.mockResolvedValue([
      { roleId: `${ROLE_A}-extra` },
      { roleId: ROLE_A.toUpperCase() },
    ]);

    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_A] }, USER_ID),
    ).resolves.toBe(false);
  });

  it("intersects multiple roles correctly", async () => {
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_C }, { roleId: ROLE_A }]);

    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_B, ROLE_A] }, USER_ID),
    ).resolves.toBe(true);
    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_B, ROLE_C] }, USER_ID),
    ).resolves.toBe(true);
    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_B] }, USER_ID),
    ).resolves.toBe(false);
  });

  it("is independent of the returned row order", async () => {
    await expect(
      service.isUserInPolicy({ requirement: "roles", roleIds: [ROLE_B] }, USER_ID),
    ).resolves.toBe(false);
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_A }, { roleId: ROLE_B }]);
    const firstOrder = await service.isUserInPolicy(
      { requirement: "roles", roleIds: [ROLE_B] },
      USER_ID,
    );
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_B }, { roleId: ROLE_A }]);
    const secondOrder = await service.isUserInPolicy(
      { requirement: "roles", roleIds: [ROLE_B] },
      USER_ID,
    );

    expect(firstOrder).toBe(true);
    expect(secondOrder).toBe(true);
  });
});
