// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-08 / D-05): proof that the historical DLP metadata redaction
 * migration is additive.
 *
 * `pnpm audit:migrations` ALWAYS exits 0 — it is a report, not a gate. This
 * test imports the real classifier and asserts the new SQL classifies as
 * additive, so a future edit that sneaks in a DROP/TRUNCATE/DELETE fails the
 * suite instead of silently rendering a markdown line.
 *
 * The migration directory is selected by its `_dlp_metadata_redaction` suffix,
 * NOT by "last in the ordered list": a later migration must not turn this red
 * while nothing is actually broken (auditMigrationsAdditive precedent).
 *
 * The redaction REWRITES data (it is one-way and irreversible, D-05) but that
 * is a data change, not a schema change: the classifier's finite destructive
 * allowlist is the policy the repo enforces, and UPDATE is additive under it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyMigration } from "../../scripts/audit-migrations";

const MIGRATIONS_DIR = join(__dirname, "..", "..", "prisma", "migrations");

function redactionMigrationDirs(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.endsWith("_dlp_metadata_redaction"))
    .map((d) => d.name);
}

function redactionMigrationSql(): string {
  const [dir] = redactionMigrationDirs();
  if (!dir) {
    throw new Error("no _dlp_metadata_redaction migration directory found");
  }
  return readFileSync(join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
}

describe("DLP metadata redaction migration is additive (SEC-08, D-05)", () => {
  it("has exactly one _dlp_metadata_redaction migration directory", () => {
    expect(redactionMigrationDirs()).toEqual(["20261121120000_dlp_metadata_redaction"]);
  });

  it("classifies as additive with no destructive operations", () => {
    const result = classifyMigration(redactionMigrationSql());
    expect(result.type).toBe("additive");
    expect(result.operations).toEqual([]);
  });

  it("pins the target shape, the batching and the idempotence guard", () => {
    const sql = redactionMigrationSql();
    // Both tables and both destination keys are handled.
    expect(sql).toMatch(/'dlpMatches'/);
    expect(sql).toMatch(/'\{matchCounts\}'/);
    // `matches` is removed from event_logs, never merely shadowed.
    expect(sql).toMatch(/-\s*'matches'/);
    // Two batched blocks, both bounded.
    expect(sql.match(/LIMIT 500/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    // Idempotence is guarded by the ORIGINAL text field in both blocks.
    expect(sql.match(/\? 'text'/g)?.length ?? 0).toBe(2);
  });
});
