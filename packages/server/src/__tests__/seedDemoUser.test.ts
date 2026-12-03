// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for seedUserUser() — the published demo credential
 * (user / user123) must never become a standing account:
 *  - a fresh seed creates it with mustChangePassword=true (rotation forced),
 *  - it is never created on a production install (the Docker entrypoint runs
 *    `npx prisma db seed` on every boot in the NODE_ENV=production image),
 *  - pre-fix rows that still carry the published literal are flagged for
 *    rotation, while an account whose password changed is left untouched.
 *
 * The DB is fully mocked — no live Postgres required.
 */
import "./helpers/setupEnv";

jest.mock("@prisma/adapter-pg", () => ({
  PrismaPg: jest.fn().mockImplementation(() => ({})),
}));
jest.mock("pg", () => ({
  Pool: jest.fn().mockImplementation(() => ({ end: jest.fn() })),
}));

// Create the mock prisma instance INSIDE the jest.mock factory so jest can
// hoist it. seed.ts calls `new PrismaClient()` once at module load.
jest.mock("@prisma/client", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    PrismaClient: jest.fn().mockImplementation(() => createMockPrisma().prisma),
  };
});

import bcrypt from "bcryptjs";
import { seedUserUser } from "../../prisma/seed";

const { PrismaClient } = require("@prisma/client");
const mockPrisma = (PrismaClient as jest.Mock).mock.results[0]?.value;

const USER_ROLE = { id: "role-user-1", name: "user" };
const DEMO_PASSWORD = "user123";

describe("seedUserUser", () => {
  // Every fresh-seed arm pays genSalt(12)+bcrypt.hash; the self-heal arms pay
  // additionally bcrypt.compare. Under turbo-parallel load the default 5s can
  // be exceeded, so match seedServiceAccount.test.ts.
  jest.setTimeout(30_000);

  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = "test";
  });

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  it("creates the demo user with mustChangePassword=true and the published password", async () => {
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (mockPrisma.role.findUnique as jest.Mock).mockResolvedValue(USER_ROLE);
    (mockPrisma.user.create as jest.Mock).mockResolvedValue({ id: "demo-1", username: "user" });
    (mockPrisma.userRole.create as jest.Mock).mockResolvedValue({});

    await seedUserUser();

    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
    const createArgs = (mockPrisma.user.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data).toMatchObject({
      username: "user",
      email: "user@simmetric-chat.local",
      mustChangePassword: true,
    });
    // The demo password still validates (documented dev convenience) but the
    // row is forced to rotate it before the account can be used.
    expect(await bcrypt.compare(DEMO_PASSWORD, createArgs.data.passwordHash)).toBe(true);
    expect(mockPrisma.userRole.create).toHaveBeenCalledWith({
      data: { userId: "demo-1", roleId: USER_ROLE.id },
    });
  });

  it("does not create the demo user on a production install", async () => {
    process.env.NODE_ENV = "production";
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue(null);

    await seedUserUser();

    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockPrisma.userRole.create).not.toHaveBeenCalled();
    expect(mockPrisma.role.findUnique).not.toHaveBeenCalled();
  });

  it("disables and rehashes an existing production demo user that still carries the published password", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-prod",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await seedUserUser();

    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = (mockPrisma.user.updateMany as jest.Mock).mock.calls[0][0];
    // Compare-and-swap: the write is pinned to the hash the compare saw.
    expect(updateArgs.where).toEqual({
      id: "demo-prod",
      passwordHash,
      disabledAt: null,
    });
    expect(updateArgs.data.mustChangePassword).toBe(true);
    expect(updateArgs.data.disabledAt).toBeInstanceOf(Date);
    // Credential epoch stamped with the hash (quick 261117-jwt-epoch): a JWT
    // minted under the published default cannot survive a later re-enable.
    expect(updateArgs.data.tokensValidAfter).toBeInstanceOf(Date);
    // The published literal must no longer authenticate.
    expect(await bcrypt.compare(DEMO_PASSWORD, updateArgs.data.passwordHash)).toBe(false);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("neutralizes a production demo row even when mustChangePassword was already set", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-prod-2",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: true,
      disabledAt: null,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await seedUserUser();

    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = (mockPrisma.user.updateMany as jest.Mock).mock.calls[0][0];
    expect(updateArgs.data.disabledAt).toBeInstanceOf(Date);
    expect(updateArgs.data.tokensValidAfter).toBeInstanceOf(Date);
    expect(await bcrypt.compare(DEMO_PASSWORD, updateArgs.data.passwordHash)).toBe(false);
  });

  it("rehashes an already-disabled production demo row without rewriting disabledAt", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, salt);
    const disabledAt = new Date("2026-01-01T00:00:00Z");
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-prod-3",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: true,
      disabledAt,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await seedUserUser();

    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = (mockPrisma.user.updateMany as jest.Mock).mock.calls[0][0];
    expect(updateArgs.where.disabledAt).toEqual(disabledAt);
    // Already disabled: the data must not move the timestamp.
    expect(updateArgs.data).not.toHaveProperty("disabledAt");
    // ...but the credential epoch is still stamped (re-enable defense).
    expect(updateArgs.data.tokensValidAfter).toBeInstanceOf(Date);
    expect(await bcrypt.compare(DEMO_PASSWORD, updateArgs.data.passwordHash)).toBe(false);
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("leaves the row alone when the compare-and-swap loses a concurrent change", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-prod-race",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

    await seedUserUser();

    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("leaves a production demo row alone once its password has changed", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash("a-strong-replacement", salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-prod-4",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });

    await seedUserUser();

    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("flags an existing demo user that still carries the published default password", async () => {
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-9",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
    });
    (mockPrisma.user.update as jest.Mock).mockResolvedValue({});

    await seedUserUser();

    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: "demo-9" },
      data: { mustChangePassword: true },
    });
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("leaves an existing demo account alone once its password has changed", async () => {
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash("a-strong-replacement", salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-10",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
    });

    await seedUserUser();

    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("does not re-update an existing demo account that is already flagged", async () => {
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demo-11",
      email: "user@simmetric-chat.local",
      passwordHash,
      mustChangePassword: true,
    });

    await seedUserUser();

    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("skips creation when the user role is missing", async () => {
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (mockPrisma.role.findUnique as jest.Mock).mockResolvedValue(null);

    await seedUserUser();

    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockPrisma.userRole.create).not.toHaveBeenCalled();
  });
});
