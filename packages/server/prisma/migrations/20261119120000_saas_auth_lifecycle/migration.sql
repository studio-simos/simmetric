-- Phase 12 (D-05/D-07/D-11, 2026-11-19 — user-approved) — ADDITIVE
-- auth-lifecycle tables for the private @simmetric-chat/saas plugin.
--
-- This migration is additive ONLY: five CREATE TABLE statements, their
-- indexes, and exactly one idempotent INSERT … SELECT backfill. It adds NO
-- column to the core "users" model, ALTERs no existing table, and declares
-- no foreign key to users or organizations (plain-column EventLog posture,
-- matching the Phase 6 invitations and Phase 11 tenant_selections
-- precedents). `id` is client-supplied TEXT — the Prisma models use
-- `@default(uuid())`, which is generated client-side, so the database
-- carries no default for the primary key.
--
-- State invariants from this migration onward:
--   * "email_verifications": NO ROW = NOT VERIFIED (D-07, fail-closed). A
--     signup that fails to create its row cannot look verified.
--   * The INSERT … SELECT below is the ONLY place an account becomes
--     verified without a click: every pre-existing user receives exactly
--     one verified row (verifiedAt = NOW(), no pending token). The
--     `WHERE NOT EXISTS` guard makes a repeated run insert nothing and it
--     never rewrites an existing row.
--   * "mfa_credentials"."secretEncrypted" is NULLABLE on purpose: the
--     first-enrollment create arm stores only pendingSecretEncrypted +
--     setupExpiresAt, so a NOT NULL column would make that row
--     unpersistable. enabledAt is the activation marker.
--   * "auth_events" carries NO secret, token, challenge-id or email column
--     (T-12-07) and a nullable "actorId" (the operator recorded for an
--     out-of-band break-glass unlock; NULL for self-service events).

-- CreateTable
CREATE TABLE "email_verifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_credentials" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "secretEncrypted" TEXT,
    "pendingSecretEncrypted" TEXT,
    "setupExpiresAt" TIMESTAMP(3),
    "enabledAt" TIMESTAMP(3),
    "lastTotpCounter" INTEGER,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "windowStartedAt" TIMESTAMP(3),
    "lockoutUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mfa_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_challenges" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_events" (
    "id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "userId" TEXT,
    "organizationId" TEXT,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_verifications_userId_key" ON "email_verifications"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "email_verifications_tokenHash_key" ON "email_verifications"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_credentials_userId_key" ON "mfa_credentials"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_recovery_codes_codeHash_key" ON "mfa_recovery_codes"("codeHash");

-- CreateIndex
CREATE INDEX "mfa_recovery_codes_userId_idx" ON "mfa_recovery_codes"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_challenges_idHash_key" ON "mfa_challenges"("idHash");

-- CreateIndex
CREATE INDEX "mfa_challenges_userId_idx" ON "mfa_challenges"("userId");

-- CreateIndex
CREATE INDEX "auth_events_createdAt_idx" ON "auth_events"("createdAt");

-- CreateIndex
CREATE INDEX "auth_events_organizationId_idx" ON "auth_events"("organizationId");

-- CreateIndex
CREATE INDEX "auth_events_actorId_idx" ON "auth_events"("actorId");

-- Phase 12 (D-07) — one-way backfill: every PRE-EXISTING account becomes
-- verified without a click. Idempotent by construction: `WHERE NOT EXISTS`
-- means a second run inserts nothing, and an existing row is never
-- rewritten. From here on "no row = unverified" (fail-closed).
INSERT INTO "email_verifications" ("id", "userId", "tokenHash", "expiresAt", "verifiedAt", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, u."id", NULL, NULL, NOW(), NOW(), NOW()
FROM "users" u
WHERE NOT EXISTS (
    SELECT 1 FROM "email_verifications" ev WHERE ev."userId" = u."id"
);
