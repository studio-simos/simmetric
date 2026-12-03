// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 2 (CORE-05, T-2-09): proof that the Web Studio migration is additive.
 *
 * `pnpm audit:migrations` ALWAYS exits 0 — it is a report, not a gate. This
 * test imports the real classifier and asserts the new SQL classifies as
 * additive, so a destructive edit fails the suite instead of silently
 * rendering a markdown line.
 *
 * The migration directory is selected by its `_web_studio_models` suffix, NOT
 * by "last in the ordered list": a later migration (Phase 3+) must not turn
 * this red while nothing is actually broken.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyMigration } from "../../scripts/audit-migrations";

const MIGRATIONS_DIR = join(__dirname, "..", "..", "prisma", "migrations");

function webStudioMigrationDirs(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.endsWith("_web_studio_models"))
    .map((d) => d.name);
}

function webStudioMigrationSql(): string {
  const [dir] = webStudioMigrationDirs();
  if (!dir) {
    throw new Error("no _web_studio_models migration directory found");
  }
  return readFileSync(join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
}

describe("Web Studio migration is additive (CORE-05, T-2-09)", () => {
  it("has exactly one _web_studio_models migration directory", () => {
    expect(webStudioMigrationDirs()).toHaveLength(1);
  });

  it("classifies as additive with no destructive operations", () => {
    const result = classifyMigration(webStudioMigrationSql());
    expect(result.type).toBe("additive");
    expect(result.operations).toEqual([]);
  });

  it("creates the three mapped tables with their foreign keys", () => {
    const sql = webStudioMigrationSql();
    expect(sql).toMatch(/CREATE TABLE "web_studio_projects"/);
    expect(sql).toMatch(/CREATE TABLE "web_studio_audit_reports"/);
    expect(sql).toMatch(/CREATE TABLE "web_studio_settings"/);
    // Tenancy FK on the aggregate root and both children.
    expect(sql).toMatch(
      /FOREIGN KEY \("organizationId"\) REFERENCES "organizations"\("id"\)/,
    );
    // Project → children cascade FKs.
    expect(sql).toMatch(
      /FOREIGN KEY \("projectId"\) REFERENCES "web_studio_projects"\("id"\)/,
    );
  });
});
