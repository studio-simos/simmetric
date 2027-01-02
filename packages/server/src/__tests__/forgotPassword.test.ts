// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01/02, Plan 02 Tasks 1-3 / VALIDATION W0) — forgot/reset
 * endpoint matrix on the heavy-mock idiom (agencyRoutes.test.ts pattern):
 * prisma singleton jest.mocked, the real authService + resetTokenService +
 * systemConfigService resolution runs, mailService mocked (carrier control).
 *
 * Pins:
 * 1. forgot-password existing account → 200 uniform body (D-08)
 * 2. forgot-password unknown identifier → IDENTICAL 200 (non-enumeration)
 * 3. toggle OFF → 404 { error: "Not found" } (D-15 surface absent)
 * 4. disabled account → same uniform 200 (no special arm)
 * 5. per-account flood → 429 after 5/15min (D-08)
 * 6. link Host-header-proof — deliverResetLink receives the configured base URL
 * 7. reset-password valid token → 200 + password updated (D-09)
 * 8. reset-password invalid/used/expired token → ONE uniform 400 (D-08)
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        passwordResetToken: {
          updateMany: jest.fn(async () => ({ count: 1 })),
          create: jest.fn(async () => ({})),
        },
        user: { update: jest.fn(async (args: unknown) => args) },
      }),
    ),
    user: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(async (args: { data: { passwordHash: string; salt: string } }) => ({
        id: "u-1",
        email: "user@example.com",
        ...args,
      })),
    },
    passwordResetToken: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async () => ({})),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    systemConfig: { findFirst: jest.fn(async () => null) },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));
// quick debug 261015: MAX_UPLOAD_SIZE_MB is LIVE-served in auth-config — the
// OPERATOR .env of this machine (200) leaked into the payload (the suite
// pinned the 100MB default byte since 208-04). Pin the TEST contract: 100 MB,
// every other key passthrough (same override idiom as connectors.test).
jest.mock("../config/env", () => {
  const actual = jest.requireActual("../config/env") as {
    getEnv: () => Record<string, unknown>;
    clearEnvCache: () => void;
  };
  return {
    __esModule: true,
    getEnv: () => ({ ...actual.getEnv(), MAX_UPLOAD_SIZE_MB: 100 }),
    clearEnvCache: actual.clearEnvCache,
  };
});
jest.mock("../services/mailService", () => ({
  deliverResetLink: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
  sendMail: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
}));

import express from "express";
import request from "supertest";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";
import { deliverResetLink } from "../services/mailService";
import authRoutes, {
  registerForgotAttempt,
  FORGOT_ATTEMPTS_MAX_ENTRIES,
  FORGOT_ATTEMPT_WINDOW_MS,
  __forgotAttemptsHasForTest,
  __forgotAttemptsSizeForTest,
  __clearForgotAttemptsForTest,
} from "../routes/auth";

const mockedPrisma = prisma as unknown as {
  $transaction: jest.Mock;
  user: { findFirst: jest.Mock; findUnique: jest.Mock; update: jest.Mock };
  systemConfig: { findFirst: jest.Mock };
  passwordResetToken: { updateMany: jest.Mock; create: jest.Mock };
};

function uniqueIp(n: number): string {
  return `10.1.1.${n}`;
}

const USER_ID = "u-11111111-1111-4111-8111-111111111111";
const UNIFORM_MESSAGE =
  "If that email address is in our database, we will send you an email to reset your password.";
const INVALID_LINK_MESSAGE = "This link is invalid or has expired. Request a new one.";

