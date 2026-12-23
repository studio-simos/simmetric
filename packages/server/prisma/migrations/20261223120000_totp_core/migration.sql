-- Phase 279 (SEC-01 D-01/D-02, 2026-12-23) — ADDITIVE: core-owned TOTP MFA
-- tables (totp_credentials, totp_recovery_codes, totp_challenges). No backfill;
-- SaaS mfa_* tables are untouched. Statements: CREATE TABLE x3,
-- CREATE UNIQUE INDEX x3, CREATE INDEX x2, ALTER TABLE ADD CONSTRAINT FK x3.
-- No DROP/TRUNCATE/DELETE.
CREATE TABLE "totp_credentials" (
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

    CONSTRAINT "totp_credentials_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "totp_recovery_codes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "totp_recovery_codes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "totp_challenges" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "totp_challenges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "totp_credentials_userId_key" ON "totp_credentials"("userId");
CREATE UNIQUE INDEX "totp_recovery_codes_codeHash_key" ON "totp_recovery_codes"("codeHash");
CREATE UNIQUE INDEX "totp_challenges_idHash_key" ON "totp_challenges"("idHash");
CREATE INDEX "totp_recovery_codes_userId_idx" ON "totp_recovery_codes"("userId");
CREATE INDEX "totp_challenges_userId_idx" ON "totp_challenges"("userId");

ALTER TABLE "totp_credentials" ADD CONSTRAINT "totp_credentials_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "totp_recovery_codes" ADD CONSTRAINT "totp_recovery_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "totp_challenges" ADD CONSTRAINT "totp_challenges_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
