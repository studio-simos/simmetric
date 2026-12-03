// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 1 Parte II (FOUND-01 — D-03) — SaaS fragment shape invariant test.
 *
 * Source-string assertion convention (per tenantSchema.test.ts): reads the
 * Prisma schema files as UTF-8 and asserts the SaaS-fragment invariants as
 * string checks on per-model blocks. NO DB, NO Prisma client import — the
 * schema FILES are the system under test. Pinned BEFORE any migration lands
 * (D-03: shape test before migration) — any schema drift fails here before
 * it can reach a migration.
 *
 * Pins (01-01-PLAN.md Task 2, 12 invariant groups + Phase 11 group 13 +
 * Phase 12 groups 14-15 + Phase 13 group 16):
 * 1. schema-saas.prisma contains EXACTLY the twelve model blocks — no
 *    thirteenth (4 frozen + Invitation + TenantSelection Phase 11 + the five
 *    Phase 12 auth-lifecycle tables, D-05/D-07/D-11 + the Phase 13
 *    TenantPrivacyLedger, D-04).
 * 2. Subscription.organizationId is non-null String with NO default of any kind.
 * 3. Subscription.externalSubscriptionId is @unique (BILL-04 upsert key).
 * 4. Subscription.revocationEpoch is Int @default(0) (D-02/PLAN-05).
 * 5. Subscription carries renewsAt, endsAt, externalUpdatedAt (PLAN-04/BILL-05).
 * 6. BillingEvent.externalEventId is @unique; BillingEvent.organizationId is
 *    nullable String? (BILL-05 dedup key; BILL-09 dead-letters).
 * 7. OverageRow carries @@unique([organizationId, dimension, periodStart])
 *    (QUOTA-05 replacement-not-accumulation).
 * 8. UsageSnapshot carries @@unique([organizationId, dimension]) (rollup
 *    upsert target).
 * 9. The four @@map physical names exactly (subscriptions, billing_events,
 *    overage_rows, usage_snapshots).
 * 10. schema.prisma Organization block carries the subscriptions
 *     Subscription[] back-relation (cross-fragment geometry).
 * 11. schema.prisma generator block does NOT carry the multi-file schema
 *     preview flag (regression pin — the flag is banned, GA since 6.7.0).
 * 12. NO model block in schema-saas.prisma carries a zero-UUID default
 *     literal on organizationId (A7 — new tables are always org-bound).
 * 13. Phase 11 D-01 — TenantSelection: userId @unique, organizationId
 *     non-null with no default, @@index([organizationId]),
 *     @@map("tenant_selections"), no relation.
 * 14. Phase 12 D-05/D-07/D-11 — EmailVerification, MfaCredential,
 *     MfaRecoveryCode, MfaChallenge, AuthEvent: @@map snake_case, no
 *     @relation, the declared unique keys, the nullable MfaCredential
 *     activation columns, and NO secret/token/email/challenge-id column
 *     on AuthEvent.
 * 15. The Phase 12 additive migration exists, declares five CREATE TABLEs,
 *     keeps `"secretEncrypted" TEXT` nullable, carries exactly one
 *     idempotent `INSERT INTO "email_verifications"` backfill and never
 *     alters the core users table.
 * 16. Phase 13 D-04 — TenantPrivacyLedger: @@map("tenant_privacy_ledger"),
 *     NO @relation, nullable JSONB counts/steps/manifest, the pinned
 *     kind/status/time columns, non-null organizationId with no default,
 *     the two indexes, and an additive migration that creates exactly one
 *     table with a client-supplied TEXT id, no DEFAULT on it, no ALTER
 *     TABLE and no collision with the core privacy_ledger table.
 */

const fs = require("fs");
const path = require("path");

// Module-scope marker (export {}) so tsc treats this file as a module and the
// top-level fs/path binds don't collide with other non-module test files.
export {};

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

function readSchema(fileName: string): string {
  return fs.readFileSync(
    path.resolve(__dirname, "../../prisma", fileName),
    "utf8",
  );
}

/** Split a .prisma source into per-model blocks keyed by model name. */
function extractModelBlocks(src: string): Record<string, string> {
  const blocks: Record<string, string> = {};
  const re = /^model\s+(\w+)\s*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(src)) !== null) {
    const start = match.index;
    const openBrace = src.indexOf("{", start);
    let depth = 0;
    let end = src.length;
    for (let i = openBrace; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    blocks[match[1]!] = src.slice(start, end);
  }
  return blocks;
}

