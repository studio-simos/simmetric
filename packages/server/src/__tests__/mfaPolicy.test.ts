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
const mockGetOrgUserCeiling = jest.fn();
const mockUserRoleFindMany = jest.fn();
const mockLoggerWarn = jest.fn();
const mockUserFindFirst = jest.fn();
const mockUserFindUnique = jest.fn();
const mockUserCreate = jest.fn();
const mockRoleFindFirst = jest.fn();
const mockUserRoleCreate = jest.fn();
const mockTotpCredentialFindUnique = jest.fn();
const mockTotpChallengeCreate = jest.fn();
const mockTotpChallengeFindUnique = jest.fn();

jest.mock("../services/systemConfigService", () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  getOrgUserCeiling: (...args: unknown[]) => mockGetOrgUserCeiling(...args),
  isResetViaEmailEnabled: jest.fn(async () => false),
  resolveSelfRegistrationOpen: jest.fn(async () => false),
  isSelfRegistrationEnabled: jest.fn(async () => false),
}));

jest.mock("../utils/prisma", () => {
  const prismaMock: Record<string, unknown> = {
    user: {
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      create: (...args: unknown[]) => mockUserCreate(...args),
      count: jest.fn(async () => 0),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    role: {
      findFirst: (...args: unknown[]) => mockRoleFindFirst(...args),
    },
    userRole: {
      findMany: (...args: unknown[]) => mockUserRoleFindMany(...args),
      findFirst: jest.fn(),
      create: (...args: unknown[]) => mockUserRoleCreate(...args),
      count: jest.fn(async () => 0),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    organizationMember: {
      findFirst: jest.fn(async () => null),
      count: jest.fn(async () => 0),
      create: jest.fn(async () => ({})),
    },
    systemConfig: {
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: jest.fn(),
      upsert: jest.fn(),
    },
    totpCredential: {
      findUnique: (...args: unknown[]) => mockTotpCredentialFindUnique(...args),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
      upsert: jest.fn(async () => ({})),
    },
    totpChallenge: {
      findUnique: (...args: unknown[]) => mockTotpChallengeFindUnique(...args),
      create: (...args: unknown[]) => mockTotpChallengeCreate(...args),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    totpRecoveryCode: {
      count: jest.fn(async () => 0),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      createMany: jest.fn(async () => ({ count: 10 })),
    },
    $transaction: jest.fn(async (fn: unknown) => {
      if (Array.isArray(fn)) return Promise.all(fn.map((op) => (op as () => Promise<unknown>)()));
      if (typeof fn === "function") return (fn as (tx: unknown) => Promise<unknown>)(prismaMock);
      return undefined;
    }),
  };
  return { __esModule: true, default: prismaMock };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

jest.mock("../services/redisService", () => ({
  getRedis: jest.fn(() => null),
  isRedisAvailable: jest.fn(() => false),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

jest.mock("../services/mailService", () => ({
  deliverResetLink: jest.fn(async () => undefined),
  sendMail: jest.fn(async () => undefined),
}));

jest.mock("../services/organizationService", () => ({
  ensureDefaultOrgMembership: jest.fn(async () => undefined),
}));

jest.mock("../services/licenseService", () => ({
  checkUserSeatLimit: jest.fn(async () => ({ allowed: true })),
}));

import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";
import authRouter from "../routes/auth";
import { sha256 } from "../services/resetTokenService";

type MfaPolicyModule = typeof import("../services/mfaPolicyService");
type AuthServiceModule = typeof import("../services/authService");
type MfaPolicy = import("@simmetric-chat/shared").MfaPolicy;

const ROLE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ROLE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROLE_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER_ID = "user-policy-001";
const USERNAME = "policyuser";
const PASSWORD = "policy-secret-123";
const DEFAULT_POLICY: MfaPolicy = { requirement: "optional", roleIds: [] };

const CLOUD_ROLE = { id: "role-cloud", name: "Utente Cloud", isDefault: false, permissions: [] };
const LEGACY_ROLE = { id: "role-user", name: "user", isDefault: true, permissions: [] };

let service: MfaPolicyModule;
let authService: AuthServiceModule;
let passwordHash = "";

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    username: USERNAME,
    email: "policy@test.local",
    passwordHash,
    salt: "x",
    firstName: null,
    lastName: null,
    avatar: null,
    customInstructions: null,
    textSize: null,
    mustChangePassword: false,
    disabledAt: null,
    tokensValidAfter: null,
    roles: [],
    permissionOverrides: [],
    ...overrides,
  };
}

function setPolicy(value: string): void {
  mockGetSetting.mockImplementation(async (key: string) => ({
    key,
    value: key === "MFA_POLICY" ? value : "",
    readOnly: false,
  }));
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockGetSetting.mockReset();
  mockUserRoleFindMany.mockReset();
  mockLoggerWarn.mockReset();
  mockGetOrgUserCeiling.mockReset();
  mockUserFindFirst.mockReset();
  mockUserFindUnique.mockReset();
  mockUserCreate.mockReset();
  mockRoleFindFirst.mockReset();
  mockUserRoleCreate.mockReset();
  mockTotpCredentialFindUnique.mockReset();
  mockTotpChallengeCreate.mockReset();
  mockTotpChallengeFindUnique.mockReset();
  passwordHash = await bcrypt.hash(PASSWORD, 4);
  mockGetSetting.mockResolvedValue({ key: "MFA_POLICY", value: "", readOnly: false });
  mockUserRoleFindMany.mockResolvedValue([]);
  mockGetOrgUserCeiling.mockResolvedValue(null);
  mockRoleFindFirst.mockImplementation(async (args: { where?: { name?: string } }) =>
    args?.where?.name === "Utente Cloud" ? CLOUD_ROLE : LEGACY_ROLE,
  );
  mockUserCreate.mockImplementation(async (args: { data?: Record<string, unknown> }) => ({
    ...userRow(),
    ...(args?.data ?? {}),
  }));
  mockTotpCredentialFindUnique.mockResolvedValue(null);
  mockTotpChallengeCreate.mockResolvedValue({});
  mockUserFindUnique.mockImplementation(
    async (args: { select?: Record<string, unknown> }) => {
      const select = args?.select;
      if (select) {
        const keys = Object.keys(select);
        if (keys.length === 1 && keys[0] === "username") return { username: USERNAME };
        if (keys.length === 1 && keys[0] === "disabledAt") return { disabledAt: null };
      }
      return userRow();
    },
  );
  // Fresh module per test so the module-level warn-once guard is isolated.
  jest.resetModules();
  service = require("../services/mfaPolicyService") as MfaPolicyModule;
  authService = require("../services/authService") as AuthServiceModule;
});

function createEnrollmentTokenViaService(now: Date = new Date()) {
  return authService.createEnrollmentToken(USER_ID, now);
}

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

describe("evaluateMfaGate — shared login/register decision (D-16)", () => {
  beforeEach(() => {
    // re-bind the fresh modules after resetModules in the outer beforeEach
    service = require("../services/mfaPolicyService") as MfaPolicyModule;
  });

  it("returns challenge for an enrolled user without reading the policy", async () => {
    setPolicy(JSON.stringify({ requirement: "optional", roleIds: [] }));
    await expect(service.evaluateMfaGate(USER_ID, true)).resolves.toEqual({ kind: "challenge" });
    expect(mockGetSetting).not.toHaveBeenCalled();
  });

  it("returns enroll for a policy-covered unenrolled user and allow otherwise", async () => {
    setPolicy(JSON.stringify({ requirement: "instance", roleIds: [] }));
    await expect(service.evaluateMfaGate(USER_ID, false)).resolves.toEqual({ kind: "enroll" });

    setPolicy(JSON.stringify({ requirement: "optional", roleIds: [] }));
    await expect(service.evaluateMfaGate(USER_ID, false)).resolves.toEqual({ kind: "allow" });
  });

  it("allows a roles-policy user who is not in an exact role match", async () => {
    setPolicy(JSON.stringify({ requirement: "roles", roleIds: [ROLE_A] }));
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_B }]);
    await expect(service.evaluateMfaGate(USER_ID, false)).resolves.toEqual({ kind: "allow" });
  });
});

describe("login policy matrix (D-18)", () => {
  function loginUnder(policy: string) {
    setPolicy(policy);
    mockUserFindFirst.mockResolvedValue(userRow());
    return authService.login({ username: USERNAME, password: PASSWORD });
  }

  it("keeps the optional login response byte-identical ({ user, token })", async () => {
    const result = await loginUnder(JSON.stringify({ requirement: "optional", roleIds: [] }));
    expect(Object.keys(result).sort()).toEqual(["token", "user"]);
    expect(typeof result.token).toBe("string");
    expect(result.user.id).toBe(USER_ID);
    expect(mockTotpChallengeCreate).not.toHaveBeenCalled();
  });

  it("returns the enroll factor with a purpose-scoped enrollmentToken and no session for an uncovered-policy unenrolled user", async () => {
    let caught: unknown;
    try {
      await loginUnder(JSON.stringify({ requirement: "instance", roleIds: [] }));
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(authService.CoreMfaEnrollRequiredError);
    const error = caught as InstanceType<typeof authService.CoreMfaEnrollRequiredError>;
    expect(error.enrollmentToken).toEqual(expect.any(String));
    expect(error.expiresAt).toEqual(expect.any(String));
    expect(mockTotpChallengeCreate).toHaveBeenCalledTimes(1);
    const createArgs = mockTotpChallengeCreate.mock.calls[0][0] as {
      data: { userId: string; idHash: string; expiresAt: Date };
    };
    expect(createArgs.data.userId).toBe(USER_ID);
    expect(createArgs.data.idHash).toBe(
      sha256(`mfa_enroll:${error.enrollmentToken}`),
    );
    expect(() => authService.verifyToken(error.enrollmentToken)).toThrow("Invalid token");
  });

  it("keeps the TOTP challenge flow for an enrolled user even when policy is optional", async () => {
    setPolicy(JSON.stringify({ requirement: "optional", roleIds: [] }));
    mockUserFindFirst.mockResolvedValue(userRow());
    mockTotpCredentialFindUnique.mockResolvedValue({
      userId: USER_ID,
      enabledAt: new Date("2026-12-20T08:00:00.000Z"),
      failedAttempts: 0,
      windowStartedAt: null,
      lockoutUntil: null,
    });

    let caught: unknown;
    try {
      await authService.login({ username: USERNAME, password: PASSWORD });
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(authService.CoreMfaChallengeRequiredError);
  });

  it("enrolls a roles-policy user whose exact roleId matches", async () => {
    setPolicy(JSON.stringify({ requirement: "roles", roleIds: [ROLE_A] }));
    mockUserFindFirst.mockResolvedValue(userRow());
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_A }]);

    await expect(
      authService.login({ username: USERNAME, password: PASSWORD }),
    ).rejects.toBeInstanceOf(authService.CoreMfaEnrollRequiredError);
  });

  it("allows a roles-policy user who is not matched and a roles policy with empty roleIds", async () => {
    setPolicy(JSON.stringify({ requirement: "roles", roleIds: [ROLE_A] }));
    mockUserFindFirst.mockResolvedValue(userRow());
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_B }]);
    const unmatched = await authService.login({ username: USERNAME, password: PASSWORD });
    expect(Object.keys(unmatched).sort()).toEqual(["token", "user"]);

    setPolicy(JSON.stringify({ requirement: "roles", roleIds: [] }));
    mockUserRoleFindMany.mockClear();
    const empty = await authService.login({ username: USERNAME, password: PASSWORD });
    expect(Object.keys(empty).sort()).toEqual(["token", "user"]);
    expect(mockUserRoleFindMany).not.toHaveBeenCalled();
  });

  it("resolves a malformed policy to optional with a key-only warn and still logs in", async () => {
    const result = await loginUnder("{bad json");
    expect(Object.keys(result).sort()).toEqual(["token", "user"]);
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      "[config] MFA_POLICY is malformed — defaulting to optional",
      { key: "MFA_POLICY" },
    );
  });
});

