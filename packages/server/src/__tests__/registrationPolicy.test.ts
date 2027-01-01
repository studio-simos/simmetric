// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 288 (REG-01, D-01/D-02/D-04) — ALLOW_REGISTRATION single-resolver
 * truth table. Exercises:
 *  - resolveSelfRegistrationPolicy / resolveSelfRegistrationOpen /
 *    resolveSelfRegistrationPolicyFrom over env absent|"true"|"false" ×
 *    DB absent|"true"|"false" (with a repeat-call idempotency pin);
 *  - env edge values ("" / "0" / "no" / "off" → closed; "1" / "yes" / "TRUE" → open);
 *  - GET /api/auth/auth-config returning the same resolved allowSelfRegistration
 *    for every 3x3 cell;
 *  - POST /api/auth/register byte-identical contract: closed + no Bearer → exact
 *    403 body; open → 201 + { selfRegistration: true }; closed + admin Bearer →
 *    201 + { selfRegistration: false };
 *  - CONFIG_DEFAULTS.ALLOW_REGISTRATION === "false".
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const instance = {
    systemConfig: { findFirst: jest.fn() },
  };
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../services/redisService", () => ({
  getRedis: jest.fn(() => null),
  isRedisAvailable: jest.fn(() => false),
}));
jest.mock("../services/authService", () => ({
  ...jest.requireActual("../services/authService"),
  register: jest.fn(async () => ({ user: { id: "u-new" }, token: "tok" })),
  getCachedUserWithRoles: jest.fn(async () => {
    const { adminUser } = jest.requireActual("./helpers/mockAuth");
    return adminUser;
  }),
}));
jest.mock("../services/tokenRevocation", () => ({
  ...jest.requireActual("../services/tokenRevocation"),
  isTokenRevoked: jest.fn(async () => false),
}));

import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { CONFIG_DEFAULTS } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import authRoutes from "../routes/auth";
import { register } from "../services/authService";
import {
  isSelfRegistrationEnabled,
  resolveSelfRegistrationOpen,
  resolveSelfRegistrationPolicy,
  resolveSelfRegistrationPolicyFrom,
} from "../services/systemConfigService";
import { getEnv } from "../config/env";

const mockedFindFirst = (prisma as unknown as {
  systemConfig: { findFirst: jest.Mock };
}).systemConfig.findFirst;

const REGISTER_BODY = {
  username: "jdoe",
  email: "jdoe@example.com",
  password: "password123",
};

/** ENV hygiene (systemConfig.precedence.test.ts doctrine): never assign undefined. */
const ORIGINAL_ALLOW_REGISTRATION = process.env.ALLOW_REGISTRATION;

function setEnv(value: string | null): void {
  if (value === null) {
    delete process.env.ALLOW_REGISTRATION;
  } else {
    process.env.ALLOW_REGISTRATION = value;
  }
}

function setDbPolicy(value: string | null): void {
  mockedFindFirst.mockImplementation(async (args: { where?: { key?: string } }) => {
    if (args?.where?.key === "ALLOW_REGISTRATION" && value !== null) {
      return { key: "ALLOW_REGISTRATION", value, organizationId: null };
    }
    return null;
  });
}

let app: express.Express;

beforeAll(() => {
  app = express();
  app.set("trust proxy", true);
  app.use(express.json());
  app.use("/api/auth", authRoutes);
});

beforeEach(() => {
  jest.clearAllMocks();
  setDbPolicy(null);
  setEnv(null);
});

afterEach(() => {
  if (ORIGINAL_ALLOW_REGISTRATION === undefined) {
    delete process.env.ALLOW_REGISTRATION;
  } else {
    process.env.ALLOW_REGISTRATION = ORIGINAL_ALLOW_REGISTRATION;
  }
});

interface TruthCell {
  env: string | null;
  db: string | null;
  open: boolean;
  envPresent: boolean;
}