const saasSrc = readSchema("schema-saas.prisma");
const coreSrc = readSchema("schema.prisma");
const saasModels = extractModelBlocks(saasSrc);
const coreModels = extractModelBlocks(coreSrc);

// Invariant group 1 — exactly the twelve approved models (four D-02 + Invitation +
// TenantSelection + the five Phase 12 auth-lifecycle tables + the Phase 13
// TenantPrivacyLedger), no TenantLicense.
const SAAS_MODEL_NAMES = [
  "Subscription",
  "BillingEvent",
  "OverageRow",
  "UsageSnapshot",
  "Invitation",
  "TenantSelection",
  "EmailVerification",
  "MfaCredential",
  "MfaRecoveryCode",
  "MfaChallenge",
  "AuthEvent",
  "TenantPrivacyLedger",
] as const;

describe("saas schema fragment — model surface truth (D-02 four-model freeze + ONB-03 + Phase 11 D-01 + Phase 12 D-05/D-07/D-11 + Phase 13 D-04)", () => {
  test("schema-saas.prisma declares exactly the 12 models — the 4 frozen (D-02) + Invitation (ONB-03, f5944c3ef) + TenantSelection (Phase 11 D-01) + the five Phase 12 auth-lifecycle tables + TenantPrivacyLedger (Phase 13 D-04); no TenantLicense ever added", () => {
    const declared = Object.keys(saasModels).sort();
    expect(declared).toEqual([...SAAS_MODEL_NAMES].sort());
  });

  test.each(SAAS_MODEL_NAMES)("%s model block exists", (modelName) => {
    const block = saasModels[modelName] ?? "";
    expect(block).not.toBe("");
  });
});

// Invariant groups 2-5 — Subscription pins.
describe("saas schema fragment — Subscription pins (BILL-04/06/07, PLAN-04/05)", () => {
  const block = saasModels["Subscription"] ?? "";

  test("organizationId is non-null String with NO default of any kind (A7)", () => {
    // Non-null String, no ? — and no @default annotation on that line:
    // neither a parenthesized default call nor a bare literal.
    expect(block).toMatch(/^\s*organizationId\s+String\s*$/m);
    expect(block).not.toMatch(/organizationId\s+[^\n]*@default/);
  });

  test("externalSubscriptionId is @unique (BILL-04 upsert key)", () => {
    expect(block).toMatch(/^\s*externalSubscriptionId\s+String\s+@unique\s*$/m);
  });

  test("revocationEpoch is Int @default(0) (D-02/PLAN-05)", () => {
    expect(block).toMatch(/^\s*revocationEpoch\s+Int\s+@default\(0\)\s*$/m);
  });

  test("renewsAt, endsAt and externalUpdatedAt columns exist (PLAN-04 / BILL-05 monotonicity)", () => {
    expect(block).toMatch(/^\s*renewsAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*endsAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*externalUpdatedAt\s+DateTime\?\s*$/m);
  });

  test("organization relation uses onDelete: Restrict (BackupDestination geometry)", () => {
    expect(block).toMatch(
      /organization\s+Organization\s+@relation\(fields:\s*\[organizationId\],\s*references:\s*\[id\],\s*onDelete:\s*Restrict\)/,
    );
  });
});

// Invariant group 6 — BillingEvent pins.
describe("saas schema fragment — BillingEvent pins (BILL-05/09)", () => {
  const block = saasModels["BillingEvent"] ?? "";

  test("externalEventId is @unique (BILL-05 THE dedup key)", () => {
    expect(block).toMatch(/^\s*externalEventId\s+String\s+@unique\s*$/m);
  });

  test("organizationId is nullable String? (BILL-09 dead-letters)", () => {
    expect(block).toMatch(/^\s*organizationId\s+String\?\s*$/m);
  });

  test("BillingEvent carries NO relation to Organization (plain-column posture)", () => {
    expect(block).not.toMatch(/@relation/);
  });
});