describe("register policy matrix (D-06/D-18)", () => {
  const INPUT = { username: USERNAME, email: "policy@test.local", password: PASSWORD };

  function mockNewUserRegistration() {
    mockUserFindFirst.mockResolvedValue(null);
  }

  it("keeps optional self-registration byte-identical ({ user, token })", async () => {
    setPolicy(JSON.stringify({ requirement: "optional", roleIds: [] }));
    mockNewUserRegistration();
    const result = await authService.register(INPUT, { selfRegistration: true });
    expect(Object.keys(result).sort()).toEqual(["token", "user"]);
    expect(typeof (result as { token: string }).token).toBe("string");
    expect(mockTotpChallengeCreate).not.toHaveBeenCalled();
  });

  it("returns the enroll envelope with enrollmentToken and no session for self-registration under instance policy", async () => {
    setPolicy(JSON.stringify({ requirement: "instance", roleIds: [] }));
    mockNewUserRegistration();
    const result = (await authService.register(INPUT, { selfRegistration: true })) as {
      user: { id: string };
      mfaRequired: boolean;
      factor: string;
      enrollmentToken: string;
      expiresAt: string;
      token?: string;
    };
    expect(result.mfaRequired).toBe(true);
    expect(result.factor).toBe("enroll");
    expect(result.enrollmentToken).toEqual(expect.any(String));
    expect(result.expiresAt).toEqual(expect.any(String));
    expect(result.token).toBeUndefined();
    expect(result.user.id).toBe(USER_ID);
    expect(mockTotpChallengeCreate).toHaveBeenCalledTimes(1);
  });

  it("returns the enroll envelope for self-registration under a matching roles policy", async () => {
    setPolicy(JSON.stringify({ requirement: "roles", roleIds: [ROLE_A] }));
    mockNewUserRegistration();
    mockUserRoleFindMany.mockResolvedValue([{ roleId: ROLE_A }]);
    const result = (await authService.register(INPUT, { selfRegistration: true })) as {
      mfaRequired?: boolean;
      factor?: string;
      enrollmentToken?: string;
      token?: string;
    };
    expect(result.mfaRequired).toBe(true);
    expect(result.factor).toBe("enroll");
    expect(result.enrollmentToken).toEqual(expect.any(String));
    expect(result.token).toBeUndefined();
  });

  it("admin-register under policy returns user plus the enroll marker with no token or enrollmentToken", async () => {
    setPolicy(JSON.stringify({ requirement: "instance", roleIds: [] }));
    mockNewUserRegistration();
    const result = (await authService.register(INPUT)) as Record<string, unknown>;
    expect(result.user).toEqual(expect.objectContaining({ id: USER_ID }));
    expect(result.mfaRequired).toBe(true);
    expect(result.factor).toBe("enroll");
    expect(result.expiresAt).toEqual(expect.any(String));
    expect(result).not.toHaveProperty("token");
    expect(result).not.toHaveProperty("enrollmentToken");
    expect(mockTotpChallengeCreate).not.toHaveBeenCalled();
  });

  it("admin-register under optional policy keeps { user, token }", async () => {
    setPolicy(JSON.stringify({ requirement: "optional", roleIds: [] }));
    mockNewUserRegistration();
    const result = await authService.register(INPUT);
    expect(Object.keys(result).sort()).toEqual(["token", "user"]);
  });
});