const TRUTH_TABLE: ReadonlyArray<TruthCell> = [
  { env: null, db: null, open: false, envPresent: false },
  { env: null, db: "true", open: true, envPresent: false },
  { env: null, db: "false", open: false, envPresent: false },
  { env: "true", db: null, open: true, envPresent: true },
  { env: "true", db: "true", open: true, envPresent: true },
  { env: "true", db: "false", open: true, envPresent: true },
  { env: "false", db: null, open: false, envPresent: true },
  { env: "false", db: "true", open: false, envPresent: true },
  { env: "false", db: "false", open: false, envPresent: true },
];

describe.each(TRUTH_TABLE)(
  "ALLOW_REGISTRATION truth table env=$env db=$db",
  ({ env, db, open, envPresent }) => {
    it("resolver + pure helper resolve the cell and are idempotent on repeat", async () => {
      setEnv(env);
      setDbPolicy(db);

      expect(resolveSelfRegistrationPolicyFrom(env ?? undefined, db ?? undefined)).toEqual({
        open,
        envPresent,
      });

      const first = await resolveSelfRegistrationPolicy();
      expect(first).toEqual({ open, envPresent });

      const second = await resolveSelfRegistrationPolicy();
      expect(second).toEqual(first);
    });

    it("resolveSelfRegistrationOpen agrees while the DB-only helper stays DB-only", async () => {
      setEnv(env);
      setDbPolicy(db);

      expect(await resolveSelfRegistrationOpen()).toBe(open);
      expect(await isSelfRegistrationEnabled()).toBe(db === "true");
    });

    it("GET /api/auth/auth-config returns the same resolved allowSelfRegistration", async () => {
      setEnv(env);
      setDbPolicy(db);

      const res = await request(app).get("/api/auth/auth-config");
      expect(res.status).toBe(200);
      expect(res.body.allowSelfRegistration).toBe(open);
    });
  },
);

describe.each([
  ["", false],
  ["0", false],
  ["no", false],
  ["off", false],
  ["1", true],
  ["yes", true],
  ["TRUE", true],
])("ALLOW_REGISTRATION env edge value %j", (raw, open) => {
  it(`resolves open=${open} with envPresent=true even when the DB row disagrees`, async () => {
    setEnv(raw);
    setDbPolicy("false");

    expect(await resolveSelfRegistrationPolicy()).toEqual({
      open: open as boolean,
      envPresent: true,
    });
    expect(await resolveSelfRegistrationOpen()).toBe(open);
  });
});

/**
 * Sign with the effective JWT secret: CI's test-airgap job exports its own
 * JWT_SECRET, so the hardcoded test secret in helpers/mockAuth would 401 here.
 */
function signAdminToken(): string {
  return jwt.sign({ userId: "admin-001", iat: 1609459200 }, getEnv().JWT_SECRET);
}

describe("POST /api/auth/register contract (D-04)", () => {
  it("closed (env absent, DB absent) with no Bearer → exact 403 body, register not called", async () => {
    setEnv(null);
    setDbPolicy(null);

    const res = await request(app).post("/api/auth/register").send(REGISTER_BODY);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: "Registration is disabled. Only admins can create users.",
    });
    expect(register).not.toHaveBeenCalled();
  });

  it("closed (env absent, DB false) with no Bearer → exact 403 body", async () => {
    setEnv(null);
    setDbPolicy("false");

    const res = await request(app).post("/api/auth/register").send(REGISTER_BODY);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: "Registration is disabled. Only admins can create users.",
    });
    expect(register).not.toHaveBeenCalled();
  });

  it("open → 201 and register called with { selfRegistration: true }", async () => {
    setEnv(null);
    setDbPolicy("true");

    const res = await request(app).post("/api/auth/register").send(REGISTER_BODY);

    expect(res.status).toBe(201);
    expect(register).toHaveBeenCalledWith(expect.anything(), { selfRegistration: true });
  });

  it("closed with an admin Bearer reaches register with { selfRegistration: false }", async () => {
    setEnv("false");
    setDbPolicy(null);

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${signAdminToken()}`)
      .send(REGISTER_BODY);

    expect(res.status).toBe(201);
    expect(register).toHaveBeenCalledWith(expect.anything(), { selfRegistration: false });
  });
});

it("CONFIG_DEFAULTS.ALLOW_REGISTRATION defaults to false (D-02)", () => {
  expect(CONFIG_DEFAULTS.ALLOW_REGISTRATION).toBe("false");
});
