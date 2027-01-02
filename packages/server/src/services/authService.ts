// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { getEnv } from "../config/env";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getRedis } from "./redisService";
import { loginSchema, quotaBreach, registerSchema } from "@simmetric-chat/shared";
import type { LoginInput, LoginGuardVerdict, RegisterInput } from "@simmetric-chat/shared";
import { ensureDefaultOrgMembership } from "./organizationService";
import { parseBody } from "../utils/requestValidation";
// Phase 12 (AUTH-04, D-01) — the optional login-guard seam.
import { getLoginGuard } from "./loginGuardRegistry";
// Phase 279 (SEC-02, D-04/D-05/D-08/D-13): core-owned TOTP challenge service.
import { createChallenge } from "./mfaChallengeService";
// Phase 279 (SEC-04, D-16/D-18): the shared login/register policy gate.
import { evaluateMfaGate } from "./mfaPolicyService";
// Phase 208 (AUTH-01/02, D-05..D-09) — reset lifecycle seams
import {
  consumeToken,
  performDummyResetTransaction,
  performDummyTimingWork,
  requestReset,
  sha256,
} from "./resetTokenService";
import { deliverResetLink, sendMail } from "./mailService";
import { logEvent } from "./eventLogService";
// Phase 208 (CLOUD-05, D-11/D-14) — registration policy + ceiling.
// Imported from its own module, NOT from agencyUserService: that module imports
// this one, and the cycle stranded this file's const exports in the TDZ under
// jest.requireActual (five suites failed with "Cannot access
// 'MFA_SSO_DEFERRED_CODE' before initialization").
import { AgencyError } from "./agencyError";
import { checkUserSeatLimit } from "./licenseService";
import { getOrgUserCeiling } from "./systemConfigService";
import { DEFAULT_ORG_ID } from "@simmetric-chat/shared";

const SALT_ROUNDS = 12;

// ===== Phase 12 (AUTH-04/AUTH-06 — D-01..D-04) — typed login-guard transport =====
//
// The guard verdict cannot ride a plain return value: `login()` keeps its
// throw-based control flow and BOTH in-tree callers (routes/auth.ts and
// routes/authLdapComposite.ts) would otherwise collapse every outcome into a
// 401. These classes are the typed transport each route maps before its
// generic catch, so an MFA-enrolled user never sees a silent "Invalid
// credentials" (RESEARCH Pattern 2 / Pitfall 1).

/** D-02 / AUTH-06: a second factor is owed — no token was minted. */
export class MfaChallengeRequiredError extends Error {
  readonly challengeId: string;
  readonly expiresAt: string;
  readonly uiUrl: string;
  constructor(challengeId: string, expiresAt: string, uiUrl: string) {
    super("Two-factor authentication required");
    this.name = "MfaChallengeRequiredError";
    this.challengeId = challengeId;
    this.expiresAt = expiresAt;
    this.uiUrl = uiUrl;
  }
}

/** D-03: suspended by an operator or locked out — no challenge is created. */
export class MfaLockedError extends Error {
  readonly retryAfterSeconds: number;
  readonly uiUrl: string;
  constructor(retryAfterSeconds: number, uiUrl: string) {
    super("Sign-in is temporarily locked");
    this.name = "MfaLockedError";
    this.retryAfterSeconds = retryAfterSeconds;
    this.uiUrl = uiUrl;
  }
}

/**
 * D-04: the guard threw (or the DB did not answer). Deliberately carries no
 * payload — the route answers a fixed `mfa_unavailable` wire code, and the
 * absence of a verdict must never be interpreted as `allow` (fail-closed).
 */
export class MfaUnavailableError extends Error {
  constructor() {
    super("Sign-in security check unavailable");
    this.name = "MfaUnavailableError";
  }
}

// ===== Phase 279 (SEC-02 — D-04/D-05/D-07/D-09): core TOTP transport =====
//
// Additive core-owned error classes. They deliberately carry NO `uiUrl` and
// NEVER touch the plugin LoginGuard transport above: core arms answer without
// the plugin asset cookie and without a challenge body leak.

/** D-07: a core TOTP second factor is owed — no token was minted. */
export class CoreMfaChallengeRequiredError extends Error {
  readonly challengeId: string;
  readonly expiresAt: string;
  constructor(challengeId: string, expiresAt: string) {
    super("Two-factor authentication required");
    this.name = "CoreMfaChallengeRequiredError";
    this.challengeId = challengeId;
    this.expiresAt = expiresAt;
  }
}