// Invariant groups 7-8 — OverageRow / UsageSnapshot pins.
describe("saas schema fragment — overage/snapshot uniques (QUOTA-05)", () => {
  test("OverageRow carries @@unique([organizationId, dimension, periodStart]) — replacement-not-accumulation", () => {
    const block = saasModels["OverageRow"] ?? "";
    expect(block).toContain("@@unique([organizationId, dimension, periodStart])");
  });

  test("UsageSnapshot carries @@unique([organizationId, dimension]) — rollup upsert target", () => {
    const block = saasModels["UsageSnapshot"] ?? "";
    expect(block).toContain("@@unique([organizationId, dimension])");
  });

  test("OverageRow and UsageSnapshot carry NO relation to Organization (plain-column posture)", () => {
    expect(saasModels["OverageRow"] ?? "").not.toMatch(/@relation/);
    expect(saasModels["UsageSnapshot"] ?? "").not.toMatch(/@relation/);
  });

  test.each(["OverageRow", "UsageSnapshot"])("%s carries @@index([organizationId])", (modelName) => {
    const block = saasModels[modelName] ?? "";
    expect(block).toContain("@@index([organizationId])");
  });
});

// Invariant group 9 — the four @@map physical names.
describe("saas schema fragment — @@map physical table names", () => {
  test("Subscription maps to subscriptions", () => {
    expect(saasModels["Subscription"] ?? "").toContain('@@map("subscriptions")');
  });

  test("BillingEvent maps to billing_events", () => {
    expect(saasModels["BillingEvent"] ?? "").toContain('@@map("billing_events")');
  });

  test("OverageRow maps to overage_rows", () => {
    expect(saasModels["OverageRow"] ?? "").toContain('@@map("overage_rows")');
  });

  test("UsageSnapshot maps to usage_snapshots", () => {
    expect(saasModels["UsageSnapshot"] ?? "").toContain('@@map("usage_snapshots")');
  });
});

// Invariant group 10 — the schema.prisma back-relation.
describe("saas schema fragment — schema.prisma Organization back-relation", () => {
  const orgBlock = coreModels["Organization"] ?? "";

  test("Organization block exists in schema.prisma", () => {
    expect(orgBlock).not.toBe("");
  });

  test("Organization carries the subscriptions Subscription[] back-relation (cross-fragment geometry)", () => {
    expect(orgBlock).toContain("subscriptions        Subscription[]");
  });
});

// Invariant group 11 — generator-block regression pin.
describe("saas schema fragment — schema.prisma generator block regression pin", () => {
  test("generator block does NOT declare the prismaSchemaFolder preview flag (banned — GA, deprecated)", () => {
    expect(coreSrc).not.toMatch(/previewFeatures\s*=\s*\[[^\]]*prismaSchemaFolder/);
  });

  test("the partialIndexes preview flag stays (Phase 182 D-05 spike — untouched)", () => {
    expect(coreSrc).toContain('previewFeatures = ["partialIndexes"]');
  });
});

// Invariant group 13 — Phase 11 (D-01) TenantSelection pins.
describe("saas schema fragment — TenantSelection pins (TEAM-06/07, Phase 11 D-01)", () => {
  const block = saasModels["TenantSelection"] ?? "";

  test("userId is a plain non-null String with @unique (ONE row per user; the upsert key)", () => {
    expect(block).toMatch(/^\s*userId\s+String\s+@unique\s*$/m);
  });

  test("organizationId is a plain non-null String with NO default of any kind (A7)", () => {
    expect(block).toMatch(/^\s*organizationId\s+String\s*$/m);
    expect(block).not.toMatch(/organizationId\s+[^\n]*@default/);
  });

  test("carries @@index([organizationId]) and maps to tenant_selections", () => {
    expect(block).toContain("@@index([organizationId])");
    expect(block).toContain('@@map("tenant_selections")');
  });

  test("declares NO relation to Organization or User (plain-column posture)", () => {
    expect(block).not.toMatch(/@relation/);
  });
});

