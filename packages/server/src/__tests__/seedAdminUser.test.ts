// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for seedAdminUser() — the hardcoded bootstrap admin must never
 * become a standing production credential:
 *  - a production install never creates admin/admin123,
 *  - a production admin row that still carries the published literal is
 *    rotated to a random one-time password (NOT disabled — it may be the
 *    operator's only way in),
 *  - development keeps creating the documented dev credential,
 *  - an admin whose password changed is left untouched.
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

jest.mock("@prisma/client", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    PrismaClient: jest.fn().mockImplementation(() => createMockPrisma().prisma),
  };
});

jest.mock("node:fs/promises", () => ({
  mkdtemp: jest.fn(async () => "/tmp/simmetric-bootstrap-test"),
  mkdir: jest.fn(async () => undefined),
  writeFile: jest.fn(async () => undefined),
  unlink: jest.fn(async () => undefined),
}));

import bcrypt from "bcryptjs";
import { seedAdminUser } from "../../prisma/seed";

const { PrismaClient } = require("@prisma/client");
const mockPrisma = (PrismaClient as jest.Mock).mock.results[0]?.value;

const ADMIN_ROLE = { id: "role-admin-1", name: "admin" };
const DEFAULT_PASSWORD = "admin123";

describe("seedAdminUser", () => {
  jest.setTimeout(30_000);

  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = "test";
    (mockPrisma.userRole.findFirst as jest.Mock).mockResolvedValue(null);
  });

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  it("does not create the hardcoded admin on a production install", async () => {
    process.env.NODE_ENV = "production";
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (mockPrisma.role.findUnique as jest.Mock).mockResolvedValue(ADMIN_ROLE);

    await seedAdminUser();

    expect(mockPrisma.user.create).not.toHaveBeenCalled();
    expect(mockPrisma.userRole.create).not.toHaveBeenCalled();
  });

  it("rotates a production admin that still carries the published password", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, salt);
    (mockPrisma.userRole.findFirst as jest.Mock).mockResolvedValue({ id: "ur-admin" });
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "admin-prod",
      email: "admin@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await seedAdminUser();

    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
    const updateArgs = (mockPrisma.user.updateMany as jest.Mock).mock.calls[0][0];
    expect(updateArgs.where).toEqual({
      id: "admin-prod",
      passwordHash,
      disabledAt: null,
    });
    expect(updateArgs.data.mustChangePassword).toBe(true);
    // quick 261117-jwt-epoch: the rotation also stamps the credential epoch,
    // so any JWT issued under the published default password is revoked.
    expect(updateArgs.data.tokensValidAfter).toBeInstanceOf(Date);
    // The account must stay usable: never disabled by the rotation.
    expect(updateArgs.data).not.toHaveProperty("disabledAt");
    // The published literal must no longer authenticate.
    expect(await bcrypt.compare(DEFAULT_PASSWORD, updateArgs.data.passwordHash)).toBe(false);
  });

  it("leaves a production admin alone once its password has changed", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash("a-strong-replacement", salt);
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "admin-prod-2",
      email: "admin@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });

    await seedAdminUser();

    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("leaves the row alone when the rotation compare-and-swap loses a concurrent change", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, salt);
    (mockPrisma.userRole.findFirst as jest.Mock).mockResolvedValue({ id: "ur-admin" });
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "admin-prod-race",
      email: "admin@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

    await seedAdminUser();

    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.user.create).not.toHaveBeenCalled();
  });

  it("rotates a handle holder even when it no longer holds the admin role", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, salt);
    (mockPrisma.userRole.findFirst as jest.Mock).mockResolvedValue(null); // demoted
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "demoted-admin",
      email: "admin@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });
    (mockPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await seedAdminUser();

    // A 7-char password cannot be set through the API, so this hash can only
    // come from the seed: rotating is always safe and closes the literal.
    expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(1);
  });

  it("refuses to rotate when the one-time password cannot be persisted anywhere", async () => {
    process.env.NODE_ENV = "production";
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, salt);
    (mockPrisma.userRole.findFirst as jest.Mock).mockResolvedValue({ id: "ur-admin" });
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "admin-prod-3",
      email: "admin@simmetric-chat.local",
      passwordHash,
      mustChangePassword: false,
      disabledAt: null,
    });
    const { writeFile } = require("node:fs/promises");
    // Both locations fail (cwd + tmpdir).
    (writeFile as jest.Mock)
      .mockRejectedValueOnce(new Error("EACCES"))
      .mockRejectedValueOnce(new Error("EROFS"));

    await seedAdminUser();

    // No update: an unrecoverable random password would lock the operator out.
    expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("creates the documented dev credential outside production", async () => {
    process.env.NODE_ENV = "development";
    (mockPrisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (mockPrisma.role.findUnique as jest.Mock).mockResolvedValue(ADMIN_ROLE);
    (mockPrisma.user.create as jest.Mock).mockResolvedValue({ id: "admin-1", username: "admin" });
    (mockPrisma.userRole.create as jest.Mock).mockResolvedValue({});

    await seedAdminUser();

    expect(mockPrisma.user.create).toHaveBeenCalledTimes(1);
    const createArgs = (mockPrisma.user.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data).toMatchObject({
      username: "admin",
      email: "admin@simmetric-chat.local",
      mustChangePassword: true,
    });
    expect(await bcrypt.compare(DEFAULT_PASSWORD, createArgs.data.passwordHash)).toBe(true);
  });
});