describe("purpose-scoped token rejection (D-18 / T-279-14)", () => {
  function buildApp() {
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRouter);
    return app;
  }

  it("verifyToken rejects the enrollmentToken and /api/auth/me answers 401 for it", async () => {
    setPolicy(JSON.stringify({ requirement: "instance", roleIds: [] }));
    const { token } = await createEnrollmentTokenViaService();

    expect(() => authService.verifyToken(token)).toThrow("Invalid token");
    expect(() => authService.verifyEnrollmentToken).not.toThrow();

    const res = await request(buildApp())
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it("verifyEnrollmentToken accepts a live token, then refuses it once consumed", async () => {
    setPolicy(JSON.stringify({ requirement: "instance", roleIds: [] }));
    const now = new Date();
    const { token } = await createEnrollmentTokenViaService(now);
    const idHash = sha256(`mfa_enroll:${token}`);

    mockTotpChallengeFindUnique.mockResolvedValue({
      userId: USER_ID,
      idHash,
      expiresAt: new Date(now.getTime() + 600_000),
      consumedAt: null,
    });
    await expect(authService.verifyEnrollmentToken(token, now)).resolves.toEqual({
      ok: true,
      userId: USER_ID,
      idHash,
    });

    mockTotpChallengeFindUnique.mockResolvedValue({
      userId: USER_ID,
      idHash,
      expiresAt: new Date(now.getTime() + 600_000),
      consumedAt: new Date(),
    });
    await expect(authService.verifyEnrollmentToken(token, now)).resolves.toEqual({ ok: false });
  });
});