/** D-18: enrollment is required by the admin policy — no token was minted. */
export class CoreMfaEnrollRequiredError extends Error {
  readonly enrollmentToken: string;
  readonly expiresAt: string;
  constructor(enrollmentToken: string, expiresAt: string) {
    super("Two-factor enrollment required");
    this.name = "CoreMfaEnrollRequiredError";
    this.enrollmentToken = enrollmentToken;
    this.expiresAt = expiresAt;
  }
}

/** D-13: the core TOTP lockout is active — no challenge is created. */
export class CoreMfaLockedError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super("Sign-in is temporarily locked");
    this.name = "CoreMfaLockedError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** D-09: the core TOTP check could not be completed (fail-closed). */
export class CoreMfaUnavailableError extends Error {
  constructor() {
    super("Sign-in security check unavailable");
    this.name = "CoreMfaUnavailableError";
  }
}

/** A-04: the LDAP/SSO path's typed "MFA cannot be completed here" wire code. */
export const MFA_SSO_DEFERRED_CODE = "mfa_sso_deferred";

/**
 * Fixed UI location for the `mfa_unavailable` refusal. The guard contract
 * carries `uiUrl` only on the challenge/deny verdicts; a throw has no plugin
 * URL, so the core answers its own login page instead of inventing a plugin
 * namespace (A-04: fixed literals, never an interpolated server error).
 */
export const MFA_UNAVAILABLE_UI_URL = "/login";

// ===== Phase 279 (SEC-04, D-18): purpose-scoped enrollment token =====
//
// A policy-covered unenrolled user receives this short-lived signed JWT after
// the password check instead of a session. It is accepted ONLY by enroll
// start/confirm (never by authMiddleware or any verifyToken caller), carries a
// `purpose` claim that verifyToken rejects for session use, and is persisted
// only as the domain-separated sha256 hash of the token in TotpChallenge.

export const ENROLLMENT_TOKEN_PURPOSE = "mfa_enroll";
export const ENROLLMENT_TOKEN_TTL_SECONDS = 600;
const ENROLLMENT_TOKEN_HASH_PREFIX = "mfa_enroll:";

function enrollmentTokenIdHash(token: string): string {
  return sha256(`${ENROLLMENT_TOKEN_HASH_PREFIX}${token}`);
}

/**
 * D-18: mint a single-use enrollment token for `userId`. The raw token is
 * returned once and never logged or persisted; only its domain-separated
 * sha256 hash is stored as a TotpChallenge row with a 10-minute TTL.
 */