// Invariant group 14 — Phase 12 (D-05/D-07/D-11) auth-lifecycle models.
describe("saas schema fragment — auth lifecycle models (Phase 12: D-05, D-07, D-11)", () => {
  const AUTH_MODEL_TABLE_MAP: Record<string, string> = {
    EmailVerification: "email_verifications",
    MfaCredential: "mfa_credentials",
    MfaRecoveryCode: "mfa_recovery_codes",
    MfaChallenge: "mfa_challenges",
    AuthEvent: "auth_events",
  };

  test.each(Object.keys(AUTH_MODEL_TABLE_MAP))(
    "%s maps to its snake_case table and declares NO @relation (plain-column posture)",
    (modelName) => {
      const block = saasModels[modelName] ?? "";
      expect(block).not.toBe("");
      expect(block).toContain(`@@map("${AUTH_MODEL_TABLE_MAP[modelName]}")`);
      expect(block).not.toMatch(/@relation/);
    },
  );

  test("EmailVerification: userId @unique, nullable tokenHash/expiresAt/verifiedAt (D-05/D-07)", () => {
    const block = saasModels["EmailVerification"] ?? "";
    expect(block).toMatch(/^\s*userId\s+String\s+@unique\s*$/m);
    expect(block).toMatch(/^\s*tokenHash\s+String\?\s+@unique\s*$/m);
    expect(block).toMatch(/^\s*expiresAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*verifiedAt\s+DateTime\?\s*$/m);
  });

  test("MfaCredential: userId @unique and the nullable activation columns (D-02 activation marker)", () => {
    const block = saasModels["MfaCredential"] ?? "";
    expect(block).toMatch(/^\s*userId\s+String\s+@unique\s*$/m);
    expect(block).toMatch(/^\s*secretEncrypted\s+String\?\s*$/m);
    expect(block).toMatch(/^\s*pendingSecretEncrypted\s+String\?\s*$/m);
    expect(block).toMatch(/^\s*setupExpiresAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*enabledAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*lastTotpCounter\s+Int\?\s*$/m);
    expect(block).toMatch(/^\s*failedAttempts\s+Int\s+@default\(0\)\s*$/m);
    expect(block).toMatch(/^\s*windowStartedAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*lockoutUntil\s+DateTime\?\s*$/m);
  });

  test("MfaRecoveryCode: codeHash @unique and nullable usedAt (single-use)", () => {
    const block = saasModels["MfaRecoveryCode"] ?? "";
    expect(block).toMatch(/^\s*codeHash\s+String\s+@unique\s*$/m);
    expect(block).toMatch(/^\s*usedAt\s+DateTime\?\s*$/m);
    expect(block).toContain("@@index([userId])");
  });

  test("MfaChallenge: idHash @unique, expiresAt, attempts and nullable consumedAt (single-use)", () => {
    const block = saasModels["MfaChallenge"] ?? "";
    expect(block).toMatch(/^\s*idHash\s+String\s+@unique\s*$/m);
    expect(block).toMatch(/^\s*expiresAt\s+DateTime\s*$/m);
    expect(block).toMatch(/^\s*attempts\s+Int\s+@default\(0\)\s*$/m);
    expect(block).toMatch(/^\s*consumedAt\s+DateTime\?\s*$/m);
    expect(block).toContain("@@index([userId])");
  });

  test("AuthEvent: event/outcome plus nullable userId, organizationId and actorId (D-09/D-11)", () => {
    const block = saasModels["AuthEvent"] ?? "";
    expect(block).toMatch(/^\s*event\s+String\s*$/m);
    expect(block).toMatch(/^\s*outcome\s+String\s*$/m);
    expect(block).toMatch(/^\s*userId\s+String\?\s*$/m);
    expect(block).toMatch(/^\s*organizationId\s+String\?\s*$/m);
    expect(block).toMatch(/^\s*actorId\s+String\?\s*$/m);
    expect(block).toContain("@@index([createdAt])");
    expect(block).toContain("@@index([organizationId])");
    expect(block).toContain("@@index([actorId])");
  });

  test("AuthEvent carries NO column named like a secret, token, email or challenge id (T-12-07)", () => {
    const block = saasModels["AuthEvent"] ?? "";
    const fieldLines = block
      .split("\n")
      .map((line) => line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s+(?:String|Int|DateTime|Boolean|BigInt|Decimal|Json)\b/))
      .filter((m): m is RegExpMatchArray => m !== null)
      .map((m) => m[1]!);
    expect(fieldLines.length).toBeGreaterThan(0);
    const forbidden = fieldLines.filter((name) => /secret|token|email|challenge/i.test(name));
    expect(forbidden).toEqual([]);
  });
});