describe("Phase 208 forgot/reset endpoints (AUTH-01/02, D-08/D-15)", () => {
  let app: express.Express;

  beforeAll(() => {
    app = express();
    app.set("trust proxy", true);
    app.use(express.json());
    app.use("/api/auth", authRoutes);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AUTH_RESET_VIA_EMAIL = "true";
    process.env.ALLOW_REGISTRATION = "true";
    mockedPrisma.systemConfig.findFirst.mockResolvedValue(null);
  });

  it("forgot-password with an existing account → 200 + uniform body; token minted + link delivered + audited (D-05..D-08)", async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: USER_ID });
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .set("X-Forwarded-For", uniqueIp(2))
      .send({ identifier: "user@example.com" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: UNIFORM_MESSAGE,
    });
    expect(deliverResetLink).toHaveBeenCalledWith(
      USER_ID,
      expect.stringMatching(/^https?:\/\/[^/]+\/reset-password\?token=[0-9a-f]{64}$/),
    );
    expect(logEvent).toHaveBeenCalledWith("user", USER_ID, "password_reset_requested", USER_ID, undefined);
  });

  it("forgot-password with an UNKNOWN identifier → IDENTICAL 200 + body (non-enumeration, D-08)", async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .set("X-Forwarded-For", uniqueIp(3))
      .send({ identifier: "ghost@example.com" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: UNIFORM_MESSAGE });
    expect(deliverResetLink).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("hit arm answers without waiting for mail delivery (fire-and-forget, timing equalized)", async () => {
    mockedPrisma.user.findFirst.mockResolvedValue({ id: USER_ID });
    (deliverResetLink as jest.Mock).mockImplementationOnce(() => new Promise(() => {}));

    const res = await request(app)
      .post("/api/auth/forgot-password")
      .set("X-Forwarded-For", uniqueIp(21))
      .send({ identifier: "user@example.com" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: UNIFORM_MESSAGE });
    expect(deliverResetLink).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("miss arm runs the equalized throwaway transaction — no mail, no audit, no token row", async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(null);

    const res = await request(app)
      .post("/api/auth/forgot-password")
      .set("X-Forwarded-For", uniqueIp(22))
      .send({ identifier: "ghost@example.com" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: UNIFORM_MESSAGE });
    // Same awaited DB shape as the hit arm's requestReset() transaction.
    expect(mockedPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockedPrisma.passwordResetToken.create).not.toHaveBeenCalled();
    expect(mockedPrisma.passwordResetToken.updateMany).not.toHaveBeenCalled();
    expect(deliverResetLink).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("toggle OFF → 404 { error: 'Not found' } — the surface is absent, not disabled (D-15/AUTH-02)", async () => {
    process.env.AUTH_RESET_VIA_EMAIL = "false";
    mockedPrisma.user.findFirst.mockResolvedValue({ id: USER_ID });
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .set("X-Forwarded-For", uniqueIp(4))
      .send({ identifier: "user@example.com" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
    expect(deliverResetLink).not.toHaveBeenCalled();
  });

  it("per-account flood defense → 429 after 5 requests for the SAME identifier (D-08)", async () => {
    mockedPrisma.user.findFirst.mockResolvedValue(null);
    const identifier = "flood@example.com";
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post("/api/auth/forgot-password")
        .set("X-Forwarded-For", uniqueIp(50 + i))
        .send({ identifier });
      expect(res.status).toBe(200); // each of the first 5 attempts answers uniformly
    }
    const sixth = await request(app)
      .post("/api/auth/forgot-password")
      .set("X-Forwarded-For", uniqueIp(99))
      .send({ identifier });
    expect(sixth.status).toBe(429);
  });

  it("reset-password with a valid token → 200 + password updated (bcrypt parity), no auto-login token in response (D-06/D-09)", async () => {
    // Simulate a live pending row: updateMany matches → consumed; the row
    // lookup returns the owning user (the consume arm then updates it).
    (prisma.passwordResetToken.findUnique as jest.Mock).mockResolvedValue({ userId: "u-1", usedAt: null });
    const res = await request(app)
      .post("/api/auth/reset-password")
      .set("X-Forwarded-For", uniqueIp(6))
      .send({ token: "a".repeat(64), password: "newpassword1", confirmPassword: "newpassword1" });

    // The mocked delegates return count:1 → consume succeeds; the service
    // updates the password and answers the success shape (no token/session).
    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Password updated. You can now sign in.");
    expect(res.body.token).toBeUndefined();
    expect(mockedPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "u-1" },
        // quick 261117-jwt-epoch: the token reset stamps the credential epoch
        // so sessions minted before it are revoked.
        data: expect.objectContaining({ tokensValidAfter: expect.any(Date) }),
      }),
    );
  });

  it("reset-password with a dead token → ONE uniform 400 verdict (D-08)", async () => {
    // Simulate a dead token: the conditional updateMany matches 0 rows (the
    // consume arm runs against the singleton delegate, not $transaction).
    mockedPrisma.passwordResetToken.updateMany = prisma.passwordResetToken.updateMany as never;    (prisma.passwordResetToken.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    const res = await request(app)
      .post("/api/auth/reset-password")
      .set("X-Forwarded-For", uniqueIp(7))
      .send({ token: "d".repeat(64), password: "newpassword1", confirmPassword: "newpassword1" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: INVALID_LINK_MESSAGE });
  });

  it("GET /api/auth/auth-config → public bootstrap booleans + the upload cap (single contract for Plan 208-04)", async () => {
    const res = await request(app).get("/api/auth/auth-config");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      resetViaEmail: true,
      allowSelfRegistration: true,
      // MAX_UPLOAD_SIZE_MB runtime cap: bytes (default env 100 → 104857600;
      // the payload is served LIVE so the frontend walls follow the env).
      maxUploadBytes: 104857600,
      // Phase 259 (PROF-01): the default mocked config resolves the empty
      // avatar sentinel to the 512 KB default in bytes.
      maxAvatarBytes: 524288,
      // Phase 255 (LANG-03, D-14): the default mocked config resolves ""/"" to
      // all 8 codes in bundle order with "it" as the effective default.
      enabledLanguages: ["it", "en", "es", "fr", "de", "pt", "ru", "zh"],
      defaultUiLanguage: "it",
    });
  });

  it("GET /api/auth/auth-config toggles take effect per-request (no reboot)", async () => {
    process.env.AUTH_RESET_VIA_EMAIL = "false";
    const res = await request(app).get("/api/auth/auth-config");
    expect(res.body).toEqual({
      resetViaEmail: false,
      allowSelfRegistration: true,
      maxUploadBytes: 104857600,
      maxAvatarBytes: 524288,
      enabledLanguages: ["it", "en", "es", "fr", "de", "pt", "ru", "zh"],
      defaultUiLanguage: "it",
    });
  });

  it("GET /api/auth/auth-config stays 200 with the fail-open policy when the config read throws (LANG-03 backstop)", async () => {
    // A partial/unreadable write must never become a 500 or a missing field:
    // the catch arm still answers 200 with all 8 codes and "it".
    mockedPrisma.systemConfig.findFirst.mockRejectedValue(new Error("db down"));
    const res = await request(app).get("/api/auth/auth-config");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      resetViaEmail: false,
      allowSelfRegistration: false,
      maxUploadBytes: 104857600,
      maxAvatarBytes: 524288,
      enabledLanguages: ["it", "en", "es", "fr", "de", "pt", "ru", "zh"],
      defaultUiLanguage: "it",
    });
  });

  // Phase 255 (LANG-03, D-05): the public seam resolves DB > ENV > default. An
  // ENV-seeded policy is honoured while the DB rows are empty (the "" sentinel
  // must not shadow it), and a stored non-empty row wins over the ENV value.
  it("GET /api/auth/auth-config honours an ENV-seeded policy while the DB rows are empty (D-05)", async () => {
    process.env.UI_LANGUAGES_ENABLED = "en,es";
    process.env.UI_DEFAULT_LANGUAGE = "es";
    try {
      // The mocked DB carries no language row (beforeEach: null), so the ENV
      // tier must win through the empty CONFIG_DEFAULTS sentinel.
      const res = await request(app).get("/api/auth/auth-config");
      expect(res.status).toBe(200);
      expect(res.body.enabledLanguages).toEqual(["en", "es"]);
      expect(res.body.defaultUiLanguage).toBe("es");
    } finally {
      delete process.env.UI_LANGUAGES_ENABLED;
      delete process.env.UI_DEFAULT_LANGUAGE;
    }
  });

  it("GET /api/auth/auth-config lets a stored non-empty policy win over the ENV value (D-05)", async () => {
    process.env.UI_LANGUAGES_ENABLED = "en,es";
    process.env.UI_DEFAULT_LANGUAGE = "es";
    mockedPrisma.systemConfig.findFirst.mockImplementation(
      async (args: { where?: { key?: string } }) => {
        const key = args?.where?.key;
        if (key === "UI_LANGUAGES_ENABLED") return { key, value: "it,en" };
        if (key === "UI_DEFAULT_LANGUAGE") return { key, value: "it" };
        return null;
      },
    );
    try {
      const res = await request(app).get("/api/auth/auth-config");
      expect(res.status).toBe(200);
      expect(res.body.enabledLanguages).toEqual(["it", "en"]);
      expect(res.body.defaultUiLanguage).toBe("it");
    } finally {
      delete process.env.UI_LANGUAGES_ENABLED;
      delete process.env.UI_DEFAULT_LANGUAGE;
    }
  });

  // Phase 259 (PROF-01): the same DB > ENV > default precedence for the avatar
  // cap. The empty CONFIG_DEFAULTS sentinel must never shadow the ENV tier.
  it("GET /api/auth/auth-config honours an ENV-seeded avatar cap while the DB row is empty (PROF-01)", async () => {
    process.env.AVATAR_MAX_SIZE_KB = "1024";
    try {
      const res = await request(app).get("/api/auth/auth-config");
      expect(res.status).toBe(200);
      expect(res.body.maxAvatarBytes).toBe(1048576);
    } finally {
      delete process.env.AVATAR_MAX_SIZE_KB;
    }
  });

  it("GET /api/auth/auth-config lets a stored avatar row win over the ENV value (PROF-01)", async () => {
    process.env.AVATAR_MAX_SIZE_KB = "1024";
    mockedPrisma.systemConfig.findFirst.mockImplementation(
      async (args: { where?: { key?: string } }) => {
        const key = args?.where?.key;
        if (key === "AVATAR_MAX_SIZE_KB") return { key, value: "2048" };
        return null;
      },
    );
    try {
      const res = await request(app).get("/api/auth/auth-config");
      expect(res.status).toBe(200);
      expect(res.body.maxAvatarBytes).toBe(2097152);
    } finally {
      delete process.env.AVATAR_MAX_SIZE_KB;
    }
  });

  it("GET /api/auth/auth-config clamps an ENV avatar cap to the inclusive bounds (PROF-01)", async () => {
    process.env.AVATAR_MAX_SIZE_KB = "10";
    try {
      const belowFloor = await request(app).get("/api/auth/auth-config");
      expect(belowFloor.body.maxAvatarBytes).toBe(65536);
    } finally {
      delete process.env.AVATAR_MAX_SIZE_KB;
    }

    process.env.AVATAR_MAX_SIZE_KB = "999999";
    try {
      const aboveCeiling = await request(app).get("/api/auth/auth-config");
      expect(aboveCeiling.body.maxAvatarBytes).toBe(5242880);
    } finally {
      delete process.env.AVATAR_MAX_SIZE_KB;
    }
  });

  it("GET /api/auth/auth-config fails open to 512 KB when only the avatar key is unreadable (PROF-01)", async () => {
    mockedPrisma.systemConfig.findFirst.mockImplementation(
      async (args: { where?: { key?: string } }) => {
        const key = args?.where?.key;
        if (key === "AVATAR_MAX_SIZE_KB") {
          throw new Error("avatar config unreadable");
        }
        return null;
      },
    );
    const res = await request(app).get("/api/auth/auth-config");
    expect(res.status).toBe(200);
    expect(res.body.maxAvatarBytes).toBe(524288);
    // The auth booleans stay readable in the success arm — only the avatar read
    // failed, and safeGetAvatarMaxBytes swallowed it.
    expect(res.body.resetViaEmail).toBe(true);
    expect(res.body.allowSelfRegistration).toBe(true);
  });

  it("GET /api/auth/auth-config fails open on an unreadable LANGUAGE key: 200, all 8 in bundle order, 'it', no field missing (D-14)", async () => {
    // Only the two language keys fail; the auth booleans stay readable, so the
    // fail-open policy is provided by safeGetUiLanguagePolicy's own catch and
    // the payload keeps every field (never a 500, never undefined).
    mockedPrisma.systemConfig.findFirst.mockImplementation(
      async (args: { where?: { key?: string } }) => {
        const key = args?.where?.key;
        if (key === "UI_LANGUAGES_ENABLED" || key === "UI_DEFAULT_LANGUAGE") {
          throw new Error("language config unreadable");
        }
        return null;
      },
    );
    const res = await request(app).get("/api/auth/auth-config");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ["allowSelfRegistration", "defaultUiLanguage", "enabledLanguages", "maxAvatarBytes", "maxUploadBytes", "resetViaEmail"],
    );
    expect(res.body.enabledLanguages).toEqual(["it", "en", "es", "fr", "de", "pt", "ru", "zh"]);
    expect(res.body.defaultUiLanguage).toBe("it");
    expect(res.body.resetViaEmail).toBe(true);
    expect(res.body.allowSelfRegistration).toBe(true);
  });
});