export async function createEnrollmentToken(
  userId: string,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  const env = getEnv();
  const token = jwt.sign(
    { userId, purpose: ENROLLMENT_TOKEN_PURPOSE, jti: crypto.randomUUID() },
    env.JWT_SECRET,
    { expiresIn: ENROLLMENT_TOKEN_TTL_SECONDS },
  );
  const idHash = enrollmentTokenIdHash(token);
  const expiresAt = new Date(now.getTime() + ENROLLMENT_TOKEN_TTL_SECONDS * 1000);
  await prisma.totpChallenge.create({
    data: { userId, idHash, expiresAt },
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

export type VerifyEnrollmentTokenResult =
  | { ok: true; userId: string; idHash: string }
  | { ok: false };

/**
 * D-18: verify an enrollment token without consuming it. Never throws: an
 * invalid signature/expiry, a non-enrollment purpose, a missing/mismatched
 * row, a consumed row or an expired row all answer `{ ok: false }`.
 */
export async function verifyEnrollmentToken(
  token: string,
  now: Date = new Date(),
): Promise<VerifyEnrollmentTokenResult> {
  try {
    const env = getEnv();
    const payload = jwt.verify(token, env.JWT_SECRET) as {
      userId?: unknown;
      purpose?: unknown;
    };
    if (payload.purpose !== ENROLLMENT_TOKEN_PURPOSE || typeof payload.userId !== "string") {
      return { ok: false };
    }
    const idHash = enrollmentTokenIdHash(token);
    const row = await prisma.totpChallenge.findUnique({ where: { idHash } });
    if (!row) return { ok: false };
    if (row.userId !== payload.userId) return { ok: false };
    if (row.consumedAt !== null && row.consumedAt !== undefined) return { ok: false };
    const expiresAtMs =
      row.expiresAt instanceof Date
        ? row.expiresAt.getTime()
        : new Date(row.expiresAt as unknown as string).getTime();
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now.getTime()) return { ok: false };
    return { ok: true, userId: payload.userId, idHash };
  } catch {
    return { ok: false };
  }
}

/**
 * D-18: atomically consume an enrollment token row. Returns true only for the
 * single caller whose conditional update matched an unconsumed, unexpired row.
 */
export async function consumeEnrollmentToken(
  idHash: string,
  now: Date = new Date(),
): Promise<boolean> {
  const result = await prisma.totpChallenge.updateMany({
    where: { idHash, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  return result.count === 1;
}


// Phase 208 (AUTH-01, D-08) — reset-submit timing equalization. The valid arm
// pays one bcrypt hash (~200–300ms); an invalid arm without equivalent work
// would let an attacker enumerate live tokens via timing. The miss arm runs
// one bcrypt.compare against the cached throwaway hash (same cost class).
async function equalizeResetSubmitTiming(): Promise<void> {
  await bcrypt.compare("reset-submit-timing-throwaway", getDummyPasswordHash());
}

// T-DRD-04 (G-5): login timing hardening. A user-not-found path that returns
// without a bcrypt.compare is measurably faster than the user-found path,
// letting an attacker enumerate valid usernames via response timing. This
// fixed throwaway hash (bcrypt of a random-looking constant, SALT_ROUNDS 12)
// is compared against on the not-found branch so both paths cost one bcrypt
// compare and the response is identical (401 "Invalid credentials").
// Computed lazily so importing the module never pays the cost; cached for
// the process lifetime after the first call.
let dummyPasswordHash: string | null = null;
function getDummyPasswordHash(): string {
  if (!dummyPasswordHash) {
    dummyPasswordHash = bcrypt.hashSync(
      "timing-equalization-throwaway-password-constant",
      SALT_ROUNDS,
    );
  }
  return dummyPasswordHash;
}

export async function register(input: RegisterInput, opts?: { selfRegistration?: boolean; role?: string }) {
  // Phase 252 (S-251-15): explicit validation — a bad body becomes a typed
  // RequestValidationError the route maps to 400, never a 500 with a stack.
  const validated = parseBody(registerSchema, input);
  // Phase 208 (CLOUD-05, D-11/D-12): the self-register path lands in the
  // least-privilege "Utente Cloud" role with mustChangePassword=false (the
  // user set their own password); admin-created users keep the byte-identical
  // legacy contract (default role + rotate-on-first-login, 206 D-06).
  const selfRegistration = opts?.selfRegistration ?? false;

  const existingUser = await prisma.user.findFirst({
    where: {
      // Audit fix: also reject cross-collisions (a new username equal to an
      // existing email, or a new email equal to an existing username) — the
      // login/reset identifier accepts either and would become ambiguous.
      OR: [
        { username: validated.username },
        { email: validated.email },
        { username: validated.email },
        { email: validated.username },
      ],
    },
  });

  if (existingUser) {
    throw new Error("Username or email already exists");
  }

  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(validated.password, salt);

  // WR-01/G-182-01 (T-182-13 wizard parity): user creation + default-role
  // grant + membership commit in ONE transaction — a membership failure can
  // no longer leave an orphaned user that 409s on retry.
  const user = await prisma.$transaction(async (tx) => {
    // quick 261001-wgv: LICENSE seat limit (max_users) — instance-wide and
    // arm-independent: BOTH self-registration and admin creation respect the
    // license (raising seats = re-mint with a higher --max-users in the
    // license tool). TOCTOU-safe inside the tx (checkUserSeatLimit doc).
    const seat = await checkUserSeatLimit(tx);
    if (!seat.allowed) {
      throw new AgencyError(402, seat.body);
    }

    // Phase 208 (CLOUD-05, D-14): org user ceiling at registration — checked
    // INSIDE the transaction (TOCTOU idiom, agencyUserService :99-110);
    // unset ("") = unlimited (fail-open — documented deviation from 206's
    // sponsorship fail-closed-0, which gates a capability an admin enables).
    const ceiling = await getOrgUserCeiling();
    if (selfRegistration && ceiling !== null) {
      // 206 D-12: admin-side creation bypasses the ceiling (admin is terminal
      // — the cap gates the OPEN self-serve flow, not trusted creation arms).
      const memberCount = await tx.organizationMember.count({
        where: { organizationId: DEFAULT_ORG_ID, deletedAt: null },
      });
      if (memberCount >= ceiling) {
        // 206 D-12 family — the frontend keys on the `quota` field.
        throw new AgencyError(409, quotaBreach("users", "User limit reached for this organization"));
      }
    }

    const created = await tx.user.create({
      data: {
        username: validated.username,
        email: validated.email,
        passwordHash,
        salt,
        // Self-registered users set their own password at registration
        // (D-12); admin-created users rotate the initial one on first login.
        mustChangePassword: !selfRegistration,
      },
    });

    // Phase 208 (CLOUD-05, D-11): self-registration lands in "Utente Cloud"
    // (206 D-18); fail-soft to the legacy default role when the cloud row is
    // absent — register NEVER 500s on a missing role (seeding order).
    const landingRole = selfRegistration
      ? await tx.role.findFirst({ where: { name: "Utente Cloud" } })
      : null;
    const defaultRole = landingRole ?? (await tx.role.findFirst({ where: { isDefault: true, name: "user" } }));
    if (landingRole) {
      logger.info("[register] self-registration landing role: Utente Cloud");
    } else if (selfRegistration) {
      logger.warn("[auth] Utente Cloud role row absent — falling back to the legacy default role (CLOUD-05, D-11 fail-soft)");
    }
    if (defaultRole) {
      await tx.userRole.create({
        data: { userId: created.id, roleId: defaultRole.id },
      });
    }

    // WR-01: admin-register assigns the requested role INSIDE the same
    // transaction so the MFA policy gate evaluates the final role set.
    if (opts?.role && opts.role !== "user") {
      const targetRole = await tx.role.findFirst({ where: { name: opts.role } });
      if (targetRole) {
        const defaultUserRole = await tx.role.findFirst({
          where: { name: "user", isDefault: true },
        });
        if (defaultUserRole) {
          await tx.userRole.deleteMany({
            where: { userId: created.id, roleId: defaultUserRole.id },
          });
        }
        await tx.userRole.create({
          data: { userId: created.id, roleId: targetRole.id },
        });
      }
    }

    // Phase 182 (Pitfall 4b / SAAS-01a): default-org membership is mandatory
    // post-tenancy. The helper accepts a tx client (PrismaDbClient) — the
    // insert commits atomically with the user row.
    await ensureDefaultOrgMembership(tx, created.id, "member");

    return created;
  }).catch((err: unknown) => {
    // Phase 19 (HARDEN-04): the database is the case-insensitive uniqueness
    // guarantee (`users_email_lower_key` on lower(email)). The pre-check above
    // is case-sensitive, so a case-variant duplicate reaches this insert and
    // raises Prisma P2002. Map it to the SAME generic message as the
    // pre-check: the raw Prisma text names the index and must never reach a
    // client (the route's catch-all would echo it).
    if ((err as { code?: string } | null)?.code === "P2002") {
      throw new Error("Username or email already exists");
    }
    throw err;
  });

  // Fetch roles and permissions for the newly registered user
  const userWithRoles = await getUserWithRoles(user.id);
  const permissions = new Set<string>();
  const roles: { id: string; name: string; isDefault: boolean }[] = [];
  if (userWithRoles) {
    for (const userRole of userWithRoles.roles) {
      roles.push({ id: userRole.role.id, name: userRole.role.name, isDefault: userRole.role.isDefault });
      for (const rp of userRole.role.permissions) {
        permissions.add(rp.permissionName);
      }
    }
    for (const override of userWithRoles.permissionOverrides ?? []) {
      permissions.add(override.permissionName);
    }
  }

  const publicUser = {
    id: user.id,
    username: user.username,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    avatar: user.avatar,
    customInstructions: user.customInstructions,
    textSize: user.textSize,
    mustChangePassword: user.mustChangePassword,
    roles,
    permissions: Array.from(permissions),
  };

  // Phase 279 (SEC-04, D-06/D-16/D-18): the shared policy gate runs BEFORE any
  // session token is minted. A policy-covered unenrolled user never receives a
  // session: self-registration gets the login enroll envelope (with the
  // single-use enrollmentToken); admin-register gets the public user plus the
  // enroll marker and NO enrollmentToken or session for the created target.
  const gate = await evaluateMfaGate(user.id, false);
  if (gate.kind === "enroll") {
    if (selfRegistration) {
      let enrollment: { token: string; expiresAt: string };
      try {
        enrollment = await createEnrollmentToken(user.id);
      } catch {
        throw new CoreMfaUnavailableError();
      }
      return {
        user: publicUser,
        mfaRequired: true as const,
        factor: "enroll" as const,
        enrollmentToken: enrollment.token,
        expiresAt: enrollment.expiresAt,
      };
    }
    return {
      user: publicUser,
      mfaRequired: true as const,
      factor: "enroll" as const,
      expiresAt: new Date(Date.now() + ENROLLMENT_TOKEN_TTL_SECONDS * 1000).toISOString(),
    };
  }

  const token = generateToken(user.id);
  return { user: publicUser, token };
}

/**
 * Audit fix — resolve a username-or-email identifier without ambiguity. When
 * one account's username equals another account's email (legacy data), the
 * identifier matches two different users; fail closed instead of picking
 * whichever row the OR lookup returns first.
 */
async function findUserByIdentifier(identifier: string): Promise<{
  ambiguous: boolean;
  user: Awaited<ReturnType<typeof prisma.user.findFirst>>;
}> {
  const [byUsername, byEmail] = await Promise.all([
    prisma.user.findFirst({ where: { username: identifier } }),
    prisma.user.findFirst({ where: { email: identifier } }),
  ]);
  if (byUsername && byEmail && byUsername.id !== byEmail.id) {
    return { ambiguous: true, user: null };
  }
  return { ambiguous: false, user: byEmail ?? byUsername ?? null };
}

export async function login(input: LoginInput) {
  const validated = loginSchema.parse(input);

  const { ambiguous, user } = await findUserByIdentifier(validated.username);

  if (ambiguous || !user) {
    // T-DRD-04: burn the same bcrypt cost as the user-found path so the
    // response timing does not reveal whether the username exists.
    await bcrypt.compare(validated.password, getDummyPasswordHash());
    throw new Error("Invalid credentials");
  }

  // Phase 206 (D-05), revisited 2026-11-08 (WR-05): the credential check runs
  // FIRST. An invalid password answers "Invalid credentials" whether or not
  // the account exists or is disabled, so an unauthenticated caller cannot
  // enumerate the disabled subset through the 401 body. The disabled state is
  // revealed only to someone who already proved the password (still a
  // distinct, i18n-able message so the agency can tell the user why).
  // Every user-found login pays exactly one bcrypt.compare — the same cost as
  // the missing-user dummy-hash path above (T-DRD-04 timing parity).
  const passwordValid = await bcrypt.compare(validated.password, user.passwordHash);
  if (!passwordValid) {
    throw new Error("Invalid credentials");
  }

  if (user.disabledAt) {
    throw new Error("Account is disabled");
  }

  // Phase 279 (SEC-02, D-04/D-05): the core TOTP factor runs AFTER the password
  // and disabled gates and BEFORE the plugin LoginGuard slot. An enrolled user
  // never reaches the plugin guard until the core challenge is verified; a
  // non-enrolled user without policy proceeds exactly as today.
  let totpCredential: { enabledAt?: Date | null } | null | undefined = null;
  try {
    const delegate = (
      prisma as unknown as {
        totpCredential?: { findUnique?: (args: unknown) => Promise<unknown> };
      }
    ).totpCredential;
    if (!delegate || typeof delegate.findUnique !== "function") {
      // WR-02: fail closed when the credential delegate is absent — a missing
      // delegate must never silently skip an enrolled user's second factor.
      throw new Error("totpCredential delegate unavailable");
    }
    totpCredential = (await delegate.findUnique({
      where: { userId: user.id },
      select: { enabledAt: true },
    })) as { enabledAt?: Date | null } | null | undefined;
  } catch {
    // Fail-closed: a broken credential read must not bypass a second factor.
    throw new CoreMfaUnavailableError();
  }

  if (totpCredential && totpCredential.enabledAt != null) {
    let challenge: Awaited<ReturnType<typeof createChallenge>>;
    try {
      challenge = await createChallenge(user.id);
    } catch {
      throw new CoreMfaUnavailableError();
    }
    if (!challenge.ok) {
      if (challenge.code === "mfa_locked") {
        throw new CoreMfaLockedError(challenge.retryAfterSeconds);
      }
      throw new CoreMfaUnavailableError();
    }
    throw new CoreMfaChallengeRequiredError(challenge.challengeId, challenge.expiresAt);
  }

  // Phase 279 (SEC-04, D-16/D-18): an unenrolled user covered by the admin
  // policy must enroll before any session exists — no session token, no plugin
  // LoginGuard consult.
  const gate = await evaluateMfaGate(user.id, false);
  if (gate.kind === "enroll") {
    let enrollment: { token: string; expiresAt: string };
    try {
      enrollment = await createEnrollmentToken(user.id);
    } catch {
      throw new CoreMfaUnavailableError();
    }
    throw new CoreMfaEnrollRequiredError(enrollment.token, enrollment.expiresAt);
  }

  return completeCoreMfaLogin(user);
}

/** The full user row `login` resolves (Prisma's own return shape — no drift). */
type SessionUserRow = NonNullable<Awaited<ReturnType<typeof prisma.user.findFirst>>>;

/**
 * Phase 279 (D-05): the shared continuation after the core TOTP factor passed.
 * Consults the plugin LoginGuard single slot (unchanged contract) and only
 * then composes the session. Used by `login` and `POST /api/auth/mfa/verify`.
 */
export async function completeCoreMfaLogin(user: SessionUserRow) {
  // WR-03: re-check the disabled gate at the actual token-minting site.
  if (user.disabledAt) {
    throw new Error("Account is disabled");
  }
  // Phase 12 (AUTH-04 — D-01): the ONE consult point. AFTER the core factor
  // and BEFORE any token is minted — so a challenged or denied caller never
  // receives one.
  const guard = getLoginGuard();
  if (guard !== null) {
    let verdict: LoginGuardVerdict;
    try {
      verdict = await guard({ userId: user.id });
    } catch {
      // D-04 fail-closed: a throwing guard is a broken security control, not
      // an "allow". Never convert this into a token-bearing response.
      throw new MfaUnavailableError();
    }
    if (verdict.verdict === "challenge") {
      throw new MfaChallengeRequiredError(verdict.challengeId, verdict.expiresAt, verdict.uiUrl);
    }
    if (verdict.verdict === "deny") {
      throw new MfaLockedError(verdict.retryAfterSeconds, verdict.uiUrl);
    }
    // verdict.verdict === "allow" → proceed unchanged.
  }

  return composeSession(user);
}

/**
 * Phase 12 (Q-01 / AUTH-06): the ONE session composition — token + roles +
 * permissions + the public user payload. `login` and `getSessionUser` both
 * delegate here, so the plugin's challenge-verify route returns exactly the
 * payload a plain login returns without duplicating `getUserWithRoles`.
 */
export async function composeSession(user: SessionUserRow) {
  const token = generateToken(user.id);

  // Fetch roles and permissions for the logged-in user
  const userWithRoles = await getUserWithRoles(user.id);
  const permissions = new Set<string>();
  const roles: { id: string; name: string; isDefault: boolean }[] = [];
  if (userWithRoles) {
    for (const userRole of userWithRoles.roles) {
      roles.push({ id: userRole.role.id, name: userRole.role.name, isDefault: userRole.role.isDefault });
      for (const rp of userRole.role.permissions) {
        permissions.add(rp.permissionName);
      }
    }
    // Delegated grants are part of the effective permission set.
    for (const override of userWithRoles.permissionOverrides ?? []) {
      permissions.add(override.permissionName);
    }
  }

  return {
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      avatar: user.avatar,
      customInstructions: user.customInstructions,
      textSize: user.textSize,
      mustChangePassword: user.mustChangePassword,
      roles,
      permissions: Array.from(permissions),
    },
    token,
  };
}

/**
 * Phase 12 (Q-01): the exact `user` payload `login` returns for `userId`, or
 * `null` when the user does not exist. Additive context member used by the
 * plugin's challenge-verify route (AUTH-06).
 */
export async function getSessionUser(userId: string): Promise<unknown | null> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return null;
  const session = await composeSession(user);
  return session.user;
}

export function generateToken(userId: string): string {
  const env = getEnv();
  return jwt.sign({ userId, jti: crypto.randomUUID() }, env.JWT_SECRET, {
    expiresIn: env.SESSION_EXPIRY / 1000, // convert ms to seconds
  });
}

// I61: `exp` widened additively — the logout route needs the caller's own
// remaining lifetime to size the revocation TTL (jwt.verify already yields it).
// `iat` is returned too: authMiddleware compares it against
// User.tokensValidAfter to revoke tokens minted under a rotated credential.
export function verifyToken(token: string): { userId: string; jti?: string; exp?: number; iat?: number } {
  const env = getEnv();
  const payload = jwt.verify(token, env.JWT_SECRET) as {
    userId: string;
    jti?: string;
    exp?: number;
    iat?: number;
    purpose?: unknown;
  };
  // Phase 279 (SEC-04, D-18): session tokens carry no `purpose` claim. Any
  // purpose-scoped token (e.g. the enrollmentToken) is rejected here so every
  // direct verifyToken caller (authMiddleware, closed registration, OCR
  // query-token) refuses it in one place.
  if (payload.purpose !== undefined) {
    throw new Error("Invalid token");
  }
  return payload;
}

/**
 * Credential-epoch predicate — the ONE decision behind `User.tokensValidAfter`.
 *
 * Every password write stamps `tokensValidAfter` in the same update as the new
 * passwordHash, so a token whose `iat` predates it was minted under the rotated
 * credential. Returns TRUE when the token must be rejected.
 *
 * Semantics (pinned by tokensValidAfter.test.ts and the route-level suites):
 *  - `tokensValidAfter` null/undefined → FALSE: pre-existing accounts and
 *    pre-deploy cached rows have no epoch and the gate does not apply.
 *  - otherwise TRUE iff `iat` is missing, non-numeric, non-finite, the epoch is
 *    unparseable, or `iat` is STRICTLY before `floor(epochMs / 1000)`. A login
 *    in the same second as the rotation stays valid.
 *  - The epoch may be a `Date` (cache miss) or an ISO string (the Redis auth
 *    cache JSON-round-trips Dates); both shapes are parsed.
 *  - FAIL CLOSED on a missing/anomalous `iat`: every token this server mints
 *    carries a numeric one (jsonwebtoken adds it automatically), so anything
 *    else is an epoch-bypass vector (contrast the deliberate D-04 pre-jti pass
 *    in the blacklist guard).
 *
 * ENFORCEMENT: `authMiddleware` plus every direct `verifyToken` caller that
 * authenticates a user JWT (the auth routes and the OCR `?token=` route) must
 * call this — extracting it into one predicate is what keeps the semantics
 * identical across sites.
 */
export function isTokenBeforeCredentialEpoch(
  user: { tokensValidAfter?: Date | string | null },
  iat: unknown,
): boolean {
  if (!user.tokensValidAfter) return false;
  const epochMs =
    user.tokensValidAfter instanceof Date
      ? user.tokensValidAfter.getTime()
      : new Date(user.tokensValidAfter).getTime();
  return (
    typeof iat !== "number" ||
    !Number.isFinite(iat) ||
    Number.isNaN(epochMs) ||
    iat < Math.floor(epochMs / 1000)
  );
}

export async function getUserWithRoles(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      roles: {
        include: {
          role: {
            include: {
              permissions: {
                include: { permission: true },
              },
            },
          },
        },
      },
      // Phase 206 (D-09): delegated grants compose into the effective set
      // (utils/auth getEffectivePermissions unions them).
      permissionOverrides: { select: { permissionName: true } },
    },
  });
  if (!user) return null;
  // Phase 206 (D-05): disabledAt is a SCALAR — Prisma include accepts only
  // relations, so the fail-closed gate rides a paired scalar fetch merged
  // onto the payload (1 extra PK select on the cache-miss path only).
  const basic = await prisma.user.findUnique({
    where: { id: userId },
    select: { disabledAt: true },
  });
  return { ...user, disabledAt: basic?.disabledAt ?? null };
}

