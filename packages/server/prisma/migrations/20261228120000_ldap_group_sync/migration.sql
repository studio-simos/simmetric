-- Phase 286 (LDAP-F01, D-01/D-02/D-03): additive scheduled LDAP group-sync
-- substrate. SsoConfig gains the sync config/state columns (Boolean/Int
-- columns NOT NULL with literal defaults; last-run timestamp/status nullable)
-- and IdentityProvider gains the nullable ldapDn column.
-- ZERO data-manipulation statements by design (additive-only policy: ADD
-- COLUMN only). Existing rows keep the defaults (ldapGroupSyncEnabled=false,
-- interval=60, counters=0) and NULL last-run/ldapDn.

-- AlterTable
ALTER TABLE "sso_configs" ADD COLUMN     "ldapGroupSyncEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ldapGroupSyncIntervalMinutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "ldapGroupSyncLastRunAt" TIMESTAMP(3),
ADD COLUMN     "ldapGroupSyncLastRunStatus" TEXT,
ADD COLUMN     "ldapGroupSyncLastRunProcessed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ldapGroupSyncLastRunGranted" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ldapGroupSyncLastRunRevoked" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ldapGroupSyncLastRunFailed" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ldapGroupSyncLastRunSkipped" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "identity_providers" ADD COLUMN     "ldapDn" TEXT;
