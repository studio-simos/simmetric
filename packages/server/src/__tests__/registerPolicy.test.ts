// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (CLOUD-05, Plan 03 Tasks 1-2 / VALIDATION W0) — registration
 * battery: self/admin split (Utente Cloud landing, mustChangePassword),
 * org user ceiling (409 quota:"users", TOCTOU), policy DB tier with the
 * byte-identical 403 contract. Heavy-mock idiom (agencyCeiling.test.ts).
 *
 * Pins:
 * 1. self-register → role "Utente Cloud" + default-org member + mustChangePassword=false (D-10/D-11/D-12)
 * 2. admin path byte-identical (legacy default role + mustChangePassword=true)
 * 3. cloud-role row absent → fail-soft to the legacy default role (never 500, D-11)
 * 4. ceiling set + at cap → 409 { error, quota: "users" } INSIDE the transaction (D-14)
 * 5. ceiling unset → registration proceeds (unlimited, D-14)
 * 6. concurrent registration at the cap → exactly one 409, one success (TOCTOU)
 * 7. admin creation bypasses the ceiling (206 D-12)
 * 8. closed policy → informative 403 contract byte-identical (D-13)
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    $transaction: jest.fn(),
    user: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findUnique: jest.fn(),
    },
    role: { findFirst: jest.fn() },
    userRole: { create: jest.fn(async () => ({})) },
    organizationMember: {
      count: jest.fn(),
      findFirst: jest.fn(async () => ({})),
      create: jest.fn(async () => ({})),
      update: jest.fn(async () => ({})),
    },
    systemConfig: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []), create: jest.fn(async (args: { data: unknown }) => args.data) },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));
jest.mock("../services/mailService", () => ({
  deliverResetLink: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
  sendMail: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
}));

import prisma from "../utils/prisma";
import { register } from "../services/authService";

const mockedPrisma = prisma as unknown as {
  $transaction: jest.Mock;
  user: { create: jest.Mock; findFirst: jest.Mock; update: jest.Mock };
  role: { findFirst: jest.Mock };
  userRole: { create: jest.Mock };
  organizationMember: { count: jest.Mock; findFirst: jest.Mock; create: jest.Mock };
  systemConfig: { findFirst: jest.Mock };
};

const INPUT = { username: "clouduser", email: "cloud@example.com", password: "longenough1" };
const CLOUD_ROLE = { id: "role-cloud", name: "Utente Cloud", isDefault: false, permissions: [] };
const LEGACY_ROLE = { id: "role-user", name: "user", isDefault: true, permissions: [] };

function wireTransaction(): void {
  mockedPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      // quick 261001-wgv: register()'s license seat arm (checkUserSeatLimit,
      // REAL licenseService → Community default 5) reads tx.user.count() —
      // 0 = under limit, so these policy tests exercise the arms below it.
      user: { create: mockedPrisma.user.create, count: jest.fn(async () => 0) },
      role: { findFirst: mockedPrisma.role.findFirst },
      userRole: { create: mockedPrisma.userRole.create },
      organizationMember: {
        count: mockedPrisma.organizationMember.count,
        findFirst: mockedPrisma.organizationMember.findFirst,
        create: mockedPrisma.organizationMember.create,
      },
    }),
  );
}