// D-07 (Phase 104): Auth context caching via Redis. Cache key: auth:user:{userId}.
// TTL: SESSION_EXPIRY / 1000 (seconds). On cache hit, returns the cached user
// without a DB round-trip. On miss or Redis unavailable, falls through to the
// existing getUserWithRoles() DB query and writes the result to Redis.
// All Redis operations are non-blocking (try/catch with [redis] prefix warnings).
const AUTH_CACHE_PREFIX = "auth:user:";

export async function getCachedUserWithRoles(userId: string) {
  const redis = getRedis();
  const cacheKey = `${AUTH_CACHE_PREFIX}${userId}`;

  if (redis) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (err: unknown) {
      logger.warn("[redis] auth cache read failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Cache miss or Redis unavailable → DB query
  const user = await getUserWithRoles(userId);

  if (redis && user) {
    try {
      // Security-state bound: the cached row carries disabledAt, roles,
      // tokensValidAfter and mustChangePassword, and invalidation is
      // fire-and-forget. A failed DEL would otherwise keep a stale
      // authorization decision for up to SESSION_EXPIRY (24h). Five minutes
      // caps that fail-open window at one roles/permissions re-read per active
      // user per 5 minutes.
      const ttl = Math.min(Math.floor(getEnv().SESSION_EXPIRY / 1000), 300);
      await redis.setex(cacheKey, ttl, JSON.stringify(user));
    } catch (err: unknown) {
      logger.warn("[redis] auth cache write failed (non-blocking)", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return user;
}

// D-07: Invalidate the auth cache for a user. Called on role change, password
// change, or user delete to prevent stale privilege escalation (Pitfall 3).
// Fire-and-forget (non-blocking) — cache invalidation failure is logged but
// does not throw; the TTL ensures eventual consistency.
export async function invalidateAuthCache(userId: string): Promise<void> {
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.del(`${AUTH_CACHE_PREFIX}${userId}`);
  } catch (err: unknown) {
    logger.warn("[redis] auth cache invalidation failed (non-blocking)", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
// ===== Phase 208 (AUTH-01/02, D-05..D-09) — password reset lifecycle =====

export interface ResetFlowResult {
  ok: boolean;
  userId?: string;
}

/**
 * D-05..D-08: forgot-password seam. Resolves the identifier (username OR
 * email — same semantics as register()'s uniqueness check); the hit arm
 * mints a single-use token and hands the Host-header-proof link to
 * mailService (SMTP email or operator WARN-log carrier) plus the audit event
 * — both fire-and-forget, OFF the response path so the HTTP timing does not
 * depend on SMTP. The miss arm performs the same awaited work shape (dummy
 * token generation + hash/compare and a throwaway two-statement transaction
 * on password_reset_tokens) and answers NOTHING — the response arm is owned
 * by the route (uniform non-enumerating 200).
 */
export async function requestPasswordReset(rawIdentifier: string): Promise<void> {
  const identifier = rawIdentifier.trim();
  // Audit fix: same ambiguous-identifier fail-closed rule as login — an
  // identifier matching two accounts resolves to the timing-equalized miss.
  const resolved = await findUserByIdentifier(identifier);
  const resetUser = resolved.ambiguous ? null : resolved.user;

  if (resetUser) {
    const user = { id: resetUser.id };
    const { token } = await requestReset(user.id);
    const baseUrl = (getEnv().SERVER_URL || "").replace(/\/+$/, "");
    const link = `${baseUrl}/reset-password?token=${token}`;
    // Equalization: mail delivery (an SMTP round-trip when configured) and the
    // audit write stay off the response path — a hit answers as fast as the
    // timing-equalized miss arm. Both are fire-and-forget and fail-soft.
    void deliverResetLink(user.id, link).catch(() => undefined);
    // D-16: audited — reset requests are security-relevant events.
    void logEvent("user", user.id, "password_reset_requested", user.id, undefined).catch(
      () => undefined,
    );
    return;
  }

  // D-08 miss arm: no email, no row, no event — but the same awaited shape as
  // the hit arm: dummy token work plus the throwaway transaction.
  performDummyTimingWork();
  await performDummyResetTransaction();
}

/**
 * D-06/D-09: consume the token atomically and set the new password. NO
 * auto-login; mustChangePassword stays false (the user chose the password).
 * The informational password-changed notice is fire-and-forget (fail-soft).
 * Invalid arms return ok:false — the route renders ONE uniform invalid-link
 * response and pays the equalization compare so live tokens cannot be
 * enumerated via submit timing.
 */
export async function confirmPasswordReset(token: string, password: string): Promise<ResetFlowResult> {
  const consumed = await consumeToken(token);
  if (!consumed.valid) {
    await equalizeResetSubmitTiming();
    return { ok: false };
  }
  const userId = consumed.userId as string;
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  const passwordHash = await bcrypt.hash(password, salt);
  // Credential epoch stamped with the hash (authMiddleware revokes every
  // token minted before this instant). This path had NO cache invalidation;
  // without it a stale cached row would hide the new epoch for up to
  // SESSION_EXPIRY, leaving old sessions alive.
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { passwordHash, salt, tokensValidAfter: new Date() },
  });
  await invalidateAuthCache(userId).catch(() => {});
  await logEvent("user", userId, "password_reset_completed", userId, undefined);
  // D-09: informational notice to the ACCOUNT ADDRESS, fire-and-forget — send
  // failure never fails the reset (repo fire-and-forget doctrine). No
  // password in any email (OWASP).
  void sendMail({
    to: updated.email,
    subject: "Your password was changed",
    text: "Your Simmetric Chat password was just changed. If this was not you, contact your administrator immediately.",
  }).catch(() => undefined);
  return { ok: true, userId };
}
