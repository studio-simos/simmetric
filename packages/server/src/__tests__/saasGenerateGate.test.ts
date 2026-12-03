// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 1 Parte II (FOUND-02) — generated-client delegate gate.
 *
 * Source-string assertion convention (per tenantSchema.test.ts): reads the
 * GENERATED client's index.d.ts as UTF-8 and asserts the four SaaS delegate
 * getters exist. NO DB, NO Prisma client import — the generated file IS the
 * system under test (FOUND-02: fragment-merge mode verified FIRST, before
 * any service code depends on the delegates).
 *
 * Gate semantics: this test is RED against a client generated from a schema
 * WITHOUT the schema-saas.prisma fragment (research probe: 0 occurrences of
 * `get subscription():` in the pre-fragment index.d.ts) and GREEN only after
 * `pnpm db:generate` merges the fragment. Run order in the plan: red arm
 * first (pre-generate run, expected non-zero exit), then generate, then
 * green. The standalone verify command proves the green state only.
 *
 * Do NOT instantiate PrismaClient here — Prisma 7 requires a driver adapter
 * at instantiation (verified: PrismaClientInitializationError). String test
 * only.
 *
 * Each of the four delegates is asserted with an INDEPENDENT toContain —
 * one missing delegate fails exactly one assertion, never a merged one.
 */

const fs = require("fs");
const path = require("path");

// Module-scope marker (export {}) so tsc treats this file as a module and the
// top-level fs/path binds don't collide with other non-module test files.
export {};

function readGeneratedClient(): string {
  // ../../ lands at packages/server/ — the generator `output` is the
  // package-local node_modules (schema.prisma generator block, D-Prisma7).
  return fs.readFileSync(
    path.resolve(__dirname, "../../node_modules/.prisma/client/index.d.ts"),
    "utf8",
  );
}

const indexDts = readGeneratedClient();

describe("saas generate gate — FOUND-02 merged-client delegates", () => {
  test("generated client index.d.ts is non-empty (generation happened)", () => {
    expect(indexDts.length).toBeGreaterThan(0);
  });

  test("prisma.subscription delegate exists (schema-saas.prisma Subscription merged)", () => {
    expect(indexDts).toContain(
      "get subscription(): Prisma.SubscriptionDelegate<ExtArgs, ClientOptions>;",
    );
  });

  test("prisma.billingEvent delegate exists (schema-saas.prisma BillingEvent merged)", () => {
    expect(indexDts).toContain(
      "get billingEvent(): Prisma.BillingEventDelegate<ExtArgs, ClientOptions>;",
    );
  });

  test("prisma.overageRow delegate exists (schema-saas.prisma OverageRow merged)", () => {
    expect(indexDts).toContain(
      "get overageRow(): Prisma.OverageRowDelegate<ExtArgs, ClientOptions>;",
    );
  });

  test("prisma.usageSnapshot delegate exists (schema-saas.prisma UsageSnapshot merged)", () => {
    expect(indexDts).toContain(
      "get usageSnapshot(): Prisma.UsageSnapshotDelegate<ExtArgs, ClientOptions>;",
    );
  });
});