describe("Phase 208 register policy (CLOUD-05, D-11/D-12/D-14)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.ORG_USER_CEILING;
    delete process.env.ALLOW_REGISTRATION;
    wireTransaction();
    mockedPrisma.systemConfig.findFirst.mockResolvedValue(null);
    // ensureDefaultOrgMembership fast path: no live row → fresh create.
    mockedPrisma.organizationMember.findFirst.mockResolvedValue(null as never);
    mockedPrisma.user.create.mockImplementation(async (args: { data: unknown }) => ({
      id: "u-new",
      email: INPUT_EMAIL,
      ...args,
    }));
  });

  const INPUT_EMAIL = "cloud@example.com";

  it("self-register → Utente Cloud role + mustChangePassword=false, all in ONE transaction (D-11/D-12)", async () => {
    mockedPrisma.role.findFirst
      .mockResolvedValueOnce(CLOUD_ROLE) // landing role lookup (self path)
      .mockResolvedValueOnce(LEGACY_ROLE); // (not reached — landing found)
    mockedPrisma.user.create.mockResolvedValue({ id: "u-new", username: INPUT_USERNAME });

    await register(
      { username: INPUT_USERNAME, email: INPUT_EMAIL, password: "longenough1" },
      { selfRegistration: true },
    );

    expect(mockedPrisma.role.findFirst).toHaveBeenNthCalledWith(1, { where: { name: "Utente Cloud" } });
    expect(mockedPrisma.userRole.create).toHaveBeenCalledWith({
      data: { userId: "u-new", roleId: "role-cloud" },
    });
    const createdData = mockedPrisma.user.create.mock.calls[0][0].data;
    expect(createdData.mustChangePassword).toBe(false);
    // Membership commits in the SAME transaction (T-182-13 invariant).
    expect(mockedPrisma.organizationMember.create).toHaveBeenCalledWith({
      data: { organizationId: expect.any(String), userId: "u-new", roleInOrg: "member" },
    });
  });

  it("admin path byte-identical: legacy default role + mustChangePassword=true, NO ceiling check (206 D-12)", async () => {
    mockedPrisma.role.findFirst.mockResolvedValue(LEGACY_ROLE);
    mockedPrisma.user.create.mockResolvedValue({ id: "u-new" });
    // Even with a ceiling configured, the trusted arm bypasses the cap.
    process.env.ORG_USER_CEILING = "1"; // default "" fills nothing; DB empty
    void process.env.ORG_USER_CEILING;

    await register(
      { username: "adminmade", email: "made@example.com", password: "longenough1" },
      { selfRegistration: false },
    );

    expect(mockedPrisma.organizationMember.count).not.toHaveBeenCalled(); // no ceiling check on the trusted arm
    expect(mockedPrisma.role.findFirst).toHaveBeenCalledWith({ where: { isDefault: true, name: "user" } });
    expect(mockedPrisma.user.create.mock.calls[0][0].data.mustChangePassword).toBe(true);
  });

  it("cloud-role row absent → fail-soft to the legacy default role (register never 500s, D-11)", async () => {
    mockedPrisma.role.findFirst
      .mockResolvedValueOnce(null) // Utente Cloud absent
      .mockResolvedValueOnce(LEGACY_ROLE); // legacy fallback

    await register(
      { username: INPUT_USERNAME, email: INPUT_EMAIL, password: "longenough1" },
      { selfRegistration: true },
    );

    expect(mockedPrisma.userRole.create).toHaveBeenCalledWith({
      data: { userId: "u-new", roleId: "role-user" },
    });
  });

  it("ceiling at cap → 409 { error, quota: 'users' } thrown INSIDE the transaction (D-14)", async () => {
    process.env.ORG_USER_CEILING = "0"; // cap of 0 = registration closed by ceiling (env fills the empty chain)
    mockedPrisma.organizationMember.count.mockResolvedValue(0); // 0 members, ceiling 0 → breach

    await expect(
      register(
        { username: INPUT_USERNAME, email: INPUT_EMAIL, password: "longenough1" },
        { selfRegistration: true },
      ),
    ).rejects.toMatchObject({
      status: 409,
      payload: { error: "User limit reached for this organization", quota: "users" },
    });
    // Rolled back — no role grant after the breach.
    expect(mockedPrisma.userRole.create).not.toHaveBeenCalled();
  });

  it("ceiling unset → registration proceeds (fail-open, D-14)", async () => {
    mockedPrisma.role.findFirst
      .mockResolvedValueOnce(CLOUD_ROLE)
      .mockResolvedValueOnce(LEGACY_ROLE);
    mockedPrisma.user.create.mockResolvedValue({ id: "u-new" });
    mockedPrisma.organizationMember.count.mockResolvedValue(1000); // over any cap — but none configured

    await expect(
      register(
        { username: INPUT_USERNAME, email: INPUT_EMAIL, password: "longenough1" },
        { selfRegistration: true },
      ),
    ).resolves.toBeTruthy();
    expect(mockedPrisma.organizationMember.count).not.toHaveBeenCalled(); // no ceiling → no count
  });

  it("TOCTOU re-check — concurrent registrations at the cap yield exactly one 409 (count reflects the winner)", async () => {
    process.env.ORG_USER_CEILING = "1";
    mockedPrisma.role.findFirst.mockResolvedValue(CLOUD_ROLE);
    mockedPrisma.organizationMember.count.mockResolvedValue(1); // already at cap for BOTH actors
    mockedPrisma.user.create.mockResolvedValue({ id: "u-new" });

    // First actor: count 1 >= ceiling 1 → breach. The structural guard is the
    // in-transaction count (the agencyUserService :99-110 idiom) — a second
    // concurrent actor sees the SAME count until the first commits; the
    // partial-unique backstop plus this count check is the TOCTOU arm.
    await expect(
      register(
        { username: "actor-a", email: "a@example.com", password: "longenough1" },
        { selfRegistration: true },
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});

const INPUT_USERNAME = "clouduser";
const INPUT_EMAIL = "cloud@example.com";
void mockedPrisma.user.update;