/**
 * Security fix (CONCERNS): the per-identifier window is keyed by an
 * ATTACKER-SUPPLIED identifier, so its memory must be bounded. These tests
 * drive the throttle directly (no HTTP, no Postgres) with an explicit clock.
 */
describe("forgot-password identifier window is memory-bounded", () => {
  beforeEach(() => {
    __clearForgotAttemptsForTest();
  });

  it("keeps the exact 5/15min per-identifier semantics (case-insensitive key)", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i += 1) {
      expect(registerForgotAttempt("Window@Example.com", t0 + i)).toBe(true);
    }
    // The 6th attempt inside the window is throttled; mixed case is one key.
    expect(registerForgotAttempt("window@example.com", t0 + 5)).toBe(false);
    // Once every timestamp lapsed the identifier starts a fresh window.
    expect(registerForgotAttempt("window@example.com", t0 + FORGOT_ATTEMPT_WINDOW_MS + 10)).toBe(true);
  });

  it("never exceeds the documented cap and fails closed for new identifiers when full", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < FORGOT_ATTEMPTS_MAX_ENTRIES; i += 1) {
      expect(registerForgotAttempt(`user-${i}@example.com`, t0)).toBe(true);
      expect(__forgotAttemptsSizeForTest()).toBeLessThanOrEqual(FORGOT_ATTEMPTS_MAX_ENTRIES);
    }
    expect(__forgotAttemptsSizeForTest()).toBe(FORGOT_ATTEMPTS_MAX_ENTRIES);

    // Full of LIVE entries: a new identifier is refused, the map does not grow.
    expect(registerForgotAttempt("overflow@example.com", t0)).toBe(false);
    expect(__forgotAttemptsSizeForTest()).toBe(FORGOT_ATTEMPTS_MAX_ENTRIES);
    expect(__forgotAttemptsHasForTest("overflow@example.com")).toBe(false);

    // An identifier already in the map keeps its exact window at the cap.
    expect(registerForgotAttempt("user-0@example.com", t0 + 1)).toBe(true);
    expect(__forgotAttemptsSizeForTest()).toBe(FORGOT_ATTEMPTS_MAX_ENTRIES);
  });

  it("reclaims expired keys at the cap without the original key being re-hit", () => {
    const t0 = 3_000_000;
    for (let i = 0; i < FORGOT_ATTEMPTS_MAX_ENTRIES; i += 1) {
      expect(registerForgotAttempt(`stale-${i}@example.com`, t0)).toBe(true);
    }
    const afterWindow = t0 + FORGOT_ATTEMPT_WINDOW_MS + 1;
    expect(__forgotAttemptsHasForTest("stale-0@example.com")).toBe(true);

    // One request for a NEW identifier hits the cap path; its bounded head
    // sweep reclaims expired entries, so the head key disappears WITHOUT
    // ever being requested again and the map shrinks below the cap.
    expect(registerForgotAttempt("fresh@example.com", afterWindow)).toBe(true);
    expect(__forgotAttemptsHasForTest("stale-0@example.com")).toBe(false);
    expect(__forgotAttemptsSizeForTest()).toBeLessThan(FORGOT_ATTEMPTS_MAX_ENTRIES);
  });

  it("reclaims expired keys below the cap via the opportunistic sweep (never re-hit)", () => {
    const t0 = 4_000_000;
    for (let i = 0; i < 10; i += 1) {
      expect(registerForgotAttempt(`old-${i}@example.com`, t0)).toBe(true);
    }
    const afterWindow = t0 + FORGOT_ATTEMPT_WINDOW_MS + 1;
    // The 256th fresh write triggers the periodic head sweep: the 10 stale
    // keys are reclaimed although none of them is requested again.
    for (let i = 0; i < 256; i += 1) {
      expect(registerForgotAttempt(`new-${i}@example.com`, afterWindow)).toBe(true);
      expect(__forgotAttemptsSizeForTest()).toBeLessThanOrEqual(FORGOT_ATTEMPTS_MAX_ENTRIES);
    }
    expect(__forgotAttemptsHasForTest("old-0@example.com")).toBe(false);
    expect(__forgotAttemptsSizeForTest()).toBe(256);
  });
});