// Invariant group 15 — the Phase 12 additive migration (D-07 backfill).
describe("saas auth-lifecycle migration (Phase 12: D-07 additive + idempotent backfill)", () => {
  const MIGRATION_RELATIVE_PATH = "../../prisma/migrations/20261119120000_saas_auth_lifecycle/migration.sql";
  const migrationPath = path.resolve(__dirname, MIGRATION_RELATIVE_PATH);
  const exists = fs.existsSync(migrationPath);
  const sql = exists ? fs.readFileSync(migrationPath, "utf8") : "";

  test("the additive migration directory and file exist", () => {
    expect(exists).toBe(true);
  });

  test("declares exactly five CREATE TABLE statements (the five Phase 12 tables)", () => {
    const createTables = sql.match(/CREATE TABLE\s+"?(email_verifications|mfa_credentials|mfa_recovery_codes|mfa_challenges|auth_events)"?/g) ?? [];
    expect(createTables).toHaveLength(5);
  });

  test("mfa_credentials keeps \"secretEncrypted\" TEXT nullable (first-enrollment row predates any secret)", () => {
    expect(sql).toMatch(/"secretEncrypted"\s+TEXT\s*,/);
    expect(sql).not.toMatch(/"secretEncrypted"\s+TEXT\s+NOT\s+NULL/);
  });

  test("auth_events carries a nullable \"actorId\" TEXT column", () => {
    expect(sql).toMatch(/"actorId"\s+TEXT\s*,/);
    expect(sql).not.toMatch(/"actorId"\s+TEXT\s+NOT\s+NULL/);
  });

  test("carries exactly one idempotent INSERT INTO \"email_verifications\" backfill guarded by NOT EXISTS", () => {
    const inserts = sql.match(/INSERT\s+INTO\s+"email_verifications"/g) ?? [];
    expect(inserts).toHaveLength(1);
    expect(sql).toMatch(/WHERE\s+NOT\s+EXISTS/i);
  });

  test("declares the five unique indexes and never alters the core users table", () => {
    expect(sql).toContain('CREATE UNIQUE INDEX "email_verifications_userId_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "email_verifications_tokenHash_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "mfa_credentials_userId_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "mfa_recovery_codes_codeHash_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "mfa_challenges_idHash_key"');
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+"?users"?/i);
  });
});

// Invariant group 12 — negative zero-UUID default pin across all 12 model blocks.
describe("saas schema fragment — zero-UUID default ban (A7)", () => {
  test.each(SAAS_MODEL_NAMES)(
    "%s organizationId carries NO zero-UUID default literal",
    (modelName) => {
      const block = saasModels[modelName] ?? "";
      expect(block).not.toMatch(
        new RegExp(`organizationId\\s+[^\\n]*@default\\("${ZERO_UUID}"\\)`),
      );
    },
  );
});

// Invariant group 16 — Phase 13 (GDPR-02, D-04/D-07) TenantPrivacyLedger.
describe("saas schema fragment — TenantPrivacyLedger pins (Phase 13: D-04, name-collision guard)", () => {
  const block = saasModels["TenantPrivacyLedger"] ?? "";

  test("maps to the NEW physical table tenant_privacy_ledger (never the core privacy_ledger)", () => {
    expect(block).toContain('@@map("tenant_privacy_ledger")');
    expect(block).not.toContain('@@map("privacy_ledger")');
  });

  test("declares NO relation and NO zero-UUID default (plain-column EventLog posture)", () => {
    expect(block).not.toMatch(/@relation/);
    expect(block).not.toMatch(/@default\("00000000-0000-0000-0000-000000000000"\)/);
  });

  test("organizationId is a plain non-null String with NO default (A7)", () => {
    expect(block).toMatch(/^\s*organizationId\s+String\s*$/m);
    expect(block).not.toMatch(/organizationId\s+[^\n]*@default/);
  });

  test("kind and status are plain non-null Strings (the pinned vocabulary lives in the comment)", () => {
    expect(block).toMatch(/^\s*kind\s+String\s*$/m);
    expect(block).toMatch(/^\s*status\s+String\s*$/m);
  });

  test("counts, steps and manifest are nullable Json columns (JSONB)", () => {
    expect(block).toMatch(/^\s*counts\s+Json\?\s*$/m);
    expect(block).toMatch(/^\s*steps\s+Json\?\s*$/m);
    expect(block).toMatch(/^\s*manifest\s+Json\?\s*$/m);
  });

  test("carries the request-lifecycle columns and createdAt/updatedAt", () => {
    expect(block).toMatch(/^\s*actorUserId\s+String\?\s*$/m);
    expect(block).toMatch(/^\s*coolOffEndsAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*confirmedAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*startedAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*completedAt\s+DateTime\?\s*$/m);
    expect(block).toMatch(/^\s*errorCode\s+String\?\s*$/m);
    expect(block).toMatch(/^\s*createdAt\s+DateTime\s+@default\(now\(\)\)\s*$/m);
    expect(block).toMatch(/^\s*updatedAt\s+DateTime\s+@updatedAt\s*$/m);
  });

  test("carries the two indexes the export/erase paths read", () => {
    expect(block).toContain("@@index([organizationId, status])");
    expect(block).toContain("@@index([organizationId, kind, createdAt])");
  });

  test("the model comment pins ONE status vocabulary with the per-kind transitions", () => {
    // The vocabulary lives in the MODEL COMMENT (above the block slice), so
    // this pin reads the whole fragment source.
    for (const value of [
      "pending",
      "cancelled",
      "confirmed",
      "running",
      "completed",
      "failed",
      "complete",
      "incomplete",
    ]) {
      expect(saasSrc).toContain(value);
    }
    // The collision rationale is documented, not implicit.
    expect(saasSrc).toContain("deliberately NOT");
    expect(saasSrc).toContain('@@map("privacy_ledger")');
  });
});

// Invariant group 17 — the Phase 13 additive migration (D-04).
describe("saas privacy-ledger migration (Phase 13: additive only, no collision)", () => {
  const MIGRATION_RELATIVE_PATH = "../../prisma/migrations/20261119150000_saas_privacy_ledger/migration.sql";
  const migrationPath = path.resolve(__dirname, MIGRATION_RELATIVE_PATH);
  const exists = fs.existsSync(migrationPath);
  const sql = exists ? fs.readFileSync(migrationPath, "utf8") : "";

  test("the additive migration directory and file exist", () => {
    expect(exists).toBe(true);
  });

  test("declares exactly one CREATE TABLE for tenant_privacy_ledger", () => {
    const createTables = sql.match(/CREATE TABLE\s+"?tenant_privacy_ledger"?/g) ?? [];
    expect(createTables).toHaveLength(1);
    expect(sql).not.toMatch(/CREATE TABLE\s+"?privacy_ledger"?/);
  });

  test("the id is a client-supplied TEXT primary key with NO DEFAULT", () => {
    expect(sql).toMatch(/"id"\s+TEXT\s+NOT\s+NULL\s*,/);
    expect(sql).not.toMatch(/"id"\s+TEXT\s+NOT\s+NULL\s+DEFAULT/);
    expect(sql).toContain('CONSTRAINT "tenant_privacy_ledger_pkey" PRIMARY KEY ("id")');
  });

  test("the three JSON columns are nullable JSONB and organizationId is NOT NULL", () => {
    for (const column of ["counts", "steps", "manifest"]) {
      expect(sql).toMatch(new RegExp(`"${column}"\\s+JSONB\\s*,`));
    }
    expect(sql).toMatch(/"organizationId"\s+TEXT\s+NOT\s+NULL/);
    expect(sql).toMatch(/"kind"\s+TEXT\s+NOT\s+NULL/);
    expect(sql).toMatch(/"status"\s+TEXT\s+NOT\s+NULL/);
  });

  test("is additive: never ALTERs an existing table and declares no foreign key", () => {
    // Strip `--` comment lines: the assertions target the SQL, not the prose
    // above it (the header explicitly STATES that it declares no foreign key).
    const statements = sql
      .split("\n")
      .filter((line: string) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(statements).not.toMatch(/ALTER\s+TABLE/i);
    expect(statements).not.toMatch(/FOREIGN\s+KEY|REFERENCES/i);
  });

  test("creates the two declared indexes", () => {
    expect(sql).toContain(
      'CREATE INDEX "tenant_privacy_ledger_organizationId_status_idx" ON "tenant_privacy_ledger"("organizationId", "status")',
    );
    expect(sql).toContain(
      'CREATE INDEX "tenant_privacy_ledger_organizationId_kind_createdAt_idx" ON "tenant_privacy_ledger"("organizationId", "kind", "createdAt")',
    );
  });
});